package dev.bloodcode.phone;

import java.io.IOException;
import java.util.Map;

/** One authenticated stream. A reconnect always begins with a hello, possibly at the
 * requested cursor before a run of missed events. The final hello reconciles open requests. */
final class Feed {
    private final String origin;
    private Directory directory;
    private long cursor;

    Feed(String origin) { this.origin = origin; }

    @SuppressWarnings("serial")
    private static final class Gap extends IOException {}

    // Some historical events may now belong to removed machines. Replaying the same
    // cursor can repeat that gap forever. A transport interruption can resume as usual.
    static long resume(long processed, IOException failure) {
        return failure instanceof Gap ? -1 : processed;
    }

    static final class Update {
        final long seq;
        final Directory roster;
        final Map<String, Object> hint;
        Update(long seq, Directory roster, Map<String, Object> hint) {
            this.seq = seq;
            this.roster = roster;
            this.hint = hint;
        }
    }

    /** Return null for a duplicate. Persist seq only when the receiving account has processed
     * the update. A snapshot can reset the sequence after the relay restarts. */
    Update accept(Map<?, ?> event) throws IOException {
        String tag = Directory.string(event, "t");
        long index = Directory.number(event, "seq");
        boolean hello = "hello".equals(tag);
        if (hello) directory = new Directory(origin, event);
        else {
            if (directory == null || !"thread".equals(tag)) throw new IOException("Feed has no roster.");
            if (index <= cursor) return null;
            if (index != cursor + 1) throw new Gap();
        }
        Map<String, Object> hint = directory.news(event);
        cursor = index;
        return new Update(index, hello ? directory : null, hint);
    }
}
