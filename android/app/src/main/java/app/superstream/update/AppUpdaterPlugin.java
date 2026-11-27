package app.superstream.update;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import app.superstream.net.NetBypass;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import okhttp3.Call;
import okhttp3.Request;
import okhttp3.Response;

/**
 * In-app updates for Android / Android TV: downloads the release APK from the
 * Superstream GitHub releases and hands it to the system installer (which
 * always asks the user to confirm). Mirrors the desktop flow in
 * src/ipc/player.js "download-and-install-update".
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    // Only release assets of our own repo (and GitHub's download CDN after redirects).
    private static final String REPO_PREFIX = "/tezivindh/superstream/releases/download/";
    private static final Set<String> REDIRECT_HOSTS = new HashSet<>(Arrays.asList(
            "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"));

    private volatile Call current;

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url", "");
        Uri u = Uri.parse(url);
        if (!"https".equals(u.getScheme()) || !"github.com".equals(u.getHost())
                || u.getPath() == null || !u.getPath().startsWith(REPO_PREFIX)
                || !u.getPath().toLowerCase().endsWith(".apk")) {
            call.reject("Unauthorized update source");
            return;
        }
        new Thread(() -> {
            File dir = new File(getContext().getCacheDir(), "updates");
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            File apk = new File(dir, "Superstream-update.apk");
            try {
                Request req = new Request.Builder().url(url).header("User-Agent", "Superstream-Updater").build();
                current = NetBypass.httpClient().newCall(req);
                try (Response res = current.execute()) {
                    String finalHost = res.request().url().host();
                    if (!REDIRECT_HOSTS.contains(finalHost)) throw new Exception("Unexpected download host");
                    if (!res.isSuccessful() || res.body() == null) throw new Exception("HTTP " + res.code());
                    long total = res.body().contentLength();
                    try (InputStream in = res.body().byteStream(); OutputStream out = new FileOutputStream(apk)) {
                        byte[] buf = new byte[64 * 1024];
                        long done = 0;
                        int n, lastPct = -1;
                        while ((n = in.read(buf)) > 0) {
                            out.write(buf, 0, n);
                            done += n;
                            int pct = total > 0 ? (int) (done * 100 / total) : -1;
                            if (pct != lastPct) {
                                lastPct = pct;
                                JSObject ev = new JSObject();
                                ev.put("percent", Math.max(0, pct));
                                ev.put("label", String.format(java.util.Locale.US, "%.1f / %.1f MB",
                                        done / 1048576.0, Math.max(total, done) / 1048576.0));
                                notifyListeners("progress", ev);
                            }
                        }
                    }
                }
                current = null;
                getActivity().runOnUiThread(() -> {
                    try {
                        openInstaller(apk);
                        JSObject ok = new JSObject();
                        ok.put("ok", true);
                        call.resolve(ok);
                    } catch (Exception e) {
                        call.reject(e.getMessage());
                    }
                });
            } catch (Exception e) {
                current = null;
                //noinspection ResultOfMethodCallIgnored
                apk.delete();
                call.reject(e.getMessage() == null ? "Download failed" : e.getMessage());
            }
        }, "apk-update").start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        Call c = current;
        if (c != null) c.cancel();
        call.resolve();
    }

    private void openInstaller(File apk) {
        // Android 8+: the user must allow "install unknown apps" for Superstream once.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent perm = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()));
            perm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(perm);
            throw new IllegalStateException("Allow Superstream to install updates, then tap Update again.");
        }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
    }
}
