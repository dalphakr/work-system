package app.worksystem.mobile;

import static app.worksystem.mobile.WorkspaceClient.object;
import static org.junit.Assert.*;

import java.io.IOException;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;

public class PushControllerTest {
    private static final String ORIGIN = "https://workspace.test";
    private static final String COOKIE = "session=first";
    private static final String WORKSPACE = "f02b0c43-4c5b-40f7-92e1-276959c10f8d";
    private static final String MEMBER = "member-a";
    private static final String FIRST = "063c1b51-cc43-4b97-9c37-ce4c441ea70e";
    private static final String SECOND = "13eab484-e927-7bc5-8cb5-b7f0710f5d17";
    private static final String FID = "c2345678901234567890_-";
    private static final String ROTATED = "d2345678901234567890_-";
    private boolean holdBackoff;
    private final List<Long> delays = new ArrayList<>();
    private final ScheduledThreadPoolExecutor worker = new ScheduledThreadPoolExecutor(1) {
        @Override public ScheduledFuture<?> schedule(Runnable task, long delay, TimeUnit unit) {
            if (delay > 0) delays.add(unit.toSeconds(delay));
            return super.schedule(task, holdBackoff && delay > 0 ? 1 : 0, TimeUnit.DAYS);
        }
    };
    private final Device device = new Device();
    private final Server server = new Server();
    private PushController controller = new PushController(device, server, worker, new JSONObject());

    private class Device implements PushController.Device {
        String fid = FID, sender = "123456789012";
        PushController.Access access = PushController.Access.GRANTED;
        JSONObject saved;
        int registrations, clears, resets;
        boolean autoInit, emitCallback = true, sdkFailure;
        Runnable activationHook = () -> {};
        boolean supported = true, visible;
        List<String> tags = new ArrayList<>();
        Map<String, String> keys = new HashMap<>();
        List<PushAlert> posts = new ArrayList<>();
        public boolean visible() { return visible; }
        public void post(PushAlert alert, String key) {
            posts.add(alert);
            tags.add(PushAlert.tag(alert.binding, alert.id));
            keys.put(PushAlert.tag(alert.binding, alert.id), key);
        }
        public Iterable<String> deliveredTags() { return tags; }
        List<String> canceled = new ArrayList<>();
        Runnable registrationHook = () -> {};
        public String sender() { return sender; }
        public boolean supported() { return supported; }
        public PushController.Access access(boolean sound) { return access; }
        public void persist(JSONObject session) throws Exception { saved = new JSONObject(session.toString()); }
        public void clearDelivered() { clears++; tags.clear(); }
        public void cancel(String tag) { canceled.add(tag); tags.remove(tag); }
        public void register() throws Exception {
            registrations++;
            registrationHook.run();
            if (emitCallback) controller.registered(fid);
            if (sdkFailure) throw new IOException();
        }
        public void autoInit(boolean enabled) {
            autoInit = enabled;
            if (enabled) activationHook.run();
        }
        public void unregister() { resets++; }
    }

    private static class Server implements PushController.Server {
        List<JSONObject> writes = new ArrayList<>();
        List<PushBinding> removed = new ArrayList<>();
        boolean unsupported;
        int checks, failures;
        Runnable registerHook = () -> {};
        public void check(PushBinding target) throws Exception {
            checks++;
            if (unsupported) throw new PushController.Unavailable();
            if (failures-- > 0) throw new IOException();
        }
        public void register(PushBinding target, JSONObject body) {
            registerHook.run();
            writes.add(body);
        }
        public void unregister(PushBinding target) { removed.add(target); }
    }

    @After public void stop() { worker.shutdownNow(); }

    private void drain() throws Exception { worker.submit(() -> {}).get(3, TimeUnit.SECONDS); }

    private String sync(boolean previews, boolean sound) throws Exception {
        return controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, previews, sound, false, false).get(3, TimeUnit.SECONDS);
    }

    private String enroll() throws Exception {
        assertEquals("active", sync(true, true));
        return server.writes.get(0).getString("binding");
    }

    private JSONObject scoped(String op) {
        return object("op", op, "id", "bridge.42", "memberId", MEMBER, "workspaceId", WORKSPACE, "origin", ORIGIN);
    }

    private static Map<String, String> message(String nonce, String id) {
        var data = new HashMap<String, String>();
        data.put("wsBinding", nonce);
        data.put("wsNoticeId", id);
        data.put("wsTitle", "Member");
        data.put("wsBody", "Private content");
        data.put("wsChannel", PushAlert.MESSAGES);
        return data;
    }

    private boolean tap(String nonce, String id) {
        return controller.tap(device.keys.get(PushAlert.tag(nonce, id)));
    }

    private String next() throws Exception {
        JSONObject tap = (JSONObject) controller.notices(scoped("pushOpen"), COOKIE);
        return tap == null ? null : tap.getString("id");
    }

    @Test public void absentConfigOldServerAndNoPlayServicesNeverRegisterWithFirebase() throws Exception {
        device.sender = null;
        assertEquals("unavailable", sync(true, true));
        assertEquals(0, server.checks);
        device.sender = "123456789012";
        device.supported = false;
        assertEquals("unavailable", sync(true, true));
        assertEquals(0, server.checks);
        device.supported = true;
        device.access = PushController.Access.PROMPT;
        server.unsupported = true;
        assertEquals("unavailable", sync(true, true));
        assertEquals(1, server.checks);
        server.unsupported = false;
        assertEquals("prompt", sync(true, true));
        assertEquals(2, server.checks);
        device.access = PushController.Access.DENIED;
        assertEquals("denied", sync(true, true));
        drain();
        assertEquals(0, device.registrations);
        assertTrue(server.writes.isEmpty());
        assertTrue(server.removed.isEmpty());
    }

    @Test public void onlyTheSameLoginCanResumeAnUnshownPrompt() throws Exception {
        device.access = PushController.Access.PROMPT;
        device.visible = false;
        assertEquals("prompt", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER,
                true, true, false, true).get(3, TimeUnit.SECONDS));
        assertFalse(controller.takePrompt());
        device.visible = true;
        assertEquals("prompt", sync(false, true));
        assertTrue(controller.takePrompt());
        assertFalse(controller.takePrompt());

        assertEquals("prompt", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER,
                true, true, false, true).get(3, TimeUnit.SECONDS));
        assertEquals("prompt", controller.sync(ORIGIN, "session=other", WORKSPACE,
                "other", true, true, false, false).get(3, TimeUnit.SECONDS));
        assertFalse(controller.takePrompt());

        server.unsupported = true;
        assertEquals("unavailable", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER,
                true, true, false, true).get(3, TimeUnit.SECONDS));
        server.unsupported = false;
        assertEquals("prompt", sync(true, true));
        assertFalse(controller.takePrompt());
        device.access = PushController.Access.DENIED;
        assertEquals("denied", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER,
                true, true, false, true).get(3, TimeUnit.SECONDS));
        assertFalse(controller.takePrompt());
        assertEquals(0, device.registrations);
    }

    @Test public void stableAcrossSettingsRotationAndProcessDeathWithoutPersistingFids() throws Exception {
        String nonce = enroll();
        assertTrue(PushBinding.uuid(nonce));
        assertEquals('4', nonce.charAt(14));
        assertEquals("active", sync(false, false));
        assertEquals(1, device.clears);
        assertFalse(device.saved.toString().contains(device.fid));
        controller = new PushController(device, server, worker, device.saved);
        device.fid = ROTATED;
        controller.registered(ROTATED);
        drain();
        drain();
        assertFalse(device.saved.toString().contains(device.fid));
        JSONObject body = server.writes.get(2);
        assertEquals("android", body.getString("platform"));
        assertEquals("production", body.getString("environment"));
        assertEquals(device.fid, body.getString("fid"));
        assertEquals(nonce, body.getString("binding"));
        assertEquals(MEMBER, body.getString("memberId"));
        assertEquals(WORKSPACE, body.getString("workspaceId"));
        assertEquals(7, body.length());
        JSONObject prefs = body.getJSONObject("preferences");
        assertFalse(prefs.getBoolean("previews"));
        assertFalse(prefs.getBoolean("sound"));
        assertFalse(prefs.getBoolean("quietHours"));
        assertEquals(0, prefs.getLong("pauseUntil"));
        assertEquals("22:00", prefs.getString("quietStart"));
        assertEquals("08:00", prefs.getString("quietEnd"));
        assertEquals(ZoneId.systemDefault().getId(), prefs.getString("timeZone"));
    }

    @Test public void completedTaskWaitsForTheServiceCallbackBeforeUploading() throws Exception {
        device.emitCallback = false;
        var requested = new CountDownLatch(1);
        device.registrationHook = requested::countDown;
        server.registerHook = () -> assertFalse(device.autoInit);
        var sync = controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, true, true, false, false);
        assertTrue(requested.await(2, TimeUnit.SECONDS));
        assertFalse(sync.isDone());
        assertTrue(server.writes.isEmpty());
        assertFalse(device.autoInit);
        controller.registered(FID);
        assertEquals("active", sync.get(3, TimeUnit.SECONDS));
        assertTrue(device.autoInit);
        assertEquals(FID, server.writes.get(0).getString("fid"));
        assertFalse(server.writes.get(0).has("token"));
    }

    @Test public void callbackBeforeAFailedTaskIsDiscardedAndInvalidFidsNeverUpload() throws Exception {
        holdBackoff = true;
        device.sdkFailure = true;
        assertEquals("failed", sync(false, false));
        assertFalse(device.autoInit);
        assertTrue(server.writes.isEmpty());
        device.sdkFailure = false;
        device.fid = "bad value";
        assertEquals("failed", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, false, false, true, false).get());
        assertFalse(device.autoInit);
        assertTrue(server.writes.isEmpty());
        device.fid = ROTATED;
        assertEquals("active", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, false, false, true, false).get());
        assertEquals(1, server.writes.size());
        assertEquals(ROTATED, server.writes.get(0).getString("fid"));
    }

    @Test public void missingCallbackTimesOutAndALateIdCannotCompleteANewerRequest() throws Exception {
        holdBackoff = true;
        controller = new PushController(device, server, worker, new JSONObject(), 40);
        device.emitCallback = false;
        assertEquals("failed", sync(true, true));
        assertEquals(List.of(2L), delays);
        controller.registered(FID);
        assertFalse(device.autoInit);
        assertTrue(server.writes.isEmpty());
        device.emitCallback = true;
        device.fid = ROTATED;
        assertEquals("active", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, true, true, true, false).get());
        assertEquals(1, server.writes.size());
        assertEquals(ROTATED, server.writes.get(0).getString("fid"));
    }

    @Test public void sameIdFromAutoInitOrExplicitRefreshCannotStartARegistrationLoop() throws Exception {
        AtomicInteger events = new AtomicInteger();
        controller.listen(events::incrementAndGet);
        device.activationHook = () -> controller.registered(device.fid);
        String binding = enroll();
        for (int i = 0; i < 6; i++) controller.registered(FID);
        drain();
        assertEquals(1, device.registrations);
        assertEquals(1, server.writes.size());
        assertEquals(0, events.get());
        // A manual preference refresh still uploads the same FID.
        assertEquals("active", sync(false, false));
        drain();
        assertEquals(2, device.registrations);
        assertEquals(2, server.writes.size());
        assertEquals(binding, server.writes.get(1).getString("binding"));
        assertFalse(server.writes.get(1).getJSONObject("preferences").getBoolean("previews"));
        device.fid = ROTATED;
        controller.registered(ROTATED);
        controller.registered(ROTATED);
        drain();
        drain();
        drain();
        assertEquals(3, device.registrations);
        assertEquals(3, server.writes.size());
        assertEquals(ROTATED, server.writes.get(2).getString("fid"));
        assertEquals(1, events.get());
    }

    @Test public void rotationDuringFirstUploadRunsOnceAfterApproval() throws Exception {
        var once = new AtomicInteger();
        server.registerHook = () -> {
            if (once.getAndIncrement() != 0) return;
            assertFalse(device.autoInit);
            device.fid = ROTATED;
            controller.registered(ROTATED);
            controller.registered(ROTATED);
        };
        String binding = enroll();
        drain();
        drain();
        assertTrue(device.autoInit);
        assertEquals(2, server.writes.size());
        assertEquals(2, device.registrations);
        assertEquals(FID, server.writes.get(0).getString("fid"));
        assertEquals(ROTATED, server.writes.get(1).getString("fid"));
        assertEquals(binding, server.writes.get(1).getString("binding"));
    }

    @Test public void staleCallbackDuringAnotherLoginCannotChangeItsDestination() throws Exception {
        holdBackoff = true;
        String firstBinding = enroll();
        controller.revoke();
        controller.registered(FID);
        drain();
        assertFalse(device.autoInit);
        assertEquals(1, device.resets);
        device.fid = ROTATED;
        device.registrationHook = () -> {
            if (device.registrations == 2) controller.registered(FID);
        };
        assertEquals("failed", controller.sync(ORIGIN, "session=second", WORKSPACE,
                "second", true, true, false, false).get(3, TimeUnit.SECONDS));
        assertEquals(1, server.writes.size());
        assertFalse(device.autoInit);
        assertEquals("active", controller.sync(ORIGIN, "session=second", WORKSPACE,
                "second", true, true, true, false).get(3, TimeUnit.SECONDS));
        controller.registered(FID);
        drain();
        drain();
        assertEquals(2, server.writes.size());
        assertEquals(ROTATED, server.writes.get(1).getString("fid"));
        assertNotEquals(firstBinding, server.writes.get(1).getString("binding"));
        assertEquals("second", server.writes.get(1).getString("memberId"));
    }

    @Test public void losingPermissionDuringRegistrationOrAfterwardStopsAutoInit() throws Exception {
        device.registrationHook = () -> device.access = PushController.Access.DENIED;
        assertEquals("denied", sync(true, false));
        drain();
        assertFalse(device.autoInit);
        assertEquals(1, device.resets);
        assertTrue(server.writes.isEmpty());
        device.access = PushController.Access.GRANTED;
        device.registrationHook = () -> {};
        enroll();
        assertTrue(device.autoInit);
        device.access = PushController.Access.DENIED;
        controller.registered(FID);
        drain();
        drain();
        controller.registered(ROTATED);
        drain();
        assertFalse(device.autoInit);
        assertEquals(2, device.resets);
        assertEquals(1, server.writes.size());
        assertNull(PushBinding.restore(device.saved));
    }

    @Test public void missingOrUnauthenticatedRestoredSessionCannotAcceptCallbacks() throws Exception {
        enroll();
        JSONObject restored = device.saved;
        restored.put("cookie", "");
        controller = new PushController(device, server, worker, restored);
        assertFalse(device.autoInit);
        controller.registered(ROTATED);
        drain();
        assertEquals(1, device.registrations);
        assertEquals(1, server.writes.size());
    }

    @Test public void coldThenWarmTapWaitsForMatchingAcknowledgmentAndSurvivesRestore() throws Exception {
        String nonce = enroll();
        controller.deliver(message(nonce, FIRST));
        controller = new PushController(device, server, worker, device.saved);
        assertFalse(controller.tap(SECOND));
        assertFalse(controller.tap(null));
        assertTrue(tap(nonce, FIRST));
        assertFalse(tap(nonce, FIRST));
        var events = new AtomicInteger();
        controller.listen(events::incrementAndGet);
        controller.deliver(message(nonce, SECOND));
        assertTrue(tap(nonce, SECOND));
        assertEquals(FIRST, next());
        assertEquals(FIRST, next());
        assertNull(controller.notices(scoped("pushOpen"), "session=other"));
        assertNull(controller.notices(scoped("pushOpen").put("memberId", "other"), COOKIE));
        assertNull(controller.notices(scoped("pushOpen").put("origin", ORIGIN + ".other"), COOKIE));
        assertNull(controller.notices(scoped("pushOpen").put("workspaceId", SECOND), COOKIE));
        assertEquals(true, controller.notices(scoped("pushAck").put("noticeId", SECOND), COOKIE));
        assertEquals(FIRST, next());
        assertEquals(true, controller.notices(scoped("pushAck").put("noticeId", FIRST), COOKIE));
        assertEquals(2, events.get());
        controller = new PushController(device, server, worker, device.saved);
        assertEquals(SECOND, next());
        assertFalse(tap(nonce, FIRST));
        assertEquals(true, controller.notices(scoped("pushAck").put("noticeId", SECOND), COOKIE));
        assertNull(next());
        assertFalse(tap(nonce, FIRST));
        assertFalse(tap(nonce, SECOND));
    }

    @Test public void invalidOrUnscopedRoutingCannotReadOrDismissOtherNotices() throws Exception {
        String nonce = enroll();
        for (String bad : new String[]{null, "", FIRST.toUpperCase(), "1-2-3-4-5", "https://other.test", FIRST + "\n"}) {
            assertFalse(tap(nonce, bad));
            assertFalse(tap(bad, FIRST));
            controller.deliver(message(nonce, bad));
        }
        assertTrue(device.posts.isEmpty());
        assertFalse(tap(SECOND, FIRST));
        JSONObject remove = scoped("pushRemove").put("ids", new JSONArray().put(FIRST).put("bad"));
        assertThrows(IllegalArgumentException.class, () -> controller.notices(remove, COOKIE));
        assertTrue(device.canceled.isEmpty());
        remove.put("ids", new JSONArray().put(FIRST).put(SECOND));
        assertNull(controller.notices(remove, "other"));
        assertTrue(device.canceled.isEmpty());
        assertEquals(true, controller.notices(remove, COOKIE));
        assertEquals(List.of(PushAlert.tag(nonce, FIRST), PushAlert.tag(nonce, SECOND)), device.canceled);
        controller.deliver(message(nonce, FIRST));
        assertTrue(device.posts.isEmpty());
    }

    @Test public void signOutDropsQueuedWorkWhileAwaitingTheFid() throws Exception {
        device.registrationHook = controller::revoke;
        assertEquals("pending", sync(true, true));
        drain();
        assertTrue(server.writes.isEmpty());
        assertNull(PushBinding.restore(device.saved));
        assertEquals(1, device.resets);
        controller.registered(ROTATED);
        drain();
        assertFalse(device.autoInit);
    }

    @Test public void switchingDuringRegistrationRetiresOldCookieAndNeverReusesItsBinding() throws Exception {
        var started = new CountDownLatch(1);
        var finish = new CountDownLatch(1);
        server.registerHook = () -> {
            started.countDown();
            try { finish.await(3, TimeUnit.SECONDS); } catch (InterruptedException e) { throw new AssertionError(e); }
        };
        var previous = controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, true, true, false, false);
        assertTrue(started.await(3, TimeUnit.SECONDS));
        var next = controller.sync("http://server.local:8080", "session=second", SECOND, "other", false, false, false, false);
        finish.countDown();
        assertEquals("pending", previous.get(3, TimeUnit.SECONDS));
        assertEquals("active", next.get(3, TimeUnit.SECONDS));
        PushBinding old = server.removed.get(0);
        assertEquals(ORIGIN, old.origin);
        assertEquals(COOKIE, old.cookie);
        assertEquals(server.writes.get(0).getString("binding"), old.binding);
        assertNotEquals(old.binding, server.writes.get(1).getString("binding"));
        assertFalse(tap(old.binding, FIRST));
        assertEquals("session=second", device.saved.getString("cookie"));
    }

    @Test public void permissionLossClearsDeliveredAndPendingAndStopsRefresh() throws Exception {
        String nonce = enroll();
        controller.deliver(message(nonce, FIRST));
        assertTrue(tap(nonce, FIRST));
        device.access = PushController.Access.DENIED;
        controller.checkAccess();
        drain();
        assertNull(next());
        assertEquals(1, device.clears);
        assertEquals(1, device.resets);
        assertEquals(nonce, server.removed.get(0).binding);
        assertFalse(tap(nonce, FIRST));
        controller.deliver(message(nonce, FIRST));
        controller.registered(ROTATED);
        drain();
        assertFalse(device.autoInit);
        device.access = PushController.Access.GRANTED;
        assertEquals("active", sync(true, true));
        assertNotEquals(nonce, server.writes.get(1).getString("binding"));
    }

    @Test public void settingsChangedDuringRefreshAreDurableBeforeTheOlderRequestReturns() throws Exception {
        String nonce = enroll();
        var started = new CountDownLatch(1);
        var finish = new CountDownLatch(1);
        server.registerHook = () -> {
            started.countDown();
            try { finish.await(3, TimeUnit.SECONDS); } catch (InterruptedException e) { throw new AssertionError(e); }
        };
        var first = controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, true, true, false, false);
        assertTrue(started.await(3, TimeUnit.SECONDS));
        assertSame(first, controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, true, true, false, false));
        var latest = controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, false, false, false, false);
        PushBinding persisted = PushBinding.restore(device.saved);
        assertEquals(nonce, persisted.binding);
        assertFalse(persisted.previews);
        assertFalse(persisted.sound);
        finish.countDown();
        assertEquals("pending", first.get(3, TimeUnit.SECONDS));
        assertEquals("active", latest.get(3, TimeUnit.SECONDS));
        assertEquals(3, server.writes.size());
        assertFalse(server.writes.get(2).getJSONObject("preferences").getBoolean("previews"));
    }

    @Test public void wrongProjectOrRevokedMembershipInvalidatesAnEarlierEnrollment() throws Exception {
        String nonce = enroll();
        controller.deliver(message(nonce, FIRST));
        assertTrue(tap(nonce, FIRST));
        server.unsupported = true;
        assertEquals("unavailable", sync(false, true));
        drain();
        assertEquals(1, device.registrations);
        assertEquals(1, device.resets);
        assertNull(PushBinding.restore(device.saved));
        assertNull(next());
        assertFalse(tap(nonce, SECOND));
        controller.deliver(message(nonce, SECOND));
        server.unsupported = false;
        assertEquals("active", sync(false, true));
        String replacement = server.writes.get(1).getString("binding");
        assertNotEquals(nonce, replacement);
        device.sender = "987654321";
        controller = new PushController(device, server, worker, device.saved);
        controller.checkAccess();
        drain();
        assertFalse(tap(replacement, FIRST));
        assertEquals(2, server.removed.size());
    }

    @Test public void offlinePreferenceChangeImmediatelyRedactsQueuedPreviewAndUsesBoundedBackoff() throws Exception {
        String nonce = enroll();
        controller.deliver(message(nonce, FIRST));
        assertEquals("Private content", device.posts.get(0).body);
        assertEquals(PushAlert.MESSAGES, device.posts.get(0).channel);
        assertFalse(device.saved.toString().contains("Private content"));
        server.failures = 99;
        assertEquals("failed", sync(false, false));
        for (int i = 0; i < 4; i++) drain();
        assertEquals(List.of(2L, 8L, 32L), delays);
        assertEquals(5, server.checks);
        assertEquals(1, server.writes.size());
        controller = new PushController(device, server, worker, device.saved);
        controller.deliver(message(nonce, SECOND));
        assertEquals(2, device.posts.size());
        PushAlert alert = device.posts.get(1);
        assertEquals(PushAlert.TITLE, alert.title);
        assertEquals(PushAlert.BODY, alert.body);
        assertEquals(PushAlert.SILENT, alert.channel);
        assertEquals(SECOND, alert.id);
        assertEquals(nonce, alert.binding);
    }

    @Test public void onlyExplicitRetryInterruptsBackoffAndUsesLatestSettings() throws Exception {
        holdBackoff = true;
        enroll();
        server.failures = 1;
        assertEquals("failed", sync(true, true));
        assertEquals("failed", sync(true, true));
        assertEquals("failed", sync(false, false));
        controller.registered(ROTATED);
        drain();
        assertEquals(2, server.checks);
        assertEquals(List.of(2L), delays);
        assertEquals("active", controller.sync(ORIGIN, COOKIE, WORKSPACE, MEMBER, false, false, true, false).get());
        assertEquals(3, server.checks);
        assertEquals(2, server.writes.size());
        assertFalse(server.writes.get(1).getJSONObject("preferences").getBoolean("previews"));
        assertFalse(server.writes.get(1).getJSONObject("preferences").getBoolean("sound"));
        worker.purge();
        assertTrue(worker.getQueue().isEmpty());
    }

    @Test public void onlyMatchingDeliveredIdsAreListedAndRemoved() throws Exception {
        assertEquals("[]", controller.notices(scoped("pushDelivered"), COOKIE).toString());
        String nonce = enroll();
        device.tags.add(null);
        device.tags.add(PushAlert.tag(SECOND, FIRST));
        device.tags.add(PushAlert.tag(nonce, "invalid"));
        controller.deliver(message(nonce, FIRST));
        device.tags.add(PushAlert.tag(nonce, FIRST));
        assertEquals(new JSONArray().put(FIRST).toString(),
                controller.notices(scoped("pushDelivered"), COOKIE).toString());
        assertEquals("[]", controller.notices(scoped("pushDelivered"), "wrong").toString());
        assertEquals("[]", controller.notices(scoped("pushDelivered").put("memberId", "wrong"), COOKIE).toString());
        assertEquals("[]", controller.notices(scoped("pushDelivered").put("origin", ORIGIN + ".other"), COOKIE).toString());
        assertEquals("[]", controller.notices(scoped("pushDelivered").put("workspaceId", SECOND), COOKIE).toString());
        for (int i = 0; i < 110; i++) device.tags.add(PushAlert.tag(nonce, UUID.randomUUID().toString()));
        JSONArray listed = (JSONArray) controller.notices(scoped("pushDelivered"), COOKIE);
        assertEquals(100, listed.length());
        for (int i = 0; i < listed.length(); i++) assertTrue(PushBinding.uuid(listed.getString(i)));
        controller.notices(scoped("pushRemove").put("ids", new JSONArray().put(FIRST)), COOKIE);
        assertFalse(tap(nonce, FIRST));
        assertTrue(device.tags.contains(PushAlert.tag(SECOND, FIRST)));
    }

    @Test public void bootstrapDoesNotFetchAndDuplicatesAndForegroundCannotRealert() throws Exception {
        String nonce = enroll();
        device.visible = true;
        controller.deliver(message(nonce, FIRST));
        device.visible = false;
        controller.deliver(message(nonce, FIRST));
        assertTrue(device.posts.isEmpty());
        var invalid = message(nonce, SECOND);
        invalid.put("wsChannel", "arbitrary-channel");
        controller.deliver(invalid);
        assertTrue(device.posts.isEmpty());
        var silent = message(nonce, SECOND);
        silent.put("wsChannel", PushAlert.SILENT);
        controller.deliver(silent);
        controller = new PushController(device, server, worker, device.saved);
        controller.deliver(silent);
        assertEquals(1, device.posts.size());
        assertEquals(PushAlert.SILENT, device.posts.get(0).channel);
        device.access = PushController.Access.DENIED;
        controller.deliver(message(nonce, UUID.randomUUID().toString()));
        assertEquals(1, device.posts.size());
        assertEquals(1, server.checks);
        assertEquals(1, server.writes.size());
        assertTrue(server.removed.isEmpty());
        assertEquals(1, device.registrations);

        PushBinding restored = PushBinding.restore(device.saved);
        String last = null;
        for (int i = 0; i < 300; i++) {
            last = UUID.randomUUID().toString();
            restored.remember(last, "");
        }
        assertTrue(restored.seen(last));
        assertTrue(restored.tap(device.sender, device.keys.get(PushAlert.tag(nonce, SECOND))));
    }

    private void route(String nonce, String id, String view) {
        var data = message(nonce, id);
        data.put("wsView", PushAlert.sha256(id + "\n" + view));
        controller.deliver(data);
    }

    @Test public void foregroundMatchesTheServerDigestForEachNoticeAndVisibleRoute() throws Exception {
        String nonce = enroll();
        device.visible = true;
        String showing = "thread:서울-event";
        assertEquals(true, controller.notices(scoped("pushVisible").put("view", showing), COOKIE));
        // Independent UTF-8 vectors for two notices in the same thread.
        var one = message(nonce, FIRST);
        one.put("wsView", "81b006e31c4b413aea61904a52a24cc72d1712e4227d4f6c5b8d6a233fa5223b");
        var two = message(nonce, SECOND);
        two.put("wsView", "f9a8b49542209f687d56878e35e83cba7ca961b9679a4f87e0ff2385f2bb9a22");
        controller.deliver(one);
        controller.deliver(two);
        assertTrue(device.posts.isEmpty());
        route(nonce, UUID.randomUUID().toString(), "channel:서울-event");
        route(nonce, UUID.randomUUID().toString(), "thread:other");
        assertEquals(2, device.posts.size());
        assertFalse(device.saved.toString().contains("서울-event"));
        assertFalse(device.saved.toString().contains(one.get("wsView")));
        assertEquals(true, controller.notices(scoped("pushVisible").put("view", "channel:work"), COOKIE));
        route(nonce, UUID.randomUUID().toString(), "channel:work");
        assertEquals(2, device.posts.size());
        route(nonce, UUID.randomUUID().toString(), "channel:other");
        assertEquals(3, device.posts.size());
        assertEquals(true, controller.notices(scoped("pushVisible").put("view", ""), COOKIE));
        route(nonce, UUID.randomUUID().toString(), "channel:work");
        assertEquals(4, device.posts.size());
        assertEquals(1, server.checks);
    }

    @Test public void unknownStaleAndMalformedViewsCannotCauseForegroundAlerts() throws Exception {
        var empty = scoped("pushVisible").put("view", "");
        assertNull(controller.notices(empty, COOKIE));
        String nonce = enroll();
        device.visible = true;
        assertNull(controller.notices(empty, "other"));
        for (String field : List.of("memberId", "origin", "workspaceId")) {
            assertNull(controller.notices(scoped("pushVisible").put("view", "").put(field, SECOND), COOKIE));
        }
        for (Object invalid : List.of(false, "channel:", "thread:bad\npath", "other:123", "thread:" + "a".repeat(201))) {
            assertThrows(IllegalArgumentException.class, () ->
                    controller.notices(scoped("pushVisible").put("view", invalid), COOKIE));
        }
        route(nonce, FIRST, "channel:work");
        assertEquals(true, controller.notices(empty, COOKIE));
        controller.deliver(message(nonce, SECOND));
        for (String bad : List.of("", "not a digest", "F".repeat(64))) {
            var data = message(nonce, UUID.randomUUID().toString());
            data.put("wsView", bad);
            controller.deliver(data);
        }
        assertTrue(device.posts.isEmpty());
        device.visible = false;
        controller.deliver(message(nonce, UUID.randomUUID().toString()));
        assertEquals(1, device.posts.size());
    }

    @Test public void sameViewInBackgroundStillAlertsAndColdOrForeignSessionCannotReuseVisibility() throws Exception {
        String nonce = enroll();
        String view = "thread:visible";
        assertEquals(true, controller.notices(scoped("pushVisible").put("view", view), COOKIE));
        route(nonce, FIRST, view);
        String previousKey = device.keys.get(PushAlert.tag(nonce, FIRST));
        assertTrue(PushBinding.uuid(previousKey));
        controller = new PushController(device, server, worker, device.saved);
        device.visible = true;
        route(nonce, SECOND, "thread:different");
        assertEquals(1, device.posts.size());
        assertEquals(true, controller.notices(scoped("pushVisible").put("view", ""), COOKIE));
        assertEquals("active", controller.sync(ORIGIN, "session=other", WORKSPACE,
                "another", false, true, false, false).get(3, TimeUnit.SECONDS));
        String replacement = server.writes.get(1).getString("binding");
        assertFalse(controller.tap(previousKey));
        route(nonce, UUID.randomUUID().toString(), "channel:old");
        route(replacement, UUID.randomUUID().toString(), "channel:new");
        assertEquals(1, device.posts.size());
        assertNull(controller.notices(scoped("pushVisible").put("view", ""), COOKIE));
        JSONObject now = scoped("pushVisible").put("memberId", "another").put("view", view);
        assertEquals(true, controller.notices(now, "session=other"));
        route(replacement, UUID.randomUUID().toString(), "channel:new");
        assertEquals(2, device.posts.size());
        assertEquals(PushAlert.TITLE, device.posts.get(1).title);
        assertEquals(PushAlert.BODY, device.posts.get(1).body);
        controller.listen(() -> {});
        route(replacement, UUID.randomUUID().toString(), "channel:new");
        assertEquals(2, device.posts.size());
    }
}
