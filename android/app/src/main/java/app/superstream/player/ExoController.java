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
import androidx.media3.exoplayer.hls.HlsMediaSource;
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
    private String autoSubLang;   // e.g. "en"; null = don't auto-enable

    ExoController(Context ctx, String url, Map<String, String> headers, double startAt, Listener l) {
        this.listener = l;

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
        HlsMediaSource src = new HlsMediaSource.Factory(http)
                .setAllowChunklessPreparation(true)
                .createMediaSource(new MediaItem.Builder()
                        .setUri(Uri.parse(url))
                        .setMimeType(MimeTypes.APPLICATION_M3U8)
                        .build());
        player.setMediaSource(src, (long) (Math.max(0, startAt) * 1000));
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
                        if (f.height <= 0 || seenHeights.contains(f.height)) continue;
                        seenHeights.add(f.height);
                        if (playable) maxHeight = Math.max(maxHeight, f.height);
                        put(quality, item(id, heightLabel(f.height) + (playable ? "" : " (not supported on this device)"),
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

    static String heightLabel(int h) {
        if (h >= 2000) return "4K (" + h + "p)";
        if (h >= 1400) return "2K (" + h + "p)";
        if (h >= 1000) return "Full HD (" + h + "p)";
        if (h >= 700) return "HD (" + h + "p)";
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
