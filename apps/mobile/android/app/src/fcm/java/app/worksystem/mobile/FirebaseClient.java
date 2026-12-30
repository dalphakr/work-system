package app.worksystem.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.TimeUnit;

final class FirebaseClient {
    private FirebaseClient() {}

    static String sender(Context app) {
        try {
            var options = FirebaseApp.getInstance().getOptions();
            if (!app.getString(R.string.project_id).equals(options.getProjectId())
                    || !app.getString(R.string.google_app_id).equals(options.getApplicationId())
                    || !app.getString(R.string.google_api_key).equals(options.getApiKey())
                    || !app.getString(R.string.gcm_defaultSenderId).equals(options.getGcmSenderId())) return null;
            return options.getGcmSenderId();
        } catch (IllegalStateException unavailable) {
            return null;
        }
    }

    static boolean supported(Context app) {
        return GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(app)
                == ConnectionResult.SUCCESS;
    }

    static void post(Context app, PushAlert alert, String key) {
        if (Build.VERSION.SDK_INT >= 33 && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return;
        Intent open = new Intent(app, MainActivity.class)
                .setPackage(app.getPackageName()).setAction(AndroidPush.tapAction(app, key))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("wsTapKey", key);
        PendingIntent tap = PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_IMMUTABLE
                | PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_CANCEL_CURRENT);
        Notification publicVersion = new Notification.Builder(app, alert.channel)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(PushAlert.TITLE).setContentText(PushAlert.BODY).build();
        Notification notification = new Notification.Builder(app, alert.channel)
                .setSmallIcon(R.drawable.ic_notification)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setContentTitle(alert.title).setContentText(alert.body)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(publicVersion)
                .setContentIntent(tap).setAutoCancel(true).setOnlyAlertOnce(true).build();
        app.getSystemService(NotificationManager.class).notify(PushAlert.tag(alert.binding, alert.id), 0, notification);
    }

    // Only the serial enrollment worker waits for SDK tasks. The separate
    // registration callback supplies the FID, even on a cache hit.
    static void register() throws Exception {
        Tasks.await(FirebaseMessaging.getInstance().register(), 12, TimeUnit.SECONDS);
    }

    static void autoInit(boolean enabled) {
        FirebaseMessaging client = FirebaseMessaging.getInstance();
        if (client.isAutoInitEnabled() != enabled) client.setAutoInitEnabled(enabled);
    }

    static void unregister() throws Exception {
        Tasks.await(FirebaseMessaging.getInstance().unregister(), 8, TimeUnit.SECONDS);
    }
}
