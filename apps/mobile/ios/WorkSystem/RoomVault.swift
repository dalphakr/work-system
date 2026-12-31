import CryptoKit
import Foundation
import SQLite3

/// The registration comes from the authenticated native session. The WebView
/// supplies only the workspace and member it expects to still be viewing.
struct RoomOwner: Equatable, Sendable {
    let registration: String
    let workspaceId: String
    let memberId: String

    var partition: String {
        let fields = [registration, workspaceId, memberId].map { "\($0.utf8.count):\($0)" }.joined()
        return SHA256.hash(data: Data(fields.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

actor RoomVault {
    static let shared = RoomVault(root: FileManager.default.urls(for: .applicationSupportDirectory,
        in: .userDomainMask).first?.appendingPathComponent("DeviceRecordings", isDirectory: true))

    struct Request: Decodable, Sendable {
        let op: String
        let workspaceId: String
        let memberId: String
        let id: String?
        let meta: String?
        let track: String?
        let startMs: Int64?
        let pcm: String?
        let from: Int64?
        let to: Int64?
    }

    enum Reply: Sendable {
        case saved
        case rows([String])
        case chunks([(Int64, String)])

        var value: [String: Any] {
            switch self {
            case .saved: return [:]
            case .rows(let rows): return ["rows": rows]
            case .chunks(let chunks):
                return ["chunks": chunks.map { ["startMs": $0.0, "pcm": $0.1] as [String: Any] }]
            }
        }
    }

    private static let day: Int64 = 86_400_000
    private let root: URL?
    private var database: Database?
    private var localKey: SymmetricKey?
    private var cleanup: Task<Void, Never>?
    private var nextCleanup: Int64?
    private let clock: @Sendable () -> Int64

    init(root: URL?, clock: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) {
        self.root = root
        self.clock = clock
    }

    private func open() throws -> Database {
        if let database { return database }
        guard var root else { throw Failure.storage }
        let files = FileManager.default
        try files.createDirectory(at: root, withIntermediateDirectories: true,
                                  attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
                                               .posixPermissions: 0o700])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try root.setResourceValues(flags)
        let opened = try Database(root.appendingPathComponent("meetings.sqlite"))
        database = opened
        return opened
    }

    // Device data protection also covers the short-lived journal and the
    // independent random key. Never reuse a login, cookie, or push key.
    private func key() throws -> SymmetricKey {
        if let localKey { return localKey }
        guard let file = root?.appendingPathComponent("recording.key") else { throw Failure.storage }
        if !FileManager.default.fileExists(atPath: file.path) {
            let bytes = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
            try bytes.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        }
        let bytes = try Data(contentsOf: file)
        guard bytes.count == 32 else { throw Failure.storage }
        let result = SymmetricKey(data: bytes)
        localKey = result
        return result
    }

    private func seal(_ bytes: Data, _ label: String) throws -> Data {
        guard let data = try AES.GCM.seal(bytes, using: key(), authenticating: Data(label.utf8)).combined
        else { throw Failure.storage }
        return data
    }

    private func unseal(_ bytes: Data, _ label: String) throws -> Data {
        try AES.GCM.open(AES.GCM.SealedBox(combined: bytes), using: key(), authenticating: Data(label.utf8))
    }

    /// Called on launch and foreground entry, even when no workspace is open.
    /// Expiry is indexed independently of the key and the current registration.
    func sweep() throws {
        guard let root, FileManager.default.fileExists(atPath: root.appendingPathComponent("meetings.sqlite").path)
        else { return }
        let db = try open()
        try db.query("DELETE FROM meetings WHERE expiry<=?", [.number(clock())])
        try schedule(db)
    }

    private func schedule(_ db: Database) throws {
        var earliest: Int64?
        try db.query("SELECT expiry FROM meetings ORDER BY expiry LIMIT 1") { statement in
            earliest = sqlite3_column_int64(statement, 0)
        }
        if earliest == nextCleanup { return }
        cleanup?.cancel()
        nextCleanup = earliest
        guard let earliest else { return }
        let delay = min(Self.day, max(1, earliest - clock()))
        cleanup = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            await self?.expire()
        }
    }

    private func expire() {
        nextCleanup = nil
        try? sweep()
    }

    func apply(_ request: Request, owner: RoomOwner) throws -> Reply {
        try Task.checkCancellation()
        let db = try open()
        let now = clock()
        // Commit cleanup separately so malformed or unauthorized requests
        // cannot roll it back, including when a key has become inaccessible.
        try db.query("DELETE FROM meetings WHERE expiry<=?", [.number(now)])
        defer { try? schedule(db) }
        guard !owner.registration.isEmpty, !owner.memberId.isEmpty, !owner.workspaceId.isEmpty,
              request.memberId == owner.memberId, request.workspaceId == owner.workspaceId else {
            throw Failure.invalid
        }
        let scope = owner.partition
        if request.op == "list" {
            var rows = [String]()
            try db.query("SELECT id,expiry,body FROM meetings WHERE scope=? ORDER BY expiry,id", [.text(scope)]) { st in
                let id = String(cString: sqlite3_column_text(st, 0))
                let expiry = sqlite3_column_int64(st, 1)
                let raw = try unseal(Database.blob(st, 2), "\(scope)/\(id)/meta/\(expiry)")
                guard let meta = String(data: raw, encoding: .utf8) else { throw Failure.storage }
                rows.append(meta)
            }
            return .rows(rows)
        }
        guard let input = request.id, let uuid = UUID(uuidString: input) else { throw Failure.invalid }
        let id = uuid.uuidString
        let row: [Binding] = [.text(scope), .text(id)]
        let identity = "\(scope)/\(id)"
        if request.op == "forget" {
            try db.query("DELETE FROM meetings WHERE scope=? AND id=?", row)
            return .saved
        }
        var previous: Int64?
        try db.query("SELECT expiry FROM meetings WHERE scope=? AND id=?", row) { previous = sqlite3_column_int64($0, 0) }
        let track = request.track ?? ""
        let validTrack = track == "mic" || track == "app"
        if request.op == "read" {
            guard previous != nil, validTrack, let from = request.from, let to = request.to,
                  from >= 0, to >= from, to - from <= 28_000 else { throw Failure.invalid }
            var chunks = [(Int64, String)]()
            var total = 0
            try db.query("""
                SELECT start,body FROM parts WHERE scope=? AND id=? AND track=? AND start>=? AND start<? ORDER BY start
                """, row + [.text(track), .number(from), .number(to)]) { st in
                let start = sqlite3_column_int64(st, 0)
                let data = try unseal(Database.blob(st, 1), "\(identity)/\(track)/\(start)")
                total += data.count
                guard total <= 1_024_000 else { throw Failure.invalid }
                chunks.append((start, data.base64EncodedString()))
            }
            return .chunks(chunks)
        }
        guard request.op == "save" || request.op == "append", let meta = request.meta,
              meta.utf8.count <= 4096,
              var fields = try JSONSerialization.jsonObject(with: Data(meta.utf8)) as? [String: Any],
              fields["id"] as? String == input, let requested = fields["expires"] as? Int64,
              requested > now else { throw Failure.invalid }
        let expiry = min(requested, previous ?? (now + Self.day))
        var raw = Data(meta.utf8)
        if expiry != requested {
            fields["expires"] = expiry
            raw = try JSONSerialization.data(withJSONObject: fields, options: [.withoutEscapingSlashes])
        }
        let body = try seal(raw, "\(identity)/meta/\(expiry)")
        try db.transaction {
            if request.op == "append" {
                guard previous != nil, validTrack, let start = request.startMs, start >= 0, start < Self.day,
                      let encoded = request.pcm, encoded.utf8.count <= 170_668,
                      let pcm = Data(base64Encoded: encoded), !pcm.isEmpty, pcm.count <= 128_000,
                      pcm.count.isMultiple(of: 2) else { throw Failure.invalid }
                let part = row + [.text(track), .number(start)]
                let label = "\(identity)/\(track)/\(start)"
                var retry = false
                try db.query("SELECT body FROM parts WHERE scope=? AND id=? AND track=? AND start=?", part) { st in
                    guard try unseal(Database.blob(st, 0), label) == pcm else { throw Failure.invalid }
                    retry = true
                }
                if retry { return }
                try db.query("INSERT INTO parts VALUES (?,?,?,?,?)", part + [.blob(try seal(pcm, label))])
            }
            try db.query("""
                INSERT INTO meetings VALUES (?,?,?,?) ON CONFLICT(scope,id)
                DO UPDATE SET expiry=excluded.expiry, body=excluded.body
                """, row + [.number(expiry), .blob(body)])
        }
        return .saved
    }

    private enum Failure: Error { case storage, invalid }
    private enum Binding { case text(String), number(Int64), blob(Data) }

    private final class Database {
        private let db: OpaquePointer
        init(_ url: URL) throws {
            var ptr: OpaquePointer?
            guard sqlite3_open_v2(url.path, &ptr, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
                                  nil) == SQLITE_OK, let ptr else {
                sqlite3_close(ptr)
                throw Failure.storage
            }
            db = ptr
            sqlite3_busy_timeout(db, 2000)
            guard sqlite3_exec(db, """
                PRAGMA foreign_keys=ON;
                PRAGMA secure_delete=ON;
                PRAGMA journal_mode=DELETE;
                CREATE TABLE IF NOT EXISTS meetings(scope TEXT,id TEXT,expiry INTEGER NOT NULL,body BLOB NOT NULL,
                    PRIMARY KEY(scope,id)) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS deadlines ON meetings(expiry);
                CREATE TABLE IF NOT EXISTS parts(scope TEXT,id TEXT,track TEXT,start INTEGER,body BLOB NOT NULL,
                    PRIMARY KEY(scope,id,track,start),
                    FOREIGN KEY(scope,id) REFERENCES meetings(scope,id) ON DELETE CASCADE) WITHOUT ROWID;
                """, nil, nil, nil) == SQLITE_OK else { throw Failure.storage }
        }
        deinit { sqlite3_close(db) }

        static func blob(_ st: OpaquePointer, _ index: Int32) -> Data {
            Data(bytes: sqlite3_column_blob(st, index), count: Int(sqlite3_column_bytes(st, index)))
        }

        func transaction(_ operation: () throws -> Void) throws {
            try query("BEGIN IMMEDIATE")
            do {
                try operation()
                try Task.checkCancellation()
                try query("COMMIT")
            } catch {
                try? query("ROLLBACK")
                throw error
            }
        }

        func query(_ sql: String, _ args: [Binding] = [], row: (OpaquePointer) throws -> Void = { _ in }) throws {
            var pointer: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &pointer, nil) == SQLITE_OK, let pointer else { throw Failure.storage }
            defer { sqlite3_finalize(pointer) }
            let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            for (offset, arg) in args.enumerated() {
                let index = Int32(offset + 1)
                let status: Int32
                switch arg {
                case .text(let text): status = sqlite3_bind_text(pointer, index, text, -1, copy)
                case .number(let value): status = sqlite3_bind_int64(pointer, index, value)
                case .blob(let data):
                    status = data.withUnsafeBytes { sqlite3_bind_blob(pointer, index, $0.baseAddress, Int32($0.count), copy) }
                }
                guard status == SQLITE_OK else { throw Failure.storage }
            }
            while true {
                switch sqlite3_step(pointer) {
                case SQLITE_ROW: try row(pointer)
                case SQLITE_DONE: return
                default: throw Failure.storage
                }
            }
        }
    }
}
