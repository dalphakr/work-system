package app.worksystem.mobile;

import android.annotation.SuppressLint;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.IOException;

// This lint check only recognizes the legacy callback, which is disabled
// by firebase_messaging_installation_id_enabled. FID mode uses onRegistered.
@SuppressLint("MissingFirebaseInstanceTokenRefresh")
public final class WorkspaceMessagingService extends FirebaseMessagingService {
    @Override public void onRegistered(String installationId) {
        try {
            AndroidPush.get(this).controller.registered(installationId);
        } catch (IOException | SecurityException unavailable) {
            // No readable enrollment. The next authenticated sync can retry.
        }
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        // Data-only delivery also runs with no Activity. Finish posting on
        // this callback thread using just the encrypted local enrollment.
        try {
            AndroidPush.get(this).controller.deliver(message.getData());
        } catch (IOException | SecurityException unavailable) {
            // No readable enrollment or permission to post.
        }
    }
}
