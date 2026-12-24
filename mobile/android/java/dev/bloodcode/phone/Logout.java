package dev.bloodcode.phone;

/** A committed marker replaces the signed-in preference before any network wait.
 * After a shutdown, startup must finish the same cleanup before loading any account.
 * The encrypted token and original key are used only to end this grant. */
final class Logout {
    static final String MARKER = "ending";
    static final String LOCAL_ERROR = "Could not confirm removal of the local sign-in. Restart Bloodcode to retry.";
    static final String REMOTE_ERROR = "Signed out here. Could not confirm sign-out on the relay. Check Devices on the relay.";
    static final String EXPIRED = "The relay ended this session. Please sign in again.";

    interface Local {
        boolean mark(String origin);
        boolean erase();
        boolean finish();
    }

    private Logout() {}

    static boolean remembered(String origin, String previous, String ending) {
        return ending == null && !origin.isEmpty() && origin.equals(previous);
    }

    static String run(Local local, Relay relay, boolean explicit, Net net) {
        relay.retire();
        boolean marked = local.mark(explicit ? relay.origin : "");
        // If that write failed, remove secrets immediately. Never risk restoring
        // an active session after waiting for the network.
        boolean revoked = explicit && marked && relay.revoke(net);
        if (!local.erase() || !local.finish()) return LOCAL_ERROR;
        if (!explicit) return EXPIRED;
        return revoked ? "" : REMOTE_ERROR;
    }
}
