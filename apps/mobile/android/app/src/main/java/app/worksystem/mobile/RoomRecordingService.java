package app.worksystem.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Binder;
import android.os.Build;
import android.os.IBinder;

/** Only the visible, authenticated Activity can bind and promote this service.
 * An intent can pause an existing recording, never start or resume one. */
public final class RoomRecordingService extends Service {
    private static final String CHANNEL = "in-person-recording";
    private static final int NOTICE = 8472;
    private Runnable pause;

    final class Local extends Binder {
        RoomRecordingService owner() { return RoomRecordingService.this; }
    }

    @Override public IBinder onBind(Intent intent) { return new Local(); }

    void promote(Runnable onPause) {
        if (pause != null) throw new IllegalStateException();
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Microphone recording",
                NotificationManager.IMPORTANCE_LOW));
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        var open = PendingIntent.getActivity(this, NOTICE, new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags);
        var action = PendingIntent.getService(this, NOTICE, new Intent(this, RoomRecordingService.class)
                .setAction("pause"), flags);
        var builder = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("Work System is recording")
                .setContentText("Return to Work System to finish.")
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true)
                .addAction(new Notification.Action.Builder(null, "Pause", action).build());
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        if (Build.VERSION.SDK_INT >= 30) {
            startForeground(NOTICE, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(NOTICE, builder.build());
        }
        pause = onPause;
    }

    boolean visible() {
        var manager = getSystemService(NotificationManager.class);
        var channel = manager.getNotificationChannel(CHANNEL);
        return manager.areNotificationsEnabled() && channel != null &&
                channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    void finishRecording() {
        pause = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "pause".equals(intent.getAction()) && pause != null) pause.run();
        if (pause == null) stopSelf(startId);
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        if (pause != null) pause.run();
        super.onDestroy();
    }
}
