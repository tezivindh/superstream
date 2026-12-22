package app.superstream.update;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private boolean waitingPermission, waitingInstaller;

    @Override public void load() {
        UpdateWorker.schedule(getContext());
        UpdateWorker.check(getContext());
    }

    @PluginMethod public void update(PluginCall call) {
        String action = call.getString("action","");
        if ("check".equals(action)) UpdateWorker.check(getContext());
        if ("install".equals(action)) {
            synchronized (UpdateWorker.class) {
                if (!UpdateWorker.installing && "ready".equals(UpdateWorker.state.optString("phase"))) {
                    UpdateWorker.installing = true;
                    install();
                }
            }
        }
        call.resolve(UpdateWorker.state);
    }

    private boolean allowed() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }

    private void failed(Exception e) {
        waitingPermission = waitingInstaller = false;
        UpdateWorker.error(e);
        UpdateWorker.installing = false;
    }

    private void install() {
        UpdateWorker.phase("verifying");
        new Thread(() -> {
            try {
                UpdateWorker.verify(getContext());
                getActivity().runOnUiThread(() -> {
                    try {
                        if (!allowed()) {
                            waitingPermission = true;
                            UpdateWorker.phase("permission");
                            getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getContext().getPackageName())));
                            return;
                        }
                        Uri uri = FileProvider.getUriForFile(getContext(),
                                getContext().getPackageName()+".fileprovider",UpdateWorker.apk(getContext()));
                        Intent intent = new Intent(Intent.ACTION_VIEW)
                                .setDataAndType(uri,"application/vnd.android.package-archive")
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        waitingInstaller = true;
                        UpdateWorker.phase("installing");
                        getActivity().startActivity(intent);
                    } catch (Exception e) { failed(e); }
                });
            } catch (Exception e) { failed(e); }
        },"verify-update").start();
    }

    @Override protected void handleOnResume() {
        if (waitingPermission) {
            waitingPermission = false;
            if (allowed()) install();
            else failed(new Exception("Install permission denied. Retry to allow updates."));
        } else if (waitingInstaller) {
            failed(new Exception("Installation did not complete. Retry to reopen the installer."));
        }
    }
}
