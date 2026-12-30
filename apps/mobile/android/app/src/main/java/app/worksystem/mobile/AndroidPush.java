package app.worksystem.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.Application;
import android.app.KeyguardManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.concurrent.Executors;
import org.json.JSONObject;
import static app.worksystem.mobile.PushController.Access;

/** Only the system permission dialog, settings and notification tray are native. */
final class AndroidPush implements PushController.Device {
    static final int REQUEST = 73;
    private static AndroidPush instance;

    static synchronized AndroidPush get(Context context) throws IOException {
        if (instance == null) instance = new AndroidPush((Application) context.getApplicationContext());
        return instance;
    }

    final SessionVault vault;
    final PushController controller;
    private final Application app;
    private final NotificationManager notifications;
    private final SharedPreferences permissions;
    private final String sender;
    private volatile boolean requesting;
    volatile boolean resumed;

    private AndroidPush(Application app) throws IOException {
        this.app = app;
        vault = new SessionVault(app);
        notifications = app.getSystemService(NotificationManager.class);
        permissions = app.getSharedPreferences("notification-access", Context.MODE_PRIVATE);
        sender = FirebaseClient.sender(app);
        controller = new PushController(this, new PushServer(),
                Executors.newSingleThreadScheduledExecutor(), vault.restore());
    }

    @Override public String sender() { return sender; }

    @Override public boolean supported() {
        return sender != null && FirebaseClient.supported(app);
    }

    @Override public void persist(JSONObject session) throws Exception { vault.store(session); }

    @Override public boolean visible() {
        if (!resumed || !app.getSystemService(PowerManager.class).isInteractive()) return false;
        KeyguardManager lock = app.getSystemService(KeyguardManager.class);
        return !lock.isKeyguardLocked() && !lock.isDeviceLocked();
    }

    static String tapAction(Context app, String key) {
        // Intent identity includes the action but does not include extras.
        return app.getPackageName() + ".OPEN_NOTICE." + PushAlert.sha256(key);
    }

    @Override public void post(PushAlert alert, String key) {
        FirebaseClient.post(app, alert, key);
    }

    @Override public Iterable<String> deliveredTags() {
        var tags = new ArrayList<String>();
        for (var item : notifications.getActiveNotifications()) {
            if (item.getId() == 0 && app.getPackageName().equals(item.getPackageName())) tags.add(item.getTag());
        }
        return tags;
    }

    @Override public void cancel(String tag) { notifications.cancel(tag, 0); }

    @Override public void clearDelivered() { notifications.cancelAll(); }

    @Override public void register() throws Exception { FirebaseClient.register(); }

    @Override public void autoInit(boolean enabled) {
        if (sender != null) FirebaseClient.autoInit(enabled);
    }

    @Override public void unregister() throws Exception {
        if (sender != null) FirebaseClient.unregister();
    }

    private void channels() {
        var messages = new NotificationChannel(PushAlert.MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH);
        var quiet = new NotificationChannel(PushAlert.SILENT, "Silent messages", NotificationManager.IMPORTANCE_LOW);
        quiet.setSound(null, null);
        quiet.enableVibration(false);
        notifications.createNotificationChannels(Arrays.asList(messages, quiet));
    }

    @Override public Access access(boolean sound) {
        if (Build.VERSION.SDK_INT >= 33) {
            if (requesting) return Access.PENDING;
            if (app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return permissions.getBoolean("asked", false) ? Access.DENIED : Access.PROMPT;
            }
            if (!permissions.getBoolean("asked", false)) permissions.edit().putBoolean("asked", true).apply();
        }
        if (!notifications.areNotificationsEnabled()) return Access.DENIED;
        String id = sound ? PushAlert.MESSAGES : PushAlert.SILENT;
        if (notifications.getNotificationChannel(id) == null) channels();
        NotificationChannel channel = notifications.getNotificationChannel(id);
        return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE
                ? Access.GRANTED : Access.DENIED;
    }

    // Only called on the UI thread after push.status and a second session check.
    String prompt(Activity activity) {
        if (Build.VERSION.SDK_INT < 33 || requesting) return "pending";
        if (permissions.getBoolean("asked", false)
                || activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) return "denied";
        requesting = true;
        permissions.edit().putBoolean("asked", true).apply();
        try {
            activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST);
            return "pending";
        } catch (RuntimeException failed) {
            requesting = false;
            permissions.edit().remove("asked").apply();
            return "failed";
        }
    }

    void permissionResult() {
        requesting = false;
        controller.changed();
    }

    void settings(Activity activity) {
        activity.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, app.getPackageName()));
    }

    void tap(Intent intent) {
        if (sender == null || intent == null || intent.getData() != null
                || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        try {
            String key = intent.getStringExtra("wsTapKey");
            if (!PushBinding.uuid(key) || !tapAction(app, key).equals(intent.getAction())
                    || !app.getPackageName().equals(intent.getPackage())) return;
            intent.removeExtra("wsTapKey");
            controller.tap(key);
        } catch (RuntimeException malformed) {
            // The launcher Activity is exported. Ignore malformed external extras.
        }
    }
}
