package app.worksystem.mobile;

import android.content.Context;
import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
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
    private static final long NOW = 1_900_000_000_000L;
    private static final long DAY = 86_400_000;
    private final AtomicLong clock = new AtomicLong(NOW);

    private JSONObject request(String op, RoomVault.Owner user) {
        return object("op", op, "workspaceId", user.workspace(), "memberId", user.member(), "id", id,
                "meta", object("id", id, "scope", "private meeting", "expires", NOW + DAY * 3).toString(),
                "track", "mic", "startMs", 0, "pcm", "AQI=", "from", 0, "to", 28000);
    }

    @Test public void encryptedQueueSurvivesNewSessionAndReclaimsAllExpiredAccounts() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        File db = new File(context.getNoBackupFilesDir(), "room-test-" + id);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        var first = new RoomVault(db, () -> key, clock::get);
        var otherUsers = List.of(new RoomVault.Owner("https://two.invalid", "team", "alice", 2),
                new RoomVault.Owner(owner.origin(), "other", "alice", 2),
                new RoomVault.Owner(owner.origin(), "team", "bob", 2));
        byte[] part = new byte[128000];
        Arrays.fill(part, (byte) 119);
        String pcm = Base64.getEncoder().encodeToString(part);
        try {
            first.apply(request("save", owner), owner);
            for (int i = 0; i < 8; i++) {
                first.apply(request("append", owner).put("pcm", pcm).put("startMs", i * 4000), owner);
            }
            first.apply(request("append", owner).put("pcm", pcm), owner);
            assertThrows(IllegalArgumentException.class, () -> first.apply(request("append", owner), owner));
            assertThrows(IllegalArgumentException.class, () -> first.apply(request("read", owner).put("to", 28001), owner));
            assertThrows(IllegalArgumentException.class, () -> first.apply(request("list", otherUsers.get(2)), owner));
            for (var other : otherUsers) {
                assertEquals(0, first.apply(request("list", other), other).getJSONArray("rows").length());
                assertThrows(IllegalArgumentException.class, () -> first.apply(request("read", other), other));
                first.apply(request("forget", other), other);
                first.apply(request("save", other), other);
                first.apply(request("append", other), other);
            }
        } finally { first.close(); }

        clock.addAndGet(1000);
        var newSession = new RoomVault.Owner(owner.origin(), owner.workspace(), owner.member(), 9);
        var reopened = new RoomVault(db, () -> key, clock::get);
        try {
            var rows = reopened.apply(request("list", newSession), newSession).getJSONArray("rows");
            assertEquals(NOW + DAY, new JSONObject(rows.getString(0)).getLong("expires"));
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
            reopened.apply(request("forget", newSession), newSession);
            reopened.apply(request("forget", newSession), newSession);
            assertThrows(IllegalArgumentException.class, () -> reopened.apply(request("read", newSession), newSession));
            assertThrows(IllegalArgumentException.class, () -> reopened.apply(request("append", newSession), newSession));
            assertEquals(1, reopened.apply(request("list", otherUsers.get(0)), otherUsers.get(0))
                    .getJSONArray("rows").length());
        } finally { reopened.close(); }

        clock.addAndGet(DAY);
        var expired = new RoomVault(db, () -> { throw new AssertionError("Cleanup requested the key."); }, clock::get);
        try {
            expired.sweep();
            for (var other : otherUsers) {
                assertEquals(0, expired.apply(request("list", other), other).getJSONArray("rows").length());
            }
        } finally { expired.close(); }
    }
}
