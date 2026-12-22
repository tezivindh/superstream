package app.superstream.player;

import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackGroup;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.dash.DashMediaSource;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.MergingMediaSource;
import androidx.media3.exoplayer.source.SingleSampleMediaSource;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.CaptionStyleCompat;
import androidx.media3.ui.PlayerView;
import androidx.media3.ui.SubtitleView;
import app.superstream.net.NetBypass;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Plays an HLS stream the embed page already loaded, natively, with the same
 * request headers the WebView sent (Referer/Origin/User-Agent/Cookie). This
 * gives real quality, audio and subtitle selection (incl. 4K where a server
 * offers it). Anything the stream host refuses makes {@link Listener#onFailed}
 * fire and the plugin falls back to the visible embed.
 */
@UnstableApi
final class ExoController {

    interface Listener {
        void onProgress(double ct, double dur, boolean paused, double buffered, int vw, int vh);
        void onEnded();
        void onFailed(String reason, double position);
        void onTracks(JSONObject info);
        /** Rebuffering (or the first load) started / finished. */
        void onBuffering(boolean buffering);
    }

    private static final String TAG = "ExoController";

    private final ExoPlayer player;
    private final PlayerView view;
    private final DefaultTrackSelector selector;
    private final Listener listener;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private boolean released;
    private boolean everReady;
    private boolean autoSubsTried;
    private String mainUrl, mainMime;            // the stream (subtitles are added to its MediaItem)
    private androidx.media3.datasource.DataSource.Factory httpFactory;
    // multi-audio MPEG-TS streams: languages found in the segments + the chosen one
    private final TsAudioSwapDataSource.State tsAudio = new TsAudioSwapDataSource.State();
    private int subCount;
    private Context ctx;
    // subtitles copied out of the site's player: [uri, label, lang]
    private final List<String[]> extraSubs = new ArrayList<>();
    private String pendingTextLabel;            // select this text track once it appears
    private String autoSubLang;   // e.g. "en"; null = don't auto-enable

    /** kind: "hls" | "dash" | "file" (progressive mp4/webm). */
    ExoController(Context ctx, String url, String kind, Map<String, String> headers, List<String> subs,
                  double startAt, Listener l) {
        this.listener = l;
        this.ctx = ctx.getApplicationContext();

        OkHttpDataSource.Factory http = new OkHttpDataSource.Factory(NetBypass.httpClient());
        String ua = headers.remove("User-Agent");
        if (ua != null) http.setUserAgent(ua);
        http.setDefaultRequestProperties(headers);

        selector = new DefaultTrackSelector(ctx);
        // Start high (assume a fast connection) and let ABR step down if needed,
        // so a 4K/1080p stream starts sharp instead of ramping up from 480p.
        DefaultBandwidthMeter meter = new DefaultBandwidthMeter.Builder(ctx)
                .setInitialBitrateEstimate(20_000_000L)
                .build();

        player = new ExoPlayer.Builder(ctx)
                .setTrackSelector(selector)
                .setBandwidthMeter(meter)
                .build();
        mainUrl = url;
        mainMime = "dash".equals(kind) ? MimeTypes.APPLICATION_MPD
                : "file".equals(kind) ? null : MimeTypes.APPLICATION_M3U8;
        // segments pass through the audio-language swapper (see TsAudioSwapDataSource)
        httpFactory = new TsAudioSwapDataSource.Factory(http, tsAudio);
        tsAudio.onDiscovered = () -> ui.post(() -> { if (!released) listener.onTracks(trackInfo()); });
        player.setMediaSource(withSubs(subs), (long) (Math.max(0, startAt) * 1000));
        player.setPlayWhenReady(true);

        view = new PlayerView(ctx);
        view.setUseController(false);
        view.setShutterBackgroundColor(Color.BLACK);
        view.setBackgroundColor(Color.BLACK);
        view.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        view.setKeepContentOnPlayerReset(true);
        view.setPlayer(player);

        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) everReady = true;
                listener.onBuffering(state == Player.STATE_BUFFERING);
                if (state == Player.STATE_ENDED) listener.onEnded();
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException e) {
                Log.w(TAG, "playback error " + e.getErrorCodeName(), e);
                double pos = player.getCurrentPosition() / 1000.0;
                listener.onFailed(e.getErrorCodeName(), pos);
            }

            @Override
            public void onTracksChanged(@NonNull Tracks tracks) {
                selectPendingText(tracks);
                maybeAutoSubtitles(tracks);
                listener.onTracks(trackInfo());
            }
        });
        player.prepare();
        ui.post(tick);
    }

    /**
     * Settings from the app: {defaultQuality: auto|best|saver,
     * subSize: s|m|l|xl, subColor: white|yellow, subBackground: bool,
     * subAuto: bool, subLang: "en"}.
     */
    void applyPrefs(JSONObject m) {
        if (released || m == null) return;
        // quality
        androidx.media3.common.TrackSelectionParameters.Builder p = player.getTrackSelectionParameters().buildUpon();
        String q = m.optString("defaultQuality", "auto");
        p.setMaxVideoSize(Integer.MAX_VALUE, "saver".equals(q) ? 480 : Integer.MAX_VALUE);
        p.setForceHighestSupportedBitrate("best".equals(q));
        setFill(m.optBoolean("videoFill", false));
        // preferred audio language (Settings → Playback); "" = the stream's default
        String al = TsAudioSwapDataSource.toIso2(m.optString("audioLang", ""));
        tsAudio.preferred = al.isEmpty() ? null : al;
        p.setPreferredAudioLanguage(al.isEmpty() ? null : al);
        player.setTrackSelectionParameters(p.build());
        // subtitle look
        SubtitleView sv = view.getSubtitleView();
        if (sv != null) {
            int fg = "yellow".equals(m.optString("subColor")) ? 0xFFFFE34D : Color.WHITE;
            int bg = m.optBoolean("subBackground", true) ? 0x99000000 : Color.TRANSPARENT;
            sv.setApplyEmbeddedStyles(false);
            sv.setStyle(new CaptionStyleCompat(fg, bg, Color.TRANSPARENT,
                    CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW, Color.BLACK, null));
            float scale = "s".equals(m.optString("subSize")) ? 0.8f
                    : "l".equals(m.optString("subSize")) ? 1.3f
                    : "xl".equals(m.optString("subSize")) ? 1.6f : 1f;
            sv.setFractionalTextSize(SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * scale);
        }
        autoSubLang = m.optBoolean("subAuto", false) ? m.optString("subLang", "en") : null;
        maybeAutoSubtitles(player.getCurrentTracks());
    }

    /** Turn on the first subtitle track in the preferred language, once. */
    private void maybeAutoSubtitles(Tracks tracks) {
        if (autoSubsTried || autoSubLang == null || autoSubLang.isEmpty()) return;
        List<Tracks.Group> groups = tracks.getGroups();
        boolean anyText = false;
        for (int g = 0; g < groups.size(); g++) {
            Tracks.Group grp = groups.get(g);
            if (grp.getType() != C.TRACK_TYPE_TEXT) continue;
            anyText = true;
            for (int t = 0; t < grp.length; t++) {
                String lang = grp.getTrackFormat(t).language;
                if (lang != null && lang.toLowerCase(Locale.ROOT).startsWith(autoSubLang.toLowerCase(Locale.ROOT))) {
                    autoSubsTried = true;
                    selectTrack("text", g + ":" + t);
                    return;
                }
            }
        }
        if (anyText) autoSubsTried = true; // tracks known, none in that language
    }

    /** The stream plus the site's subtitle files as selectable text tracks. */
    private List<String> lastSubs = new ArrayList<>();

    /**
     * The stream with its subtitle files on the MediaItem: the default factory
     * parses them during extraction (raw text/vtt samples are not accepted by
     * the text renderer in this media3 version). file:// (our own copies) and
     * http(s) (through the bypass client) both work via DefaultDataSource.
     */
    private MediaSource withSubs(List<String> subs) {
        subCount = subs == null ? 0 : subs.size();
        lastSubs = subs == null ? new ArrayList<>() : new ArrayList<>(subs);
        List<MediaItem.SubtitleConfiguration> cfg = new ArrayList<>();
        for (String s : lastSubs) {
            String lang = guessLang(s);
            cfg.add(new MediaItem.SubtitleConfiguration.Builder(Uri.parse(s))
                    .setMimeType(MimeTypes.TEXT_VTT)
                    .setLanguage(lang)
                    .setLabel(lang == null ? null : Locale.forLanguageTag(lang).getDisplayLanguage(Locale.ENGLISH))
                    .build());
        }
        for (String[] x : extraSubs) {
            cfg.add(new MediaItem.SubtitleConfiguration.Builder(Uri.parse(x[0]))
                    .setMimeType(MimeTypes.TEXT_VTT).setLabel(x[1]).setLanguage(x[2]).build());
        }
        MediaItem.Builder item = new MediaItem.Builder().setUri(Uri.parse(mainUrl)).setSubtitleConfigurations(cfg);
        if (mainMime != null) item.setMimeType(mainMime);
        return new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(
                new androidx.media3.datasource.DefaultDataSource.Factory(ctx, httpFactory))
                .createMediaSource(item.build());
    }

    /**
     * Subtitle files the site loaded after playback started: re-prepare with
     * them at the current position (a moment of buffering, early on).
     */
    /** A subtitle track copied from the site's player: add it and turn it on. */
    void addSubtitleFile(String uri, String label, String lang) {
        if (released) return;
        for (String[] x : extraSubs) {
            if (x[1].equals(label) && x[0].equals(uri)) {
                pendingTextLabel = label;
                selectPendingText(player.getCurrentTracks());
                return;
            }
        }
        extraSubs.removeIf(x -> x[1].equals(label));
        extraSubs.add(new String[]{uri, label, lang});
        pendingTextLabel = label;
        long pos = player.getCurrentPosition();
        player.setMediaSource(withSubs(lastSubs), pos);
        player.prepare();
    }

    private void selectPendingText(Tracks tracks) {
        if (pendingTextLabel == null) return;
        List<Tracks.Group> groups = tracks.getGroups();
        for (int g = 0; g < groups.size(); g++) {
            Tracks.Group grp = groups.get(g);
            if (grp.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int t = 0; t < grp.length; t++) {
                if (pendingTextLabel.equals(grp.getTrackFormat(t).label)) {
                    pendingTextLabel = null;
                    autoSubsTried = true;
                    selectTrack("text", g + ":" + t);
                    return;
                }
            }
        }
    }

    /** Labels of the text tracks we already have (to merge the site's list). */
    java.util.Set<String> textLabels() {
        java.util.Set<String> out = new java.util.HashSet<>();
        for (Tracks.Group grp : player.getCurrentTracks().getGroups()) {
            if (grp.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int t = 0; t < grp.length; t++) {
                String l = grp.getTrackFormat(t).label;
                if (l != null) out.add(l);
            }
        }
        return out;
    }

    void setSubtitles(List<String> subs) {
        if (released || subs == null || subs.size() <= subCount) return;
        long pos = player.getCurrentPosition();
        player.setMediaSource(withSubs(subs), pos);
        player.prepare();
    }

    PlayerView view() {
        return view;
    }

    boolean everReady() {
        return everReady;
    }

    // ── commands ─────────────────────────────────────────────────────────────

    void command(JSONObject c) {
        if (released) return;
        switch (c.optString("cmd")) {
            case "seek":
                player.seekTo((long) (c.optDouble("t", 0) * 1000));
                break;
            case "seekBy":
                long to = player.getCurrentPosition() + (long) (c.optDouble("d", 0) * 1000);
                player.seekTo(Math.max(0, to));
                break;
            case "play":
                player.play();
                break;
            case "pause":
                player.pause();
                break;
            case "toggle":
                if (player.isPlaying()) player.pause(); else player.play();
                break;
            case "rate":
                player.setPlaybackParameters(new PlaybackParameters((float) c.optDouble("r", 1)));
                break;
        }
        ui.post(this::report);
    }

    double position() {
        return released ? 0 : player.getCurrentPosition() / 1000.0;
    }

    void release() {
        if (released) return;
        released = true;
        ui.removeCallbacks(tick);
        view.setPlayer(null);
        player.release();
    }

    // ── tracks ───────────────────────────────────────────────────────────────

    /**
     * {quality:[{id,label,selected,playable}], audio:[...], text:[...], maxHeight}
     * Video "id" is "auto" or "g:t" (group:track).
     */
    JSONObject trackInfo() {
        JSONObject out = new JSONObject();
        JSONArray quality = new JSONArray(), audio = new JSONArray(), text = new JSONArray();
        int maxHeight = 0;
        boolean videoOverride = false;
        Tracks tracks = player.getCurrentTracks();
        List<Tracks.Group> groups = tracks.getGroups();
        for (int g = 0; g < groups.size(); g++) {
            Tracks.Group grp = groups.get(g);
            if (grp.getType() == C.TRACK_TYPE_VIDEO
                    && player.getTrackSelectionParameters().overrides.containsKey(grp.getMediaTrackGroup())) {
                videoOverride = true;
            }
        }
        put(quality, item("auto", "Auto (best for your connection)", !videoOverride, true));
        List<Integer> seenHeights = new ArrayList<>();
        for (int g = 0; g < groups.size(); g++) {
            Tracks.Group grp = groups.get(g);
            for (int t = 0; t < grp.length; t++) {
                Format f = grp.getTrackFormat(t);
                String id = g + ":" + t;
                boolean playable = grp.isTrackSupported(t);
                boolean sel = grp.isTrackSelected(t);
                switch (grp.getType()) {
                    case C.TRACK_TYPE_VIDEO:
                        int ch = classHeight(f.width, f.height);
                        if (f.height <= 0 || seenHeights.contains(ch)) continue;
                        seenHeights.add(ch);
                        if (playable) maxHeight = Math.max(maxHeight, ch);
                        put(quality, item(id, heightLabel(ch) + (playable ? "" : " (not supported on this device)"),
                                videoOverride && sel, playable));
                        break;
                    case C.TRACK_TYPE_AUDIO:
                        put(audio, item(id, label(f, "Audio " + (audio.length() + 1)), sel, playable));
                        break;
                    case C.TRACK_TYPE_TEXT:
                        put(text, item(id, label(f, "Subtitles " + (text.length() + 1)), sel, playable));
                        break;
                }
            }
        }
        boolean anyText = false;
        for (int i = 0; i < text.length(); i++) anyText |= text.optJSONObject(i).optBoolean("selected");
        JSONArray textWithOff = new JSONArray();
        put(textWithOff, item("off", "Off", !anyText, true));
        for (int i = 0; i < text.length(); i++) put(textWithOff, text.opt(i));
        // one stream carrying several languages: list those instead of ExoPlayer's single track
        List<TsAudioSwapDataSource.State.Stream> ts = tsAudio.audio;
        if (ts.size() >= 2) {
            audio = new JSONArray();
            int playing = tsAudio.playingPid();
            for (int i = 0; i < ts.size(); i++) {
                TsAudioSwapDataSource.State.Stream s = ts.get(i);
                put(audio, item("ts:" + s.pid, TsAudioSwapDataSource.displayName(s.lang, i), s.pid == playing, true));
            }
        }
        try {
            out.put("quality", quality);
            out.put("audio", audio);
            out.put("text", textWithOff);
            out.put("maxHeight", maxHeight);
        } catch (Exception ignored) {}
        return out;
    }

    void selectTrack(String kind, String id) {
        if (released) return;
        if ("audio".equals(kind) && id.startsWith("ts:")) {
            switchTsAudio(Integer.parseInt(id.substring(3)));
            return;
        }
        androidx.media3.common.TrackSelectionParameters.Builder p = player.getTrackSelectionParameters().buildUpon();
        int type = "quality".equals(kind) ? C.TRACK_TYPE_VIDEO
                : "audio".equals(kind) ? C.TRACK_TYPE_AUDIO : C.TRACK_TYPE_TEXT;
        if ("auto".equals(id)) {
            p.clearOverridesOfType(type);
        } else if ("off".equals(id)) {
            p.clearOverridesOfType(type).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
        } else {
            String[] gt = id.split(":");
            List<Tracks.Group> groups = player.getCurrentTracks().getGroups();
            int g = Integer.parseInt(gt[0]), t = Integer.parseInt(gt[1]);
            if (g < groups.size()) {
                TrackGroup tg = groups.get(g).getMediaTrackGroup();
                p.clearOverridesOfType(type)
                        .setOverrideForType(new TrackSelectionOverride(tg, t));
                if (type == C.TRACK_TYPE_TEXT) p.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false);
            }
        }
        player.setTrackSelectionParameters(p.build());
    }

    /**
     * Another language of a multi-audio TS stream: change the swapped PID and
     * reload at the same position, so buffered audio in the old language is
     * dropped; the chosen subtitle is picked again once tracks reappear.
     */
    private void switchTsAudio(int pid) {
        if (pid == tsAudio.playingPid()) return;
        tsAudio.userChose = true;
        tsAudio.target = pid == tsAudio.slotPid ? -1 : pid;
        pendingTextLabel = selectedTextLabel();
        long pos = player.getCurrentPosition();
        player.setMediaSource(withSubs(lastSubs), pos);
        player.prepare();
        listener.onTracks(trackInfo());
    }

    /** Fill the screen (crop the edges, like Netflix's zoom) or fit the whole picture. */
    void setFill(boolean fill) {
        view.setResizeMode(fill ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM : AspectRatioFrameLayout.RESIZE_MODE_FIT);
    }

    private String selectedTextLabel() {
        for (Tracks.Group grp : player.getCurrentTracks().getGroups()) {
            if (grp.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int t = 0; t < grp.length; t++) {
                if (grp.isTrackSelected(t)) return grp.getTrackFormat(t).label;
            }
        }
        return null;
    }

    // ── progress ─────────────────────────────────────────────────────────────

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (released) return;
            report();
            ui.postDelayed(this, 500);
        }
    };

    private void report() {
        if (released) return;
        long dur = player.getDuration();
        if (dur == C.TIME_UNSET || dur <= 0) return;
        VideoSize vs = player.getVideoSize();
        listener.onProgress(player.getCurrentPosition() / 1000.0, dur / 1000.0,
                !player.getPlayWhenReady() || player.getPlaybackState() == Player.STATE_ENDED,
                player.getBufferedPosition() / 1000.0, vs.width, vs.height);
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    private static final java.util.regex.Pattern LANG = java.util.regex.Pattern.compile(
            "(?:^|[/_.\\-=])(en|eng|english|es|spa|spanish|fr|fre|fra|french|de|ger|deu|german|it|ita|italian|"
                    + "pt|por|portuguese|hi|hin|hindi|ar|ara|arabic|ja|jpn|japanese|ko|kor|korean|zh|chi|zho|chinese|"
                    + "ru|rus|russian|tr|tur|turkish|nl|dut|nld|dutch|pl|pol|polish|ta|tam|tamil|te|tel|telugu|id|ind|indonesian)"
                    + "(?:[/_.\\-&]|$)");

    /** Language of a subtitle file from its URL (…/en.vtt, …_english.vtt, lang=fr …). */
    static String guessLang(String url) {
        java.util.regex.Matcher m = LANG.matcher(url.toLowerCase(Locale.ROOT));
        if (!m.find()) return null;
        String w = m.group(1);
        switch (w) {
            case "eng": case "english": return "en";
            case "spa": case "spanish": return "es";
            case "fre": case "fra": case "french": return "fr";
            case "ger": case "deu": case "german": return "de";
            case "ita": case "italian": return "it";
            case "por": case "portuguese": return "pt";
            case "hin": case "hindi": return "hi";
            case "ara": case "arabic": return "ar";
            case "jpn": case "japanese": return "ja";
            case "kor": case "korean": return "ko";
            case "chi": case "zho": case "chinese": return "zh";
            case "rus": case "russian": return "ru";
            case "tur": case "turkish": return "tr";
            case "dut": case "nld": case "dutch": return "nl";
            case "pol": case "polish": return "pl";
            case "tam": case "tamil": return "ta";
            case "tel": case "telugu": return "te";
            case "ind": case "indonesian": return "id";
            default: return w;
        }
    }

    /**
     * The usual resolution class of a picture, Netflix-style: widescreen crops
     * count by their width too (1920x800 is 1080p, 1680x700 is 720p).
     */
    static int classHeight(int w, int h) {
        int eff = Math.max(h, Math.round(w * 9f / 16f));
        if (eff >= 1800) return 2160;
        if (eff >= 1300) return 1440;
        if (eff >= 950) return 1080;
        if (eff >= 650) return 720;
        if (eff >= 420) return 480;
        if (eff >= 300) return 360;
        return h;
    }

    static String heightLabel(int h) {
        if (h >= 2160) return "4K (2160p)";
        if (h >= 1440) return "2K (1440p)";
        if (h >= 1080) return "Full HD (1080p)";
        if (h >= 720) return "HD (720p)";
        return h + "p";
    }

    private static String label(Format f, String fallback) {
        if (f.label != null && !f.label.isEmpty()) return f.label;
        if (f.language != null && !f.language.isEmpty() && !"und".equals(f.language)) {
            Locale l = Locale.forLanguageTag(f.language);
            String name = l.getDisplayLanguage(Locale.ENGLISH);
            return name.isEmpty() ? f.language : name;
        }
        return fallback;
    }

    private static JSONObject item(String id, String label, boolean selected, boolean playable) {
        JSONObject o = new JSONObject();
        try {
            o.put("id", id);
            o.put("label", label);
            o.put("selected", selected);
            o.put("playable", playable);
        } catch (Exception ignored) {}
        return o;
    }

    private static void put(JSONArray a, Object o) {
        a.put(o);
    }
}
