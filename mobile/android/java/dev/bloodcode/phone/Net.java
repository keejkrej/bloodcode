package dev.bloodcode.phone;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

/**
 * HTTP and a WebSocket over plain sockets, to this network only. Android has no WebSocket, and its
 * switch for unencrypted HTTP knows names, not address ranges; so that switch stays off for the
 * whole app, and this class checks the address it is about to use and then uses exactly that one.
 */
final class Net {
    static final int MAX = 64 << 20;
    private Net() {}

    static final class Refused extends IOException { Refused(String why) { super(why); } }
    static final class Answer { int status; byte[] body; }

    /** Private, link-local and Tailscale addresses, and the phone itself. */
    static boolean isLocal(InetAddress a) {
        byte[] b = a.getAddress();
        if (a instanceof Inet6Address) return a.isLoopbackAddress() || a.isLinkLocalAddress() || (b[0] & 0xfe) == 0xfc;
        return a.isLoopbackAddress() || a.isSiteLocalAddress() || a.isLinkLocalAddress() || ((b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64);
    }

    private static Socket dial(String origin, int readMs) throws IOException {
        if (!origin.startsWith("http://")) throw new Refused("This is not a local address.");
        String at = origin.substring(7);
        int cut = at.lastIndexOf(':');
        String host = at.substring(0, cut);
        if (host.startsWith("[")) host = host.substring(1, host.length() - 1);
        InetAddress a = InetAddress.getByName(host);
        if (!isLocal(a)) throw new Refused("This address is not on your own network.");
        Socket s = new Socket();
        try {
            s.setTcpNoDelay(true);
            s.connect(new InetSocketAddress(a, Integer.parseInt(at.substring(cut + 1))), 8000);
            s.setSoTimeout(readMs);
            return s;
        } catch (IOException e) { s.close(); throw e; }
    }

    private static void head(OutputStream out, String origin, String method, String path, Map<String, String> headers) throws IOException {
        StringBuilder b = new StringBuilder(method).append(' ').append(line(path)).append(" HTTP/1.1\r\nHost: ").append(origin.substring(7)).append("\r\n");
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
        if (!first.startsWith("HTTP/1.1 ") || first.length() < 12) throw new IOException("That is not a T3 server.");
        int count = 0;
        for (String l; !(l = readLine(in)).isEmpty(); ) {
            if (++count > 200) throw new IOException("Too many headers.");
            int c = l.indexOf(':');
            if (c > 0) into.put(l.substring(0, c).trim().toLowerCase(Locale.ROOT), l.substring(c + 1).trim());
        }
        try { return Integer.parseInt(first.substring(9, 12)); } catch (NumberFormatException e) { throw new IOException("That is not a T3 server."); }
    }

    static Answer http(String origin, String method, String path, Map<String, String> headers, byte[] body) throws IOException {
        try (Socket s = dial(origin, 30_000)) {
            Map<String, String> h = new TreeMap<>(headers);
            h.put("Connection", "close");
            if (body != null) h.put("Content-Length", "" + body.length);
            OutputStream out = s.getOutputStream();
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
        }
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
    static final class Wire {
        private final Socket socket;
        private final DataInputStream in;
        private final OutputStream out;
        private final SecureRandom random = new SecureRandom();

        Wire(String origin, String path) throws IOException {
            socket = dial(origin, 15_000);
            try {
                byte[] nonce = new byte[16];
                random.nextBytes(nonce);
                String key = Base64.getEncoder().encodeToString(nonce);
                Map<String, String> h = new TreeMap<>();
                h.put("Upgrade", "websocket"); h.put("Connection", "Upgrade"); h.put("Sec-WebSocket-Version", "13"); h.put("Sec-WebSocket-Key", key);
                out = socket.getOutputStream();
                head(out, origin, "GET", path, h);
                out.flush();
                in = new DataInputStream(new BufferedInputStream(socket.getInputStream(), 65536));
                Map<String, String> got = new TreeMap<>();
                int status = status(in, got);
                if (status != 101) throw status == 401 || status == 403 ? new Refused("This phone is not paired any more. Disconnect it in the settings and pair it again.") : new IOException("The server did not open the connection (" + status + ").");
                byte[] want = MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII));
                if (!Base64.getEncoder().encodeToString(want).equals(got.get("sec-websocket-accept"))) throw new IOException("That is not a T3 server.");
                socket.setSoTimeout(0); // The app itself notices when nothing answers.
            } catch (java.security.NoSuchAlgorithmException e) { socket.close(); throw new IOException(e); } catch (IOException e) { socket.close(); throw e; }
        }

        synchronized void write(int op, byte[] data) throws IOException {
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
                int b = in.readUnsignedByte(), l = in.readUnsignedByte(), op = b & 15;
                boolean end = (b & 0x80) != 0;
                if ((b & 0x70) != 0 || (l & 0x80) != 0) throw new IOException("A malformed frame.");
                long n = l == 126 ? in.readUnsignedShort() : l == 127 ? in.readLong() : l;
                if (n < 0 || n > MAX || op >= 8 && (n > 125 || !end) || whole != null && whole.size() + n > MAX) throw new IOException("A malformed frame.");
                byte[] data = new byte[(int) n];
                in.readFully(data);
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

        void close() { try { socket.close(); } catch (IOException e) { /* It is closed. */ } }
    }
}
