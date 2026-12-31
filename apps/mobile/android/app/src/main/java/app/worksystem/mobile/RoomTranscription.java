package app.worksystem.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.IOException;
import java.util.Collections;
import java.util.Scanner;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import static app.worksystem.mobile.WorkspaceClient.object;

/** All capture and delivery operations are serialized on the WebView looper. */
final class RoomTranscription {
    static final int REQUEST = 74;
    private static final String CANCELLED = "Microphone access was cancelled.";
    private static final String UNAVAILABLE = "The microphone is unavailable or muted. Check the input and try again.";
    private static final String DENIED = "Allow microphone access in Settings and try again.";
    private final Activity host;
    private final WebView web;
    private final WorkspaceClient workspace;
    private final AudioManager audio;
    private final RoomVault vault;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final String key = UUID.randomUUID().toString();
    private String startUrl;
    private String script;
    private JavaScriptReplyProxy target;
    private String page;
    private boolean active;
    private boolean waiting;
    private boolean resuming;
    private int pending;
    private int epoch;
    private String id;
    private String requested;
    private RoomPcm pcm;
    private RoomMicrophone input;
    private ServiceConnection binding;
    private RoomRecordingService service;
    private int delivery, received;
    private final Runnable tick = this::poll;
    private final Runnable timeout = () -> cancelStart("Couldn’t start the recording service.");

    RoomTranscription(Activity host, WebView web, WorkspaceClient workspace) {
        this.host = host;
        this.web = web;
        this.workspace = workspace;
        audio = host.getSystemService(AudioManager.class);
        vault = RoomVault.shared(host);
        workspace.observeRecordingSession(() -> main.post(() -> {
            if (id != null && !authorized()) closeSession();
        }));
    }

    void install(String origin, String start) {
        startUrl = start;
        try (Scanner reader = new Scanner(host.getAssets().open("RoomTranscription.js"), "UTF-8")) {
            script = reader.useDelimiter("\\A").next().replace("__WORK_SYSTEM_ROOM_KEY__", key);
        } catch (IOException missing) { return; }
        var origins = Collections.singleton(origin);
        WebViewCompat.addWebMessageListener(web, "WorkSystemRoom", origins,
                (view, message, site, isMainFrame, reply) -> {
                    if (view != web || !isMainFrame || !origin.equals(site.toString()) || !trusted()) return;
                    String text = message.getData();
                    if (text == null || text.length() > 1_070_000) return;
                    try {
                        JSONObject packet = new JSONObject(text);
                        if (!key.equals(packet.opt("key")) || !(packet.opt("page") instanceof String document)
                                || document.isEmpty() || document.length() > 64
                                || (page != null && !page.equals(document))) return;
                        page = document;
                        target = reply;
                        handle(packet);
                    } catch (JSONException ignored) { /* Ignore malformed bridge messages. */ }
                });
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, script, origins);
            script = null;
        }
    }

    void documentReady() {
        if (script != null && trusted()) web.evaluateJavascript(script, null);
    }

    private boolean trusted() {
        return !host.isDestroyed() && !host.isFinishing() && web.isAttachedToWindow() && startUrl.equals(web.getUrl());
    }

    private void send(JSONObject packet) {
        if (target == null || !trusted()) return;
        try {
            packet.put("page", page);
            target.postMessage(packet.toString());
        } catch (JSONException | IllegalStateException disconnected) {
            reset();
        }
    }

    private void resolve(int seq) { send(object("seq", seq)); }
    private void reject(int seq, String message) { send(object("seq", seq, "error", message)); }

    private boolean granted() {
        return host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    private String permission() {
        if (granted()) return "granted";
        return host.getPreferences(Context.MODE_PRIVATE).getBoolean("askedMicrophone", false) ? "denied" : "unknown";
    }

    private void handle(JSONObject packet) {
        String op = packet.optString("op");
        if (op.equals("detach")) { reset(); return; }
        if (op.equals("received")) {
            int n = packet.optInt("delivery");
            if (n > received && n <= delivery) received = n;
            return;
        }
        int seq = packet.optInt("seq");
        if (seq <= 0) return;
        switch (op) {
            case "vault": transact(seq, packet.optJSONObject("options")); return;
            case "devices":
                send(object("seq", seq, "value", object("apps", new JSONArray(), "permission", permission(),
                        "microphones", RoomMicrophone.devices(audio, granted()))));
                return;
            case "settings":
                if (!active) { reject(seq, "Return to Work System first."); return; }
                try {
                    host.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.fromParts("package", host.getPackageName(), null)));
                    resolve(seq);
                } catch (RuntimeException failed) { reject(seq, "Couldn’t open Settings."); }
                return;
            // Android may ignore EXTRA_AUDIO_SOURCE and reopen the live mic.
            // Use the client's local WASM engine for both files and live clips.
            case "prepareSpeech": send(object("seq", seq, "value", false)); return;
            case "recognize": reject(seq, "Use the bundled on-device speech model for this clip."); return;
        }
        JSONObject args = packet.optJSONObject("options");
        if (args == null || !(args.opt("id") instanceof String name) || name.isEmpty() || name.length() > 256) {
            reject(seq, "Invalid recording identifier.");
            return;
        }
        if (op.equals("start")) {
            if (!"room".equals(args.opt("source")) || args.has("appId")) {
                reject(seq, "This device can record only an in-person meeting. Select a Mac for call audio.");
                return;
            }
            if (id != null) { reject(seq, "A recording is already open."); return; }
            if (args.has("microphoneId") && !(args.opt("microphoneId") instanceof String)) {
                reject(seq, UNAVAILABLE);
                return;
            }
            epoch = workspace.recordingSession();
            id = name;
            requested = args.optString("microphoneId", "default");
            pcm = new RoomPcm(this::emit);
            start(seq, false);
            return;
        }
        if (!name.equals(id)) { reject(seq, "This recording is no longer open."); return; }
        switch (op) {
            case "resume":
                if (pending != 0 || input != null) { reject(seq, "The microphone is already in use."); return; }
                start(seq, true);
                return;
            case "pause":
            case "stop":
                cancelStart(CANCELLED);
                release(true);
                if (op.equals("stop")) clear();
                resolve(seq);
                return;
            default: reject(seq, "Unknown recording action.");
        }
    }

    private void transact(int seq, JSONObject request) {
        var owner = workspace.recordingOwner();
        if (owner == null || request == null) { reject(seq, "The workspace session ended."); return; }
        String document = page;
        vault.execute(() -> {
            try {
                if (!owner.equals(workspace.recordingOwner())) throw new IllegalStateException();
                String result = vault.apply(request, owner).toString();
                main.post(() -> {
                    if (!document.equals(page)) return;
                    if (!owner.equals(workspace.recordingOwner())) {
                        reject(seq, "The workspace session changed.");
                        return;
                    }
                    // Keep even a full 28-second response below individual
                    // WebView message limits. Only this request receives it.
                    final int limit = 128 * 1024;
                    for (int start = 0; start < result.length(); start += limit) {
                        int end = Math.min(start + limit, result.length());
                        send(object("seq", seq, "part", result.substring(start, end), "last", end == result.length()));
                    }
                });
            } catch (Exception unavailable) {
                main.post(() -> {
                    if (document.equals(page)) reject(seq, "Couldn’t access this recording on the device.");
                });
            }
        });
    }

    private boolean authorized() {
        return epoch >= 0 && epoch == workspace.recordingSession() && trusted();
    }

    private void start(int seq, boolean resume) {
        pending = seq;
        resuming = resume;
        if (!active || !authorized() || waiting) { cancelStart("Return to the signed-in workspace first."); return; }
        if (granted()) { bind(); return; }
        waiting = true;
        try {
            host.getPreferences(Context.MODE_PRIVATE).edit().putBoolean("askedMicrophone", true).apply();
            host.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST);
        } catch (RuntimeException denied) {
            waiting = false;
            cancelStart(DENIED);
        }
    }

    void permissionResult(int[] results) {
        if (!waiting) return;
        waiting = false;
        if (results.length != 1 || results[0] != PackageManager.PERMISSION_GRANTED || !granted()) cancelStart(DENIED);
        else if (active) bind();
    }

    void resumed() {
        vault.foreground();
        active = true;
        if (!waiting) bind();
    }

    void paused() { active = false; }

    void background() {
        cancelStart(CANCELLED);
        if (service != null && !service.visible()) interrupt("Return to Work System to resume recording.");
    }

    private void bind() {
        if (pending == 0 || binding != null) return;
        if (!active || !authorized() || !granted()) { cancelStart(CANCELLED); return; }
        ServiceConnection connection = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName name, IBinder binder) {
                if (binding != this || pending == 0) return;
                if (!active || !authorized() || !granted()) { cancelStart(CANCELLED); return; }
                try {
                    service = ((RoomRecordingService.Local) binder).owner();
                    host.startService(new Intent(host, RoomRecordingService.class));
                    service.promote(() -> interrupt("Recording was paused. Return to Work System to resume."));
                    input = new RoomMicrophone(audio, pcm);
                    input.open(requested);
                    main.removeCallbacks(timeout);
                    int seq = pending;
                    pending = 0;
                    resolve(seq);
                    main.post(tick);
                } catch (RuntimeException failed) { cancelStart(UNAVAILABLE); }
            }

            @Override public void onServiceDisconnected(ComponentName name) {
                if (binding == this) interrupt("The recording service stopped.");
            }

            @Override public void onBindingDied(ComponentName name) { onServiceDisconnected(name); }
        };
        try {
            if (host.bindService(new Intent(host, RoomRecordingService.class), connection, Context.BIND_AUTO_CREATE)) {
                binding = connection;
                main.postDelayed(timeout, 8000);
            } else cancelStart(UNAVAILABLE);
        } catch (RuntimeException failed) { cancelStart(UNAVAILABLE); }
    }

    private void cancelStart(String message) {
        if (pending == 0) return;
        int seq = pending;
        pending = 0;
        release(false);
        if (!resuming) clear();
        reject(seq, message);
    }

    private void emit(long start, byte[] data) {
        if (!authorized()) return;
        send(object("delivery", ++delivery, "detail", object("type", "audio", "id", id, "track", "mic",
                "startMs", start, "pcm", Base64.encodeToString(data, Base64.NO_WRAP))));
    }

    private void poll() {
        if (input == null) return;
        if (!authorized()) { closeSession(); return; }
        try {
            if (!granted()) { interrupt(DENIED); return; }
            if (!active && !service.visible()) { interrupt("Return to Work System to resume recording."); return; }
            String reason = input.drain();
            if (reason != null) { interrupt(reason); return; }
            if (delivery - received >= 8) { interrupt("Return to the meeting to resume recording."); return; }
        } catch (RuntimeException failed) { interrupt(UNAVAILABLE); return; }
        if (input != null) main.postDelayed(tick, 50);
    }

    private void interrupt(String reason) {
        if (pending != 0) { cancelStart(reason); return; }
        if (input == null) return;
        release(true);
        send(object("detail", object("type", "interrupted", "message", reason, "id", id)));
    }

    private void release(boolean flush) {
        main.removeCallbacks(timeout);
        main.removeCallbacks(tick);
        if (input != null) {
            RoomMicrophone current = input;
            input = null;
            try {
                if (flush && authorized() && granted()) current.drain();
            } catch (RuntimeException unavailable) { /* Flush the samples already accepted. */ }
            finally { current.release(); }
            if (flush && pcm != null) pcm.flush();
        }
        if (service != null) {
            service.finishRecording();
            service = null;
        }
        if (binding != null) {
            host.unbindService(binding);
            binding = null;
        }
    }

    private void clear() {
        id = null;
        pcm = null;
        epoch = -1;
    }

    void closeSession() {
        cancelStart(CANCELLED);
        release(false);
        if (id != null) send(object("detail", object("type", "ended", "id", id, "message", "The workspace session ended.")));
        clear();
    }

    void reset() {
        page = null;
        target = null;
        closeSession();
        delivery = received = 0;
    }
}
