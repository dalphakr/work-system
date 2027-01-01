package app.worksystem.mobile;

import android.content.Context;
import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import static app.worksystem.mobile.WorkspaceClient.object;
import static org.junit.Assert.*;

/** Uses the existing offline Robolectric suite and a disposable in-memory key. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 33, manifest = Config.NONE)
public final class RoomVaultTest {
    private final String id = UUID.randomUUID().toString();
    private final RoomVault.Owner owner = new RoomVault.Owner("https://one.invalid", "team", "alice", 2);
    private static final long STAMP = 1_500_000_000_000L;
    private static final long DAY = 86_400_000;

    private JSONObject request(String op, RoomVault.Owner user) {
        String scope = new JSONArray().put(user.workspace()).put(user.member()).put(user.origin())
                .toString().replace("\\/", "/");
        return object("op", op, "workspaceId", user.workspace(), "memberId", user.member(), "id", id,
                "meta", object("id", id, "scope", scope, "expires", STAMP, "language", "en",
                        "channelId", "private meeting", "source", "room", "incomplete", false,
                        "isPrivate", true, "durationMs", 0, "state", "recording", "modelSelectionVersion", 1).toString(),
                "track", "mic", "startMs", 0, "pcm", "AQI=", "from", 0, "to", 28000);
    }

    private JSONObject write(String op, JSONObject fields) throws Exception {
        return request(op, owner).put("meta", fields.toString());
    }

    private void rejects(RoomVault vault, JSONObject fields) {
        assertThrows(IllegalArgumentException.class, () -> vault.apply(write("save", fields), owner));
    }

    @Test public void organizeBindsOnlyTheExplicitChoiceAcrossRestarts() throws Exception {
        File db = new File(RuntimeEnvironment.getApplication().getNoBackupFilesDir(), "selection-" + id);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        JSONObject selected = object("scope", "workspace", "selectionKey", "route_A",
                "allowPrivate", true, "confirmedCost", true);
        JSONObject another = new JSONObject(selected.toString()).put("selectionKey", "route_B");
        JSONObject current = new JSONObject(request("save", owner).getString("meta"));
        var first = new RoomVault(db, () -> key);
        try {
            rejects(first, new JSONObject(current.toString()).put("scope", "[\"team\",\"bob\",\"https://one.invalid\"]"));
            rejects(first, new JSONObject(current.toString()).put("modelSelectionVersion", true));
            first.apply(write("save", current), owner);
            first.apply(write("append", current), owner);
            rejects(first, new JSONObject(current.toString()).put("model", selected));
            rejects(first, new JSONObject(current.toString()).put("queuedModel", selected));
            current.put("durationMs", 1).put("state", "pending");
            rejects(first, new JSONObject(current.toString()).put("queuedModel", selected));
            first.apply(write("save", current), owner);
        } finally { first.close(); }
        var offline = new RoomVault(db, () -> key);
        try {
            JSONObject row = new JSONObject(offline.apply(request("list", owner), owner).getJSONArray("rows").getString(0));
            assertFalse(row.has("model") || row.has("queuedModel"));
            for (JSONObject model : List.of(object("scope", "workspace", "selectionKey", "route_A"),
                    new JSONObject(selected.toString()).put("selectionKey", "key\n"),
                    new JSONObject(selected.toString()).put("confirmedCost", 1),
                    new JSONObject(selected.toString()).put("allowPrivate", "true"),
                    new JSONObject(selected.toString()).put("apiKey", "unexpected"),
                    object("scope", "personal", "aiModelId", id, "modelId", "local"))) {
                rejects(offline, new JSONObject(current.toString()).put("queuedModel", model));
                rejects(offline, new JSONObject(current.toString()).put("model", model));
            }
            JSONObject queued = new JSONObject(current.toString()).put("queuedModel", selected);
            rejects(offline, new JSONObject(queued.toString()).put("model", selected));
            rejects(offline, new JSONObject(queued.toString()).put("durationMs", 2));
            rejects(offline, new JSONObject(queued.toString()).put("endpoint", "unexpected"));
            assertThrows(IllegalArgumentException.class, () -> offline.apply(write("append", queued), owner));
            offline.apply(write("save", queued), owner);
        } finally { offline.close(); }
        var connected = new RoomVault(db, () -> key);
        try {
            JSONObject row = new JSONObject(connected.apply(request("list", owner), owner).getJSONArray("rows").getString(0));
            assertEquals("route_A", row.getJSONObject("queuedModel").getString("selectionKey"));
            assertFalse(row.has("model"));
            rejects(connected, new JSONObject(current.toString()).put("queuedModel", another));
            rejects(connected, new JSONObject(current.toString()).put("model", another));
            // A rejected selection reopens the same stopped recording.
            connected.apply(write("save", current), owner);
            JSONObject queued = new JSONObject(current.toString()).put("queuedModel", another);
            connected.apply(write("save", queued), owner);
            queued.put("state", "processing");
            connected.apply(write("save", queued), owner);
            current.put("state", "processing");
            JSONObject accepted = new JSONObject(current.toString()).put("model", another);
            connected.apply(write("save", accepted), owner);
            rejects(connected, queued);
            rejects(connected, current);
            rejects(connected, new JSONObject(current.toString()).put("model", selected));
            JSONObject archived = new JSONObject(accepted.toString()).put("state", "archived");
            rejects(connected, new JSONObject(archived.toString()).put("model", selected));
            rejects(connected, new JSONObject(archived.toString()).put("model", null));
            rejects(connected, new JSONObject(archived.toString()).put("model",
                    new JSONObject(another.toString()).put("confirmedCost", null)));
            rejects(connected, new JSONObject(archived.toString()).put("durationMs", 2));
            rejects(connected, new JSONObject(archived.toString()).put("expires", STAMP + 1));
            connected.apply(write("save", archived), owner);
            rejects(connected, archived);
            rejects(connected, accepted);
            assertThrows(IllegalArgumentException.class, () -> connected.apply(request("append", owner), owner));
        } finally { connected.close(); }

        var reopened = new RoomVault(db, () -> key);
        try {
            JSONObject result = reopened.apply(request("list", owner), owner);
            assertEquals(false, result.get("deleteAfterOrganizing"));
            JSONObject row = new JSONObject(result.getJSONArray("rows").getString(0));
            assertEquals("archived", row.getString("state"));
            assertEquals("route_B", row.getJSONObject("model").getString("selectionKey"));
            assertEquals(STAMP, row.getLong("expires"));
            rejects(reopened, current);
            reopened.apply(request("forget", owner), owner);
            rejects(reopened, current);
        } finally { reopened.close(); }
    }

    @Test public void legacyFailedRecordingCanBindAndArchive() throws Exception {
        File db = new File(RuntimeEnvironment.getApplication().getNoBackupFilesDir(), "legacy-" + id);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        JSONObject current = new JSONObject(request("save", owner).getString("meta")).put("state", "failed");
        JSONObject selected = object("scope", "workspace", "selectionKey", "route_A",
                "allowPrivate", true, "confirmedCost", true);
        var connected = new RoomVault(db, () -> key);
        try {
            JSONObject legacy = new JSONObject(current.toString()).put("model", object("scope", "workspace", "allowPrivate", true));
            legacy.remove("modelSelectionVersion");
            connected.apply(write("save", legacy), owner);
            rejects(connected, new JSONObject(current.toString()).put("queuedModel", selected));
            connected.apply(write("save", current.put("model", selected)), owner);
            rejects(connected, legacy);
            connected.apply(write("save", current.put("state", "archived")), owner);
            rejects(connected, current.put("state", "failed"));
        } finally { connected.close(); }
    }

    @Test public void encryptedQueueSurvivesRestartAndIsolatesPreferencesAndDeletion() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        File db = new File(context.getNoBackupFilesDir(), "room-test-" + id);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        var first = new RoomVault(db, () -> key);
        var otherUsers = List.of(new RoomVault.Owner("https://two.invalid", "team", "alice", 2),
                new RoomVault.Owner(owner.origin(), "other", "alice", 2),
                new RoomVault.Owner(owner.origin(), "team", "bob", 2));
        byte[] part = new byte[128000];
        Arrays.fill(part, (byte) 119);
        String pcm = Base64.getEncoder().encodeToString(part);
        try {
            JSONObject initial = first.apply(request("list", owner), owner);
            assertEquals(false, initial.get("deleteAfterOrganizing"));
            var change = object("op", "retention", "workspaceId", "team", "memberId", "alice");
            assertThrows(IllegalArgumentException.class, () -> first.apply(change, owner));
            for (Object invalid : List.of("true", 1, 0, JSONObject.NULL)) {
                change.put("deleteAfterOrganizing", invalid);
                assertThrows(IllegalArgumentException.class, () -> first.apply(change, owner));
            }
            change.put("deleteAfterOrganizing", true);
            for (var other : otherUsers.subList(1, 3)) {
                assertThrows(IllegalArgumentException.class, () -> first.apply(change, other));
            }
            JSONObject original = new JSONObject(request("save", owner).getString("meta"));
            rejects(first, new JSONObject(original.toString()).put("state", "archived"));
            for (Object invalid : List.of(-1, 0, true, "1")) {
                rejects(first, new JSONObject(original.toString()).put("expires", invalid));
            }
            first.apply(request("save", owner), owner);
            rejects(first, new JSONObject(original.toString()).put("durationMs", DAY + 1));
            rejects(first, new JSONObject(original.toString()).put("expires", STAMP + 1));
            assertThrows(IllegalArgumentException.class, () -> first.apply(request("append", owner).put("startMs", DAY), owner));
            assertThrows(IllegalArgumentException.class, () ->
                    first.apply(write("append", new JSONObject(original.toString()).put("expires", STAMP - 1)), owner));
            for (int i = 0; i < 8; i++) {
                first.apply(request("append", owner).put("pcm", pcm).put("startMs", i * 4000), owner);
            }
            first.apply(request("append", owner).put("pcm", pcm), owner);
            assertThrows(IllegalArgumentException.class, () -> first.apply(request("append", owner), owner));
            assertThrows(IllegalArgumentException.class, () -> first.apply(request("read", owner).put("to", 28001), owner));
            assertThrows(IllegalArgumentException.class, () -> first.apply(request("list", otherUsers.get(2)), owner));
            assertEquals(true, first.apply(change, owner).get("deleteAfterOrganizing"));
            for (var other : otherUsers) {
                assertEquals(false, first.apply(request("list", other), other).get("deleteAfterOrganizing"));
                assertEquals(0, first.apply(request("list", other), other).getJSONArray("rows").length());
                assertThrows(IllegalArgumentException.class, () -> first.apply(request("read", other), other));
                first.apply(request("save", other), other);
                first.apply(request("append", other), other);
            }
        } finally { first.close(); }

        var newSession = new RoomVault.Owner(owner.origin(), owner.workspace(), owner.member(), 9);
        var reopened = new RoomVault(db, () -> key);
        try {
            JSONObject current = reopened.apply(request("list", newSession), newSession);
            assertEquals(true, current.get("deleteAfterOrganizing"));
            var rows = current.getJSONArray("rows");
            assertEquals(STAMP, new JSONObject(rows.getString(0)).getLong("expires"));
            JSONArray chunks = reopened.apply(request("read", newSession), newSession).getJSONArray("chunks");
            assertEquals(7, chunks.length());
            for (int i = 0; i < 7; i++) {
                assertEquals(4000 * i, chunks.getJSONObject(i).getLong("startMs"));
                assertEquals(pcm, chunks.getJSONObject(i).getString("pcm"));
            }
            String disk = new String(Files.readAllBytes(db.toPath()), java.nio.charset.StandardCharsets.ISO_8859_1);
            assertFalse(disk.contains("private meeting"));
            assertFalse(disk.contains("one.invalid"));
            assertFalse(disk.contains("w".repeat(256)));
            JSONObject interrupted = new JSONObject(rows.getString(0)).put("incomplete", true);
            reopened.apply(write("save", interrupted), newSession);
            reopened.apply(write("save", interrupted.put("state", "archived")), newSession);
            JSONObject preference = object("op", "retention", "workspaceId", "team", "memberId", "alice");
            for (boolean enabled : List.of(false, true, false)) {
                preference.put("deleteAfterOrganizing", enabled);
                assertEquals(enabled, reopened.apply(preference, newSession).get("deleteAfterOrganizing"));
                JSONArray kept = reopened.apply(request("list", newSession), newSession).getJSONArray("rows");
                assertEquals("archived", new JSONObject(kept.getString(0)).getString("state"));
                assertEquals(7, reopened.apply(request("read", newSession), newSession).getJSONArray("chunks").length());
            }
            reopened.apply(request("forget", newSession), newSession);
            reopened.apply(request("forget", newSession), newSession);
            assertThrows(IllegalArgumentException.class, () -> reopened.apply(request("read", newSession), newSession));
            assertThrows(IllegalArgumentException.class, () -> reopened.apply(request("append", newSession), newSession));
            assertEquals(1, reopened.apply(request("list", otherUsers.get(0)), otherUsers.get(0))
                    .getJSONArray("rows").length());
        } finally { reopened.close(); }

        var restored = new RoomVault(db, () -> key);
        try {
            JSONObject deleted = restored.apply(request("list", owner), owner);
            assertEquals(false, deleted.get("deleteAfterOrganizing"));
            assertEquals(0, deleted.getJSONArray("rows").length());
            assertThrows(IllegalArgumentException.class, () -> restored.apply(request("save", owner), owner));
            for (int index = 0; index < otherUsers.size(); index++) {
                var other = otherUsers.get(index);
                JSONObject result = restored.apply(request("list", other), other);
                assertEquals(false, result.get("deleteAfterOrganizing"));
                JSONObject row = new JSONObject(result.getJSONArray("rows").getString(0));
                String state = List.of("failed", "pending", "discarding").get(index);
                JSONObject save = request("save", other).put("meta", row.put("state", state).toString());
                restored.apply(save, other);
                save.put("meta", row.put("state", "archived").toString());
                if ("discarding".equals(state)) {
                    assertThrows(IllegalArgumentException.class, () -> restored.apply(save, other));
                    restored.apply(request("forget", other), other);
                    assertThrows(IllegalArgumentException.class, () -> restored.apply(request("save", other), other));
                } else {
                    restored.apply(save, other);
                    assertThrows(IllegalArgumentException.class, () -> restored.apply(request("append", other), other));
                    assertThrows(IllegalArgumentException.class, () ->
                            restored.apply(save.put("meta", row.put("state", state).toString()), other));
                    assertEquals(1, restored.apply(request("read", other), other).getJSONArray("chunks").length());
                }
            }
        } finally { restored.close(); }
    }
}
