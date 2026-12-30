package app.worksystem.mobile;

import java.io.IOException;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import static app.worksystem.mobile.WorkspaceClient.object;

/**
 * One serial enrollment queue per installation, including refreshes when there
 * is no Activity. Never hold the session lock over network or Firebase calls.
 */
final class PushController {
    enum Access { GRANTED, DENIED, PROMPT, PENDING }

    interface Device {
        String sender();
        boolean supported();
        Access access(boolean sound);
        void persist(JSONObject session) throws Exception;
        boolean visible();
        void post(PushAlert alert, String tapKey);
        Iterable<String> deliveredTags();
        void cancel(String tag);
        void clearDelivered();
        void register() throws Exception;
        void autoInit(boolean enabled);
        void unregister() throws Exception;
    }

    static final class Unavailable extends Exception {}

    interface Server {
        void check(PushBinding target) throws Exception;
        void register(PushBinding target, JSONObject body) throws Exception;
        void unregister(PushBinding target) throws Exception;
    }

    private final Device device;
    private final Server server;
    private final ScheduledExecutorService worker;
    private PushBinding current;
    private long revision, refreshRevision;
    private CompletableFuture<String> syncing;
    private ScheduledFuture<?> retry;
    private final long callbackTimeoutMs;
    private CompletableFuture<String> awaitingFid;
    private String confirmedFid;
    private boolean confirmAfterBoundary;
    // Keep one request in memory if the Activity leaves before the server
    // replies. A passive sync on return still has to confirm this login.
    private boolean wantsPrompt;
    private Runnable listener;
    // Only the current authenticated WebView can say what is visible.
    // Never serialize this value with the enrollment or the notification.
    private String visibleView;

    PushController(Device device, Server server, ScheduledExecutorService worker, JSONObject restored) {
        this(device, server, worker, restored, 8000);
    }

    PushController(Device device, Server server, ScheduledExecutorService worker, JSONObject restored,
                   long callbackTimeoutMs) {
        this.callbackTimeoutMs = callbackTimeoutMs;
        this.device = device;
        this.server = server;
        this.worker = worker;
        current = PushBinding.restore(restored);
        confirmAfterBoundary = current != null && current.requestedRegistration && !current.enrolled;
        if (device.sender() != null && (current == null || !current.enrolled || !current.sender.equals(device.sender()))) {
            disableAutoInit();
        }
    }

    private void disableAutoInit() {
        try { device.autoInit(false); } catch (RuntimeException ignored) {}
    }

    synchronized void listen(Runnable next) {
        visibleView = null;
        listener = next;
    }

    synchronized void detach(Runnable previous) {
        if (listener == previous) {
            visibleView = null;
            listener = null;
        }
    }
    synchronized void changed() { if (listener != null) listener.run(); }

    synchronized void verify(String origin, String cookie, String workspace, String member) {
        if (current != null && (!current.sender.equals(device.sender())
                || !current.matches(origin, cookie, workspace, member))) revoke();
    }

    private void cancelRetry() {
        if (retry != null) retry.cancel(false);
        retry = null;
    }

    private void cancelRegistration() {
        if (awaitingFid != null) {
            awaitingFid.cancel(false);
            awaitingFid = null;
            confirmAfterBoundary = true;
        }
    }

    // Invalidate first, including work whose status/FID response has yet to
    // return. The serial queue orders a late registration before its removal.
    synchronized void revoke() {
        wantsPrompt = false;
        PushBinding old = current;
        if (old == null) return;
        current = null;
        visibleView = null;
        confirmedFid = null;
        cancelRegistration();
        revision++;
        cancelRetry();
        syncing = null;
        try { device.persist(old.session(false)); } catch (Exception ignored) {}
        if (!old.requestedRegistration) return;
        confirmAfterBoundary = true;
        disableAutoInit();
        device.clearDelivered();
        worker.execute(() -> {
            try { server.unregister(old); } catch (Exception ignored) {}
            try { device.unregister(); } catch (Exception ignored) {}
        });
    }

    synchronized void checkAccess() {
        if (current != null && (!current.sender.equals(device.sender())
                || (current.enrolled && device.access(current.sound) == Access.DENIED))) revoke();
    }

    synchronized boolean tap(String key) {
        if (current == null || !current.tap(device.sender(), key)) return false;
        try { device.persist(current.session(true)); } catch (Exception ignored) {}
        changed();
        return true;
    }

    // Sign-out and privacy changes take the same lock as the final OS post.
    // The data callback must never make a network request or start a refresh.
    synchronized void deliver(Map<String, String> data) {
        if (current == null) return;
        PushAlert alert = PushAlert.from(current, device.sender(), data);
        if (alert == null) return;
        boolean show = (!device.visible() || alert.outside(visibleView, data.get("wsView")))
                && device.access(PushAlert.MESSAGES.equals(alert.channel)) == Access.GRANTED;
        String key = show ? UUID.randomUUID().toString() : "";
        current.remember(alert.id, key);
        // A tap must be verifiable even if Android kills this process as
        // soon as onMessageReceived returns.
        try { device.persist(current.session(true)); } catch (Exception unavailable) { return; }
        if (show) device.post(alert, key);
    }

    synchronized Object notices(JSONObject message, String cookie) throws Exception {
        String operation = message.getString("op");
        if (current == null || !current.enrolled || !current.sender.equals(device.sender())
                || !current.matches(message.optString("origin"), cookie,
                message.optString("workspaceId"), message.optString("memberId"))) {
            return "pushDelivered".equals(operation) ? new JSONArray() : null;
        }
        switch (operation) {
            case "pushVisible":
                if (!(message.opt("view") instanceof String) || !PushAlert.validView(message.getString("view"))) {
                    throw new IllegalArgumentException();
                }
                visibleView = message.getString("view");
                return true;
            case "pushDelivered":
                var delivered = new LinkedHashSet<String>();
                for (String tag : device.deliveredTags()) {
                    String id = PushAlert.deliveredId(current.binding, tag);
                    if (id != null) delivered.add(id);
                    if (delivered.size() == 100) break;
                }
                return new JSONArray(delivered);
            case "pushOpen":
                return current.next() == null ? null : object("id", current.next());
            case "pushAck":
                if (!PushBinding.uuid(message.optString("noticeId"))) throw new IllegalArgumentException();
                if (current.acknowledge(message.getString("noticeId"))) {
                    device.persist(current.session(true));
                    if (current.next() != null) changed();
                }
                return true;
            case "pushRemove":
                JSONArray ids = message.getJSONArray("ids");
                for (int i = 0; i < ids.length(); i++) {
                    if (!PushBinding.uuid(ids.optString(i))) throw new IllegalArgumentException();
                }
                for (int i = 0; i < ids.length(); i++) {
                    String id = ids.getString(i);
                    current.remember(id, "");
                    device.cancel(PushAlert.tag(current.binding, id));
                }
                if (ids.length() > 0) device.persist(current.session(true));
                return true;
            default: throw new IllegalArgumentException();
        }
    }

    // Called on the UI thread only after a successful provider check.
    synchronized boolean takePrompt() {
        if (!wantsPrompt || current == null || !device.visible()) return false;
        wantsPrompt = false;
        return device.access(current.sound) == Access.PROMPT;
    }

    // The caller has matched both IDs against the current me.get response.
    synchronized CompletableFuture<String> sync(String origin, String cookie, String workspace, String member,
                                                  boolean previews, boolean sound, boolean explicitRetry,
                                                  boolean requestPermission) {
        if (device.sender() == null) return CompletableFuture.completedFuture("unavailable");
        verify(origin, cookie, workspace, member);
        boolean fresh = current == null;
        if (fresh) current = new PushBinding(origin, cookie, workspace, member, device.sender());
        if (requestPermission) wantsPrompt = true;
        boolean changed = fresh || current.previews != previews || current.sound != sound;
        if (current.previews && !previews) device.clearDelivered();
        current.previews = previews;
        current.sound = sound;
        if (!changed && syncing != null) return syncing;
        if (changed && (current.enrolled || retry != null)) {
            // A previous upload can still be in flight. Commit local privacy
            // choices now, before waiting behind it or suspending the app.
            try {
                device.persist(current.session(true));
            } catch (Exception unavailable) {
                revoke();
                return CompletableFuture.completedFuture("failed");
            }
        }
        if (!explicitRetry && retry != null) return CompletableFuture.completedFuture("failed");
        return start(current);
    }

    // FCM calls this on its own service thread, sometimes before register()
    // completes. Never wait for the enrollment worker or call Firebase here.
    synchronized void registered(String fid) {
        if (current == null || !current.requestedRegistration || !current.sender.equals(device.sender())) return;
        if (!PushBinding.validFid(fid)) {
            if (awaitingFid != null) awaitingFid.completeExceptionally(new IOException());
            return;
        }
        if (awaitingFid != null && awaitingFid.complete(fid)) return;

        // An unsolicited callback carries no login or request identifier. It
        // may be a rotation, a duplicate, or a delayed event for an old login.
        // Only a fresh SDK confirmation can authorize a different destination.
        PushBinding owner = current;
        long job = revision;
        worker.execute(() -> refresh(owner, job, fid));
    }

    private synchronized void refresh(PushBinding owner, long job, String fid) {
        // An installation can rotate while the first upload is in flight.
        // Check approval here, after that upload, not on the callback thread.
        if (current != owner || revision != job || !owner.enrolled) return;
        if (device.access(owner.sound) != Access.GRANTED) {
            revoke();
            changed();
            return;
        }
        if (fid.equals(confirmedFid) || retry != null || syncing != null) return;
        start(owner);
        refreshRevision = revision;
    }

    // Both a successful SDK task and its callback are required. Only this
    // serial worker waits, without holding the session lock. A failed task
    // invalidates even a callback that arrived before task completion.
    private String requestFid(PushBinding target, long job) throws Exception {
        CompletableFuture<String> reply = new CompletableFuture<>();
        synchronized (this) {
            if (current != target || revision != job) throw new IOException();
            if (device.access(target.sound) != Access.GRANTED) return null;
            awaitingFid = reply;
        }
        boolean received = false;
        try {
            device.register();
            String fid = reply.get(callbackTimeoutMs, TimeUnit.MILLISECONDS);
            received = true;
            return fid;
        } finally {
            synchronized (this) {
                if (awaitingFid == reply) awaitingFid = null;
                if (!received) confirmAfterBoundary = true;
            }
        }
    }

    private CompletableFuture<String> start(PushBinding target) {
        cancelRetry();
        cancelRegistration();
        long job = ++revision;
        CompletableFuture<String> result = new CompletableFuture<>();
        syncing = result;
        worker.execute(() -> run(target, job, result, 0));
        return result;
    }

    private void run(PushBinding target, long job, CompletableFuture<String> result, int attempt) {
        String state;
        try {
            state = enroll(target, job);
        } catch (Unavailable unsupported) {
            state = "unavailable";
        } catch (Exception failure) {
            state = "failed";
        }
        synchronized (this) {
            if (job != revision) {
                state = "pending";
            } else {
                syncing = null;
                retry = null;
                if (state.equals("denied") || state.equals("unavailable")) {
                    revoke();
                } else if (state.equals("failed") && attempt < 3) {
                    retry = worker.schedule(() -> run(target, job, result, attempt + 1),
                            2L << (2 * attempt), TimeUnit.SECONDS);
                }
                if (attempt > 0 && !state.equals("failed") && job != refreshRevision) changed();
            }
        }
        result.complete(state);
    }

    private String enroll(PushBinding target, long job) throws Exception {
        synchronized (this) {
            if (job != revision) return "pending";
            if (!target.enrolled) device.persist(target.session(true));
            if (device.access(target.sound) == Access.DENIED) return "denied";
        }
        if (!device.supported()) return "unavailable";
        server.check(target);
        boolean confirm;
        synchronized (this) {
            if (job != revision) return "pending";
            switch (device.access(target.sound)) {
                case DENIED: return "denied";
                case PROMPT: return "prompt";
                case PENDING: return "pending";
                default: wantsPrompt = false; break;
            }
            if (!target.requestedRegistration) {
                target.requestedRegistration = true;
                device.persist(target.session(true));
            }
            confirm = confirmAfterBoundary;
        }
        String fid = requestFid(target, job);
        if (fid == null) return "denied";
        // A late callback can overlap a new login or a timed-out request.
        // At those boundaries require two matching, explicit SDK results.
        if (confirm) {
            String second = requestFid(target, job);
            if (second == null) return "denied";
            if (!fid.equals(second)) throw new IOException();
        }
        JSONObject body;
        synchronized (this) {
            if (job != revision) return "pending";
            if (device.access(target.sound) != Access.GRANTED) return "denied";
            confirmAfterBoundary = false;
            if (job == refreshRevision && fid.equals(confirmedFid)) return "active";
            body = target.registration(fid);
        }
        server.register(target, body);
        synchronized (this) {
            if (job != revision) return "pending";
            if (device.access(target.sound) != Access.GRANTED) return "denied";
            target.enrolled = true;
            device.persist(target.session(true));
            confirmedFid = fid;
            device.autoInit(true);
            if (job == refreshRevision) changed();
            return "active";
        }
    }
}
