package app.superstream.player;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.app.UiModeManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.Log;
import android.util.Rational;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import app.superstream.R;
import app.superstream.net.NetBypass;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Native full-screen player for third-party embed pages.
 *
 * Android counterpart of the Electron &lt;webview&gt; + main-process session setup
 * (index.js setupSession / installPopupHandler, src/ipc/siteTweaks.js,
 * src/ipc/player.js queryVideoProgress):
 *  - blocks ad/tracker requests from the shared block list
 *  - reports .m3u8 / .vtt requests to JS
 *  - denies popups (stub windows for hosts whose players test for them) and
 *    tap-triggered top-level redirects to other sites
 *  - injects a script into every frame for progress, commands, remote keys
 *    and site CSS
 *  - draws Netflix-style controls on phones ({@link PlayerOverlay})
 *  - reports a dead source ("sourceFailed") so JS can switch servers
 *  - handles Back, HTML5 fullscreen and picture-in-picture
 */
@CapacitorPlugin(name = "StreamPlayer")
public class StreamPlayerPlugin extends Plugin {

    private static final String TAG = "StreamPlayer";
    private static final String PIP_ACTION = "app.superstream.PIP_TOGGLE";
    private static final long WATCHDOG_MS = 15000;

    private PlayerConfig config;
    private String injectScript = "";
    private String takeoverScript = "";
    private boolean sitePlayer;          // user chose the site's own player (takeover off)
    private double embedDuration;        // duration the embed reported, to check the captured stream
    private String streamKind = "hls";   // hls | dash | file
    private String backdropUrl;          // loaded into the cover
    private volatile JSONObject embedTracks; // audio/subtitle tracks of the embed's own player
    private volatile boolean altAutoDone;    // preferred dub already applied (or the user picked one)
    private volatile String pendingAlt;      // dub asked for via the site's own menu, waiting for its file
    private volatile String currentAltLabel; // dub playing after a switch (menu-only sites)
    private boolean captionReady;
    private boolean fillSent;                // fill/fit sent to the site's video frame
    // subtitle files the embed loaded: handed to ExoPlayer as extra tracks
    private final List<String> subUrls = Collections.synchronizedList(new ArrayList<>());

    private FrameLayout container;
    private WebView webView;
    private PlayerOverlay overlay;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private OnBackPressedCallback backCallback;
    private ProgressBar spinner;
    private TextView errorView;
    private ScriptHandler startScript;
    private int savedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    private int savedCutoutMode = -1;

    private final Set<String> reportedMedia = Collections.synchronizedSet(new HashSet<>());
    private volatile JSObject lastProgress = null;
    private volatile long lastProgressAt = 0;
    private volatile JavaScriptReplyProxy videoFrame;   // frame that owns the <video>
    private JSONObject meta = new JSONObject();
    private String siteHost;                            // host of the opened embed
    private boolean failReported;
    private float wantedRate = 1f;
    private int videoW, videoH;
    private boolean inPip;
    private BroadcastReceiver pipReceiver;
    private final Handler main = new Handler(Looper.getMainLooper());

    // Native (ExoPlayer) playback of the stream the embed loads
    private ExoController exo;
    private volatile String streamUrl;
    private volatile Map<String, String> streamHeaders;
    private volatile boolean exoTried;
    private boolean streamInfoSent;
    private double openStartAt;
    private String openUserAgent;
    private final Runnable switchFallback = this::maybeStartNative;
    private volatile long lastTouchAt = 0;
    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            if (webView == null || lastProgress != null) return;
            // Still picking a server/episode inside the embed: give it more time.
            if (System.currentTimeMillis() - lastTouchAt < WATCHDOG_MS) {
                main.postDelayed(this, WATCHDOG_MS);
                return;
            }
            reportFailure("timeout");
        }
    };

    private static volatile StreamPlayerPlugin instance;

    @Override
    public void load() {
        instance = this;
        config = PlayerConfig.load(getContext());
        injectScript = readAsset("stream-player-inject.js");
        takeoverScript = readAsset("embed-takeover.js");
    }

    /** Used by MainActivity to decide on phone picture-in-picture. */
    public static boolean isPlaying() {
        StreamPlayerPlugin p = instance;
        return p != null && p.webView != null && p.lastProgress != null;
    }

    /** PiP params for MainActivity (pre-Android 12 manual entry). */
    public static PictureInPictureParams pipParams() {
        StreamPlayerPlugin p = instance;
        return p == null ? null : p.buildPipParams();
    }

    /**
     * Remote / keyboard keys while the player is open (called from
     * MainActivity.dispatchKeyEvent, so keys reach the controls no matter
     * which view holds focus). Returns true when consumed.
     */
    public static boolean onKey(android.view.KeyEvent e) {
        StreamPlayerPlugin p = instance;
        return p != null && p.webView != null && p.overlay != null && p.overlay.onKey(e);
    }

    public static void onPipModeChanged(boolean pip) {
        StreamPlayerPlugin p = instance;
        if (p == null) return;
        p.inPip = pip;
        if (p.overlay != null) p.overlay.setPip(pip);
        if (pip) p.registerPipReceiver(); else p.unregisterPipReceiver();
    }

    /**
     * Activity stopped (screen off, PiP window dismissed, app switched with no
     * PiP): pause so audio doesn't keep playing invisibly.
     */
    public static void onHostStop(boolean stillInPip) {
        StreamPlayerPlugin p = instance;
        if (p == null || p.webView == null || stillInPip) return;
        p.sendCommand(cmd("pause"));
    }

    // ── Plugin methods ─────────────────────────────────────────────────────────

    @PluginMethod
    public void getDeviceInfo(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("tv", isTv(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url required");
            return;
        }
        String ua = call.getString("userAgent");
        double startAt = call.getDouble("startAt", 0.0);
        getActivity().runOnUiThread(() -> {
            try {
                ensurePlayer();
                installFrameScripts(startAt);
                showError(null);
                showSpinner(overlay == null || sitePlayer);
                if (overlay != null && !sitePlayer) overlay.showCover(null);
                applyUserAgent(ua);
                reportedMedia.clear();
                lastProgress = null;
                videoFrame = null;
                failReported = false;
                wantedRate = 1f;
                siteHost = Uri.parse(url).getHost();
                stopNative(false);
                streamUrl = null;
                streamHeaders = null;
                streamKind = "hls";
                embedDuration = 0;
                embedTracks = null;
                altAutoDone = false;
                captionReady = false;
                fillSent = false;
                pendingAlt = null;
                currentAltLabel = null;
                subUrls.clear();
                exoTried = false;
                streamInfoSent = false;
                openStartAt = startAt;
                openUserAgent = webView.getSettings().getUserAgentString();
                if (overlay != null) overlay.reset();
                main.removeCallbacks(watchdog);
                main.postDelayed(watchdog, WATCHDOG_MS);
                webView.loadUrl(url);
                if (!isTv(getContext()) || sitePlayer) webView.requestFocus();
                call.resolve();
            } catch (Exception e) {
                Log.e(TAG, "open failed", e);
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            teardown();
            call.resolve();
        });
    }

    @PluginMethod
    public void evaluate(PluginCall call) {
        String js = call.getString("js", "");
        getActivity().runOnUiThread(() -> {
            if (webView == null) {
                call.reject("player not open");
                return;
            }
            webView.evaluateJavascript(js, (result) -> {
                JSObject ret = new JSObject();
                ret.put("result", result);
                call.resolve(ret);
            });
        });
    }

    /** {cmd: seek|seekBy|play|pause|toggle|rate, t?, d?, r?} → video frame. */
    @PluginMethod
    public void command(PluginCall call) {
        JSObject c = call.getData();
        getActivity().runOnUiThread(() -> {
            sendCommand(c);
            call.resolve();
        });
    }

    /** Title, episodes, servers, next episode, skip timings for the controls. */
    @PluginMethod
    public void setMeta(PluginCall call) {
        JSObject m = call.getData();
        getActivity().runOnUiThread(() -> {
            boolean fillChanged = m.optBoolean("videoFill", false) != meta.optBoolean("videoFill", false);
            meta = m;
            if (overlay != null) overlay.setMeta(m);
            if (exo != null) exo.applyPrefs(m);
            if (fillChanged) applyFill();
            loadBackdrop(m.optString("backdrop", ""));
            call.resolve();
        });
    }

    @PluginMethod
    public void toast(PluginCall call) {
        String text = call.getString("text", "");
        getActivity().runOnUiThread(() -> {
            if (overlay != null) overlay.toast(text);
            call.resolve();
        });
    }

    @PluginMethod
    public void showMessage(PluginCall call) {
        String text = call.getString("text");
        getActivity().runOnUiThread(() -> {
            showError(text);
            call.resolve();
        });
    }

    @PluginMethod
    public void getProgress(PluginCall call) {
        JSObject p = lastProgress;
        // Stale data (no frame reported for 15 s) is treated as "no video".
        if (p == null || System.currentTimeMillis() - lastProgressAt > 15000) {
            call.resolve(new JSObject());
            return;
        }
        call.resolve(p);
    }

    @PluginMethod
    public void clearData(PluginCall call) {
        boolean cookies = Boolean.TRUE.equals(call.getBoolean("cookies", false));
        getActivity().runOnUiThread(() -> {
            try {
                WebView tmp = webView != null ? webView : new WebView(getContext());
                tmp.clearCache(true);
                if (tmp != webView) tmp.destroy();
                if (cookies) {
                    WebStorage.getInstance().deleteAllData();
                    CookieManager.getInstance().removeAllCookies(null);
                    CookieManager.getInstance().flush();
                }
            } catch (Exception e) {
                Log.w(TAG, "clearData", e);
            }
            call.resolve();
        });
    }

    // ── Player view ────────────────────────────────────────────────────────────

    @SuppressLint("SetJavaScriptEnabled")
    private void ensurePlayer() {
        if (webView != null) return;
        Activity activity = getActivity();

        // Remote keys reach the controls first (TV / keyboard).
        container = new FrameLayout(activity) {
            @Override
            public boolean dispatchKeyEvent(android.view.KeyEvent e) {
                if (overlay != null && overlay.onKey(e)) return true;
                return super.dispatchKeyEvent(e);
            }
        };
        container.setBackgroundColor(Color.BLACK);
        container.setKeepScreenOn(true);

        webView = new WebView(activity);
        webView.setBackgroundColor(Color.BLACK);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(true); // popups go through onCreateWindow (denied)
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setOnTouchListener((v, e) -> {
            lastTouchAt = System.currentTimeMillis();
            return false;
        });
        webView.setWebViewClient(new PlayerClient());
        webView.setWebChromeClient(new PlayerChromeClient());
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "sbBridge", Collections.singleton("*"),
                    (view, message, sourceOrigin, isMainFrame, replyProxy) ->
                            onFrameMessage(message.getData(), replyProxy));
        }

        container.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Netflix-style controls: touch on phones, remote on TV.
        {
            overlay = new PlayerOverlay(activity, new PlayerOverlay.Host() {
                @Override public void command(JSONObject c) { sendCommand(c); }
                @Override public void back() { closeFromUser(); }
                @Override public void event(String name, JSONObject data) {
                    notifyListeners(name, toJS(data));
                }
                @Override public JSONObject tracks() { return withAltStreams(exo != null ? nativeTracks() : embedTracks); }
                @Override public void selectTrack(String kind, String id) {
                    if ("audio".equals(kind) && id.startsWith("alt:")) {
                        altAutoDone = true; // a manual pick wins over the preferred language
                        switchToAlt(id);
                        return;
                    }
                    if (exo != null && id.startsWith("embed:")) {
                        // the site's subtitle: ask it to load the lines, then add them natively
                        JSONObject c = cmd("fetchSub");
                        put(c, "id", id.substring(6));
                        sendToFrame(c);
                        if (overlay != null) overlay.toast("Loading subtitles…");
                        return;
                    }
                    if (exo != null) {
                        exo.selectTrack(kind, id);
                        return;
                    }
                    JSONObject c = cmd("track");
                    put(c, "kind", kind);
                    put(c, "id", id);
                    sendToFrame(c);
                }
                @Override public void sitePlayer(boolean on) { setSitePlayer(on); }
                @Override public void setFill(boolean fill) {
                    put(meta, "videoFill", fill);
                    applyFill();
                    JSObject ev = new JSObject();
                    ev.put("fill", fill);
                    notifyListeners("videoFill", ev); // the app remembers it
                }
            }, isTv(activity));
            overlay.setMeta(meta);
            backdropUrl = null;
            loadBackdrop(meta.optString("backdrop", ""));
            container.addView(overlay, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }

        spinner = new ProgressBar(activity);
        spinner.setIndeterminate(true);
        FrameLayout.LayoutParams sp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sp.gravity = Gravity.CENTER;
        container.addView(spinner, sp);
        errorView = new TextView(activity);
        errorView.setTextColor(Color.WHITE);
        errorView.setTextSize(18);
        errorView.setGravity(Gravity.CENTER);
        errorView.setPadding(48, 48, 48, 48);
        errorView.setBackgroundColor(Color.BLACK);
        errorView.setVisibility(View.GONE);
        container.addView(errorView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        ViewGroup root = activity.findViewById(android.R.id.content);
        root.addView(container, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        enterImmersive(activity);

        backCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (customView != null) {
                    hideCustomView();
                    return;
                }
                if (overlay != null && overlay.handleBack()) return;
                closeFromUser();
            }
        };
        ((AppCompatActivity) activity).getOnBackPressedDispatcher().addCallback(backCallback);
    }

    /** User left the player (Back / ← button): report where they stopped. */
    private void closeFromUser() {
        JSObject last = lastProgress;
        teardown();
        notifyListeners("closed", last != null ? last : new JSObject());
    }

    private void teardown() {
        if (webView == null) return;
        Activity activity = getActivity();
        main.removeCallbacks(watchdog);
        hideCustomView();
        if (backCallback != null) {
            backCallback.remove();
            backCallback = null;
        }
        if (overlay != null) overlay.restoreBrightness();
        stopNative(false);
        main.removeCallbacks(switchFallback);
        ViewGroup root = activity.findViewById(android.R.id.content);
        root.removeView(container);
        try {
            webView.stopLoading();
            webView.loadUrl("about:blank");
            webView.destroy();
        } catch (Exception ignored) {}
        webView = null;
        overlay = null;
        container = null;
        spinner = null;
        errorView = null;
        startScript = null;
        lastProgress = null;
        videoFrame = null;
        videoW = videoH = 0;
        sitePlayer = false;
        unregisterPipReceiver();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                activity.setPictureInPictureParams(new PictureInPictureParams.Builder()
                        .setAutoEnterEnabled(false).build());
            } catch (Exception ignored) {}
        }
        exitImmersive(activity);
        // Give focus back to the app UI (TV remote navigation)
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().requestFocus();
        }
    }

    private void applyUserAgent(String ua) {
        WebSettings s = webView.getSettings();
        if (ua != null && !ua.isEmpty()) {
            s.setUserAgentString(ua);
        } else {
            // Default WebView UA minus the WebView markers some hosts reject.
            String def = WebSettings.getDefaultUserAgent(getContext());
            s.setUserAgentString(def.replace("; wv)", ")").replaceAll("\\s*Version/[\\d.]+", ""));
        }
    }

    private void installFrameScripts(double startAt) {
        String bootstrap = "window.__SB_SITE_CSS=" + config.siteCssJson() + ";\n"
                + "window.__SB_START_AT=" + (startAt > 0 ? startAt : 0) + ";\n"
                + "window.__sbTakeoverOff=" + sitePlayer + ";\n"
                + takeoverScript + "\n" + injectScript;
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            if (startScript != null) startScript.remove();
            startScript = WebViewCompat.addDocumentStartJavaScript(webView, bootstrap, Collections.singleton("*"));
        } else {
            // Old WebView: top frame only, injected after load (see PlayerClient).
            webView.setTag(bootstrap);
        }
    }

    /** Full-screen message instead of a black page when a source can't load. */
    private void showError(String msg) {
        if (msg != null && overlay != null && !sitePlayer) {
            overlay.coverError(msg);
            showSpinner(false);
            return;
        }
        if (errorView == null) return;
        errorView.setText(msg == null ? "" : msg);
        errorView.setVisibility(msg == null ? View.GONE : View.VISIBLE);
        if (msg != null) showSpinner(false);
    }

    /**
     * "Use the site's player": takeover off in every frame, cover gone, the
     * embed page takes touches. Off again when the user goes back to
     * Superstream controls.
     */
    private void setSitePlayer(boolean on) {
        sitePlayer = on;
        if (webView == null) return;
        webView.evaluateJavascript("window.__sbSetTakeover&&window.__sbSetTakeover(" + !on + ")", null);
        if (on) {
            showSpinner(false);
            if (errorView != null) errorView.setVisibility(View.GONE);
            main.removeCallbacks(watchdog);
            webView.requestFocus();
        }
    }

    private final Runnable hideCover = () -> { if (overlay != null) overlay.hideCover(); };

    private final Runnable lateSubs = () -> {
        if (exo == null) return;
        List<String> s;
        synchronized (subUrls) { s = new ArrayList<>(subUrls); }
        exo.setSubtitles(s);
    };

    private void showSpinner(boolean show) {
        if (spinner != null) spinner.setVisibility(show ? View.VISIBLE : View.GONE);
    }

    /** One failure report per opened URL; JS decides whether to try another server. */
    private void reportFailure(String reason) {
        if (failReported || webView == null) return;
        failReported = true;
        JSObject ev = new JSObject();
        ev.put("reason", reason);
        notifyListeners("sourceFailed", ev);
    }

    // ── Frame ⇄ native ─────────────────────────────────────────────────────────

    @PluginMethod public void chooseCaption(PluginCall call) {
        JSONArray rows=call.getArray("rows");
        String[] labels=new String[rows.length()];
        for (int i=0;i<labels.length;i++) labels[i]=rows.optString(i);
        getActivity().runOnUiThread(() -> new android.app.AlertDialog.Builder(getActivity())
                .setTitle("Apply subtitles")
                .setItems(labels,(d,index)->call.resolve(new JSObject().put("index",index)))
                .setOnCancelListener(d->call.resolve()).show());
    }

    @PluginMethod public void openCaption(PluginCall call) {
        Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
        if (i.resolveActivity(getContext().getPackageManager())==null) { call.reject("No file picker installed"); return; }
        startActivityForResult(call,i,"captionFile");
    }

    @com.getcapacitor.annotation.ActivityCallback private void captionFile(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call==null) return;
        if (result.getData()==null || result.getData().getData()==null) { call.resolve(); return; }
        Uri uri=result.getData().getData();
        new Thread(()->{
            try (InputStream in=getContext().getContentResolver().openInputStream(uri)) {
                ByteArrayOutputStream out=new ByteArrayOutputStream();
                byte[] buf=new byte[8192];
                int n;
                while ((n=in.read(buf))!=-1) {
                    if (out.size()+n>4000000) throw new java.io.IOException();
                    out.write(buf,0,n);
                }
                call.resolve(new JSObject().put("data",android.util.Base64.encodeToString(out.toByteArray(),2)));
            } catch(Exception e) { call.reject("Choose a subtitle file smaller than 4 MB"); }
        }).start();
    }

    private void sendCommand(JSONObject c) {
        if (webView == null || c == null) return;
        if ("rate".equals(c.optString("cmd"))) wantedRate = (float) c.optDouble("r", 1);
        if (exo != null) {
            if ("captions".equals(c.optString("cmd"))) onEmbedSubs(c);
            else exo.command(c);
            return;
        }
        sendToFrame(c);
    }

    /** Command for the embed's own &lt;video&gt;, even while ExoPlayer plays. */
    private void sendToFrame(JSONObject c) {
        if (webView == null) return;
        JavaScriptReplyProxy frame = videoFrame;
        if (frame != null) {
            try {
                frame.postMessage(c.toString());
                return;
            } catch (Exception e) {
                videoFrame = null;
            }
        }
        // Fallback: top frame relays the command down to child frames.
        webView.evaluateJavascript("window.__sbCommand&&window.__sbCommand(" + JSONObject.quote(c.toString()) + ")", null);
    }

    private void onFrameMessage(String data, JavaScriptReplyProxy frame) {
        if (data == null) return;
        try {
            JSONObject o = new JSONObject(data);
            String type = o.optString("type");
            if ("ended".equals(type)) {
                main.post(() -> { if (overlay != null) overlay.onEnded(); });
                return;
            }
            if ("subs".equals(type)) {
                onEmbedSubs(o);
                return;
            }
            if (!"progress".equals(type)) return;
            JSONObject tr0 = o.optJSONObject("tracks");
            if (tr0 != null) {
                embedTracks = tr0; // keep the site's list while ExoPlayer plays too
                if (!altAutoDone && tr0.optJSONArray("alt") != null) main.post(this::maybePreferredAlt);
            }
            // the site loaded another dub's file after we pressed its menu button
            String pendingLabel = pendingAlt;
            String newSrc = o.optString("src", "");
            if (pendingLabel != null && newSrc.startsWith("http")
                    && !stripQuery(newSrc).equals(stripQuery(streamUrl))) {
                pendingAlt = null;
                main.post(() -> playAltUrl(newSrc, "", pendingLabel));
            }
            double duration = o.optDouble("duration", 0);
            if (!(duration > 0) || Double.isInfinite(duration)) return;
            boolean paused = o.optBoolean("paused", false);
            if (exo != null) {
                // Native player owns playback: keep the embed's copy silent.
                if (!paused) main.post(() -> {
                    sendToFrameVia(frame, cmd("mute"));
                    sendToFrameVia(frame, cmd("pause"));
                });
                return;
            }
            // Prefer a playing video over a paused one (ads / previews).
            JSObject prev = lastProgress;
            boolean prevFresh = prev != null && System.currentTimeMillis() - lastProgressAt < 3000;
            if (paused && prevFresh && !prev.optBoolean("paused", true) && frame != videoFrame) return;

            JSObject p = new JSObject();
            double ct = o.optDouble("currentTime", 0);
            p.put("currentTime", ct);
            p.put("duration", duration);
            p.put("paused", paused);
            p.put("recentUserSeek", o.optBoolean("recentUserSeek", false));
            if (o.has("lastUserSeekTo") && !o.isNull("lastUserSeekTo")) {
                p.put("lastUserSeekTo", o.optDouble("lastUserSeekTo"));
            } else {
                p.put("lastUserSeekTo", JSONObject.NULL);
            }
            lastProgress = p;
            lastProgressAt = System.currentTimeMillis();
            videoFrame = frame;
            double buffered = o.optDouble("buffered", ct);
            if (duration >= 90) embedDuration = duration;
            JSONObject tr = o.optJSONObject("tracks");
            if (tr != null) {
                embedTracks = tr;
                // the site's player is playing: its qualities drive the Quality button
                if (exo == null && tr.optJSONArray("quality") != null) {
                    final JSONObject info = tr;
                    getActivity().runOnUiThread(() -> { if (overlay != null && exo == null) overlay.onTracks(info); });
                }
            }
            String src = o.optString("src", "");
            if (streamUrl == null && !exoTried && duration >= 90 && src.startsWith("http")) {
                Map<String, String> h = new HashMap<>();
                String cookie = CookieManager.getInstance().getCookie(src);
                if (cookie != null) h.put("Cookie", cookie);
                if (openUserAgent != null) h.put("User-Agent", openUserAgent);
                String page = o.optString("page", "");
                if (page.startsWith("http")) h.put("Referer", page);
                streamHeaders = h;
                streamKind = "file";
                streamUrl = src;
            }
            int vw = o.optInt("vw", 0), vh = o.optInt("vh", 0);
            double rate = o.optDouble("rate", 1);
            main.post(() -> {
                onProgressUi(ct, duration, paused, buffered, vw, vh, rate);
                if (duration >= 90) maybeStartNative();
                // The main video plays in the embed (no native stream): lift the
                // cover once the takeover has stripped the page (it checks every 400 ms).
                if (exo == null && duration >= 90 && !paused && ct > 0.3) {
                    main.removeCallbacks(hideCover);
                    main.postDelayed(hideCover, 600);
                }
            });
        } catch (Exception ignored) {}
    }

    private void onProgressUi(double ct, double dur, boolean paused, double buffered, int vw, int vh, double rate) {
        if (webView == null) return;
        main.removeCallbacks(watchdog);
        showSpinner(false);
        showError(null);
        // Screen may sleep while paused, like any video app.
        if (container != null) container.setKeepScreenOn(!paused);
        if (overlay != null) overlay.onProgress(ct, dur, paused, buffered);
        // the site's video frame is known once it reports: tell it fill / fit once
        if (!captionReady && !paused && ct > 0 && dur >= 90) {
            captionReady = true;
            notifyListeners("captionReady",new JSObject());
        }
        if (!fillSent && exo == null && dur >= 90) {
            fillSent = true;
            applyFill();
        }
        // Players reset playbackRate on quality/source switches: re-apply.
        if (Math.abs(rate - wantedRate) > 0.01 && !paused) {
            JSONObject c = cmd("rate");
            put(c, "r", wantedRate);
            sendCommand(c);
        }
        if (vw > 0 && vh > 0 && (vw != videoW || vh != videoH)) {
            videoW = vw;
            videoH = vh;
            updatePipParams();
        }
    }

    // ── Native player (ExoPlayer) ──────────────────────────────────────────────

    /** Title backdrop for the loading cover (small, fetched once per URL). */
    private void loadBackdrop(String url) {
        if (url.isEmpty() || url.equals(backdropUrl)) return;
        backdropUrl = url;
        new Thread(() -> {
            try (okhttp3.Response r = NetBypass.httpClient().newCall(
                    new okhttp3.Request.Builder().url(url).build()).execute()) {
                if (!r.isSuccessful() || r.body() == null) return;
                android.graphics.Bitmap b = android.graphics.BitmapFactory.decodeStream(r.body().byteStream());
                if (b == null) return;
                main.post(() -> {
                    if (overlay != null && url.equals(backdropUrl)) overlay.setCoverBackdrop(b);
                });
            } catch (Exception e) {
                Log.w(TAG, "backdrop", e);
            }
        }, "cover-backdrop").start();
    }

    /**
     * ExoPlayer's tracks plus the site player's subtitle tracks it doesn't
     * have (picked ones are copied over on demand: "embed:<id>").
     */
    private JSONObject nativeTracks() {
        JSONObject t = exo.trackInfo();
        JSONObject et = embedTracks;
        JSONArray site = et == null ? null : et.optJSONArray("text");
        if (site == null || site.length() == 0) return t;
        try {
            java.util.Set<String> have = exo.textLabels();
            JSONArray text = t.optJSONArray("text");
            if (text == null) { text = new JSONArray(); t.put("text", text); }
            if (text.length() == 0) {
                JSONObject off = new JSONObject();
                off.put("id", "off"); off.put("label", "Off"); off.put("selected", true); off.put("playable", true);
                text.put(off);
            }
            for (int i = 0; i < site.length(); i++) {
                JSONObject s = site.optJSONObject(i);
                // the site's own "Off" entry (e.g. JW Player's first caption item) is ours already
                if (s == null || "off".equals(s.optString("id")) || "off".equalsIgnoreCase(s.optString("label").trim())
                        || have.contains(s.optString("label"))) continue;
                JSONObject x = new JSONObject();
                x.put("id", "embed:" + s.optString("id"));
                x.put("label", s.optString("label"));
                x.put("selected", false);
                x.put("playable", true);
                text.put(x);
            }
        } catch (Exception ignored) {}
        return t;
    }

    /**
     * One file per dub, listed by the site's own API (see siteStreams in
     * embed-takeover.js): offer them as the audio choices.
     */
    private JSONObject withAltStreams(JSONObject t) {
        JSONObject et = embedTracks;
        JSONArray alt = et == null ? null : et.optJSONArray("alt");
        if (alt == null || alt.length() < 2) return t;
        // languages already inside the playing stream (TsAudioSwapDataSource): switch without reloading
        JSONArray cur0 = t == null ? null : t.optJSONArray("audio");
        if (cur0 != null && cur0.length() > 1 && cur0.optJSONObject(0) != null
                && cur0.optJSONObject(0).optString("id").startsWith("ts:")) return t;
        try {
            JSONObject out = t == null ? new JSONObject() : new JSONObject(t.toString());
            JSONArray audio = new JSONArray();
            String cur = stripQuery(streamUrl);
            for (int i = 0; i < alt.length(); i++) {
                JSONObject a = alt.optJSONObject(i);
                if (a == null) continue;
                JSONObject x = new JSONObject();
                x.put("id", a.optString("id"));
                x.put("label", a.optString("label"));
                String au = a.optString("url");
                x.put("selected", au.isEmpty()
                        ? (currentAltLabel != null ? currentAltLabel.equals(a.optString("label")) : a.optBoolean("selected"))
                        : cur != null && cur.equals(stripQuery(au)));
                x.put("playable", true);
                audio.put(x);
            }
            out.put("audio", audio);
            return out;
        } catch (Exception e) {
            return t;
        }
    }

    /** Site lists one file per dub: start in the preferred language (Settings) once. */
    private void maybePreferredAlt() {
        if (altAutoDone || exo == null) return;
        JSONObject et = embedTracks;
        JSONArray alt = et == null ? null : et.optJSONArray("alt");
        if (alt == null || alt.length() < 2) return;
        altAutoDone = true;
        String code = meta.optString("audioLang", "");
        if (code.isEmpty()) return;
        String name = new java.util.Locale(code).getDisplayLanguage(java.util.Locale.ENGLISH);
        for (int i = 0; i < alt.length(); i++) {
            JSONObject a = alt.optJSONObject(i);
            if (a != null && name.equalsIgnoreCase(a.optString("label"))) {
                switchToAlt(a.optString("id")); // no-op when it already plays
                return;
            }
        }
    }

    /** Fill (crop) or fit, for ExoPlayer and for the site's own video. */
    private void applyFill() {
        boolean fill = meta.optBoolean("videoFill", false);
        if (exo != null) exo.setFill(fill);
        JSONObject c = cmd("fill");
        put(c, "on", fill);
        sendToFrame(c);
    }

    private static String stripQuery(String u) {
        if (u == null) return null;
        int q = u.indexOf('?');
        return q < 0 ? u : u.substring(0, q);
    }

    /** Play another dub's file natively, from the same position. */
    private void switchToAlt(String id) {
        JSONObject et = embedTracks;
        JSONArray alt = et == null ? null : et.optJSONArray("alt");
        if (alt == null || webView == null) return;
        JSONObject a = null;
        for (int i = 0; i < alt.length(); i++) {
            JSONObject x = alt.optJSONObject(i);
            if (x != null && id.equals(x.optString("id"))) a = x;
        }
        if (a == null) return;
        String label = a.optString("label");
        String url = a.optString("url");
        if (url.isEmpty()) {
            // only the site's own menu knows this dub: press its button, then play
            // the file it loads (caught in onFrameMessage / shouldInterceptRequest)
            String dom = a.optString("dom", "");
            if (dom.isEmpty() || label.equals(currentAltLabel)) return;
            if (exo == null) {
                // the site's own player is playing: it switches the language itself
                currentAltLabel = label;
                JSONObject c = cmd("altClick");
                put(c, "dom", dom);
                sendToFrame(c);
                return;
            }
            pendingAlt = label;
            if (overlay != null) overlay.showCover("Switching to " + label + "…");
            JSONObject c = cmd("altClick");
            put(c, "dom", dom);
            sendToFrame(c);
            main.removeCallbacks(altTimeout);
            main.postDelayed(altTimeout, 15000);
            return;
        }
        if (stripQuery(url).equals(stripQuery(streamUrl))) return;
        playAltUrl(url, a.optString("type"), label);
    }

    /** The site's dub button didn't lead to a new file in time. */
    private final Runnable altTimeout = () -> {
        if (pendingAlt == null) return;
        pendingAlt = null;
        if (overlay != null) {
            overlay.hideCover();
            overlay.toast("Couldn't switch the audio language on this server");
        }
    };

    /** Play another dub's file natively, from the same position. */
    private void playAltUrl(String url, String type0, String label) {
        if (webView == null) return;
        main.removeCallbacks(altTimeout);
        pendingAlt = null;
        currentAltLabel = label;
        String type = type0 == null ? "" : type0.toLowerCase(java.util.Locale.ROOT);
        String lower = url.toLowerCase(java.util.Locale.ROOT);
        String kind = type.contains("hls") || lower.contains(".m3u8") ? "hls"
                : type.contains("dash") || lower.contains(".mpd") ? "dash" : "file";
        if (overlay != null) overlay.showCover("Switching to " + label + "…");
        // Fresh headers for this URL only: never reuse cookies captured for the
        // previous stream (the site's list may point at another host).
        Map<String, String> h = new HashMap<>();
        String cookie = CookieManager.getInstance().getCookie(url);
        if (cookie != null) h.put("Cookie", cookie);
        if (openUserAgent != null) h.put("User-Agent", openUserAgent);
        if (webView.getUrl() != null) h.put("Referer", webView.getUrl());
        streamHeaders = h;
        stopNative(false);
        streamUrl = url;
        streamKind = kind;
        embedDuration = 0; // another file: don't compare with the old duration
        exoTried = false;
        maybeStartNative(); // starts at lastProgress (the current position)
    }

    /** Lines of a subtitle track the site loaded for us: file → ExoPlayer. */
    private void onEmbedSubs(JSONObject o) {
        String vtt = o.optString("vtt", "");
        String label = o.optString("label", "Subtitles");
        String lang0 = o.optString("lang", "");
        String lang = lang0.isEmpty() ? null : lang0;
        if (vtt.length() < 10) {
            main.post(() -> { if (overlay != null) overlay.toast("Couldn't load those subtitles"); });
            return;
        }
        try {
            java.io.File dir = new java.io.File(getContext().getCacheDir(), "subs");
            dir.mkdirs();
            java.io.File f = new java.io.File(dir, Integer.toHexString((label + vtt.length()).hashCode()) + ".vtt");
            try (java.io.FileOutputStream out = new java.io.FileOutputStream(f)) {
                out.write(vtt.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            String uri = Uri.fromFile(f).toString();
            main.post(() -> { if (exo != null) exo.addSubtitleFile(uri, label, lang); });
        } catch (Exception e) {
            Log.w(TAG, "subs", e);
        }
    }

    /** Every frame: keep (or stop keeping) all of its videos paused + muted. */
    private void silenceEmbed(boolean on) {
        if (webView == null) return;
        webView.evaluateJavascript("window.__sbSilence&&window.__sbSilence(" + on + ")", null);
    }

    private void sendToFrameVia(JavaScriptReplyProxy frame, JSONObject c) {
        try {
            if (frame != null) frame.postMessage(c.toString());
        } catch (Exception ignored) {}
    }

    private boolean nativeAllowed() {
        return overlay != null && meta.optBoolean("nativePlayer", true);
    }

    @androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
    private void maybeStartNative() {
        if (exo != null || exoTried || streamUrl == null || webView == null || !nativeAllowed()) return;
        main.removeCallbacks(switchFallback);
        exoTried = true;
        JSObject lp = lastProgress;
        double start = lp != null ? lp.optDouble("currentTime", openStartAt) : openStartAt;
        // Quiet the embed's own player; it stays loaded as the fallback.
        JSONObject q = cmd("pause");
        sendToFrame(cmd("mute"));
        sendToFrame(q);
        silenceEmbed(true);
        try {
            List<String> subs;
            synchronized (subUrls) { subs = new ArrayList<>(subUrls); }
            captionReady = false;
            exo = new ExoController(getContext(), streamUrl, streamKind, new HashMap<>(streamHeaders), subs, start,
                    new ExoController.Listener() {
                        @Override public void onProgress(double ct, double dur, boolean paused, double buf, int vw, int vh) {
                            JSObject p = new JSObject();
                            p.put("currentTime", ct);
                            p.put("duration", dur);
                            p.put("paused", paused);
                            p.put("recentUserSeek", false);
                            p.put("lastUserSeekTo", JSONObject.NULL);
                            lastProgress = p;
                            lastProgressAt = System.currentTimeMillis();
                            onProgressUi(ct, dur, paused, buf, vw, vh, wantedRate);
                            // Captured the wrong stream (an ad / preview playlist)?
                            double ed = embedDuration;
                            if (ed > 0 && dur > 0 && Math.abs(dur - ed) > Math.max(60, ed * 0.1)) {
                                onFailed("duration mismatch " + Math.round(dur) + " vs " + Math.round(ed), ct);
                                return;
                            }
                            if (!paused && ct > 0) main.post(hideCover);
                        }
                        @Override public void onBuffering(boolean b) {
                            if (overlay != null) overlay.setBuffering(b);
                        }
                        @Override public void onEnded() {
                            if (overlay != null) overlay.onEnded();
                        }
                        @Override public void onFailed(String reason, double position) {
                            Log.w(TAG, "native playback failed (" + reason + "), back to embed");
                            if (exo == null) return;
                            stopNative(true);
                            silenceEmbed(false);
                            JSONObject seek = cmd("seek");
                            put(seek, "t", position);
                            sendToFrame(cmd("unmute"));
                            sendToFrame(seek);
                            sendToFrame(cmd("play"));
                            JSObject ev = new JSObject();
                            ev.put("reason", reason);
                            notifyListeners("nativeFailed", ev);
                        }
                        @Override public void onTracks(JSONObject info) {
                            if (overlay != null) overlay.onTracks(info);
                            int h = info.optInt("maxHeight");
                            if (!streamInfoSent && h > 0) {
                                streamInfoSent = true;
                                JSObject ev = new JSObject();
                                ev.put("maxHeight", h);
                                notifyListeners("streamInfo", ev);
                            }
                        }
                    });
            exo.applyPrefs(meta);
            int idx = container.indexOfChild(webView) + 1;
            container.addView(exo.view(), idx, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            webView.setVisibility(View.INVISIBLE);
            if (overlay != null) overlay.setNativeActive(true);
        } catch (Exception e) {
            Log.w(TAG, "native player start failed", e);
            stopNative(true);
            silenceEmbed(false);
            sendToFrame(cmd("unmute"));
            sendToFrame(cmd("play"));
        }
    }

    @androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
    private void stopNative(boolean showEmbed) {
        if (exo != null) {
            if (container != null) container.removeView(exo.view());
            exo.release();
            exo = null;
        }
        if (overlay != null) {
            overlay.onTracks(null);
            overlay.setNativeActive(false);
        }
        if (webView != null && (showEmbed || webView.getVisibility() != View.VISIBLE)) {
            webView.setVisibility(View.VISIBLE);
        }
    }

    // ── Request filtering ──────────────────────────────────────────────────────

    private final class PlayerClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            String url = req.getUrl().toString();
            String lower = url.toLowerCase();
            String host = req.getUrl().getHost();
            boolean isMpd = lower.contains(".mpd");
            boolean isM3u8 = lower.contains(".m3u8") || isMpd;
            boolean isVtt = lower.contains(".vtt");
            if (isM3u8 || isVtt) {
                if (config.isBlockedHost(host)) return block(host);
                if (isVtt && !lower.matches(".*(thumb|sprite|preview|storyboard).*")
                        && !subUrls.contains(url) && subUrls.size() < 16) {
                    subUrls.add(url);
                    // already playing natively: add them once the burst is over
                    main.removeCallbacks(lateSubs);
                    main.postDelayed(lateSubs, 2000);
                }
                if (reportedMedia.add(url)) {
                    JSObject ev = new JSObject();
                    ev.put("url", url);
                    notifyListeners(isM3u8 ? "m3u8" : "subtitle", ev);
                }
                // A dub switched via the site's menu loads a new playlist: play that one.
                String pendingLabel = pendingAlt;
                if (isM3u8 && pendingLabel != null && !url.equals(streamUrl)) {
                    pendingAlt = null;
                    main.post(() -> playAltUrl(url, isMpd ? "dash" : "hls", pendingLabel));
                }
                // First playlist = master playlist: remember how to fetch it.
                if (isM3u8 && streamUrl == null && !exoTried) {
                    Map<String, String> h = new HashMap<>(req.getRequestHeaders());
                    String cookie = CookieManager.getInstance().getCookie(url);
                    if (cookie != null && !h.containsKey("Cookie")) h.put("Cookie", cookie);
                    if (!h.containsKey("User-Agent") && openUserAgent != null) h.put("User-Agent", openUserAgent);
                    streamHeaders = h;
                    streamKind = isMpd ? "dash" : "hls";
                    streamUrl = url;
                    // Start natively once the main video plays, or after 4 s.
                    main.postDelayed(switchFallback, 4000);
                }
                return NetBypass.intercept(req);
            }
            if (config.isBlockedUrl(url)) return block(host);
            return NetBypass.intercept(req);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            String scheme = u.getScheme();
            // Never let ads launch other apps (intent://, market://, ...)
            if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) return true;
            if (config.isBlockedUrl(u.toString())) {
                block(u.getHost());
                return true;
            }
            // Click-hijack ads navigate the whole page to another site on a tap.
            // Real mirrors redirect without a gesture, so those still pass.
            if (req.isForMainFrame() && req.hasGesture() && !req.isRedirect()
                    && !sameSite(u.getHost(), siteHost)) {
                block(u.getHost());
                return true;
            }
            JSObject ev = new JSObject();
            ev.put("url", u.toString());
            if (req.isForMainFrame()) notifyListeners("willNavigate", ev);
            return false;
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            notifyListeners("domReady", urlEvent(url));
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            Object fallback = view.getTag();
            if (fallback instanceof String) view.evaluateJavascript((String) fallback, null);
            notifyListeners("loadFinished", urlEvent(url));
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
            if (!req.isForMainFrame()) return;
            showError("This server isn't loading right now.");
            notifyListeners("loadFailed", urlEvent(req.getUrl().toString()));
            reportFailure("network");
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse res) {
            if (!req.isForMainFrame() || res.getStatusCode() < 400) return;
            showError("This server isn't available for this title.");
            reportFailure("http " + res.getStatusCode());
        }
    }

    private WebResourceResponse block(String host) {
        JSObject ev = new JSObject();
        ev.put("host", host == null ? "unknown" : host);
        notifyListeners("blocked", ev);
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8",
                new ByteArrayInputStream(new byte[0]));
        r.setStatusCodeAndReasonPhrase(403, "Blocked");
        return r;
    }

    /** Same registrable-ish domain (last two labels; good enough for embeds). */
    static boolean sameSite(String a, String b) {
        if (a == null || b == null) return true;
        return baseDomain(a).equals(baseDomain(b));
    }

    private static String baseDomain(String h) {
        String[] p = h.toLowerCase().split("\\.");
        return p.length <= 2 ? h.toLowerCase() : p[p.length - 2] + "." + p[p.length - 1];
    }

    private static JSObject urlEvent(String url) {
        JSObject ev = new JSObject();
        ev.put("url", url);
        return ev;
    }

    // ── Popups + fullscreen ────────────────────────────────────────────────────

    private final class PlayerChromeClient extends WebChromeClient {
        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            String host = view.getUrl() != null ? Uri.parse(view.getUrl()).getHost() : null;
            if (!PlayerConfig.hostMatches(host, config.popupStubHosts)) return false; // deny
            // Some players check that window.open() returned a live window.
            // Hand them a detached, muted WebView that never loads anything.
            WebView stub = new WebView(view.getContext());
            stub.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                    return true;
                }
            });
            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(stub);
            resultMsg.sendToTarget();
            new Handler(Looper.getMainLooper()).postDelayed(stub::destroy, 5000);
            return true;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) {
                callback.onCustomViewHidden();
                return;
            }
            customView = view;
            customViewCallback = callback;
            // Below our overlay so the controls stay usable.
            int idx = container.indexOfChild(webView) + 1;
            container.addView(view, idx, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }

        @Override
        public void onHideCustomView() {
            hideCustomView();
        }
    }

    private void hideCustomView() {
        if (customView == null) return;
        if (container != null) container.removeView(customView);
        customView = null;
        if (customViewCallback != null) {
            try {
                customViewCallback.onCustomViewHidden();
            } catch (Exception ignored) {}
        }
        customViewCallback = null;
        if (webView != null) webView.requestFocus();
    }

    // ── Picture-in-picture ─────────────────────────────────────────────────────

    private PictureInPictureParams buildPipParams() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null;
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder();
        Rational ratio = new Rational(16, 9);
        if (videoW > 0 && videoH > 0) {
            float r = videoW / (float) videoH;
            // Android allows 1:2.39 … 2.39:1
            if (r > 0.42f && r < 2.39f) ratio = new Rational(videoW, videoH);
        }
        b.setAspectRatio(ratio);
        boolean paused = overlay == null || overlay.isPaused();
        List<RemoteAction> actions = new ArrayList<>();
        Context ctx = getContext();
        Intent i = new Intent(PIP_ACTION).setPackage(ctx.getPackageName());
        PendingIntent pi = PendingIntent.getBroadcast(ctx, 0, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        actions.add(new RemoteAction(Icon.createWithResource(ctx,
                paused ? R.drawable.ic_pl_play : R.drawable.ic_pl_pause),
                paused ? "Play" : "Pause", paused ? "Play" : "Pause", pi));
        b.setActions(actions);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            b.setAutoEnterEnabled(webView != null && lastProgress != null && !isTv(ctx));
            b.setSeamlessResizeEnabled(true);
        }
        return b.build();
    }

    private void updatePipParams() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || isTv(getContext())) return;
        try {
            getActivity().setPictureInPictureParams(buildPipParams());
        } catch (Exception ignored) {}
    }

    private void registerPipReceiver() {
        if (pipReceiver != null) return;
        pipReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent intent) {
                if (overlay != null) overlay.togglePlay();
                else sendCommand(cmd("toggle"));
                updatePipParams();
            }
        };
        IntentFilter f = new IntentFilter(PIP_ACTION);
        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(pipReceiver, f, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(pipReceiver, f);
        }
    }

    private void unregisterPipReceiver() {
        if (pipReceiver == null) return;
        try {
            getContext().unregisterReceiver(pipReceiver);
        } catch (Exception ignored) {}
        pipReceiver = null;
    }

    // ── System UI ──────────────────────────────────────────────────────────────

    private void enterImmersive(Activity a) {
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(a.getWindow(), a.getWindow().getDecorView());
        c.hide(WindowInsetsCompat.Type.systemBars());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // Use the full screen, notch area included, while watching.
            WindowManager.LayoutParams lp = a.getWindow().getAttributes();
            savedCutoutMode = lp.layoutInDisplayCutoutMode;
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            a.getWindow().setAttributes(lp);
        }
        if (!isTv(a)) {
            savedOrientation = a.getRequestedOrientation();
            a.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        }
    }

    private void exitImmersive(Activity a) {
        WindowCompat.getInsetsController(a.getWindow(), a.getWindow().getDecorView())
                .show(WindowInsetsCompat.Type.systemBars());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && savedCutoutMode >= 0) {
            WindowManager.LayoutParams lp = a.getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = savedCutoutMode;
            a.getWindow().setAttributes(lp);
        }
        // Straight back to what the app had (no forced-portrait flash).
        if (!isTv(a)) a.setRequestedOrientation(savedOrientation);
    }

    static boolean isTv(Context ctx) {
        UiModeManager m = (UiModeManager) ctx.getSystemService(Context.UI_MODE_SERVICE);
        return m != null && m.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    // ── helpers ────────────────────────────────────────────────────────────────

    private static JSONObject cmd(String c) {
        JSONObject o = new JSONObject();
        put(o, "cmd", c);
        return o;
    }

    private static void put(JSONObject o, String k, Object v) {
        try { o.put(k, v); } catch (Exception ignored) {}
    }

    private static JSObject toJS(JSONObject o) {
        try {
            return JSObject.fromJSONObject(o);
        } catch (Exception e) {
            return new JSObject();
        }
    }

    private String readAsset(String name) {
        try (InputStream in = getContext().getAssets().open(name)) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] b = new byte[8192];
            int n;
            while ((n = in.read(b)) > 0) buf.write(b, 0, n);
            return buf.toString("UTF-8");
        } catch (Exception e) {
            Log.w(TAG, "asset missing: " + name, e);
            return "";
        }
    }
}
