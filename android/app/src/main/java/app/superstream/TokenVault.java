package app.superstream;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import java.nio.charset.StandardCharsets;

final class TokenVault {
    private final SharedPreferences store;
    private static final String ALIAS = "superstream.credentials";
    TokenVault(Context c) { store = c.getSharedPreferences(ALIAS,0); }

    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return (SecretKey)ks.getKey(ALIAS,null);
        KeyGenerator gen = KeyGenerator.getInstance("AES","AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
        return gen.generateKey();
    }

    synchronized void put(String name,String value) throws Exception {
        if (value.isEmpty()) {
            if (!store.edit().remove(name).commit()) throw new Exception();
            return;
        }
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE,key());
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        String encrypted = Base64.encodeToString(c.getIV(),2)+"."+
                Base64.encodeToString(c.doFinal(value.getBytes(StandardCharsets.UTF_8)),2);
        if (!store.edit().putString(name,encrypted).commit()) throw new Exception();
    }

    synchronized String get(String name) throws Exception {
        String saved = store.getString(name,null);
        if (saved == null) return "";
        String[] fields = saved.split("[.]");
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(fields[0],2)));
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return new String(c.doFinal(Base64.decode(fields[1],2)),StandardCharsets.UTF_8);
    }
    void clear() { store.edit().clear().apply(); }
}
