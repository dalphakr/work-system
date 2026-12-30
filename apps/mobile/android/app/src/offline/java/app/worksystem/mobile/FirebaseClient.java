package app.worksystem.mobile;

import android.content.Context;

/** Builds without matching client configuration do not include Google services. */
final class FirebaseClient {
    private FirebaseClient() {}
    static String sender(Context app) { return null; }
    static boolean supported(Context app) { return false; }
    static void post(Context app, PushAlert alert, String key) {}
    static void register() { throw new IllegalStateException(); }
    static void autoInit(boolean enabled) {}
    static void unregister() {}
}
