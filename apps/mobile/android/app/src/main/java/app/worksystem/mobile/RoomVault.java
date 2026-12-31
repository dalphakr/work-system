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
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;
import static app.worksystem.mobile.WorkspaceClient.object;

/** App-private, backup-excluded queue. Only ciphertext and indexing fields reach SQLite. */
final class RoomVault {
    private static final long DAY = 86_400_000;
    private static final String ALIAS = "work-system.recordings.v1";
    private static final String MATCH = "scope=? AND id=?";
    private final File file;
    private final KeySource keys;
    private final LongSupplier clock;
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private ScheduledFuture<?> cleanup;
    private long nextCleanup = -1;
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
        this(new File(context.getNoBackupFilesDir(), "recordings.sqlite"),
                RoomVault::recordingKey, System::currentTimeMillis);
    }

    RoomVault(File file, KeySource keys, LongSupplier clock) {
        this.file = file;
        this.keys = keys;
        this.clock = clock;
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
            opened.execSQL("CREATE INDEX IF NOT EXISTS deadlines ON meetings(expiry)");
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
    void foreground() { execute(this::sweep); }

    // Expired rows of every account are removed before attempting any key access.
    void sweep() {
        if (!file.exists() && db == null) return;
        connect();
        db.delete("meetings", "expiry<=?", new String[]{Long.toString(clock.getAsLong())});
        schedule();
    }

    private void schedule() {
        long next;
        try (var rows = db.rawQuery("SELECT expiry FROM meetings ORDER BY expiry LIMIT 1", null)) {
            next = rows.moveToFirst() ? rows.getLong(0) : -1;
        }
        if (next == nextCleanup) return;
        if (cleanup != null) cleanup.cancel(false);
        nextCleanup = next;
        if (next >= 0) {
            cleanup = worker.schedule(() -> {
                nextCleanup = -1;
                sweep();
            }, Math.max(1, Math.min(DAY, next - clock.getAsLong())), TimeUnit.MILLISECONDS);
        }
    }

    void close() {
        execute(() -> {
            if (cleanup != null) cleanup.cancel(false);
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

    JSONObject apply(JSONObject request, Owner owner) throws Exception {
        connect();
        sweep();
        if (owner == null || !owner.workspace.equals(request.opt("workspaceId"))
                || !owner.member.equals(request.opt("memberId"))) throw new IllegalArgumentException();
        String scope = owner.partition();
        String op = request.getString("op");
        if ("list".equals(op)) {
            JSONArray result = new JSONArray();
            try (var rows = db.rawQuery("SELECT id,expiry,body FROM meetings WHERE scope=? ORDER BY expiry,id",
                    new String[]{scope})) {
                while (rows.moveToNext()) {
                    String label = scope + "/" + rows.getString(0) + "/meta/" + rows.getLong(1);
                    result.put(new String(open(rows.getBlob(2), label), StandardCharsets.UTF_8));
                }
            }
            return object("rows", result);
        }
        String id = request.getString("id");
        if (!UUID.fromString(id).toString().equalsIgnoreCase(id)) throw new IllegalArgumentException();
        String[] row = {scope, id};
        if ("forget".equals(op)) {
            db.delete("meetings", MATCH, row);
            schedule();
            return object();
        }
        long previous = 0;
        try (var current = db.rawQuery("SELECT expiry FROM meetings WHERE " + MATCH, row)) {
            if (current.moveToFirst()) previous = current.getLong(0);
        }
        String track = request.optString("track");
        if (!"save".equals(op) && !"mic".equals(track) && !"app".equals(track)) throw new IllegalArgumentException();
        if ("read".equals(op)) {
            long from = number(request, "from"), to = number(request, "to");
            if (previous == 0 || from < 0 || to < from || to - from > 28000) throw new IllegalArgumentException();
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
        String meta = request.getString("meta");
        if (meta.getBytes(StandardCharsets.UTF_8).length > 4096) throw new IllegalArgumentException();
        JSONObject fields = new JSONObject(meta);
        long now = clock.getAsLong();
        long expires = number(fields, "expires");
        if (!id.equals(fields.opt("id")) || expires <= now) throw new IllegalArgumentException();
        long expiry = Math.min(expires, previous > 0 ? previous : now + DAY);
        if (expiry != expires) meta = fields.put("expires", expiry).toString();
        ContentValues values = new ContentValues();
        values.put("expiry", expiry);
        values.put("body", seal(meta.getBytes(StandardCharsets.UTF_8), scope + "/" + id + "/meta/" + expiry));
        db.beginTransaction();
        try {
            if ("append".equals(op)) {
                if (previous == 0) throw new IllegalArgumentException();
                if (!append(request, scope, id, track)) return object();
            }
            if (previous == 0) {
                values.put("scope", scope);
                values.put("id", id);
                db.insertOrThrow("meetings", null, values);
            } else if (db.update("meetings", values, MATCH, row) != 1) throw new IllegalStateException();
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        schedule();
        return object();
    }

    private boolean append(JSONObject request, String scope, String id, String track) throws Exception {
        long start = number(request, "startMs");
        String pcm = request.getString("pcm");
        if (start < 0 || start >= DAY || pcm.length() > 170668) throw new IllegalArgumentException();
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
