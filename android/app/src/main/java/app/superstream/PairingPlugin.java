package app.superstream;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import app.superstream.net.NetBypass;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import com.journeyapps.barcodescanner.ScanOptions;
import java.io.*;
import java.net.*;
import java.security.*;
import java.security.cert.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.*;
import okhttp3.*;
import okhttp3.tls.*;
import org.json.JSONObject;

@CapacitorPlugin(name="DevicePairing")
public class PairingPlugin extends Plugin {
    private TokenVault vault;
    private volatile Session current;
    private JSONObject scanned;
    private static final OkHttpClient api = NetBypass.httpClient().newBuilder()
            .followRedirects(false).callTimeout(15,TimeUnit.SECONDS).build();

    @Override public void load() { vault = new TokenVault(getContext()); }

    @PluginMethod public void credential(PluginCall call) {
        String name = call.getString("key","");
        try {
            if (call.getBoolean("clear",false)) { vault.clear(); call.resolve(); return; }
            if (call.hasOption("value")) { vault.put(name,call.getString("value","")); call.resolve(); }
            else call.resolve(new JSObject().put("value",vault.get(name)));
        } catch(Exception e) { call.reject("Could not access Android secure storage"); }
    }

    private static String b64(byte[] bytes) { return Base64.encodeToString(bytes,Base64.NO_WRAP); }
    private static String fingerprint(X509Certificate cert) throws GeneralSecurityException {
        return b64(MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
    }

    private static InetAddress lan() throws Exception {
        for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!network.isUp() || network.isLoopback() || network.isPointToPoint()) continue;
            for (InetAddress addr : Collections.list(network.getInetAddresses()))
                if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) return addr;
        }
        throw new IOException();
    }

    private static final class Session {
        SSLServerSocket server;
        volatile Socket client;
        volatile String phase="waiting";
        volatile String qr;
        long deadline;
        void close() {
            try { if (server!=null) server.close(); } catch(IOException ignored) {}
            try { if (client!=null) client.close(); } catch(IOException ignored) {}
        }
    }

    private synchronized void cancel() {
        Session old = current;
        current = null;
        scanned = null;
        if (old!=null) {
            old.close();
            getActivity().runOnUiThread(() -> getActivity().getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE));
        }
    }
    @Override protected void handleOnDestroy() { cancel(); }
    @PluginMethod public void stop(PluginCall call) { cancel(); call.resolve(); }

    @PluginMethod public void receive(PluginCall call) {
        cancel();
        Session session = new Session();
        current = session;
        getActivity().runOnUiThread(() -> getActivity().getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE));
        new Thread(() -> {
            try {
                InetAddress addr = lan();
                HeldCertificate cert = new HeldCertificate.Builder().commonName("Superstream")
                        .ecdsa256().duration(5,TimeUnit.MINUTES).build();
                HandshakeCertificates credentials = new HandshakeCertificates.Builder().heldCertificate(cert).build();
                session.server = (SSLServerSocket)credentials.sslContext().getServerSocketFactory()
                        .createServerSocket(0,2,addr);
                byte[] nonce = new byte[32];
                new SecureRandom().nextBytes(nonce);
                session.deadline = SystemClock.elapsedRealtime()+120000;
                session.qr = new JSONObject().put("protocol","superstream/1").put("ip",addr.getHostAddress())
                        .put("port",session.server.getLocalPort()).put("pin",fingerprint(cert.certificate()))
                        .put("secret",b64(nonce)).put("name",Build.MODEL).put("expires",System.currentTimeMillis()+120000).toString();
                if (session!=current) { call.reject("Canceled"); return; }
                call.resolve(new JSObject().put("qr",session.qr).put("name",Build.MODEL));
                while (current==session) {
                    long left=session.deadline-SystemClock.elapsedRealtime();
                    if (left<=0) break;
                    session.server.setSoTimeout((int)left);
                    try (Socket socket=session.server.accept()) {
                        session.client=socket;
                        socket.setSoTimeout(5000);
                        DataInputStream in=new DataInputStream(socket.getInputStream());
                        if (!MessageDigest.isEqual(nonce,Base64.decode(in.readUTF(),2))) continue;
                        session.phase="connecting";
                        session.server.close();
                        String token=in.readUTF();
                        session.phase="validating";
                        int reply=validate(token,api);
                        synchronized (this) {
                            if (current!=session || SystemClock.elapsedRealtime()>=session.deadline) break;
                            if (reply==1) {
                                try { vault.put("apikey",token); }
                                catch (Exception e) { reply=3; }
                            }
                            session.phase=reply==1 ? "success" : reply==0 ? "invalid" :
                                    reply==3 ? "storage" : "unreachable";
                        }
                        socket.getOutputStream().write(reply);
                        return;
                    } catch(IOException | IllegalArgumentException e) {
                        if (session.server.isClosed()) {
                            if (session.phase.equals("connecting")) session.phase="failed";
                            return;
                        }
                    }
                }
                session.phase="expired";
            } catch(Exception e) {
                session.phase="failed";
                if (session.qr==null) call.reject("Connect the TV to Wi-Fi or Ethernet and retry.");
            } finally { session.close(); }
        },"tv-pairing").start();
    }

    // Wire replies 0 and 1 remain compatible with 1.3.2 phones.
    static int validate(String token, OkHttpClient client) {
        if (token.isEmpty() || token.length()>8192) return 0;
        try {
            Request req=new Request.Builder().url("https://api.themoviedb.org/3/configuration")
                    .header("Authorization","Bearer "+token).build();
            try (Response res=client.newCall(req).execute()) {
                return res.code()==200 ? 1 : res.code()==401 ? 0 : 2;
            }
        } catch (IOException e) { return 2; }
        catch (IllegalArgumentException e) { return 0; }
    }

    @PluginMethod public void status(PluginCall call) {
        Session s=current;
        call.resolve(new JSObject().put("phase",s==null?"closed":s.phase)
                .put("left",s==null?0:Math.max(0,(s.deadline-SystemClock.elapsedRealtime()+999)/1000)));
    }

    @PluginMethod public void scan(PluginCall call) {
        cancel();
        Intent i=new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt("Scan the Superstream TV code").setBeepEnabled(false)
                .setBarcodeImageEnabled(false).createScanIntent(getActivity());
        startActivityForResult(call,i,"result");
    }

    @ActivityCallback void result(PluginCall call, ActivityResult result) {
        if (call==null) return;
        if (result.getResultCode()!=Activity.RESULT_OK || result.getData()==null) {
            call.reject("Scan canceled. Allow camera access in Android settings to scan."); return;
        }
        try {
            JSONObject q=new JSONObject(result.getData().getStringExtra("SCAN_RESULT"));
            String ip=q.getString("ip");
            if (!"superstream/1".equals(q.getString("protocol")) || !ip.matches("[0-9]{1,3}([.][0-9]{1,3}){3}") ||
                    !InetAddress.getByName(ip).isSiteLocalAddress() || q.getInt("port")<1024 || q.getInt("port")>65535 ||
                    Base64.decode(q.getString("secret"),2).length!=32 || Base64.decode(q.getString("pin"),2).length!=32 ||
                    q.getLong("expires")<=System.currentTimeMillis()) throw new IOException();
            String name=q.getString("name");
            if (name.length()>80 || name.isEmpty()) throw new IOException();
            scanned=q;
            call.resolve(new JSObject().put("name",name).put("ip",ip));
        } catch(Exception e) { call.reject("Invalid or expired Superstream QR code. Regenerate it on the TV."); }
    }

    @PluginMethod public synchronized void send(PluginCall call) {
        JSONObject q=scanned;
        scanned=null;
        if (q==null || q.optLong("expires")<=System.currentTimeMillis()) { call.reject("Scan a fresh TV code."); return; }
        new Thread(() -> {
            try {
                SSLContext tls=SSLContext.getInstance("TLS");
                tls.init(null,new TrustManager[]{new X509TrustManager() {
                    public X509Certificate[] getAcceptedIssuers(){return new X509Certificate[0];}
                    public void checkClientTrusted(X509Certificate[] chain,String auth) throws CertificateException {throw new CertificateException();}
                    public void checkServerTrusted(X509Certificate[] chain,String auth) throws CertificateException {
                        try {
                            if (chain.length==1 && fingerprint(chain[0]).equals(q.optString("pin"))) return;
                        } catch(GeneralSecurityException ignored) {}
                        throw new CertificateException("TV certificate mismatch");
                    }
                }},null);
                try (SSLSocket socket=(SSLSocket)tls.getSocketFactory().createSocket()) {
                    socket.connect(new InetSocketAddress(q.getString("ip"),q.getInt("port")),6000);
                    socket.setSoTimeout(22000);
                    socket.startHandshake();
                    DataOutputStream out=new DataOutputStream(socket.getOutputStream());
                    out.writeUTF(q.getString("secret"));
                    out.writeUTF(vault.get("apikey"));
                    out.flush();
                    int reply=socket.getInputStream().read();
                    if (reply==1) call.resolve();
                    else if (reply==0) call.reject("TMDB rejected this token. Check it on your phone.");
                    else if (reply==2) call.reject("Connected to the TV, but it could not verify the token with TMDB. Try again later.");
                    else if (reply==3) call.reject("TMDB accepted the token, but the TV could not save it. Check TV storage.");
                    else throw new IOException();
                }
            } catch(Exception e) { call.reject("Could not confirm transfer. Check the TV and use the same local network."); }
        },"share-token").start();
    }
}
