package dev.bloodcode.phone;

import java.util.ArrayDeque;
import java.util.Iterator;

/** Notification intents can arrive before the account, its roster or the activity.
 * Keep each action until its own prerequisites are met. Only used on the main thread. */
final class NoticeQueue {
    static final class Action {
        final String machine, thread, reply;
        final long expires;
        Action(String machine, String thread, String reply, long now) {
            this.machine = machine;
            this.thread = thread;
            this.reply = reply; // null for a tap
            this.expires = now + 40_000;
        }

        // REPLIED reserves 0 for a fresh reply from a legacy host and 1 for an expired one.
        // Time spent restoring the account or waiting for the roster counts against the limit.
        long remaining(long now) { return Math.max(1, Math.min(40_000, expires - now)); }
    }

    /** The shared client checks the request against the live command. The notification
     * must also be able to display all of it without clipping or hidden instructions. */
    static boolean approval(boolean complete, String request, String text) {
        String title = "Command approval\n";
        if (!complete || request.isEmpty() || !text.startsWith(title)) return false;
        String command = text.substring(title.length());
        if (command.isEmpty() || !command.equals(command.trim()) || command.length() > 80 || command.endsWith("...")) return false;
        for (int i = 0; i < command.length(); i++) {
            char c = command.charAt(i);
            // Review multiline, directional or visually ambiguous text inside the thread.
            if (c < ' ' || c > '~') return false;
        }
        return true;
    }

    private final ArrayDeque<Action> actions = new ArrayDeque<>();

    void add(Action action) { actions.addLast(action); }
    boolean contains(Action action) { return actions.contains(action); }
    void clear() { actions.clear(); }
    void removed(String machine) { actions.removeIf(action -> action.machine.equals(machine)); }

    /** A tap awaits an activity. It must not hold up answers from the service. */
    Action next(boolean visible) {
        for (Iterator<Action> it = actions.iterator(); it.hasNext();) {
            Action action = it.next();
            if (visible || action.reply != null) {
                it.remove();
                return action;
            }
        }
        return null;
    }
}
