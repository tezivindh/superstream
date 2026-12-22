package app.superstream;

import static org.junit.Assert.*;
import android.app.Activity;
import android.content.Intent;
import androidx.activity.result.ActivityResult;
import androidx.test.core.app.ActivityScenario;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.Assume;

public class PairingTest {
    @Test public void distinguishTmdbFailureFromBadToken() {
        for (int code : new int[]{200,401,429,503,0}) {
            okhttp3.OkHttpClient client = new okhttp3.OkHttpClient.Builder().addInterceptor(chain -> {
                if (code==0) throw new java.net.UnknownHostException();
                return new okhttp3.Response.Builder().request(chain.request())
                        .protocol(okhttp3.Protocol.HTTP_1_1).message("test").code(code)
                        .body(okhttp3.ResponseBody.create(null, new byte[0])).build();
            }).build();
            assertEquals(code==200 ? 1 : code==401 ? 0 : 2, PairingPlugin.validate("test",client));
        }
    }

    static class Reply extends PluginCall {
        final CompletableFuture<JSObject> response = new CompletableFuture<>();
        Reply() { super(null,"DevicePairing","test","test",new JSObject()); }
        @Override public void resolve(JSObject data) { response.complete(data); }
        @Override public void resolve() { response.complete(new JSObject()); }
        @Override public void reject(String error) { response.complete(new JSObject().put("error",error)); }
        JSObject await() throws Exception { return response.get(25,TimeUnit.SECONDS); }
    }

    @Test public void vaultRoundTrip() throws Exception {
        TokenVault vault = new TokenVault(InstrumentationRegistry.getInstrumentation().getTargetContext());
        vault.put("instrumentation","test-value");
        assertEquals("test-value",new TokenVault(InstrumentationRegistry.getInstrumentation().getTargetContext()).get("instrumentation"));
        vault.put("instrumentation","");
        assertEquals("",vault.get("instrumentation"));
    }

    @Test public void localTlsAndSingleUse() throws Exception {
        TokenVault vault = new TokenVault(InstrumentationRegistry.getInstrumentation().getTargetContext());
        Assume.assumeTrue(vault.get("apikey").isEmpty());
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            AtomicReference<PairingPlugin> ref = new AtomicReference<>();
            scenario.onActivity(a -> ref.set((PairingPlugin)a.getBridge().getPlugin("DevicePairing").getInstance()));
            PairingPlugin plugin = ref.get();
            Reply receive = new Reply();
            plugin.receive(receive);
            String qr = receive.await().optString("qr");
            assertFalse(receive.await().optString("error"),qr.isEmpty());
            Reply scan = new Reply();
            plugin.result(scan,new ActivityResult(Activity.RESULT_OK,new Intent().putExtra("SCAN_RESULT",qr)));
            assertTrue(scan.await().has("name"));
            Reply send = new Reply();
            plugin.send(send);
            assertTrue(send.await().optString("error"),send.await().optString("error").startsWith("TMDB rejected"));
            Reply replay = new Reply();
            plugin.send(replay);
            assertTrue(replay.await().has("error"));
            assertTrue(vault.get("apikey").isEmpty());
            plugin.stop(new Reply());
            Reply status = new Reply();
            plugin.status(status);
            assertEquals("closed",status.await().optString("phase"));
        }
    }
}
