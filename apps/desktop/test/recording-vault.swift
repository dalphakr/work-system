import CryptoKit
import Foundation
import SQLite3

// Each phase runs in a new process using a temporary root. No application
// data, saved account or real audio source is accessed by this harness.
@main
struct VaultTest {
    static let alice = Data(repeating: 1, count: 32)
    static let other = Data(repeating: 2, count: 32)
    static let id = "d7c5bb55-ad76-4bca-8839-cee308a37736"
    static let now: Int64 = 1_800_000_000_000
    static let day: Int64 = 86_400_000
    static let full = Data(repeating: 0x7d, count: 128000)
    static let channel = "private-fixture-channel"
    static let connection = "4e924cb9-4b56-4fb8-9b30-cf33d7683a81"
    static let selected = "example/model-42"
    static let personal = ["scope": "personal", "aiModelId": connection, "modelId": selected]

    static func metadata(_ duration: Int, state: String = "recording", expires: Int64 = now + day,
                         model: [String: Any] = personal, linked: Bool = false,
                         isPrivate: Bool = true, detached: String? = nil) -> String {
        var fields: [String: Any] = [
            "id": id, "durationMs": duration, "state": state, "expires": expires,
            "channelId": channel, "scope": "[\"space\",\"user\",\"\"]", "isPrivate": isPrivate,
            "source": linked ? "mac" : "call", "language": "en-GB", "incomplete": detached != nil, "model": model
        ]
        fields["privateRootId"] = detached
        return String(data: try! JSONSerialization.data(withJSONObject: fields, options: .sortedKeys),
                      encoding: .utf8)!
    }

    static func rejects(_ operation: () throws -> Any) {
        do {
            _ = try operation()
            fatalError("Invalid access was accepted")
        } catch {}
    }

    static func main() throws {
        guard SecureEnclave.isAvailable else {
            print("No Secure Enclave on this test host.")
            exit(77)
        }
        let args = CommandLine.arguments
        precondition(args.count == 3)
        let root = URL(fileURLWithPath: args[2], isDirectory: true)
        let file = root.appendingPathComponent("recordings.sqlite")
        let store = try RecordingVault(directory: root)
        let excluded = try root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        precondition(excluded == true)

        @discardableResult
        func call(_ op: String, _ options: [String: Any] = [:], as owner: Data = alice) throws -> [String: Any] {
            var input = options
            input["op"] = op
            input["id"] = id
            return try store.perform(input, owner: owner, now: now)
        }

        func rows(_ owner: Data = alice) throws -> [String] {
            try call("list", as: owner)["rows"] as! [String]
        }

        func read(_ track: String, _ from: Int, _ to: Int, as owner: Data = alice) throws -> [[String: Any]] {
            try call("read", ["track": track, "from": from, "to": to], as: owner)["chunks"] as! [[String: Any]]
        }

        func part(_ start: Int, _ data: Data, _ track: String = "mic") -> [String: Any] {
            ["track": track, "startMs": start, "pcm": data.base64EncodedString(),
             "meta": metadata(start + 4000)]
        }

        func query(_ sql: String) {
            var db: OpaquePointer?
            precondition(sqlite3_open(file.path, &db) == SQLITE_OK)
            defer { sqlite3_close(db) }
            precondition(sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK)
        }

        switch args[1] {
        case "write":
            let workspace = ["scope": "workspace"]
            let approved: [String: Any] = ["scope": "workspace", "allowPrivate": true]
            let detached = UUID().uuidString
            let invalid: [[String: Any]] = [
                [:], ["scope": "workspace", "allowPrivate": 1], ["scope": "workspace", "allowPrivate": false],
                ["scope": "workspace", "prompt": "untrusted text"],
                ["scope": "personal", "aiModelId": "unknown", "modelId": selected],
                ["scope": "personal", "aiModelId": connection, "modelId": String(repeating: "a", count: 257)],
                ["scope": "personal", "aiModelId": connection, "modelId": selected, "key": "unexpected"]
            ]
            for value in invalid { rejects { try call("save", ["meta": metadata(0, model: value)]) } }
            try call("save", ["meta": metadata(0, model: workspace, linked: true, isPrivate: false)])
            try call("save", ["meta": metadata(4000, model: workspace, linked: true, detached: detached)])
            rejects { try call("save", ["meta": metadata(4000, state: "pending", model: workspace,
                                                         linked: true, detached: detached)]) }
            rejects { try call("save", ["meta": metadata(4000, model: workspace, linked: true, isPrivate: false)]) }
            rejects { try call("save", ["meta": metadata(4000, linked: true, detached: detached)]) }
            try call("save", ["meta": metadata(4000, model: approved, linked: true, detached: detached)])
            rejects { try call("save", ["meta": metadata(4000, model: workspace, linked: true, detached: detached)]) }
            try call("save", ["meta": metadata(4000, state: "pending", model: approved, linked: true, detached: detached)])
            let confirmed = try rows()
            precondition(confirmed == [metadata(4000, state: "pending", model: approved, linked: true, detached: detached)])
            try call("forget")
            let mutation = try call("save", ["meta": metadata(0)])
            precondition(mutation.isEmpty)
            for start in stride(from: 0, to: 32000, by: 4000) {
                try call("append", part(start, full))
            }
            try call("append", part(0, Data([1,2,3,4]), "app"))
            try call("save", ["meta": metadata(32000, state: "pending")])
            let data = try Data(contentsOf: file)
            precondition(data.range(of: Data(channel.utf8)) == nil)
            precondition(data.range(of: Data(id.utf8)) == nil)
            precondition(data.range(of: Data(connection.utf8)) == nil)
            precondition(data.range(of: Data("model-42".utf8)) == nil)
            precondition(data.range(of: full.prefix(512)) == nil)
            print("Encrypted audio and metadata written to a backup-excluded directory.")
        case "reload":
            let saved = try rows()
            precondition(saved == [metadata(32000, state: "pending")])
            for field in ["aiModelId", "modelId"] {
                var changed = personal
                changed[field] = UUID().uuidString
                rejects { try call("save", ["meta": metadata(32000, model: changed)]) }
                var update = part(32000, full)
                update["meta"] = metadata(36000, model: changed)
                rejects { try call("append", update) }
            }
            let window = try read("mic", 0, 28000)
            precondition(window.count == 7 && window.first?["startMs"] as? Int64 == 0)
            precondition(window.last?["startMs"] as? Int64 == 24000)
            precondition(window.allSatisfy { $0["pcm"] as? String == full.base64EncodedString() })
            let tail = try read("mic", 1, 28001)
            precondition(tail.first?["startMs"] as? Int64 == 4000 && tail.last?["startMs"] as? Int64 == 28000)
            let app = try read("app", 0, 100)
            precondition(app.count == 1 && app[0]["pcm"] as? String == "AQIDBA==")
            let empty = try rows(other)
            precondition(empty.isEmpty)
            rejects { try read("mic", 0, 1000, as: other) }
            rejects { try call("append", part(32000, full), as: other) }
            try call("forget", as: other)
            try call("append", part(0, full))
            rejects { try call("append", part(0, Data([8,9]))) }
            rejects { try call("append", part(32000, Data(count: 128002))) }
            rejects { try call("append", part(32000, Data(count: 1))) }
            rejects { try call("save", ["meta": String(repeating: "x", count: 4097)]) }
            rejects { try call("save", ["meta": metadata(1, expires: now)]) }
            rejects { try read("mic", 0, 28001) }
            rejects { try read("video", 0, 1) }
            rejects { try read("mic", 1000, 999) }
            let unchanged = try rows()
            precondition(unchanged == saved)
            query("CREATE TRIGGER fail_metadata BEFORE UPDATE ON recordings BEGIN SELECT RAISE(ABORT, 'fixture'); END")
            rejects { try call("append", part(32000, full)) }
            query("DROP TRIGGER fail_metadata")
            let rolledBack = try read("mic", 32000, 36000)
            precondition(rolledBack.isEmpty)
            try call("append", part(32000, full))
            let retried = try read("mic", 32000, 36000)
            precondition(retried.count == 1)
            try call("save", ["meta": metadata(36000, state: "failed", expires: now + 10 * day)])
            let stored = try JSONSerialization.jsonObject(with: Data(rows()[0].utf8)) as! [String: Any]
            precondition(stored["expires"] as? Int64 == now + day)
            try call("save", ["meta":metadata(0)], as: other)
            try call("append", part(0, full), as: other)
            try call("forget")
            try call("forget")
            rejects { try read("mic", 0, 10) }
            rejects { try call("append", part(0, full)) }
            let peer = try read("mic", 0, 1000, as: other)
            precondition(peer.count == 1)
            query("UPDATE parts SET audio=zeroblob(length(audio))")
            rejects { try read("mic", 0, 1000, as: other) }
            query("UPDATE recordings SET handle=zeroblob(10)")
            print("Recovered after process restart. Scope, offsets, retry, rollback, forget and tamper checks passed.")
        case "expire":
            // This registration's key was made inaccessible before restart.
            try store.sweep(now: now + day)
            let expired = try rows(other)
            precondition(expired.isEmpty)
            var db: OpaquePointer?
            precondition(sqlite3_open(file.path, &db) == SQLITE_OK)
            defer { sqlite3_close(db) }
            var result: OpaquePointer?
            precondition(sqlite3_prepare_v2(db, "SELECT count(*) FROM parts", -1, &result, nil) == SQLITE_OK)
            defer { sqlite3_finalize(result) }
            precondition(sqlite3_step(result) == SQLITE_ROW && sqlite3_column_int64(result, 0) == 0)
            print("Expiry erased inaccessible recording and all audio parts without unlocking a key.")
        case "timer":
            WorkspaceRecordingVault.start(at: root)
            let deadline = Int64(Date.now.timeIntervalSince1970 * 1000) + 350
            let input: [String: Any] = ["op":"save", "id":id, "meta":metadata(0, expires:deadline)]
            let saved = WorkspaceRecordingVault.perform(input, owner:alice)
            precondition(saved?.isEmpty == true)
            let first = try store.earliestExpiry()
            precondition(first == deadline)
            // Read the public expiry index only. No bridge request should be
            // necessary to delete a different registration's expired queue.
            let limit = Date.now.addingTimeInterval(3)
            while try store.earliestExpiry() != nil {
                precondition(Date.now < limit)
                Thread.sleep(forTimeInterval: 0.025)
            }
            print("Unattended expiry ran at the next recording deadline.")
        default: fatalError("Unknown phase")
        }
    }
}
