package dev.bloodcode.phone;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The credential of the one server this phone is paired with, encrypted with a key that never
 * leaves the phone's Keystore. It is kept together with the address it is for, and only given out
 * for that address. The app takes no part in backups (see the manifest).
 */
final class Vault {
    private static final String ALIAS = "server-credential";
    private final SharedPreferences prefs;

    Vault(Context c) { prefs = c.getSharedPreferences("vault", Context.MODE_PRIVATE); }

    private static SecretKey key(boolean make) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        SecretKey k = (SecretKey) ks.getKey(ALIAS, null);
        if (k != null || !make) return k;
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return g.generateKey();
    }

    /** False when it could not be kept. */
    boolean keep(String origin, String token) {
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key(true));
            c.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
            byte[] sealed = c.doFinal(token.getBytes(StandardCharsets.UTF_8)), iv = c.getIV();
            byte[] all = Arrays.copyOf(iv, iv.length + sealed.length);
            System.arraycopy(sealed, 0, all, iv.length, sealed.length);
            return prefs.edit().putString("sealed", iv.length + ":" + Base64.encodeToString(all, Base64.NO_WRAP)).commit();
        } catch (Exception e) { return false; }
    }

    /** The credential for `origin`, or null. The seal does not open for another address. */
    String get(String origin) {
        try {
            String s = prefs.getString("sealed", "");
            int cut = s.indexOf(':');
            SecretKey k = key(false);
            if (cut < 0 || k == null) return null;
            int n = Integer.parseInt(s.substring(0, cut));
            byte[] all = Base64.decode(s.substring(cut + 1), Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(128, all, 0, n));
            c.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
            return new String(c.doFinal(all, n, all.length - n), StandardCharsets.UTF_8);
        } catch (Exception e) { return null; }
    }

    void forget() {
        prefs.edit().clear().commit();
        try { KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null); ks.deleteEntry(ALIAS); } catch (Exception e) { /* The sealed text is gone already. */ }
    }
}
