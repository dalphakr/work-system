package app.worksystem.mobile;

import android.content.Context;
import android.content.pm.PackageManager;
import android.util.Base64;
import android.webkit.WebResourceResponse;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import okhttp3.Call;
import okhttp3.Cookie;
import okhttp3.ConnectionPool;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

/** Only bundled controls can ask the host to use a workspace session. */
final class WorkspaceClient {
    private final OkHttpClient client = new OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(true)
            .connectTimeout(12, TimeUnit.SECONDS).readTimeout(75, TimeUnit.SECONDS)
            .pingInterval(25, TimeUnit.SECONDS).build();
    private final SessionVault vault;
    final AndroidPush push;
    private final Runnable pushChanged;
    private String verifiedWorkspace, verifiedMember;
    private int recordingEpoch;
    private Runnable recordingChanged;
    private boolean signingOut;
    private final Set<String> allowed = new HashSet<>();
    private final Set<String> queued = ConcurrentHashMap.newKeySet();
    private final ConcurrentHashMap<String,Call> requests = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String,MediaTransfer> transfers = new ConcurrentHashMap<>();
    // Commands without a deduplication key must never be replayed. Don't give
    // them a pooled connection that may already be closed by a mobile proxy.
    private final OkHttpClient oneShot = client.newBuilder()
            .retryOnConnectionFailure(false)
            .connectionPool(new ConnectionPool(0, 1, TimeUnit.SECONDS))
            .build();
    private final Consumer<JSONObject> send;
    private WebSocket socket;
    private String origin;
    private final boolean hasCamera;
    private String cookie;
    private int generation;
    private boolean closed;

    WorkspaceClient(Context context, Consumer<JSONObject> send) throws Exception {
        this.send = send;
        hasCamera = context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
        push = AndroidPush.get(context);
        vault = push.vault;
        pushChanged = () -> send.accept(object("event", "pushChanged"));
        try (InputStream stream = context.getAssets().open("commands.json");
                java.util.Scanner scanner = new java.util.Scanner(stream, "UTF-8")) {
            JSONArray commands = new JSONArray(scanner.useDelimiter("\\A").next());
            for (int i = 0; i < commands.length(); i++) allowed.add(commands.getString(i));
        }
        JSONObject last = vault.restore();
        origin = last.optString("origin", "");
        if (!origin.isEmpty()) WorkspaceOrigin.validate(origin, true);
        cookie = last.optString("cookie", "");
        push.controller.listen(pushChanged);
    }

    static JSONObject object(Object... pairs) {
        JSONObject value = new JSONObject();
        try {
            for (int i = 0; i < pairs.length; i += 2) {
                value.put((String)pairs[i], pairs[i+1] == null ? JSONObject.NULL : pairs[i+1]);
            }
        } catch (JSONException impossible) { throw new IllegalArgumentException(impossible); }
        return value;
    }

    synchronized void observeRecordingSession(Runnable changed) {
        recordingChanged = changed;
    }

    private void invalidateRecording() {
        recordingEpoch++;
        if (recordingChanged != null) recordingChanged.run();
    }

    synchronized int recordingSession() {
        return closed || signingOut || cookie.isEmpty() || verifiedWorkspace == null ? -1 : recordingEpoch;
    }

    synchronized RoomVault.Owner recordingOwner() {
        return recordingSession() < 0 ? null : new RoomVault.Owner(origin, verifiedWorkspace, verifiedMember, recordingEpoch);
    }

    private void forgetEnrollment() {
        invalidateRecording();
        verifiedWorkspace = null;
        verifiedMember = null;
        push.controller.revoke();
    }

    private void verifyIdentity(Object data) {
        JSONObject identity = data instanceof JSONObject ? (JSONObject) data : null;
        JSONObject workspace = identity == null ? null : identity.optJSONObject("workspace");
        JSONObject member = identity == null ? null : identity.optJSONObject("member");
        if (cookie.isEmpty() || workspace == null || member == null || !Boolean.TRUE.equals(member.opt("active"))
                || !(workspace.opt("id") instanceof String) || !(member.opt("id") instanceof String)
                || !PushBinding.validIdentity(workspace.optString("id"), member.optString("id"))) {
            forgetEnrollment();
            return;
        }
        if (!workspace.optString("id").equals(verifiedWorkspace) || !member.optString("id").equals(verifiedMember)) {
            invalidateRecording();
        }
        verifiedWorkspace = workspace.optString("id");
        verifiedMember = member.optString("id");
        push.controller.verify(origin, cookie, verifiedWorkspace, verifiedMember);
    }

    synchronized boolean verified(JSONObject request) {
        return !closed && !signingOut && !cookie.isEmpty() && verifiedWorkspace != null
                && origin.equals(request.opt("origin"))
                && verifiedWorkspace.equals(request.opt("workspaceId"))
                && verifiedMember.equals(request.opt("memberId"));
    }

    synchronized CompletableFuture<String> syncPush(JSONObject request) {
        if (!verified(request)) return CompletableFuture.completedFuture("unavailable");
        if (!(request.opt("previews") instanceof Boolean) || !(request.opt("sound") instanceof Boolean)
                || !(request.opt("requestPermission") instanceof Boolean)
                || (request.has("retry") && !(request.opt("retry") instanceof Boolean))) {
            return CompletableFuture.completedFuture("failed");
        }
        return push.controller.sync(origin, cookie, verifiedWorkspace, verifiedMember,
                request.optBoolean("previews"), request.optBoolean("sound"), request.optBoolean("retry"),
                request.optBoolean("requestPermission"));
    }

    synchronized Object notices(JSONObject request) throws Exception {
        if (!verified(request)) return "pushDelivered".equals(request.opt("op")) ? new JSONArray() : null;
        return push.controller.notices(request, cookie);
    }

    private synchronized void clear() throws IOException {
        forgetEnrollment();
        signingOut = false;
        generation++;
        stopStream();
        queued.clear();
        for (Call request : requests.values()) request.cancel();
        requests.clear();
        endTransfers();
        cookie = "";
        origin = "";
        vault.clear();
    }

    private synchronized void stopStream() {
        WebSocket last = socket;
        socket = null;
        if (last != null) last.cancel();
    }

    synchronized void pause() { stopStream(); }

    synchronized WebResourceResponse openTransfer(String token) {
        if (closed || origin.isEmpty() || cookie.isEmpty()) return null;
        MediaTransfer stream = transfers.get(token);
        return stream == null ? null : stream.open(origin);
    }

    synchronized void close() {
        closed = true;
        recordingChanged = null;
        push.controller.detach(pushChanged);
        generation++;
        queued.clear();
        stopStream();
        endTransfers();
        client.dispatcher().cancelAll();
        client.connectionPool().evictAll();
        oneShot.connectionPool().evictAll();
    }

    private void endTransfers() {
        for (MediaTransfer stream : transfers.values()) stream.close();
        transfers.clear();
    }

    private synchronized Request.Builder endpoint(String address, String path) throws IOException {
        if (closed || origin.isEmpty() || !origin.equals(address)) throw new IOException();
        return authenticated(origin, cookie, path);
    }

    static Request.Builder authenticated(String origin, String cookie, String path) {
        Request.Builder request = new Request.Builder().url(origin + path).header("Origin",origin);
        if (!cookie.isEmpty()) request.header("Cookie",cookie);
        return request;
    }

    private synchronized void stream(JSONObject message) throws Exception {
        stopStream();
        long after = message.getLong("after");
        if (after < 0 || cookie.isEmpty()) throw new IOException();
        String path = "/api/events?after=" + after + (after == 0 ? "&from=latest" : "");
        Request ws = endpoint(message.getString("origin"),path).build();
        String streamId = message.getString("stream");
        socket = client.newWebSocket(ws, new WebSocketListener() {
            private void event(WebSocket ws, String event, Object data) {
                synchronized (WorkspaceClient.this) {
                    if (ws != socket || closed) return;
                    if (event.equals("offline")) socket = null;
                    send.accept(object("event",event,"stream",streamId,"data",data));
                }
            }
            @Override public void onOpen(WebSocket ws, Response response) { event(ws, "online", null); }
            @Override public void onMessage(WebSocket ws, String text) {
                try { event(ws,"push",new JSONObject(text)); } catch (JSONException ignored) {}
            }
            @Override public void onClosing(WebSocket ws, int code, String reason) {
                ws.close(1000,null);
                event(ws,"offline",null);
            }
            @Override public void onFailure(WebSocket ws, Throwable ex, Response res) { event(ws,"offline",null); }
        });
    }

    // Cancellation is delivered on the bridge thread. An operation can still
    // be waiting for a worker, with no OkHttp call to cancel yet.
    void enqueue(String id, String op) {
        if (op.equals("command") || op.equals("mediaOpen") || op.equals("avatar")) {
            queued.add(id);
        }
    }

    synchronized void cancel(String id) {
        queued.remove(id);
        Call pending = requests.remove(id);
        if (pending != null) pending.cancel();
    }

    // Invoked on bounded worker threads. Long file requests never block input.
    Object perform(JSONObject message) throws Exception {
        String id = message.getString("id");
        String op = message.getString("op");
        if (op.equals("mediaClose")) {
            MediaTransfer transfer = transfers.remove(message.getString("transfer"));
            if (transfer != null) transfer.close();
            return true;
        }
        int started;
        Call call;
        boolean image = op.equals("avatar");
        synchronized(this) {
            if (closed) throw new IOException();
            switch(op) {
                case "restore":
                    return object("origin", origin.isEmpty() ? null : origin, "platform", "android",
                            "hasCamera", hasCamera, "appVersion",
                            BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")");
                case "bind":
                    String value = WorkspaceOrigin.validate(message.getString("origin"),
                            message.optBoolean("localConfirmed",false));
                    if (!value.equals(origin)) {
                        clear();
                        origin = value;
                        vault.store(object("origin",origin));
                    }
                    return true;
                case "clear": clear(); return true;
                case "stream": stream(message); return true;
                case "stop": stopStream(); return true;
                case "mediaOpen":
                case "avatar":
                case "command":
                    // Claim the queued ID and register the live request under
                    // the same lock used by cancel() and clear().
                    if (!queued.remove(id)) throw new IOException();
                    break;
                default: throw new IOException();
            }
            String address = message.getString("origin");
            Request request;
            if (op.equals("mediaOpen")) {
                if (cookie.isEmpty() || transfers.size() >= 4
                        || !message.getString("transfer").matches("[a-f0-9-]{36}")) throw new IOException();
                request = endpoint(address, "/api/project-media")
                        .header("Accept-Encoding", "identity")
                        .post(RequestBody.create(message.getJSONObject("body").toString(),
                                MediaType.get("application/json"))).build();
            } else if (image) {
                String path = message.getString("path");
                if (!path.matches("/api/avatars/[a-zA-Z0-9_-]+(?:\\?v=[a-f0-9]+)?")) throw new IOException();
                request = endpoint(address,path).get().build();
            } else {
                String name = message.getString("name");
                if (!allowed.contains(name) || name.startsWith("push.")) throw new IOException();
                JSONObject body = message.getJSONObject("body");
                if (name.equals("thread.create") &&
                        !WorkspaceOrigin.mobilePost(body.optString("visibility"), !Boolean.FALSE.equals(body.opt("sendToChannel")),
                                body.has("pull_request"),body.has("review"))) throw new IOException();
                if (name.equals("agentRun.list") && !"active".equals(body.optString("state")))
                    throw new IOException();
                if (name.equals("thread.publish") &&
                        (body.length() != (body.has("expectedPublicationRevision") ? 6 : 5)
                                || (body.has("expectedPublicationRevision")
                                    && !body.optString("expectedPublicationRevision").matches("[0-9a-f]{64}"))
                                || !body.has("threadId") || !body.has("scope")
                                || !body.has("expectedMemberId") || !body.has("expectedWorkspaceId")
                                || !body.has("includeWorkLogs"))) throw new IOException();
                if (name.equals("projects.issue.update") &&
                        !WorkspaceOrigin.issueEdit(body.optString("status", ""),
                                Boolean.TRUE.equals(body.opt("issueOnly")),
                                body.has("confirmMerges") || body.has("requestId"))) throw new IOException();
                request = endpoint(address,"/api/commands/" + name)
                        .post(RequestBody.create(body.toString(),MediaType.get("application/json")))
                        .build();
                if (name.equals("auth.signOut")) {
                    signingOut = true;
                    forgetEnrollment();
                }
            }
            started = generation;
            JSONObject payload = message.optJSONObject("body");
            boolean repeatable = !op.equals("command") || MobileRetry.permitted(
                    message.optString("name"), payload == null ? "" : payload.optString("id"),
                    payload == null ? "" : payload.optString("shareId"));
            call = (repeatable ? client : oneShot).newCall(request);
            requests.put(id,call);
        }
        try {
            Response response = call.execute();
            if (op.equals("mediaOpen") && response.code() == 200) {
                try {
                    String token = message.getString("transfer");
                    synchronized(this) {
                        if (closed || started != generation || call.isCanceled() || transfers.size() >= 4) {
                            throw new IOException();
                        }
                        MediaTransfer stream = new MediaTransfer(call,response,origin);
                        if (transfers.putIfAbsent(token,stream) != null) throw new IOException();
                        return stream.metadata();
                    }
                } catch (Exception error) {
                    response.close();
                    throw error;
                }
            }
            try (response) {
                if (response.isRedirect()) throw new IOException();
                if (image) {
                    if (!response.isSuccessful() || !"image/webp".equals(response.header("content-type"))) {
                        throw new IOException();
                    }
                    return "data:image/webp;base64," + Base64.encodeToString(response.body().bytes(), Base64.NO_WRAP);
                }
                if (op.equals("mediaOpen")) {
                    if (response.code() == 204) return object("status", 204,
                            "revision", response.header("X-Work-System-Revision",""));
                    String text = response.peekBody(65536).string();
                    JSONObject problem;
                    try { problem = new JSONObject(text); }
                    catch (JSONException ignored) { problem = new JSONObject(); }
                    return object("status", response.code(), "body", problem);
                }
                String payload = response.body().string();
                Object data = new JSONTokener(payload).nextValue();
                synchronized (this) {
                    if (closed || started != generation || call.isCanceled()) throw new IOException();
                    String command = message.optString("name");
                    if (!java.util.Objects.equals(call.request().header("Cookie"), cookie.isEmpty() ? null : cookie)) {
                        throw new IOException();
                    }
                    if (response.code() == 401 || (command.equals("me.get") && response.code() == 403)) {
                        forgetEnrollment();
                    }
                    if (response.isSuccessful()) {
                        for (Cookie set : Cookie.parseAll(call.request().url(),response.headers())) {
                            if (!set.name().matches("(?:__Secure-)?ws-[0-9a-f]{10}\\.session_token")
                                    || (!call.request().isHttps() && set.secure())) continue;
                            String next = set.expiresAt() <= System.currentTimeMillis() ? "" : set.name() + "=" + set.value();
                            if (!next.equals(cookie)) {
                                forgetEnrollment();
                                vault.store(object("origin",origin,"cookie",next));
                                cookie = next;
                            }
                        }
                        if (command.equals("me.get") && !signingOut) verifyIdentity(data);
                    }
                }
                return object("status",response.code(),"body",data);
            }
        } finally { requests.remove(id); }
    }
}
