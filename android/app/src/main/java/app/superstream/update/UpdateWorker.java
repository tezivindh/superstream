package app.superstream.update;

import static app.superstream.update.ReleaseVersion.code;
import android.app.*;
import android.content.*;
import android.content.pm.*;
import android.os.Build;
import androidx.work.*;
import app.superstream.MainActivity;
import app.superstream.R;
import app.superstream.net.NetBypass;
import com.getcapacitor.JSObject;
import java.io.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.zip.*;
import okhttp3.Request;
import okhttp3.Response;
import org.json.*;

public class UpdateWorker extends Worker {
    private static final okhttp3.OkHttpClient CLIENT = NetBypass.httpClient().newBuilder()
            .followSslRedirects(false).build();
    private static final String REPO = "tezivindh/superstream";
    private static final String API = "https://api.github.com/repos/" + REPO + "/releases/latest";
    private static final String CHANNEL = "app-updates";
    private static final Constraints NETWORK = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED).build();
    static volatile JSObject state = new JSObject().put("phase", "idle");
    static volatile boolean installing;
    private final Context context;
    private final SharedPreferences prefs;

    public UpdateWorker(Context c, WorkerParameters params) {
        super(c, params);
        context = c;
        prefs = c.getSharedPreferences(CHANNEL, Context.MODE_PRIVATE);
    }

    static JSObject snapshot() {
        try { return JSObject.fromJSONObject(state); }
        catch (JSONException e) { throw new IllegalStateException(e); }
    }

    static synchronized void phase(String name) {
        JSObject next = snapshot();
        next.remove("error");
        next.remove("warning");
        state = next.put("phase", name);
    }

    static void error(Exception e) {
        state = snapshot().put("phase", "error")
                .put("error", e.getMessage() == null ? e.toString() : e.getMessage());
    }

    static void schedule(Context c) {
        WorkManager.getInstance(c).enqueueUniquePeriodicWork(CHANNEL, ExistingPeriodicWorkPolicy.KEEP,
                new PeriodicWorkRequest.Builder(UpdateWorker.class, 30, TimeUnit.MINUTES)
                        .setInitialDelay(30, TimeUnit.MINUTES).setConstraints(NETWORK).setInputData(new Data.Builder().putBoolean("tick", true).build()).build());
    }

    static synchronized void check(Context c) {
        if (installing || Arrays.asList("checking","verifying","downloading","available").contains(state.optString("phase"))) return;
        phase("checking");
        WorkManager.getInstance(c).enqueueUniqueWork("fetch-update", ExistingWorkPolicy.REPLACE,
                new OneTimeWorkRequest.Builder(UpdateWorker.class)
                        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS).build());
    }

    @Override public void onStopped() {
        if (!getInputData().getBoolean("tick",false) && !installing)
            error(new IOException("Update interrupted. Retry when connected."));
    }

    @Override public Result doWork() {
        if (getInputData().getBoolean("tick",false)) {
            check(context);
            return Result.success();
        }
        if (installing) return Result.success();
        try {
            phase("checking");
            PackageManager pm = context.getPackageManager();
            String id = context.getPackageName();
            PackageInfo installed = pm.getPackageInfo(id, 0);
            state.put("current",installed.versionName);
            if ("com.android.vending".equals(pm.getInstallerPackageName(id)))
                throw new SecurityException("Use Google Play to update this installation.");
            JSONObject r;
            try { r = latest(); }
            catch (IOException offline) {
                if (prefs.contains("release")) {
                    JSONObject cached = new JSONObject(prefs.getString("release","{}"));
                    if (!describe(installed, cached) || !apk(context).exists()) throw offline;
                    verify(context);
                    phase("ready");
                    state.put("warning",offline.getMessage());
                    return Result.success();
                }
                throw offline;
            }
            if (!describe(installed,r)) {
                phase("latest");
                File[] stale = new File(context.getCacheDir(),"updates").listFiles();
                if (stale != null) for (File f : stale) if (f.getName().startsWith("Superstream-")) f.delete();
                return Result.success();
            }
            File file = apk(context);
            if (!file.isFile()) {
                download(r, file);
                if (isStopped()) return Result.failure();
            }
            phase("verifying");
            verify(context);
            phase("ready");
            try { notifyReady(); } catch (SecurityException ignored) { /* In-app banner remains available. */ }
            return Result.success();
        } catch (Exception e) {
            if (!isStopped()) error(e);
            return e instanceof IOException && getRunAttemptCount() < 6 ? Result.retry() : Result.failure();
        }
    }

    private JSONObject latest() throws Exception {
        long now = System.currentTimeMillis();
        if (prefs.getLong("retry",0) > now) throw new IOException("GitHub rate limit. Will retry automatically.");
        Request.Builder req = new Request.Builder().url(API).header("User-Agent","Superstream");
        if (prefs.contains("etag")) req.header("If-None-Match",prefs.getString("etag",""));
        try (Response res = CLIENT.newCall(req.build()).execute()) {
            if (res.code() == 304) return new JSONObject(prefs.getString("release","{}"));
            if (res.code() == 403 || res.code() == 429) {
                long retry = now + 60000;
                if (res.header("Retry-After") != null) retry = now + Long.parseLong(res.header("Retry-After")) * 1000;
                if (res.header("X-RateLimit-Reset") != null)
                    retry = Math.max(retry, Long.parseLong(res.header("X-RateLimit-Reset")) * 1000);
                prefs.edit().putLong("retry",retry).apply();
            }
            if (!res.isSuccessful() || res.body() == null) throw new IOException("GitHub HTTP " + res.code());
            JSONObject release = new JSONObject(res.body().string());
            int code = code(release.getString("tag_name"));
            if (release.getBoolean("draft") || release.getBoolean("prerelease") || code < prefs.getInt("code",0))
                throw new SecurityException("Refusing older or unstable release");
            prefs.edit().putInt("code",code).putString("etag",res.header("ETag"))
                    .putString("release",release.toString()).apply();
            return release;
        }
    }



    private boolean describe(PackageInfo installed, JSONObject r) throws Exception {
        String version = r.getString("tag_name").replaceFirst("^v","");
        state = new JSObject().put("current",installed.versionName).put("latest",version)
                .put("notes",r.optString("body")).put("phase","checking");
        if (code(version) <= installed.versionCode || code(version) <= code(installed.versionName)) return false;
        JSONArray assets = r.getJSONArray("assets");
        for (int i=0; i<assets.length(); i++) {
            JSONObject a = assets.getJSONObject(i);
            if (!a.getString("name").equals("Superstream-" + version + ".apk")) continue;
            long size = a.getLong("size");
            String digest = a.getString("digest");
            if (!digest.matches("sha256:[a-f0-9]{64}") || size <= 0 || size > Integer.MAX_VALUE)
                throw new SecurityException("Missing or invalid APK checksum or size");
            state.put("hash",digest.substring(7)).put("size",size).put("phase","available");
            return true;
        }
        throw new IOException("No universal Superstream APK in this release");
    }

    static File apk(Context c) {
        return new File(c.getCacheDir(), "updates/Superstream-" + state.optString("latest") + ".apk");
    }

    private void download(JSONObject r, File file) throws Exception {
        file.getParentFile().mkdirs();
        File partial = new File(file.getPath()+".part");
        long size = state.getLong("size");
        if (partial.length() > size) partial.delete();
        long start = partial.length();
        String url = "https://github.com/" + REPO + "/releases/download/" + r.getString("tag_name") + "/" + file.getName();
        Request.Builder request = new Request.Builder().url(url).header("Accept-Encoding","identity");
        if (start > 0) request.header("Range","bytes=" + start + "-");
        if (start < size) try (Response res = CLIENT.newCall(request.build()).execute()) {
            if (!res.request().isHttps() || !Arrays.asList("github.com","objects.githubusercontent.com",
                    "release-assets.githubusercontent.com").contains(res.request().url().host()))
                throw new SecurityException("Unexpected APK host");
            if (res.code() == 200) start = 0;
            else if (res.code() != 206 || !("bytes "+start+"-"+(size-1)+"/"+size).equals(res.header("Content-Range")))
                throw new IOException("Unexpected APK response HTTP " + res.code());
            if (file.getParentFile().getUsableSpace() < size-start) throw new IOException("Insufficient storage for update");
            long began = android.os.SystemClock.elapsedRealtime(), bytes = start;
            state.put("bytes",start).put("speed",0);
            phase("downloading");
            try (InputStream in = res.body().byteStream(); OutputStream out = new FileOutputStream(partial,start>0)) {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = in.read(buffer)) != -1) {
                    if (isStopped()) return;
                    bytes += count;
                    if (bytes > size) throw new IOException("APK larger than expected");
                    out.write(buffer,0,count);
                    state = snapshot().put("bytes",bytes)
                            .put("speed",(bytes-start)*1000/Math.max(1,android.os.SystemClock.elapsedRealtime()-began));
                }
            }
        }
        if (partial.length()!=size || !partial.renameTo(file)) throw new IOException("Incomplete APK download");
    }

    static void verify(Context c) throws Exception {
        File file = apk(c);
        try {
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            try (InputStream in = new FileInputStream(file)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n=in.read(buf))!=-1) hash.update(buf,0,n);
            }
            String actual = String.format(Locale.ROOT,"%064x",new java.math.BigInteger(1,hash.digest()));
            if (file.length()!=state.getLong("size") || !actual.equals(state.getString("hash")))
                throw new IOException("APK checksum failed. Retry to download again.");
            PackageManager pm = c.getPackageManager();
            PackageInfo old = pm.getPackageInfo(c.getPackageName(),PackageManager.GET_SIGNATURES);
            PackageInfo next = pm.getPackageArchiveInfo(file.getPath(),PackageManager.GET_SIGNATURES);
            if (next == null || !old.packageName.equals(next.packageName) || old.signatures == null ||
                    old.signatures.length == 0 || !Arrays.equals(old.signatures,next.signatures) ||
                    next.versionCode <= old.versionCode || !state.getString("latest").equals(next.versionName) ||
                    next.versionCode != code(next.versionName) || next.applicationInfo.minSdkVersion > Build.VERSION.SDK_INT)
                throw new SecurityException("APK identity, signing certificate or version mismatch");
            try (ZipFile zip = new ZipFile(file)) {
                Set<String> abis = new HashSet<>();
                Enumeration<? extends ZipEntry> entries = zip.entries();
                while (entries.hasMoreElements()) {
                    String name = entries.nextElement().getName();
                    if (name.matches("lib/[^/]+/.*[.]so")) abis.add(name.split("/")[1]);
                }
                if (!abis.isEmpty() && Collections.disjoint(abis,Arrays.asList(Build.SUPPORTED_ABIS)))
                    throw new SecurityException("APK does not support this device architecture");
            }
        } catch (Exception e) { file.delete(); throw e; }
    }

    private void notifyReady() {
        if (state.optString("latest").equals(prefs.getString("notified",""))) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (!nm.areNotificationsEnabled()) return;
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(
                CHANNEL,"Application updates",NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(context,0,new Intent(context,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
        nm.notify(719,new androidx.core.app.NotificationCompat.Builder(context,CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("Superstream "+state.optString("latest"))
                .setContentText("Update ready to install").setAutoCancel(true).setContentIntent(open).build());
        prefs.edit().putString("notified",state.optString("latest")).apply();
    }
}
