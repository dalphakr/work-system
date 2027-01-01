import CryptoKit
import Foundation
import LocalAuthentication
import SQLite3

// A recording has its own non-exportable device key. Only the Secure Enclave
// representation and the peer's public point are persisted. Neither operation
// looks up a Keychain item or requires a user-presence prompt.
private struct RecordingKey {
    let handle: Data
    let peer: Data
    let secret: SymmetricKey

    init(recording: Data, handle: Data? = nil, peer: Data? = nil) throws {
        let context = LAContext()
        context.interactionNotAllowed = true
        let device: SecureEnclave.P256.KeyAgreement.PrivateKey
        let point: P256.KeyAgreement.PublicKey
        if let handle, let peer {
            device = try .init(dataRepresentation: handle, authenticationContext: context)
            point = try .init(x963Representation: peer)
        } else {
            device = try .init(authenticationContext: context)
            point = P256.KeyAgreement.PrivateKey().publicKey
        }
        self.handle = device.dataRepresentation
        self.peer = point.x963Representation
        let shared = try device.sharedSecretFromKeyAgreement(with: point)
        secret = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: recording,
            sharedInfo: Data("Work System device meeting v1".utf8), outputByteCount: 32)
    }

    func seal(_ data: Data, label: String) throws -> Data {
        let box = try AES.GCM.seal(data, using: secret, authenticating: Data(label.utf8))
        guard let bytes = box.combined else { throw VaultError.invalid }
        return bytes
    }

    func open(_ data: Data, label: String) throws -> Data {
        try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: secret, authenticating: Data(label.utf8))
    }
}

private enum VaultError: Error { case invalid, unavailable, missing, conflict }

// Only identifiers and recording-specific consent belong in metadata.
// Provider settings, credentials and prompts never enter this vault.
private struct RecordingModel: Equatable {
    enum Route: Equatable {
        case workspace
        case personal(connection: String, model: Data)
    }
    let route: Route
    let selectionKey: String?
    let confirmedCost: Bool
    let allowPrivate: Bool

    init(_ value: Any?, versioned: Bool) throws {
        guard let fields = value as? [String: Any] else { throw VaultError.invalid }
        confirmedCost = try consent(fields["confirmedCost"])
        allowPrivate = try consent(fields["allowPrivate"])
        guard versioned || !confirmedCost else { throw VaultError.invalid }
        switch fields["scope"] as? String {
        case "workspace":
            guard Set(fields.keys).isSubset(of: ["scope", "allowPrivate", "selectionKey", "confirmedCost"]),
                  versioned == (fields["selectionKey"] != nil) else { throw VaultError.invalid }
            if versioned {
                guard let key = fields["selectionKey"] as? String,
                      key.wholeMatch(of: #/[A-Za-z0-9_-]{1,128}/#) != nil else { throw VaultError.invalid }
                selectionKey = key
            } else {
                selectionKey = nil
            }
            route = .workspace
        case "personal":
            guard Set(fields.keys).isSubset(of: ["scope", "aiModelId", "modelId", "confirmedCost"]),
                  let connection = fields["aiModelId"] as? String, connection.utf8.count == 36,
                  UUID(uuidString: connection) != nil, let model = fields["modelId"] as? String,
                  (1...256).contains(model.utf16.count), !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  model.rangeOfCharacter(from: .controlCharacters) == nil else { throw VaultError.invalid }
            // Provider identifiers compare byte for byte, even across Unicode normalizations.
            route = .personal(connection: connection, model: Data(model.utf8))
            selectionKey = nil
        default: throw VaultError.invalid
        }
    }
}

// A stopped recording can wait for a choice or for the server to accept it.
// No pending network operation grants permission to change an accepted model.
private enum RecordingSelection: Equatable {
    case unselected
    case queued(RecordingModel)
    case accepted(RecordingModel)
    case legacy(RecordingModel)

    init(_ metadata: [String: Any]) throws {
        let versioned = metadata["modelSelectionVersion"] != nil
        if versioned {
            guard try integer(metadata["modelSelectionVersion"]) == 1 else { throw VaultError.invalid }
            if metadata["model"] == nil && metadata["queuedModel"] == nil {
                self = .unselected
                return
            }
        }
        let queued = metadata["queuedModel"] != nil
        guard !queued || (versioned && metadata["model"] == nil),
              let state = metadata["state"] as? String else { throw VaultError.invalid }
        let model = try RecordingModel(metadata[queued ? "queuedModel" : "model"], versioned: versioned)
        let isPrivate = try boolean(metadata["isPrivate"])
        guard isPrivate || !model.allowPrivate else { throw VaultError.invalid }
        if versioned {
            guard ["pending", "processing", "failed", "archived"].contains(state),
                  model.route != .workspace || isPrivate == model.allowPrivate else { throw VaultError.invalid }
            self = queued ? .queued(model) : .accepted(model)
        } else {
            // Older paired recordings may have paused to request private consent.
            guard !isPrivate || model.route != .workspace || model.allowPrivate ||
                  state == "recording" || state == "discarding" || state == "archived" else { throw VaultError.invalid }
            self = .legacy(model)
        }
    }

    func validateChange(from old: [String: Any], to next: [String: Any], save: Bool) throws {
        let previous = try RecordingSelection(old)
        if next["state"] as? String == "archived" {
            // Access can end before a model is chosen or a recording is stopped.
            // Archiving may change only the state, never the choice or consent.
            guard save, self == previous,
                  try recordingFields(old, statusUpdate: true) == recordingFields(next, statusUpdate: true)
            else { throw VaultError.conflict }
            return
        }
        let wasPrivate = try boolean(old["isPrivate"])
        let isPrivate = try boolean(next["isPrivate"])
        if wasPrivate != isPrivate {
            // Remote Stop can narrow the audience while the last Mac audio
            // part drains. That append still cannot add a model or consent.
            let paired = old["source"] as? String == "mac"
            guard old["state"] as? String == "recording", save || (paired && isPrivate),
                  isPrivate || (next["state"] as? String == "recording" && !paired)
            else { throw VaultError.conflict }
        }
        if self == previous {
            if old["state"] as? String != "recording" {
                guard try recordingFields(old, statusUpdate: true) == recordingFields(next, statusUpdate: true)
                else { throw VaultError.conflict }
            }
            return
        }
        guard save else { throw VaultError.conflict }
        switch (previous, self) {
        case (.legacy(let before), .legacy(let after)):
            guard old["state"] as? String == "recording", next["state"] as? String == "recording",
                  before.route == .workspace, after.route == .workspace,
                  !before.allowPrivate, after.allowPrivate, isPrivate else { throw VaultError.conflict }
            return
        case (.legacy(let before), .accepted(let after)):
            guard before.route == after.route, before.allowPrivate == after.allowPrivate,
                  after.selectionKey != nil || after.confirmedCost else { throw VaultError.conflict }
        case (.queued(let before), .accepted(let after)):
            guard before == after else { throw VaultError.conflict }
        case (.unselected, .queued), (.unselected, .accepted), (.queued, .unselected):
            break
        default: throw VaultError.conflict
        }
        guard try recordingFields(old) == recordingFields(next) else { throw VaultError.conflict }
    }

    private func recordingFields(_ metadata: [String: Any], statusUpdate: Bool = false) throws -> Data {
        var omitted: Set<String> = ["model", "queuedModel", "modelSelectionVersion"]
        if statusUpdate { omitted.insert("state") }
        let fields = metadata.filter { !omitted.contains($0.key) }
        return try JSONSerialization.data(withJSONObject: fields, options: .sortedKeys)
    }
}

private func boolean(_ value: Any?) throws -> Bool {
    guard let flag = value as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else { throw VaultError.invalid }
    return flag.boolValue
}

private func consent(_ value: Any?) throws -> Bool {
    guard let value else { return false }
    guard try boolean(value) else { throw VaultError.invalid }
    return true
}

private enum Field {
    case integer(Int64)
    case bytes(Data)
}

private func bytes(_ statement: OpaquePointer, _ column: Int32) throws -> Data {
    guard let data = sqlite3_column_blob(statement, column) else { throw VaultError.invalid }
    return Data(bytes: data, count: Int(sqlite3_column_bytes(statement, column)))
}

private func integer(_ value: Any?, maximum: Int64 = 86_400_000) throws -> Int64 {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          number.doubleValue == Double(number.int64Value), (0...maximum).contains(number.int64Value)
    else { throw VaultError.invalid }
    return number.int64Value
}

private struct Recording {
    let key: RecordingKey
    let expires: Int64
    let meta: Data

    func metadata() throws -> String {
        let plain = try key.open(meta, label: "meta:\(expires)")
        guard let text = String(data: plain, encoding: .utf8) else { throw VaultError.invalid }
        return text
    }
}

// All requests run on a serial queue. A single transaction records a part and
// advances its metadata. The legacy expires column authenticates metadata.
// New recordings use their creation timestamp in the same field.
final class RecordingVault {
    private let db: OpaquePointer
    private static let maxDurationMs: Int64 = 86_400_000

    init(directory: URL) throws {
        let files = FileManager.default
        var root = directory
        try files.createDirectory(at: root, withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        let attrs = try files.attributesOfItem(atPath: root.path)
        guard attrs[.type] as? FileAttributeType == .typeDirectory,
              attrs[.ownerAccountID] as? UInt32 == getuid() else { throw VaultError.unavailable }
        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: root.path)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try root.setResourceValues(flags)

        // macOS aliases /var to /private/var. Resolve the validated parent
        // only, retaining SQLite's no-follow check on the database itself.
        guard let physical = realpath(root.path, nil) else { throw VaultError.unavailable }
        defer { free(physical) }
        let path = String(cString: physical) + "/recordings.sqlite"
        var connection: OpaquePointer?
        let mode = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW
        guard sqlite3_open_v2(path, &connection, mode, nil) == SQLITE_OK, let connection else {
            sqlite3_close(connection)
            throw VaultError.unavailable
        }
        db = connection
        sqlite3_busy_timeout(db, 3000)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
        try execute("""
            PRAGMA journal_mode=DELETE;
            PRAGMA synchronous=FULL;
            PRAGMA foreign_keys=ON;
            PRAGMA secure_delete=ON;
            PRAGMA temp_store=MEMORY;
            CREATE TABLE IF NOT EXISTS recordings(
              owner BLOB NOT NULL, id BLOB PRIMARY KEY, expires INTEGER NOT NULL,
              handle BLOB NOT NULL, peer BLOB NOT NULL, metadata BLOB NOT NULL
            ) WITHOUT ROWID;
            DROP INDEX IF EXISTS deadline;
            CREATE INDEX IF NOT EXISTS owned ON recordings(owner, expires);
            CREATE TABLE IF NOT EXISTS delete_after_organizing(
              owner BLOB PRIMARY KEY
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS forgotten_recordings(
              id BLOB PRIMARY KEY
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS parts(
              id BLOB NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
              track INTEGER NOT NULL, start INTEGER NOT NULL, audio BLOB NOT NULL,
              PRIMARY KEY(id, track, start)
            ) WITHOUT ROWID;
            """)
    }

    deinit { sqlite3_close(db) }

    private func execute(_ sql: String) throws {
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw VaultError.unavailable }
    }

    private func query(_ sql: String, _ fields: [Field], row: (OpaquePointer) throws -> Void = { _ in }) throws {
        var prepared: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &prepared, nil) == SQLITE_OK, let prepared else {
            throw VaultError.unavailable
        }
        defer { sqlite3_finalize(prepared) }
        for (i, field) in fields.enumerated() {
            let index = Int32(i + 1)
            let code: Int32
            switch field {
            case .integer(let number):
                code = sqlite3_bind_int64(prepared, index, number)
            case .bytes(let data):
                code = data.withUnsafeBytes { raw in
                    sqlite3_bind_blob(prepared, index, raw.baseAddress, Int32(raw.count),
                                      unsafeBitCast(-1, to: sqlite3_destructor_type.self))
                }
            }
            guard code == SQLITE_OK else { throw VaultError.unavailable }
        }
        while true {
            switch sqlite3_step(prepared) {
            case SQLITE_ROW: try row(prepared)
            case SQLITE_DONE: return
            default: throw VaultError.unavailable
            }
        }
    }

    private func load(owner: Data, id: Data? = nil) throws -> [Recording] {
        var fields = [Field.bytes(owner)]
        var sql = "SELECT id, expires, handle, peer, metadata FROM recordings WHERE owner = ?"
        if let id {
            fields.append(.bytes(id))
            sql += " AND id = ?"
        }
        var results: [Recording] = []
        try query(sql + " ORDER BY expires, id", fields) { row in
            let key = try RecordingKey(recording: owner + bytes(row, 0), handle: bytes(row, 2), peer: bytes(row, 3))
            results.append(try Recording(key: key, expires: sqlite3_column_int64(row, 1), meta: bytes(row, 4)))
        }
        return results
    }

    private func track(_ request: [String: Any]) throws -> Int64 {
        switch request["track"] as? String {
        case "mic": return 0
        case "app": return 1
        default: throw VaultError.invalid
        }
    }

    private func read(_ request: [String: Any], _ id: Data, _ key: RecordingKey) throws -> [[String: Any]] {
        let channel = try track(request)
        let from = try integer(request["from"])
        let to = try integer(request["to"])
        guard to >= from, to - from <= 28_000 else { throw VaultError.invalid }
        var chunks: [[String: Any]] = []
        var total = 0
        try query("SELECT start, audio FROM parts WHERE id=? AND track=? AND start>=? AND start<? ORDER BY start",
                  [.bytes(id), .integer(channel), .integer(from), .integer(to)]) { row in
            let start = sqlite3_column_int64(row, 0)
            let pcm = try key.open(bytes(row, 1), label: "part:\(channel):\(start)")
            total += pcm.count
            // A final 4 s part may extend beyond the upper edge of the window.
            guard total <= 32 * 32_000, chunks.count < 2048 else { throw VaultError.invalid }
            chunks.append(["startMs": start, "pcm": pcm.base64EncodedString()])
        }
        return chunks
    }

    private func append(_ request: [String: Any], _ id: Data, _ key: RecordingKey) throws -> Bool {
        let channel = try track(request)
        let start = try integer(request["startMs"])
        guard let encoded = request["pcm"] as? String, encoded.utf8.count <= 170_668,
              let pcm = Data(base64Encoded: encoded), (1...128_000).contains(pcm.count),
              pcm.count.isMultiple(of: 2), start + Int64((pcm.count + 31) / 32) <= Self.maxDurationMs
        else { throw VaultError.invalid }
        let label = "part:\(channel):\(start)"
        let index: [Field] = [.bytes(id), .integer(channel), .integer(start)]
        var duplicate = false
        try query("SELECT audio FROM parts WHERE id=? AND track=? AND start=?", index) { row in
            guard try key.open(bytes(row, 0), label: label) == pcm else { throw VaultError.conflict }
            duplicate = true
        }
        if duplicate { return false }
        try query("INSERT INTO parts(id,track,start,audio) VALUES(?,?,?,?)",
                  index + [.bytes(try key.seal(pcm, label: label))])
        return true
    }

    func perform(_ request: [String: Any], owner: Data) throws -> [String: Any] {
        guard owner.count == 32, let op = request["op"] as? String,
              let workspace = request["workspaceId"] as? String, !workspace.isEmpty,
              let member = request["memberId"] as? String, !member.isEmpty else { throw VaultError.invalid }
        try execute("BEGIN IMMEDIATE")
        var committed = false
        defer { if !committed { try? execute("ROLLBACK") } }
        let result = try apply(request, op: op, owner: owner, workspace: workspace, member: member)
        try execute("COMMIT")
        committed = true
        return result
    }

    private func apply(_ request: [String: Any], op: String, owner: Data,
                       workspace: String, member: String) throws -> [String: Any] {
        if op == "list" {
            var enabled = false
            try query("SELECT 1 FROM delete_after_organizing WHERE owner=?", [.bytes(owner)]) { _ in enabled = true }
            return ["rows": try load(owner: owner).map { try $0.metadata() }, "deleteAfterOrganizing": enabled]
        }
        if op == "retention" {
            let enabled = try boolean(request["deleteAfterOrganizing"])
            try query(enabled ? "INSERT OR IGNORE INTO delete_after_organizing(owner) VALUES(?)"
                              : "DELETE FROM delete_after_organizing WHERE owner=?", [.bytes(owner)])
            return ["deleteAfterOrganizing": enabled]
        }
        guard let raw = request["id"] as? String, raw.utf8.count == 36, let uuid = UUID(uuidString: raw) else {
            throw VaultError.invalid
        }
        let id = Data(SHA256.hash(data: owner + Data(uuid.uuidString.utf8)))
        if op == "forget" {
            // Keep only the owner-scoped digest so even a delayed initial save
            // cannot recreate a discarded recording after a restart.
            try query("INSERT OR IGNORE INTO forgotten_recordings(id) SELECT id FROM recordings WHERE owner=? AND id=?",
                      [.bytes(owner), .bytes(id)])
            try query("DELETE FROM recordings WHERE owner=? AND id=?", [.bytes(owner), .bytes(id)])
            return [:]
        }
        let existing = try load(owner: owner, id: id).first
        if op == "read" {
            guard let existing else { throw VaultError.missing }
            _ = try existing.metadata()
            return ["chunks": try read(request, id, existing.key)]
        }
        guard op == "save" || op == "append",
              let input = request["meta"] as? String, input.utf8.count <= 4096,
              let metadata = try JSONSerialization.jsonObject(with: Data(input.utf8)) as? [String: Any],
              metadata["id"] as? String == raw, let scope = metadata["scope"] as? String,
              try Data(scope.utf8) == JSONSerialization.data(withJSONObject: [workspace, member, "mac"],
                                                             options: .withoutEscapingSlashes),
              let channel = metadata["channelId"] as? String, (1...200).contains(channel.utf16.count),
              let language = metadata["language"] as? String, !language.isEmpty,
              let source = metadata["source"] as? String, ["room", "call", "mac", "file"].contains(source),
              let state = metadata["state"] as? String,
              ["recording", "discarding", "pending", "processing", "failed", "archived"].contains(state),
              op == "save" || state == "recording",
              Set(metadata.keys).isSubset(of: ["id","scope","channelId","language","source","isPrivate",
                                               "durationMs","incomplete","state","expires","recordedAt","stopPermit",
                                               "privateRootId","model","queuedModel","modelSelectionVersion"]),
              metadata["recordedAt"] == nil || metadata["recordedAt"] is String
        else { throw VaultError.invalid }
        _ = try integer(metadata["durationMs"])
        let incomplete = try boolean(metadata["incomplete"])
        let isPrivate = try boolean(metadata["isPrivate"])
        let selection = try RecordingSelection(metadata)
        if let value = metadata["stopPermit"] {
            guard source == "mac", let permit = value as? String,
                  (1...200).contains(permit.utf16.count) else { throw VaultError.invalid }
        }
        if let detached = metadata["privateRootId"] {
            guard let post = detached as? String, post.utf8.count == 36,
                  let postId = UUID(uuidString: post), postId != uuid,
                  source == "mac", isPrivate, incomplete, metadata["stopPermit"] == nil
            else { throw VaultError.invalid }
        }
        let expires = try integer(metadata["expires"], maximum: 9_007_199_254_740_991)
        guard expires > 0 else { throw VaultError.invalid }
        if let existing {
            guard expires == existing.expires,
                  let old = try JSONSerialization.jsonObject(with: Data(existing.metadata().utf8)) as? [String: Any],
                  old["id"] as? String == raw, old["scope"] as? String == scope,
                  (old["channelId"] as? String)?.utf8.elementsEqual(channel.utf8) == true,
                  old["language"] as? String == language, old["source"] as? String == source,
                  old["state"] as? String != "archived",
                  state != "recording" || old["state"] as? String == "recording",
                  old["state"] as? String != "discarding" || state == "discarding"
            else { throw VaultError.conflict }
            try selection.validateChange(from: old, to: metadata, save: op == "save")
            if let detached = old["privateRootId"] as? String, metadata["privateRootId"] as? String != detached {
                throw VaultError.conflict
            }
        } else {
            guard op == "save", state == "recording" else { throw VaultError.missing }
            try query("SELECT 1 FROM forgotten_recordings WHERE id=?", [.bytes(id)]) { _ in
                throw VaultError.conflict
            }
        }
        if op == "append" {
            guard let existing else { throw VaultError.missing }
            if try !append(request, id, existing.key) { return [:] }
        }
        let key = try existing?.key ?? RecordingKey(recording: owner + id)
        // Seal only validated fields, never unexamined bytes from the bridge.
        let plain = try JSONSerialization.data(withJSONObject: metadata, options: [.sortedKeys, .withoutEscapingSlashes])
        let sealed = try key.seal(plain, label: "meta:\(expires)")
        try query("""
            INSERT INTO recordings(owner,id,expires,handle,peer,metadata) VALUES(?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata
            """, [.bytes(owner), .bytes(id), .integer(expires), .bytes(key.handle), .bytes(key.peer), .bytes(sealed)])
        return [:]
    }
}

// Launch supplies the local directory. Open it only on a scoped vault request.
@objc(WSRecordingVault)
final class WorkspaceRecordingVault: NSObject {
    private static let queue = DispatchQueue(label: "app.work-system.recording-vault")
    private static var directory: URL?
    private static var database: RecordingVault?

    private static func open() throws -> RecordingVault {
        if let database { return database }
        guard let directory else { throw VaultError.unavailable }
        let store = try RecordingVault(directory: directory)
        database = store
        return store
    }

    @objc(startAt:)
    static func start(at root: URL) {
        queue.async {
            if directory == nil { directory = root }
        }
    }

    @objc(perform:owner:)
    static func perform(_ input: [String: Any], owner: Data) -> [String: Any]? {
        queue.sync {
            try? open().perform(input, owner: owner)
        }
    }
}
