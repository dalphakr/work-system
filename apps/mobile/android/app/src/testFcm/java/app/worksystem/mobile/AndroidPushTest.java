package app.worksystem.mobile;

import static app.worksystem.mobile.WorkspaceClient.object;
import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.Manifest;
import android.app.Application;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.os.PowerManager;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.util.ReflectionHelpers;

/** The real service, provider options, channels and OS notification objects.
 * Use only a fake local vault. No registration requests, network, or device are needed. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 33, shadows = AndroidPushTest.Vault.class, instrumentedPackages = "app.worksystem.mobile")
public class AndroidPushTest {
    @Implements(value = SessionVault.class, isInAndroidSdk = false)
    public static class Vault {
        static JSONObject saved;
        @Implementation protected JSONObject restore() { return saved; }
        @Implementation protected void store(JSONObject session) { saved = session; }
    }

    private Application app;
    private NotificationManager tray;
    private PushBinding login;
    private WorkspaceMessagingService service;
    private final String first = UUID.randomUUID().toString(), second = UUID.randomUUID().toString();

    @Before public void setup() {
        app = RuntimeEnvironment.getApplication();
        if (FirebaseApp.getApps(app).isEmpty()) FirebaseApp.initializeApp(app);
        assertNotNull(FirebaseClient.sender(app));
        tray = app.getSystemService(NotificationManager.class);
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS);
        shadowOf(app.getSystemService(PowerManager.class)).setIsInteractive(true);
        shadowOf(app.getSystemService(KeyguardManager.class)).setKeyguardLocked(false);
        shadowOf(app.getSystemService(KeyguardManager.class)).setIsDeviceLocked(false);
        login = new PushBinding("https://fixture.test", "session=fake", UUID.randomUUID().toString(),
                "member", FirebaseClient.sender(app));
        login.enrolled = login.requestedRegistration = true;
        login.previews = login.sound = true;
        Vault.saved = login.session(true);
        coldStart();
    }

    private void coldStart() {
        ReflectionHelpers.setStaticField(AndroidPush.class, "instance", null);
        service = Robolectric.buildService(WorkspaceMessagingService.class).create().get();
    }

    private void receive(String id) {
        RemoteMessage message = new RemoteMessage.Builder("fixture")
                .setData(Map.of("wsBinding", login.binding, "wsNoticeId", id,
                        "wsTitle", "Member", "wsBody", "Private text", "wsChannel", PushAlert.MESSAGES))
                .build();
        service.onMessageReceived(message);
    }

    private Object notices(String op) throws Exception {
        return AndroidPush.get(app).controller.notices(object("op", op, "memberId", login.member,
                "workspaceId", login.workspace, "origin", login.origin), login.cookie);
    }

    @Test public void fidModeIsOptedInAndAnUnboundCallbackCannotStartEnrollment() throws Exception {
        var metadata = app.getPackageManager().getApplicationInfo(
                app.getPackageName(), android.content.pm.PackageManager.GET_META_DATA).metaData;
        assertTrue(metadata.getBoolean("firebase_messaging_installation_id_enabled"));
        assertFalse(metadata.getBoolean("firebase_messaging_auto_init_enabled", true));
        Vault.saved = new JSONObject();
        service.onRegistered("c2345678901234567890_-");
        assertEquals(0, Vault.saved.length());
        assertNull(notices("pushOpen"));
    }

    @Test public void coldDeliveryCreatesPrivateNotificationAndOneTimeIntents() throws Exception {
        receive(first);
        assertEquals(1, tray.getActiveNotifications().length);
        Notification one = tray.getActiveNotifications()[0].getNotification();
        assertEquals(PushAlert.MESSAGES, one.getChannelId());
        assertEquals("Member", one.extras.getString(Notification.EXTRA_TITLE));
        assertEquals("Private text", one.extras.getString(Notification.EXTRA_TEXT));
        assertEquals(Notification.VISIBILITY_PRIVATE, one.visibility);
        assertEquals(PushAlert.BODY, one.publicVersion.extras.getString(Notification.EXTRA_TEXT));
        assertEquals(R.drawable.ic_notification, one.getSmallIcon().getResId());
        assertTrue(one.contentIntent.isImmutable());
        Intent open = shadowOf(one.contentIntent).getSavedIntent();
        assertEquals(MainActivity.class.getName(), open.getComponent().getClassName());
        assertEquals(1, open.getExtras().size());
        assertTrue(open.hasExtra("wsTapKey"));
        assertFalse(open.getAction().contains(first));
        assertFalse(open.getAction().contains(login.binding));
        assertNull(open.getData());
        assertFalse(Vault.saved.toString().contains("Private text"));
        coldStart();
        receive(first);
        receive(second);
        assertEquals(2, tray.getActiveNotifications().length);
        assertNotEquals(one.contentIntent,
                shadowOf(tray).getNotification(PushAlert.tag(login.binding, second), 0).contentIntent);
        AndroidPush bridge = AndroidPush.get(app);
        bridge.tap(new Intent(open).setAction(Intent.ACTION_MAIN));
        bridge.tap(new Intent(open).putExtra("wsTapKey", second));
        bridge.tap(new Intent(open).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY));
        assertNull(notices("pushOpen"));
        bridge.tap(new Intent(open));
        assertEquals(first, ((JSONObject) notices("pushOpen")).getString("id"));
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void smallIconRendersAsMonochromeWithTransparentSpace() {
        receive(first);
        var badge = tray.getActiveNotifications()[0].getNotification().getSmallIcon().loadDrawable(app);
        Bitmap bitmap = Bitmap.createBitmap(40, 40, Bitmap.Config.ARGB_8888);
        badge.setBounds(0, 0, 40, 40);
        badge.draw(new Canvas(bitmap));
        assertEquals(Color.TRANSPARENT, bitmap.getPixel(0, 0));
        assertEquals(Color.WHITE, bitmap.getPixel(20, 5));
        assertEquals(Color.TRANSPARENT, bitmap.getPixel(20, 12));
        assertEquals(Color.WHITE, bitmap.getPixel(20, 19));
        assertEquals(Color.WHITE, bitmap.getPixel(20, 35));
    }

    @Test public void pausedLockedAndScreenOffPostButVisibleUnlockedDoesNot() throws Exception {
        AndroidPush bridge = AndroidPush.get(app);
        bridge.resumed = true;
        receive(first);
        assertEquals(0, tray.getActiveNotifications().length);
        shadowOf(app.getSystemService(KeyguardManager.class)).setKeyguardLocked(true);
        receive(second);
        assertEquals(1, tray.getActiveNotifications().length);
        shadowOf(app.getSystemService(KeyguardManager.class)).setKeyguardLocked(false);
        shadowOf(app.getSystemService(PowerManager.class)).setIsInteractive(false);
        receive(UUID.randomUUID().toString());
        assertEquals(2, tray.getActiveNotifications().length);
        bridge.resumed = false;
        shadowOf(app.getSystemService(PowerManager.class)).setIsInteractive(true);
        receive(UUID.randomUUID().toString());
        assertEquals(3, tray.getActiveNotifications().length);
    }

    @Test public void deniedOrUnboundInstallNeverPostsOrPromptsOnDelivery() throws Exception {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS);
        receive(first);
        assertEquals(0, tray.getActiveNotifications().length);
        assertEquals(PushController.Access.PROMPT, AndroidPush.get(app).access(true));
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS);
        Vault.saved = new JSONObject();
        coldStart();
        receive(second);
        assertEquals(0, tray.getActiveNotifications().length);
        assertEquals("[]", notices("pushDelivered").toString());
    }

    @Test public void localPrivacyAndSilenceOverrideStaleServerSettings() throws Exception {
        login.sound = login.previews = false;
        Vault.saved = login.session(true);
        receive(first);
        assertEquals(1, tray.getActiveNotifications().length);
        Notification one = tray.getActiveNotifications()[0].getNotification();
        assertEquals(PushAlert.SILENT, one.getChannelId());
        assertNull(tray.getNotificationChannel(PushAlert.SILENT).getSound());
        assertEquals(PushAlert.TITLE, one.extras.getString(Notification.EXTRA_TITLE));
        assertEquals(PushAlert.BODY, one.extras.getString(Notification.EXTRA_TEXT));
        assertEquals(first, ((JSONArray) notices("pushDelivered")).getString(0));
    }

    @Test @Config(sdk = 28)
    public void preRuntimePermissionAndroidRespectsTheSystemSwitch() throws Exception {
        shadowOf(tray).setNotificationsEnabled(false);
        receive(first);
        assertEquals(PushController.Access.DENIED, AndroidPush.get(app).access(true));
        assertEquals(0, tray.getActiveNotifications().length);
        shadowOf(tray).setNotificationsEnabled(true);
        receive(second);
        assertEquals(1, tray.getActiveNotifications().length);
        assertNotNull(tray.getNotificationChannel(PushAlert.MESSAGES).getSound());
    }

    @Test public void removingAReadNoticeInvalidatesItsIntentAndLeavesOtherNoticesAlone() throws Exception {
        receive(first);
        receive(second);
        AndroidPush bridge = AndroidPush.get(app);
        Notification one = shadowOf(tray).getNotification(PushAlert.tag(login.binding, first), 0);
        Intent stale = shadowOf(one.contentIntent).getSavedIntent();
        JSONObject remove = object("op", "pushRemove", "memberId", login.member,
                "workspaceId", login.workspace, "origin", login.origin, "ids", new JSONArray().put(first));
        assertNull(bridge.controller.notices(remove, "session=other"));
        assertEquals(2, tray.getActiveNotifications().length);
        assertEquals(true, bridge.controller.notices(remove, login.cookie));
        assertEquals(1, tray.getActiveNotifications().length);
        bridge.tap(stale);
        assertNull(notices("pushOpen"));
        assertEquals(second, ((JSONArray) notices("pushDelivered")).getString(0));
    }

    @Test public void visibleThreadSuppressesItsOwnRepliesButAnotherThreadPostsAnOpaqueTap() throws Exception {
        login.previews = false;
        Vault.saved = login.session(true);
        AndroidPush bridge = AndroidPush.get(app);
        bridge.resumed = true;
        assertTrue(bridge.visible());
        String view = "thread:current-source";
        assertEquals(true, bridge.controller.notices(object("op", "pushVisible", "memberId", login.member,
                "workspaceId", login.workspace, "origin", login.origin, "view", view), login.cookie));
        for (String id : new String[]{first, second}) {
            String destination = first.equals(id) ? view : "thread:other-source";
            String digest = PushAlert.sha256(id + "\n" + destination);
            var message = new RemoteMessage.Builder("fixture").setData(Map.of(
                    "wsBinding", login.binding, "wsNoticeId", id, "wsView", digest,
                    "wsTitle", "Member", "wsBody", "Private text", "wsChannel", PushAlert.MESSAGES)).build();
            service.onMessageReceived(message);
        }
        assertEquals(1, tray.getActiveNotifications().length);
        Notification alert = shadowOf(tray).getNotification(PushAlert.tag(login.binding, second), 0);
        assertEquals(PushAlert.TITLE, alert.extras.getString(Notification.EXTRA_TITLE));
        assertEquals(PushAlert.BODY, alert.extras.getString(Notification.EXTRA_TEXT));
        Intent action = shadowOf(alert.contentIntent).getSavedIntent();
        assertEquals(1, action.getExtras().size());
        for (String raw : new String[]{first, second, login.binding, view, "other-source", "Private text"}) {
            assertFalse(action.toString().contains(raw));
            assertFalse(action.getExtras().toString().contains(raw));
        }
        assertFalse(Vault.saved.toString().contains("current-source"));
        coldStart();
        AndroidPush.get(app).tap(action);
        assertEquals(second, ((JSONObject) notices("pushOpen")).getString("id"));
    }
}
