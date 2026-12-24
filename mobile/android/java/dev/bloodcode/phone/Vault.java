package dev.bloodcode.phone;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * What lets this phone in, at the relay and at each machine: small texts under a name, encrypted
 * with a key that never leaves the phone's Keystore, and a second key that signs. Sessions are tied
 * to that one, so a stolen text is worth nothing without the phone. The app takes no part in
 * backups (see the manifest).
 */
final class Vault implements Relay.Store {
    private static final String SEAL = "seal", DEVICE = "device";
    private final SharedPreferences prefs;

    Vault(Context c) { prefs = c.getSharedPreferences("vault", Context.MODE_PRIVATE); }

    private static KeyStore keys() throws Exception { KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null); return ks; }

    private synchronized SecretKey seal(boolean make) throws Exception {
        SecretKey k = (SecretKey) keys().getKey(SEAL, null);
        if (k != null || !make) return k;
        // A missing alias can be temporary. Never replace the key for existing ciphertext.
        if (!prefs.getAll().isEmpty()) throw new IOException("The phone's key is unavailable.");
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(SEAL, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return g.generateKey();
    }

    // ---- the phone's own key

    synchronized void prepare() throws Exception {
        KeyStore ks = keys();
        if (!ks.containsAlias(DEVICE)) {
            KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            g.initialize(new KeyGenParameterSpec.Builder(DEVICE, KeyProperties.PURPOSE_SIGN).setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).build());
            g.generateKeyPair();
        }
    }

    @Override public ECPublicKey publicKey() throws Exception {
        return (ECPublicKey) keys().getCertificate(DEVICE).getPublicKey();
    }

    @Override public byte[] sign(byte[] text) throws Exception {
        Signature s = Signature.getInstance("SHA256withECDSA");
        s.initSign((PrivateKey) keys().getKey(DEVICE, null));
        s.update(text);
        return s.sign();
    }

    // ---- texts

    /** False when it could not be kept. */
    @Override public synchronized boolean keep(String name, String text) {
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, seal(true));
            c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            byte[] sealed = c.doFinal(text.getBytes(StandardCharsets.UTF_8)), iv = c.getIV();
            byte[] all = Arrays.copyOf(iv, iv.length + sealed.length);
            System.arraycopy(sealed, 0, all, iv.length, sealed.length);
            return prefs.edit().putString(name, iv.length + ":" + Base64.encodeToString(all, Base64.NO_WRAP)).commit();
        } catch (Exception e) { return false; }
    }

    /** Null means the record never existed. A failed read must leave it available for retry. */
    @Override public synchronized String get(String name) throws IOException {
        try {
            String s = prefs.getString(name, null);
            if (s == null) return null;
            int cut = s.indexOf(':');
            SecretKey k = seal(false);
            if (cut < 1 || k == null) throw new IOException();
            int n = Integer.parseInt(s.substring(0, cut));
            byte[] all = Base64.decode(s.substring(cut + 1), Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(128, all, 0, n));
            c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            return new String(c.doFinal(all, n, all.length - n), StandardCharsets.UTF_8);
        } catch (Exception e) { throw new IOException("The phone could not open a saved record."); }
    }

    @Override public void forget(String name) { remove(name); }

    synchronized boolean remove(String name) { return prefs.edit().remove(name).commit(); }

    /** Attempt both erasures even if the preference write failed. The logout
     * marker stays in place if any part of the local cleanup remains uncertain. */
    synchronized boolean forgetAll() {
        boolean cleared = prefs.edit().clear().commit();
        try {
            KeyStore ks = keys();
            ks.deleteEntry(SEAL);
            ks.deleteEntry(DEVICE);
            return cleared && !ks.containsAlias(SEAL) && !ks.containsAlias(DEVICE);
        } catch (Exception e) { return false; }
    }
}
