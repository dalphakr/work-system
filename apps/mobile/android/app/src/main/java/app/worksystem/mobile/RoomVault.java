package app.worksystem.mobile;

import android.content.ContentValues;
import android.content.Context;
import android.database.sqlite.SQLiteDatabase;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;
import static app.worksystem.mobile.WorkspaceClient.object;

/** App-private, backup-excluded queue. Only ciphertext and indexing fields reach SQLite. */
final class RoomVault {
    private static final long MAX_DURATION_MS = 86_400_000;
    private static final String ALIAS = "work-system.recordings.v1";
    private static final String MATCH = "scope=? AND id=?";
    private final File file;
    private final KeySource keys;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private SQLiteDatabase db;
    private SecretKey deviceKey;

    interface KeySource { SecretKey get() throws Exception; }

    record Owner(String origin, String workspace, String member, int epoch) {
        String partition() throws Exception {
            String label = new JSONArray().put(origin).put(workspace).put(member).toString();
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(label.getBytes(StandardCharsets.UTF_8));
            return Base64.getEncoder().encodeToString(digest);
        }
    }

    private static RoomVault instance;

    static synchronized RoomVault shared(Context context) {
        if (instance == null) instance = new RoomVault(context.getApplicationContext());
        return instance;
    }

    private RoomVault(Context context) {
        this(new File(context.getNoBackupFilesDir(), "recordings.sqlite"), RoomVault::recordingKey);
    }

    RoomVault(File file, KeySource keys) {
        this.file = file;
        this.keys = keys;
    }

    private static SecretKey recordingKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).setUserAuthenticationRequired(false).build());
        return generator.generateKey();
    }

    private SecretKey key() throws Exception {
        if (deviceKey == null) deviceKey = keys.get();
        return deviceKey;
    }

    private byte[] seal(byte[] data, String label) throws Exception {
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        aes.init(Cipher.ENCRYPT_MODE, key());
        aes.updateAAD(label.getBytes(StandardCharsets.UTF_8));
        byte[] iv = aes.getIV();
        if (iv.length != 12) throw new GeneralSecurityException();
        byte[] encrypted = aes.doFinal(data);
        byte[] sealed = Arrays.copyOf(iv, iv.length + encrypted.length);
        System.arraycopy(encrypted, 0, sealed, iv.length, encrypted.length);
        return sealed;
    }

    private byte[] open(byte[] sealed, String label) throws Exception {
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        aes.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, sealed, 0, 12));
        aes.updateAAD(label.getBytes(StandardCharsets.UTF_8));
        return aes.doFinal(sealed, 12, sealed.length - 12);
    }

    private void connect() {
        if (db != null) return;
        SQLiteDatabase opened = SQLiteDatabase.openOrCreateDatabase(file, null);
        try {
            opened.setForeignKeyConstraintsEnabled(true);
            try (var cursor = opened.rawQuery("PRAGMA secure_delete=ON", null)) { cursor.moveToFirst(); }
            opened.execSQL("CREATE TABLE IF NOT EXISTS meetings(scope TEXT,id TEXT,expiry INTEGER NOT NULL,"
                    + "body BLOB NOT NULL,PRIMARY KEY(scope,id))");
            opened.execSQL("CREATE TABLE IF NOT EXISTS retention(scope TEXT PRIMARY KEY,body BLOB NOT NULL)");
            opened.execSQL("CREATE TABLE IF NOT EXISTS forgotten(token BLOB PRIMARY KEY) WITHOUT ROWID");
            opened.execSQL("CREATE TABLE IF NOT EXISTS parts(scope TEXT,id TEXT,track TEXT,start INTEGER,"
                    + "body BLOB NOT NULL,PRIMARY KEY(scope,id,track,start),"
                    + "FOREIGN KEY(scope,id) REFERENCES meetings(scope,id) ON DELETE CASCADE)");
            db = opened;
        } catch (RuntimeException failed) {
            opened.close();
            throw failed;
        }
    }

    void execute(Runnable work) { worker.execute(work); }

    void close() {
        execute(() -> {
            if (db != null) db.close();
            deviceKey = null;
            worker.shutdown();
        });
    }

    private static long number(JSONObject input, String name) {
        Object value = input.opt(name);
        if (!(value instanceof Integer || value instanceof Long)) throw new IllegalArgumentException();
        return ((Number) value).longValue();
    }

    // A phone records without a model. Only the recording Mac can store a
    // personal selection or the stop permit for a paired meeting.
    enum Choice { UNSELECTED, QUEUED, ACCEPTED, LEGACY }

    record Metadata(Map<String, Object> recording, Choice choice, String key, boolean confirmedCost) {
        private static boolean consent(JSONObject model, String field) {
            if (!model.has(field)) return false;
            if (!Boolean.TRUE.equals(model.opt(field))) throw new IllegalArgumentException();
            return true;
        }

        static Metadata parse(JSONObject fields, String id, Owner owner) {
            String scope = new JSONArray().put(owner.workspace).put(owner.member).put(owner.origin)
                    .toString().replace("\\/", "/");
            long duration = number(fields, "durationMs");
            if (!id.equals(fields.opt("id")) || !scope.equals(fields.opt("scope"))
                    || !(fields.opt("channelId") instanceof String channel) || channel.isEmpty() || channel.length() > 200
                    || !(fields.opt("language") instanceof String language) || language.isEmpty()
                    || !Arrays.asList("room", "file").contains(fields.opt("source"))
                    || !(fields.opt("isPrivate") instanceof Boolean isPrivate)
                    || !(fields.opt("incomplete") instanceof Boolean)
                    || duration < 0 || duration > MAX_DURATION_MS || number(fields, "expires") <= 0
                    || (fields.has("recordedAt") && !(fields.opt("recordedAt") instanceof String))
                    || !(fields.opt("state") instanceof String state)
                    || !Arrays.asList("recording", "discarding", "pending", "processing", "failed", "archived").contains(state))
                throw new IllegalArgumentException();
            var recording = new HashMap<String, Object>();
            for (var names = fields.keys(); names.hasNext();) {
                String name = String.valueOf(names.next());
                switch (name) {
                    case "id", "scope", "channelId", "language", "source", "isPrivate", "durationMs",
                            "incomplete", "state", "expires", "recordedAt" -> recording.put(name, fields.opt(name));
                    case "modelSelectionVersion", "model", "queuedModel" -> { }
                    default -> throw new IllegalArgumentException();
                }
            }
            boolean versioned = fields.has("modelSelectionVersion");
            boolean queued = fields.has("queuedModel");
            if (versioned && number(fields, "modelSelectionVersion") != 1) throw new IllegalArgumentException();
            if (versioned && !queued && !fields.has("model"))
                return new Metadata(recording, Choice.UNSELECTED, null, false);
            if (queued && (!versioned || fields.has("model"))) throw new IllegalArgumentException();
            JSONObject model = fields.optJSONObject(queued ? "queuedModel" : "model");
            if (model == null || !"workspace".equals(model.opt("scope")) || consent(model, "allowPrivate") != isPrivate)
                throw new IllegalArgumentException();
            for (var names = model.keys(); names.hasNext();) {
                if (!Arrays.asList("scope", "allowPrivate", "selectionKey", "confirmedCost").contains(names.next()))
                    throw new IllegalArgumentException();
            }
            if (!versioned) {
                if (model.has("selectionKey") || model.has("confirmedCost")) throw new IllegalArgumentException();
                return new Metadata(recording, Choice.LEGACY, null, false);
            }
            if ("recording".equals(state) || "discarding".equals(state)
                    || !(model.opt("selectionKey") instanceof String key) || !key.matches("[A-Za-z0-9_-]{1,128}"))
                throw new IllegalArgumentException();
            return new Metadata(recording, queued ? Choice.QUEUED : Choice.ACCEPTED, key, consent(model, "confirmedCost"));
        }

        void validateChange(Metadata old, boolean save) {
            boolean archiving = "archived".equals(recording.get("state"));
            if (old == null) {
                if (!save || archiving || (choice != Choice.UNSELECTED && choice != Choice.LEGACY))
                    throw new IllegalArgumentException();
                return;
            }
            if ("archived".equals(old.recording.get("state"))) throw new IllegalArgumentException();
            for (String field : Arrays.asList("channelId", "language", "source", "expires")) {
                if (!recording.get(field).equals(old.recording.get(field))) throw new IllegalArgumentException();
            }
            boolean capturing = "recording".equals(recording.get("state"));
            boolean wasCapturing = "recording".equals(old.recording.get("state"));
            if ((!save && !capturing) || (capturing && !wasCapturing)
                    || ("discarding".equals(old.recording.get("state")) && !"discarding".equals(recording.get("state")))
                    || (!recording.get("isPrivate").equals(old.recording.get("isPrivate")) && !(save && capturing)))
                throw new IllegalArgumentException();
            if (!wasCapturing || archiving) {
                for (String field : Arrays.asList("durationMs", "recordedAt", "incomplete")) {
                    if (!Objects.equals(recording.get(field), old.recording.get(field))) throw new IllegalArgumentException();
                }
            }
            boolean same = Objects.equals(key, old.key) && confirmedCost == old.confirmedCost;
            if (choice == old.choice && same) return;
            // Selection writes never carry state changes or new recording data.
            if (!save || !recording.equals(old.recording)) throw new IllegalArgumentException();
            boolean allowed = switch (old.choice) {
                case UNSELECTED -> choice == Choice.QUEUED || choice == Choice.ACCEPTED;
                case QUEUED -> choice == Choice.UNSELECTED || (choice == Choice.ACCEPTED && same);
                case LEGACY -> choice == Choice.ACCEPTED;
                case ACCEPTED -> false;
            };
            if (!allowed) throw new IllegalArgumentException();
        }
    }

    private boolean deleteAfterOrganizing(String scope) throws Exception {
        try (var row = db.rawQuery("SELECT body FROM retention WHERE scope=?", new String[]{scope})) {
            if (!row.moveToFirst()) return false;
            byte[] flag = open(row.getBlob(0), scope + "/retention");
            if (flag.length != 1 || (flag[0] != 0 && flag[0] != 1)) throw new GeneralSecurityException();
            return flag[0] == 1;
        }
    }

    // Only a digest survives deletion, so a delayed save cannot recreate this ID.
    private static byte[] tombstone(String scope, String id) throws Exception {
        String identity = scope + "/" + UUID.fromString(id);
        return MessageDigest.getInstance("SHA-256").digest(identity.getBytes(StandardCharsets.UTF_8));
    }

    JSONObject apply(JSONObject request, Owner owner) throws Exception {
        if (owner == null || owner.origin.isEmpty() || owner.workspace.isEmpty() || owner.member.isEmpty()
                || !owner.workspace.equals(request.opt("workspaceId"))
                || !owner.member.equals(request.opt("memberId"))) throw new IllegalArgumentException();
        connect();
        String scope = owner.partition();
        String op = request.getString("op");
        if ("retention".equals(op)) {
            if (!(request.opt("deleteAfterOrganizing") instanceof Boolean enabled)) throw new IllegalArgumentException();
            byte[] body = seal(new byte[]{(byte) (enabled ? 1 : 0)}, scope + "/retention");
            db.execSQL("INSERT OR REPLACE INTO retention(scope,body) VALUES(?,?)", new Object[]{scope, body});
            return object("deleteAfterOrganizing", enabled);
        }
        if ("list".equals(op)) {
            JSONArray result = new JSONArray();
            try (var rows = db.rawQuery("SELECT id,expiry,body FROM meetings WHERE scope=? ORDER BY expiry,id",
                    new String[]{scope})) {
                while (rows.moveToNext()) {
                    String label = scope + "/" + rows.getString(0) + "/meta/" + rows.getLong(1);
                    result.put(new String(open(rows.getBlob(2), label), StandardCharsets.UTF_8));
                }
            }
            return object("rows", result, "deleteAfterOrganizing", deleteAfterOrganizing(scope));
        }
        String id = request.getString("id");
        if (!UUID.fromString(id).toString().equalsIgnoreCase(id)) throw new IllegalArgumentException();
        String[] row = {scope, id};
        if ("forget".equals(op)) {
            db.beginTransaction();
            try {
                db.execSQL("INSERT OR IGNORE INTO forgotten(token) VALUES(?)", new Object[]{tombstone(scope, id)});
                db.delete("meetings", MATCH, row);
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            return object();
        }
        String track = request.optString("track");
        if (!"save".equals(op) && !"mic".equals(track) && !"app".equals(track)) throw new IllegalArgumentException();
        if ("read".equals(op)) {
            long from = number(request, "from"), to = number(request, "to");
            if (from < 0 || to < from || to - from > 28000) throw new IllegalArgumentException();
            try (var current = db.rawQuery("SELECT 1 FROM meetings WHERE " + MATCH, row)) {
                if (!current.moveToFirst()) throw new IllegalArgumentException();
            }
            JSONArray chunks = new JSONArray();
            try (var rows = db.rawQuery("SELECT start,body FROM parts WHERE " + MATCH
                    + " AND track=? AND start>=? AND start<? ORDER BY start",
                    new String[]{scope, id, track, Long.toString(from), Long.toString(to)})) {
                int total = 0;
                while (rows.moveToNext()) {
                    long start = rows.getLong(0);
                    byte[] data = open(rows.getBlob(1), scope + "/" + id + "/" + track + "/" + start);
                    total += data.length;
                    if (total > 1_024_000) throw new IllegalArgumentException();
                    chunks.put(object("startMs", start, "pcm", Base64.getEncoder().encodeToString(data)));
                }
            }
            return object("chunks", chunks);
        }
        if (!"append".equals(op) && !"save".equals(op)) throw new IllegalArgumentException();
        if (!(request.opt("meta") instanceof String meta) || meta.getBytes(StandardCharsets.UTF_8).length > 4096)
            throw new IllegalArgumentException();
        JSONObject fields = new JSONObject(meta);
        Metadata next = Metadata.parse(fields, id, owner);
        // The legacy expiry column is part of the authenticated metadata label.
        long stamp = number(fields, "expires");
        db.beginTransaction();
        try {
            String label = scope + "/" + id + "/meta/" + stamp;
            Metadata previous = null;
            try (var current = db.rawQuery("SELECT expiry,body FROM meetings WHERE " + MATCH, row)) {
                if (current.moveToFirst()) {
                    if (stamp != current.getLong(0)) throw new IllegalArgumentException();
                    byte[] stored = open(current.getBlob(1), label);
                    previous = Metadata.parse(new JSONObject(new String(stored, StandardCharsets.UTF_8)), id, owner);
                }
            }
            next.validateChange(previous, "save".equals(op));
            if (previous == null) {
                // Check alternate UUID spellings only on creation. Appends use the exact indexed ID.
                try (var check = db.compileStatement("SELECT EXISTS(SELECT 1 FROM forgotten WHERE token=?)"
                        + " OR EXISTS(SELECT 1 FROM meetings WHERE " + MATCH + " COLLATE NOCASE)")) {
                    check.bindBlob(1, tombstone(scope, id));
                    check.bindString(2, scope);
                    check.bindString(3, id);
                    if (check.simpleQueryForLong() != 0) throw new IllegalArgumentException();
                }
            }
            if ("append".equals(op)) {
                if (!append(request, scope, id, track)) return object();
            }
            ContentValues values = new ContentValues();
            values.put("body", seal(fields.toString().getBytes(StandardCharsets.UTF_8), label));
            if (previous == null) {
                values.put("scope", scope);
                values.put("id", id);
                values.put("expiry", stamp);
                db.insertOrThrow("meetings", null, values);
            } else if (db.update("meetings", values, MATCH, row) != 1) throw new IllegalStateException();
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        return object();
    }

    private boolean append(JSONObject request, String scope, String id, String track) throws Exception {
        long start = number(request, "startMs");
        String pcm = request.getString("pcm");
        if (start < 0 || start >= MAX_DURATION_MS || pcm.length() > 170668) throw new IllegalArgumentException();
        byte[] samples = Base64.getDecoder().decode(pcm);
        if (samples.length == 0 || samples.length > 128000 || samples.length % 2 != 0) throw new IllegalArgumentException();
        String label = scope + "/" + id + "/" + track + "/" + start;
        try (var existing = db.rawQuery("SELECT body FROM parts WHERE " + MATCH + " AND track=? AND start=?",
                new String[]{scope, id, track, Long.toString(start)})) {
            if (existing.moveToFirst()) {
                if (!Arrays.equals(open(existing.getBlob(0), label), samples)) throw new IllegalArgumentException();
                return false;
            }
        }
        db.execSQL("INSERT INTO parts VALUES(?,?,?,?,?)", new Object[]{scope, id, track, start, seal(samples, label)});
        return true;
    }
}
