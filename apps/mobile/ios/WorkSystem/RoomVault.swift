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

    // PadSession identifies its registration by UUID/origin. Its transient
    // loopback origin is never part of the publisher's storage scope.
    func matches(_ scope: String) throws -> Bool {
        let parts = registration.split(separator: "/", maxSplits: 1)
        let tablet = parts.count == 2 && UUID(uuidString: String(parts[0])) != nil
        let expected = [workspaceId, memberId, tablet ? "ipad" : registration]
        return try Data(scope.utf8) == JSONSerialization.data(withJSONObject: expected, options: .withoutEscapingSlashes)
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
        let deleteAfterOrganizing: Bool?
    }

    enum Reply: Sendable {
        case saved
        case rows([String], deleteAfterOrganizing: Bool)
        case retention(Bool)
        case chunks([(Int64, String)])

        var value: [String: Any] {
            switch self {
            case .saved: return [:]
            case .rows(let rows, let enabled): return ["rows": rows, "deleteAfterOrganizing": enabled]
            case .retention(let enabled): return ["deleteAfterOrganizing": enabled]
            case .chunks(let chunks):
                return ["chunks": chunks.map { ["startMs": $0.0, "pcm": $0.1] as [String: Any] }]
            }
        }
    }

    private static let maxDurationMs: Int64 = 86_400_000
    private let root: URL?
    private var database: Database?
    private var localKey: SymmetricKey?

    init(root: URL?) {
        self.root = root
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

    // iPhone and iPad record locally with workspace models only. A paired
    // meeting, including its personal route or stop permit, lives on the Mac.
    private struct Metadata {
        enum Choice: Equatable {
            case unselected, legacy
            case queued(key: String, confirmedCost: Bool)
            case accepted(key: String, confirmedCost: Bool)
        }
        let fields: [String: Any]
        let channel: String
        let language: String
        let source: String
        let state: String
        // The legacy expiry column is part of the authenticated metadata label.
        let stamp: Int64
        let isPrivate: Bool
        let choice: Choice

        private static func flag(_ value: Any?) throws -> Bool {
            guard let flag = value as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID()
            else { throw Failure.invalid }
            return flag.boolValue
        }

        private static func consent(_ value: Any?) throws -> Bool {
            guard let value else { return false }
            guard try flag(value) else { throw Failure.invalid }
            return true
        }

        init(_ fields: [String: Any], id: String, owner: RoomOwner) throws {
            guard Set(fields.keys).isSubset(of: ["id", "scope", "channelId", "language", "source", "isPrivate",
                    "durationMs", "incomplete", "state", "expires", "recordedAt", "model", "queuedModel",
                    "modelSelectionVersion"]),
                  fields["id"] as? String == id, let scope = fields["scope"] as? String, try owner.matches(scope),
                  let channel = fields["channelId"] as? String, (1...200).contains(channel.utf16.count),
                  let language = fields["language"] as? String, !language.isEmpty,
                  let source = fields["source"] as? String, ["room", "file"].contains(source),
                  let state = fields["state"] as? String,
                  ["recording", "discarding", "pending", "processing", "failed", "archived"].contains(state),
                  let expires = fields["expires"] as? NSNumber, CFGetTypeID(expires) != CFBooleanGetTypeID(),
                  let stamp = expires as? Int64, stamp > 0,
                  let duration = fields["durationMs"] as? NSNumber, CFGetTypeID(duration) != CFBooleanGetTypeID(),
                  let ms = duration as? Int64, (0...RoomVault.maxDurationMs).contains(ms),
                  fields["recordedAt"] == nil || fields["recordedAt"] is String
            else { throw Failure.invalid }
            _ = try Self.flag(fields["incomplete"])
            isPrivate = try Self.flag(fields["isPrivate"])
            self.fields = fields
            self.channel = channel
            self.language = language
            self.source = source
            self.state = state
            self.stamp = stamp
            let queued = fields["queuedModel"] != nil
            if let marker = fields["modelSelectionVersion"] {
                guard let version = marker as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
                      version == 1 else { throw Failure.invalid }
                if fields["model"] == nil && !queued {
                    choice = .unselected
                    return
                }
            }
            guard !queued || (fields["modelSelectionVersion"] != nil && fields["model"] == nil),
                  let model = fields[queued ? "queuedModel" : "model"] as? [String: Any],
                  model["scope"] as? String == "workspace",
                  Set(model.keys).isSubset(of: ["scope", "allowPrivate", "selectionKey", "confirmedCost"]),
                  try Self.consent(model["allowPrivate"]) == isPrivate else { throw Failure.invalid }
            if fields["modelSelectionVersion"] != nil {
                guard ["pending", "processing", "failed", "archived"].contains(state),
                      let key = model["selectionKey"] as? String,
                      key.wholeMatch(of: #/[A-Za-z0-9_-]{1,128}/#) != nil else { throw Failure.invalid }
                let cost = try Self.consent(model["confirmedCost"])
                choice = queued ? .queued(key: key, confirmedCost: cost) : .accepted(key: key, confirmedCost: cost)
            } else {
                guard model["selectionKey"] == nil, model["confirmedCost"] == nil else { throw Failure.invalid }
                choice = .legacy
            }
        }

        func validateChange(from old: Metadata, save: Bool) throws {
            guard channel.utf8.elementsEqual(old.channel.utf8), language == old.language, source == old.source,
                  old.state != "archived", stamp == old.stamp,
                  save || state == "recording",
                  state != "recording" || old.state == "recording",
                  old.state != "discarding" || state == "discarding" else { throw Failure.invalid }
            guard old.isPrivate == isPrivate || (save && state == "recording" && old.state == "recording")
            else { throw Failure.invalid }
            if old.choice == choice {
                if old.state != "recording" || state == "archived" {
                    guard try recordingFields(statusUpdate: true) == old.recordingFields(statusUpdate: true)
                    else { throw Failure.invalid }
                }
                return
            }
            guard save, try recordingFields() == old.recordingFields() else { throw Failure.invalid }
            switch (old.choice, choice) {
            case (.unselected, .queued), (.unselected, .accepted), (.queued, .unselected), (.legacy, .accepted):
                break
            case (.queued(let key, let cost), .accepted(let accepted, let confirmed)):
                guard key == accepted, cost == confirmed else { throw Failure.invalid }
            default: throw Failure.invalid
            }
        }

        private func recordingFields(statusUpdate: Bool = false) throws -> Data {
            var omitted: Set<String> = ["model", "queuedModel", "modelSelectionVersion"]
            if statusUpdate { omitted.insert("state") }
            let rest = fields.filter { !omitted.contains($0.key) }
            return try JSONSerialization.data(withJSONObject: rest, options: .sortedKeys)
        }
    }

    func apply(_ request: Request, owner: RoomOwner) throws -> Reply {
        try Task.checkCancellation()
        guard !owner.registration.isEmpty, !owner.memberId.isEmpty, !owner.workspaceId.isEmpty,
              request.memberId == owner.memberId, request.workspaceId == owner.workspaceId else {
            throw Failure.invalid
        }
        let db = try open()
        let scope = owner.partition
        if request.op == "retention" {
            guard let enabled = request.deleteAfterOrganizing else { throw Failure.invalid }
            let body = try seal(Data([enabled ? 1 : 0]), "\(scope)/retention")
            try db.transaction {
                try db.query("INSERT OR REPLACE INTO retention(scope,body) VALUES (?,?)", [.text(scope), .blob(body)])
            }
            return .retention(enabled)
        }
        if request.op == "list" {
            var enabled = false
            try db.query("SELECT body FROM retention WHERE scope=?", [.text(scope)]) { st in
                let flag = try unseal(Database.blob(st, 0), "\(scope)/retention")
                guard flag.count == 1, flag[0] <= 1 else { throw Failure.storage }
                enabled = flag[0] == 1
            }
            var rows = [String]()
            try db.query("SELECT id,expiry,body FROM meetings WHERE scope=? ORDER BY expiry,id", [.text(scope)]) { st in
                let id = String(cString: sqlite3_column_text(st, 0))
                let expiry = sqlite3_column_int64(st, 1)
                let raw = try unseal(Database.blob(st, 2), "\(scope)/\(id)/meta/\(expiry)")
                guard let meta = String(data: raw, encoding: .utf8) else { throw Failure.storage }
                rows.append(meta)
            }
            return .rows(rows, deleteAfterOrganizing: enabled)
        }
        guard let input = request.id, input.utf8.count == 36, let uuid = UUID(uuidString: input) else { throw Failure.invalid }
        let id = uuid.uuidString
        let row: [Binding] = [.text(scope), .text(id)]
        let identity = "\(scope)/\(id)"
        // Only a digest survives deletion, so a delayed save cannot recreate this ID.
        func tombstone() -> Binding { .blob(Data(SHA256.hash(data: Data(identity.utf8)))) }
        if request.op == "forget" {
            try db.transaction {
                try db.query("INSERT OR IGNORE INTO forgotten(token) VALUES (?)", [tombstone()])
                try db.query("DELETE FROM meetings WHERE scope=? AND id=?", row)
            }
            return .saved
        }
        let track = request.track ?? ""
        let validTrack = track == "mic" || track == "app"
        if request.op == "read" {
            var exists = false
            try db.query("SELECT 1 FROM meetings WHERE scope=? AND id=?", row) { _ in exists = true }
            guard exists, validTrack, let from = request.from, let to = request.to,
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
              let fields = try JSONSerialization.jsonObject(with: Data(meta.utf8)) as? [String: Any]
        else { throw Failure.invalid }
        let next = try Metadata(fields, id: input, owner: owner)
        try db.transaction {
            var exists = false
            try db.query("SELECT expiry,body FROM meetings WHERE scope=? AND id=?", row) { st in
                let expiry = sqlite3_column_int64(st, 0)
                guard next.stamp == expiry else { throw Failure.invalid }
                let data = try unseal(Database.blob(st, 1), "\(identity)/meta/\(expiry)")
                guard let old = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Failure.invalid }
                try next.validateChange(from: Metadata(old, id: input, owner: owner), save: request.op == "save")
                exists = true
            }
            if !exists {
                guard request.op == "save", next.state != "archived",
                      next.choice == .unselected || next.choice == .legacy else { throw Failure.invalid }
                try db.query("SELECT 1 FROM forgotten WHERE token=?", [tombstone()]) { _ in throw Failure.invalid }
            }
            if request.op == "append" {
                guard validTrack, let start = request.startMs, start >= 0, start < Self.maxDurationMs,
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
            let raw = try JSONSerialization.data(withJSONObject: fields, options: .withoutEscapingSlashes)
            let body = try seal(raw, "\(identity)/meta/\(next.stamp)")
            try db.query("""
                INSERT INTO meetings VALUES (?,?,?,?) ON CONFLICT(scope,id)
                DO UPDATE SET body=excluded.body
                """, row + [.number(next.stamp), .blob(body)])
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
                CREATE TABLE IF NOT EXISTS retention(scope TEXT PRIMARY KEY,body BLOB NOT NULL) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS forgotten(token BLOB PRIMARY KEY) WITHOUT ROWID;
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
