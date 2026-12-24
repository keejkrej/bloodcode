package dev.bloodcode.phone;

import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Runs the Android app's own network code on this computer, against a server: see check.sh. */
final class NetCheck {
    private static int failed;
    private static void check(String what, boolean ok) { if (!ok) failed++; System.out.println((ok ? "ok   " : "FAIL ") + what); }
    private static String field(byte[] json, String name) {
        Matcher m = Pattern.compile("\"" + name + "\":\"([^\"]+)\"").matcher(new String(json, StandardCharsets.UTF_8));
        return m.find() ? m.group(1) : "";
    }
    private static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }

    public static void main(String[] args) throws Exception {
        String origin = args[0], code = args[1];
        for (String a : new String[] {"10.1.2.3", "172.16.0.1", "172.31.9.9", "192.168.1.2", "169.254.1.1", "100.64.0.1", "127.0.0.1", "::1", "fd00::1", "fe80::1"}) check(a + " is local", Net.isLocal(InetAddress.getByName(a)));
        for (String a : new String[] {"8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1", "11.0.0.1", "0.0.0.0", "2001:4860:4860::8888", "::ffff:8.8.8.8"}) check(a + " is not", !Net.isLocal(InetAddress.getByName(a)));
        try { Net.http("http://8.8.8.8:80", "GET", "/", Map.of(), null); check("nothing is sent beyond the network", false); } catch (Net.Refused e) { check("nothing is sent beyond the network", true); }

        Map<String, String> form = Map.of("Content-Type", "application/x-www-form-urlencoded");
        String body = "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange&subject_token=" + code
            + "&subject_token_type=urn%3At3%3Aparams%3Aoauth%3Atoken-type%3Aenvironment-bootstrap&requested_token_type=urn%3Aietf%3Aparams%3Aoauth%3Atoken-type%3Aaccess_token&client_device_type=mobile&client_label=check";
        Net.Answer a = Net.http(origin, "POST", "/oauth/token", form, utf8(body));
        String token = field(a.body, "access_token");
        check("the code gives a credential", a.status == 200 && !token.isEmpty());
        a = Net.http(origin, "POST", "/oauth/token", form, utf8(body));
        check("but only once (" + a.status + ")", a.status >= 400 && a.status < 500);
        a = Net.http(origin, "POST", "/api/auth/websocket-ticket/rpc", Map.of("Authorization", "Bearer wrong"), new byte[0]);
        check("a wrong credential is refused (" + a.status + ")", a.status == 401 || a.status == 403);
        a = Net.http(origin, "POST", "/api/auth/websocket-ticket/rpc", Map.of("Authorization", "Bearer " + token), new byte[0]);
        String ticket = field(a.body, "ticket");
        check("the credential gives a ticket", a.status == 200 && !ticket.isEmpty());
        try { new Net.Wire(origin, "/ws?orchestrationProtocol=2&frameParts=1&wsTicket=wrong").close(); check("a wrong ticket opens nothing", false); } catch (Net.Refused e) { check("a wrong ticket opens nothing", true); }

        Net.Wire w = new Net.Wire(origin, "/ws?orchestrationProtocol=2&frameParts=1&wsTicket=" + java.net.URLEncoder.encode(ticket, "UTF-8"));
        w.write(1, utf8("{\"_tag\":\"Request\",\"id\":\"1\",\"tag\":\"server.getConfig\",\"payload\":{},\"headers\":[]}"));
        StringBuilder got = new StringBuilder();
        for (byte[] m; got.indexOf("\"Exit\"") < 0 && (m = w.next()) != null; ) got.append(new String(m, StandardCharsets.UTF_8));
        check("the socket answers a call (" + got.length() + " characters)", got.indexOf("\"Exit\"") >= 0);
        w.close();
        System.exit(failed == 0 ? 0 : 1);
    }
}
