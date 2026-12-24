package dev.bloodcode.phone;

import android.util.JsonReader;
import android.util.JsonToken;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Auth and notification responses. Keep parsing off the UI thread, reject ambiguous
 * fields and never relay parser messages (they could contain session material). */
final class Json {
    private Json() {}

    static Map<?, ?> read(byte[] raw) throws IOException {
        try (JsonReader r = new JsonReader(new InputStreamReader(new ByteArrayInputStream(raw), StandardCharsets.UTF_8))) {
            Map<?, ?> result = Directory.object(value(r, 0));
            if (r.peek() != JsonToken.END_DOCUMENT) throw new IOException("Unexpected data.");
            return result;
        } catch (IllegalStateException | NumberFormatException bad) { throw new IOException("Invalid response."); }
    }

    private static Object value(JsonReader r, int depth) throws IOException {
        if (depth > 16) throw new IOException("Excessive nesting.");
        switch (r.peek()) {
            case BEGIN_OBJECT -> {
                Map<String, Object> fields = new HashMap<>();
                r.beginObject();
                while (r.hasNext()) {
                    String key = r.nextName();
                    if (fields.containsKey(key)) throw new IOException("Repeated field.");
                    fields.put(key, value(r, depth + 1));
                }
                r.endObject();
                return fields;
            }
            case BEGIN_ARRAY -> {
                List<Object> values = new ArrayList<>();
                r.beginArray();
                while (r.hasNext()) values.add(value(r, depth + 1));
                r.endArray();
                return values;
            }
            case NUMBER -> { return r.nextLong(); }
            case BOOLEAN -> { return r.nextBoolean(); }
            case STRING -> { return r.nextString(); }
            case NULL -> { r.nextNull(); return null; }
            default -> throw new IOException("Missing value.");
        }
    }
}
