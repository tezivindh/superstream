package app.superstream;

import android.app.PictureInPictureParams;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import app.superstream.net.NetBypass;
import app.superstream.player.StreamPlayerPlugin;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PairingPlugin.class);
        registerPlugin(StreamPlayerPlugin.class);
        registerPlugin(app.superstream.update.AppUpdaterPlugin.class);
        registerPlugin(app.superstream.speech.SpeechPlugin.class);
        super.onCreate(savedInstanceState);

        // App UI requests (TMDB API, images, ...) get the ISP-DNS bypass too.
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse local = super.shouldInterceptRequest(view, request);
                if (local != null) return local;
                return NetBypass.intercept(request);
            }
        });
    }

    // Phone: keep the video running in a PiP window when the user leaves the
    // app (Home / gesture) while a video plays. Android 12+ does this itself
    // (auto-enter is set by the player); older versions enter here. Not on TV.
    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return;
        if (!StreamPlayerPlugin.isPlaying()) return;
        if (getPackageManager().hasSystemFeature("android.software.leanback")) return;
        try {
            PictureInPictureParams p = StreamPlayerPlugin.pipParams();
            if (p != null) enterPictureInPictureMode(p);
        } catch (Exception ignored) {}
    }

    // TV remote / keyboard: the player's controls get keys first.
    @Override
    public boolean dispatchKeyEvent(android.view.KeyEvent event) {
        if (StreamPlayerPlugin.onKey(event)) return true;
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, Configuration newConfig) {
        super.onPictureInPictureModeChanged(inPip, newConfig);
        StreamPlayerPlugin.onPipModeChanged(inPip);
    }

    // Screen off, PiP window closed, or app hidden without PiP: pause playback.
    @Override
    public void onStop() {
        super.onStop();
        boolean pip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        StreamPlayerPlugin.onHostStop(pip);
    }
}
