package dev.bloodcode.phone;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HashSet;
import java.util.Set;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.BooleanSupplier;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * A group of HTTPS requests and WebSockets with one lifetime. Closing a group also interrupts
 * an outstanding TLS handshake, long poll or read. No cookies, redirects or cleartext fallback.
 */
final class Net {
    static final int MAX = 64 << 20;
    private final Set<Socket> active = new HashSet<>();
    private boolean closed;

    @SuppressWarnings("serial") static final class Refused extends IOException { Refused(String why) { super(why); } }
    static final class Answer { int status; byte[] body; }

    /** Only a canonical HTTPS origin, as signed by the client and checked by the server. */
    static final class Place {
        final String host, authority;
        final int port;
        Place(String origin) throws Refused {
            try {
                URI u = new URI(origin);
                host = u.getHost();
                port = u.getPort() < 0 ? 443 : u.getPort();
                authority = host + (port == 443 ? "" : ":" + port);
                if (host == null || host.endsWith(".") || host.length() > 253 || !host.equals(host.toLowerCase(Locale.ROOT))
                    || port < 1 || port > 65535 || !origin.equals("https://" + authority))
                    throw new Refused("This is not a secure relay address.");
            } catch (URISyntaxException e) { throw new Refused("This is not a secure relay address."); }
        }
    }

    private synchronized void track(Socket s) throws IOException {
        if (closed) throw new IOException("closed");
        active.add(s);
    }

    private synchronized void release(Socket s) { active.remove(s); }

    synchronized boolean closed() { return closed; }

    void close() { cancel().run(); }

    /** Invalidate now and let an I/O thread close the underlying sockets. */
    Runnable cancel() {
        Socket[] sockets;
        synchronized (this) {
            closed = true;
            sockets = active.toArray(new Socket[0]);
            active.clear();
        }
        return () -> { for (Socket s : sockets) try { s.close(); } catch (IOException ignored) { } };
    }

    private Socket dial(String origin, int readMs) throws IOException {
        if (closed()) throw new IOException("closed");
        Place p = new Place(origin);
        InetAddress[] all = InetAddress.getAllByName(p.host);
        IOException last = new IOException("no address");
        long deadline = System.nanoTime() + 15_000_000_000L;
        for (InetAddress a : all) {
            if (closed() || System.nanoTime() >= deadline) break;
            Socket s = new Socket();
            try {
                track(s);
                s.setTcpNoDelay(true);
                s.connect(new InetSocketAddress(a, p.port), all.length > 1 ? 5000 : 8000);
                s.setSoTimeout(12_000);
                SSLSocket t = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(s, p.host, p.port, true);
                SSLParameters q = t.getSSLParameters();
                q.setEndpointIdentificationAlgorithm("HTTPS");
                t.setSSLParameters(q);
                t.startHandshake();
                t.setSoTimeout(readMs);
                synchronized (this) {
                    active.remove(s);
                    if (closed) throw new IOException("closed");
                    active.add(t);
                }
                return t;
            } catch (IOException e) {
                release(s);
                s.close();
                last = e;
            }
        }
        throw last;
    }

    private static void head(OutputStream out, String origin, String method, String path, Map<String, String> headers) throws IOException {
        if (!(method.equals("GET") || method.equals("POST")) || !path.startsWith("/") || path.startsWith("//")
            || path.indexOf(' ') >= 0 || path.indexOf('#') >= 0 || path.indexOf('\\') >= 0) throw new IOException("Bad request path.");
        StringBuilder b = new StringBuilder(method).append(' ').append(line(path)).append(" HTTP/1.1\r\nHost: ").append(new Place(origin).authority).append("\r\n");
        for (Map.Entry<String, String> h : headers.entrySet()) b.append(line(h.getKey())).append(": ").append(line(h.getValue())).append("\r\n");
        out.write(b.append("\r\n").toString().getBytes(StandardCharsets.UTF_8));
    }

    private static String line(String s) throws IOException {
        for (int i = 0; i < s.length(); i++) if (s.charAt(i) < ' ') throw new IOException("A header holds a line break.");
        return s;
    }

    private static String readLine(InputStream in) throws IOException {
        StringBuilder b = new StringBuilder();
        for (int c; (c = in.read()) != '\n'; ) {
            if (c < 0) throw new EOFException();
            if (b.length() > 16384) throw new IOException("A line is too long.");
            if (c != '\r') b.append((char) c);
        }
        return b.toString();
    }

    private static int status(InputStream in, Map<String, String> into) throws IOException {
        String first = readLine(in);
        if (!first.startsWith("HTTP/1.1 ") || first.length() < 12) throw new IOException("No server of ours answers there.");
        int count = 0;
        for (String l; !(l = readLine(in)).isEmpty(); ) {
            if (++count > 200) throw new IOException("Too many headers.");
            int c = l.indexOf(':');
            if (c > 0) into.put(l.substring(0, c).trim().toLowerCase(Locale.ROOT), l.substring(c + 1).trim());
        }
        try { return Integer.parseInt(first.substring(9, 12)); } catch (NumberFormatException e) { throw new IOException("No server of ours answers there."); }
    }

    Answer http(String origin, String method, String path, Map<String, String> headers, byte[] body) throws IOException {
        Socket s = dial(origin, 40_000);
        try (s) {
            Map<String, String> h = new TreeMap<>(headers);
            h.put("Connection", "close");
            if (body != null) h.put("Content-Length", "" + body.length);
            OutputStream out = s.getOutputStream();
            if (closed()) throw new IOException("closed");
            head(out, origin, method, path, h);
            if (body != null) out.write(body);
            out.flush();
            DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream()));
            Map<String, String> got = new TreeMap<>();
            Answer a = new Answer();
            a.status = status(in, got);
            ByteArrayOutputStream all = new ByteArrayOutputStream();
            if ("chunked".equalsIgnoreCase(got.get("transfer-encoding"))) {
                for (int n; (n = size(readLine(in).split(";")[0].trim(), 16)) > 0; readLine(in)) copy(in, all, n);
            } else if (got.containsKey("content-length")) copy(in, all, size(got.get("content-length"), 10));
            else if (a.status != 204) for (int c; (c = in.read()) >= 0; ) { if (all.size() >= MAX) throw new IOException("The answer is too long."); all.write(c); }
            a.body = all.toByteArray();
            return a;
        } finally { release(s); }
    }

    private static int size(String text, int radix) throws IOException {
        try { int n = Integer.parseInt(text, radix); if (n >= 0 && n <= MAX) return n; } catch (NumberFormatException e) { /* Said below. */ }
        throw new IOException("The answer is too long.");
    }

    private static void copy(DataInputStream in, ByteArrayOutputStream out, int n) throws IOException {
        if (out.size() + n > MAX) throw new IOException("The answer is too long.");
        byte[] b = new byte[16384];
        while (n > 0) { int k = in.read(b, 0, Math.min(n, b.length)); if (k < 0) throw new EOFException(); out.write(b, 0, k); n -= k; }
    }

    /** A connected WebSocket. One thread reads; writes may come from another. */
    final class Wire {
        private final Socket socket;
        private final DataInputStream in;
        private final OutputStream out;
        private final SecureRandom random = new SecureRandom();
        private final int limit;
        private final BooleanSupplier live;
        private void check() throws IOException {
            if (closed() || !live.getAsBoolean()) throw new IOException("closed");
        }
        Wire(String origin, String path, Map<String, String> more, int limit, BooleanSupplier live) throws IOException {
            this.limit = limit;
            this.live = live;
            check();
            socket = dial(origin, 15_000);
            try {
                byte[] nonce = new byte[16];
                random.nextBytes(nonce);
                String key = Base64.getEncoder().encodeToString(nonce);
                Map<String, String> h = new TreeMap<>(more);
                h.put("Upgrade", "websocket"); h.put("Connection", "Upgrade"); h.put("Sec-WebSocket-Version", "13"); h.put("Sec-WebSocket-Key", key);
                out = socket.getOutputStream();
                check();
                head(out, origin, "GET", path, h);
                out.flush();
                in = new DataInputStream(new BufferedInputStream(socket.getInputStream(), 65536));
                Map<String, String> got = new TreeMap<>();
                int status = status(in, got);
                if (status != 101) throw status == 401 || status == 403 ? new Refused("It no longer lets this phone in.") : new IOException("The server did not open the connection (" + status + ").");
                byte[] want = MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII));
                if (!"websocket".equalsIgnoreCase(got.get("upgrade")) || !Base64.getEncoder().encodeToString(want).equals(got.get("sec-websocket-accept"))) throw new IOException("No server of ours answers there.");
                // The relay pings after four minutes. Machine sockets have the client's own probe.
                socket.setSoTimeout(300_000);
                check();
            } catch (java.security.NoSuchAlgorithmException e) { close(); throw new IOException(e); } catch (IOException e) { close(); throw e; }
        }

        synchronized void write(int op, byte[] data) throws IOException {
            check();
            int n = data.length, at = 0;
            byte[] f = new byte[n + 14], mask = new byte[4];
            random.nextBytes(mask);
            f[at++] = (byte) (0x80 | op);
            if (n < 126) f[at++] = (byte) (0x80 | n);
            else if (n < 65536) { f[at++] = (byte) 0xfe; f[at++] = (byte) (n >> 8); f[at++] = (byte) n; }
            else { f[at++] = (byte) 0xff; for (int s = 56; s >= 0; s -= 8) f[at++] = (byte) ((long) n >> s); }
            for (byte m : mask) f[at++] = m;
            for (int i = 0; i < n; i++) f[at + i] = (byte) (data[i] ^ mask[i & 3]);
            out.write(f, 0, at + n);
            out.flush();
        }

        /** The next text message, or null at the end. */
        byte[] next() throws IOException {
            ByteArrayOutputStream whole = null;
            while (true) {
                check();
                int b = in.readUnsignedByte(), l = in.readUnsignedByte(), op = b & 15;
                boolean end = (b & 0x80) != 0;
                if ((b & 0x70) != 0 || (l & 0x80) != 0) throw new IOException("A malformed frame.");
                long n = l == 126 ? in.readUnsignedShort() : l == 127 ? in.readLong() : l;
                if (n < 0 || n > limit || op >= 8 && (n > 125 || !end) || whole != null && whole.size() + n > limit) throw new IOException("A malformed frame.");
                byte[] data = new byte[(int) n];
                in.readFully(data);
                check();
                if (op == 8) { try { write(8, new byte[0]); } catch (IOException e) { /* It is ending anyway. */ } return null; }
                if (op == 9) { write(10, data); continue; }
                if (op == 10) continue;
                if ((op == 0) != (whole != null) || op > 2) throw new IOException("A malformed frame.");
                if (end && whole == null) return data;
                if (whole == null) whole = new ByteArrayOutputStream();
                whole.write(data, 0, data.length);
                if (end) return whole.toByteArray();
            }
        }

        void close() { release(socket); try { socket.close(); } catch (IOException ignored) { } }
    }
}
