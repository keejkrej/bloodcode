package dev.bloodcode.phone;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** The relay names a machine by its DNS label. The client scopes everything, including
 * notifications, by the server's environment id. Only the authenticated roster links the two. */
final class Directory {
    static final class Machine {
        final String label, id, name, url;
        final boolean online;
        Machine(String relay, Map<?, ?> row) throws IOException {
            label = string(row, "id");
            String environment = string(row, "environmentId");
            name = string(row, "name");
            url = string(row, "url");
            new Net.Place(url);
            // A machine must have its own host under the configured relay.
            if (!label.matches("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?") || name.length() > 512
                || !url.equals("https://" + label + "." + relay.substring(8))
                || !environment.matches("[a-zA-Z0-9._-]{0,128}") || !(row.get("online") instanceof Boolean))
                throw new IOException("Unexpected machine address or identity.");
            // The very first announcement may precede the server's handshake.
            id = environment.isEmpty() ? "pending-" + label : environment;
            online = !environment.isEmpty() && Boolean.TRUE.equals(row.get("online"));
        }
        boolean sameRoute(Machine m) { return m != null && id.equals(m.id) && url.equals(m.url) && label.equals(m.label); }
    }

    final List<Machine> machines = new ArrayList<>();
    final String revision;
    private final Map<String, Machine> byLabel = new HashMap<>(), byId = new HashMap<>();

    Directory(String relay, Map<?, ?> json) throws IOException {
        new Net.Place(relay);
        revision = json.get("revision") instanceof String ? (String) json.get("revision") : "";
        if (!(json.get("machines") instanceof List<?> rows) || rows.size() > 256) throw new IOException("Invalid machine list.");
        for (Object value : rows) {
            Machine m = new Machine(relay, object(value));
            if (byLabel.put(m.label, m) != null || byId.put(m.id, m) != null)
                throw new IOException("Ambiguous machine identity.");
            machines.add(m);
        }
    }

    Machine find(String id) { return byId.get(id); }

    static Map<?, ?> object(Object value) throws IOException {
        if (value instanceof Map<?, ?> map) return map;
        throw new IOException("Expected an object.");
    }

    static String string(Map<?, ?> map, String field) throws IOException {
        if (map.get(field) instanceof String value) return value;
        throw new IOException("Missing field.");
    }

    static long number(Map<?, ?> map, String field) throws IOException {
        Object value = map.get(field);
        if (value instanceof Number n && n.doubleValue() == n.longValue() && n.longValue() >= 0) return n.longValue();
        throw new IOException("Expected a number.");
    }

    List<Map<String, Object>> roster() {
        List<Map<String, Object>> list = new ArrayList<>();
        for (Machine m : machines) {
            Map<String, Object> row = new HashMap<>();
            row.put("id", m.id);
            row.put("name", m.name);
            row.put("urls", Collections.singletonList(m.url));
            row.put("sealed", true);
            row.put("account", true);
            list.add(row);
        }
        return list;
    }

    private Map<String, Object> thread(Map<?, ?> message) throws IOException {
        Machine m = byLabel.get(string(message, "machine"));
        String id = string(message, "thread");
        if (m == null || !id.matches("[A-Za-z0-9._:%-]{1,256}")) return null;
        Map<String, Object> item = new HashMap<>();
        item.put("machine", m.id);
        item.put("thread", id);
        return item;
    }

    /** Only content-free hints travel on the feed. Anything displayed or answered is read
     * from the named machine. A reconnect's hello also clears obsolete requests. */
    Map<String, Object> news(Map<?, ?> event) throws IOException {
        String kind = string(event, "t");
        Map<String, Object> out;
        if ("hello".equals(kind)) {
            if (!(event.get("open") instanceof List<?> requests) || requests.size() > 12_800) throw new IOException("Invalid feed.");
            List<Map<String, Object>> open = new ArrayList<>();
            for (Object value : requests) {
                Map<String, Object> item = thread(object(value));
                if (item != null) open.add(item);
            }
            out = new HashMap<>();
            out.put("open", open);
        } else if ("thread".equals(kind)) {
            out = thread(event);
            String what = string(event, "what");
            if (out == null || !what.matches("asks|clear|done|failed")) return null;
            out.put("what", what);
        } else return null;
        out.put("t", kind);
        return out;
    }
}
