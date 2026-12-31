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
    static let binding = String(repeating: "A", count: 43)

    static func metadata(_ duration: Int, state: String = "recording", expires: Int64 = now + day,
                         model: [String: Any]? = personal, linked: Bool = false,
                         isPrivate: Bool = true, detached: String? = nil, versioned: Bool = false,
                         override: [String: Any] = [:]) -> String {
        var fields: [String: Any] = [
            "id": id, "durationMs": duration, "state": state, "expires": expires,
            "channelId": channel, "scope": "[\"space\",\"user\",\"mac\"]", "isPrivate": isPrivate,
            "source": linked ? "mac" : "call", "language": "en-GB", "incomplete": detached != nil
        ]
        fields["model"] = model
        fields["privateRootId"] = detached
        if versioned { fields["modelSelectionVersion"] = 1 }
        fields.merge(override) { _, replacement in replacement }
        return String(data: try! JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys, .withoutEscapingSlashes]),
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
            input["workspaceId"] = "space"
            input["memberId"] = "user"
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
             "meta": metadata(start + 4000, model: nil, versioned: true)]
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
            let paid: [String: Any] = ["scope": "workspace", "selectionKey": binding, "confirmedCost": true]
            let authorized = paid.merging(approved) { _, fresh in fresh }
            let paidPersonal: [String: Any] = ["scope": "personal", "aiModelId": connection,
                                                "modelId": selected, "confirmedCost": true]
            func save(_ meta: String) throws { try call("save", ["meta": meta]) }
            func rejectAppend(_ meta: String) {
                var input = part(0, full)
                input["meta"] = meta
                rejects { try call("append", input) }
            }
            let invalid: [[String: Any]] = [
                [:], ["scope": "workspace", "allowPrivate": 1], ["scope": "workspace", "allowPrivate": false],
                ["scope": "workspace", "prompt": "untrusted text"],
                ["scope": "personal", "aiModelId": "unknown", "modelId": selected],
                ["scope": "personal", "aiModelId": connection, "modelId": String(repeating: "a", count: 257)],
                ["scope": "personal", "aiModelId": connection, "modelId": selected, "key": "unexpected"]
            ]
            for value in invalid { rejects { try call("save", ["meta": metadata(0, model: value)]) } }
            rejects { try save(metadata(0, model: nil)) }
            for scope in ["[]", "space", #"["space","user","ipad"]"#, #"["other","user","mac"]"#,
                          #"["space","other","mac"]"#, #"["space","user","mac","extra"]"#] {
                rejects { try save(metadata(0, model: nil, versioned: true, override: ["scope": scope])) }
            }
            for version: Any in [true, false, "1", 0, 2, NSNull()] {
                rejects { try save(metadata(0, model: nil, override: ["modelSelectionVersion": version])) }
            }
            func current(_ model: [String: Any]?, _ state: String = "pending",
                         _ edits: [String: Any] = [:]) -> String {
                metadata(4000, state: state, model: model, versioned: true, override: edits)
            }
            rejects { try save(current(authorized, "recording")) }
            try save(current(nil, "recording"))
            rejects { try save(current(authorized, "recording")) }
            rejects { try save(current(nil, "recording", ["queuedModel": authorized])) }
            rejects { try save(current(authorized)) }
            try save(current(nil))
            rejectAppend(current(authorized))
            rejects { try save(current(nil, "pending", ["model": NSNull()])) }
            rejects { try save(current(paid)) }
            rejects { try save(current(paid, "pending", ["isPrivate": false])) }
            rejects { try save(current(authorized, "pending", ["durationMs": 3999])) }
            rejects { try save(current(authorized, "pending", ["expires": now + 100])) }
            for bad: Any in ["", " ", "bad\n", "a/b", String(repeating: "A", count: 129), true, 1, NSNull()] {
                var choice = authorized
                choice["selectionKey"] = bad
                rejects { try save(current(choice)) }
            }
            for bad: Any in [false, 1, "true", NSNull()] {
                for field in ["confirmedCost", "allowPrivate"] {
                    var choice = authorized
                    choice[field] = bad
                    rejects { try save(current(choice)) }
                }
            }
            for model in [authorized, paidPersonal] {
                for field in ["apiKey", "endpoint", "prompt", "authorization"] {
                    var extra = model
                    extra[field] = "unexpected"
                    rejects { try save(current(extra)) }
                    rejects { try save(current(model, "pending", [field: "unexpected"])) }
                }
                rejects { try save(metadata(0, model: model)) }
            }
            rejects { try save(current(approved)) }
            rejects { try save(current(paidPersonal.merging(["selectionKey": binding]) { $1 })) }
            rejects { try save(current(paidPersonal.merging(["allowPrivate": true]) { $1 })) }
            func queued(_ model: [String: Any]) -> String {
                current(nil, "pending", ["queuedModel": model])
            }
            rejects { try save(queued(paid)) }
            rejects { try save(queued(authorized.merging(["apiKey": "unexpected"]) { $1 })) }
            rejects { try save(current(authorized, "pending", ["queuedModel": authorized])) }
            rejectAppend(queued(authorized))
            try save(queued(paidPersonal))
            rejects { try save(current(personal)) }
            rejects { try save(queued(authorized)) }
            rejects { try save(current(authorized)) }
            // A definitive rejection makes the same root selectable again.
            try save(current(nil))
            try save(queued(authorized))
            rejects { try save(current(authorized.filter { $0.key != "confirmedCost" })) }
            rejects { try save(current(authorized.merging(["selectionKey": "other"]) { $1 })) }
            try save(current(authorized))
            try save(current(authorized))
            rejects { try save(queued(authorized)) }
            rejects { try save(current(nil)) }
            rejects { try save(current(paidPersonal)) }
            rejects { try save(current(authorized.merging(["selectionKey": "other"]) { $1 })) }
            rejects { try save(current(authorized.filter { $0.key != "confirmedCost" })) }
            try call("forget")
            try save(current(nil, "discarding"))
            rejects { try save(current(authorized, "discarding")) }
            rejects { try save(current(nil)) }
            try call("forget")
            let link: [String: Any] = ["source": "mac", "stopPermit": "stop-fixture"]
            try save(current(nil, "recording", ["source": "mac", "isPrivate": false]))
            var finalChunk = part(0, full, "app")
            finalChunk["meta"] = current(nil, "recording", link)
            try call("append", finalChunk)
            rejects { try save(current(nil, "recording", ["source": "mac", "isPrivate": false])) }
            try save(current(nil, "pending", link))
            try save(current(nil, "processing", link))
            rejects { try save(current(authorized, "processing", ["source": "mac"])) }
            try save(current(paidPersonal, "processing", link))
            rejects { try save(current(paidPersonal, "processing", ["source": "mac"])) }
            rejects { try save(current(nil, "processing", link)) }
            let finalAudio = try read("app", 0, 4000)
            precondition(finalAudio.count == 1)
            try call("forget")

            for state in ["recording", "discarding", "pending", "processing", "failed"] {
                let legacy = metadata(4000, state: state, model: approved, linked: true, detached: detached)
                try save(legacy)
                func upgraded(_ changes: [String: Any] = [:]) -> String {
                    metadata(4000, state: state, model: authorized, linked: true, detached: detached,
                             versioned: true, override: changes)
                }
                rejectAppend(upgraded())
                if state == "recording" || state == "discarding" {
                    rejects { try save(upgraded()) }
                } else {
                    let edits: [String: Any] = ["channelId": "wrong", "language": "fr", "expires": now + 1000,
                        "privateRootId": UUID().uuidString, "durationMs": 3999, "recordedAt": "2026-12-31T12:00:00Z",
                        "model": paidPersonal, "state": state == "failed" ? "pending" : "failed"]
                    for (field, value) in edits { rejects { try save(upgraded([field: value])) } }
                    try save(upgraded())
                    try save(upgraded())
                    rejects { try save(legacy) }
                    var replacement = authorized
                    replacement["selectionKey"] = "different"
                    rejects { try save(upgraded(["model": replacement])) }
                    let saved = try rows()
                    precondition(saved == [upgraded()])
                }
                try call("forget")
            }
            try save(metadata(4000, state: "pending", model: workspace, isPrivate: false))
            rejects { try save(metadata(4000, state: "pending", model: authorized, versioned: true)) }
            let economy = ["scope": "workspace", "selectionKey": binding]
            try save(metadata(4000, state: "pending", model: economy, isPrivate: false, versioned: true))
            rejects { try save(metadata(4000, state: "pending", model: paid, isPrivate: false, versioned: true)) }
            try call("forget")
            try save(metadata(4000, state: "failed"))
            for field in ["aiModelId", "modelId"] {
                var changed = paidPersonal
                changed[field] = UUID().uuidString
                rejects { try save(metadata(4000, state: "failed", model: changed, versioned: true)) }
            }
            rejects { try save(metadata(4000, state: "failed", versioned: true)) }
            try save(metadata(4000, state: "failed", model: paidPersonal, versioned: true))
            rejects { try save(metadata(4000, state: "failed", versioned: true)) }
            try call("forget")
            try save(current(nil, "failed"))
            try save(current(personal, "failed"))
            rejects { try save(metadata(4000, state: "failed", model: paidPersonal, versioned: true)) }
            try call("forget")
            print("Validated scope, immutable routes, separate consent and one-time legacy upgrades.")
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
            let mutation = try call("save", ["meta": metadata(0, model: nil, versioned: true)])
            precondition(mutation.isEmpty)
            try call("append", part(0, Data([1,2,3,4]), "app"))
            for start in stride(from: 0, to: 28000, by: 4000) {
                try call("append", part(start, full))
            }
            try call("append", part(0, full))
            rejects { try call("append", part(0, Data([8,9]))) }
            rejects { try call("append", part(28000, Data(count: 128002))) }
            rejects { try call("append", part(28000, Data(count: 1))) }
            query("CREATE TRIGGER fail_metadata BEFORE UPDATE ON recordings BEGIN SELECT RAISE(ABORT, 'fixture'); END")
            rejects { try call("append", part(28000, full)) }
            query("DROP TRIGGER fail_metadata")
            let rolledBack = try read("mic", 28000, 32000)
            precondition(rolledBack.isEmpty)
            try call("append", part(28000, full))
            let retried = try read("mic", 28000, 32000)
            precondition(retried.count == 1)
            try call("save", ["meta": metadata(32000, state: "pending", model: nil, versioned: true)])
            try call("save", ["meta": metadata(4000, state: "failed", model: nil, versioned: true)], as: other)
            try call("save", ["meta": metadata(4000, state: "failed", model: nil, versioned: true,
                                                override: ["queuedModel": authorized])], as: other)
            let data = try Data(contentsOf: file)
            precondition(data.range(of: Data(channel.utf8)) == nil)
            precondition(data.range(of: Data(id.utf8)) == nil)
            precondition(data.range(of: Data(connection.utf8)) == nil)
            precondition(data.range(of: Data("model-42".utf8)) == nil)
            precondition(data.range(of: Data(binding.utf8)) == nil)
            precondition(data.range(of: full.prefix(512)) == nil)
            print("Encrypted audio and metadata written to a backup-excluded directory.")
        case "reload":
            let chosen: [String: Any] = ["scope": "workspace", "selectionKey": binding, "allowPrivate": true,
                                         "confirmedCost": true]
            let queued = try rows(other)
            precondition(queued == [metadata(4000, state: "failed", model: nil, versioned: true,
                                             override: ["queuedModel": chosen])])
            try call("save", ["meta": metadata(4000, state: "failed", model: chosen, versioned: true)], as: other)
            rejects { try call("save", ["meta": queued[0]], as: other) }
            try call("forget", as: other)
            let restored = try rows()
            precondition(restored == [metadata(32000, state: "pending", model: nil, versioned: true)])
            try call("save", ["meta": metadata(32000, state: "pending", versioned: true)])
            let saved = try rows()
            precondition(saved == [metadata(32000, state: "pending", versioned: true)])
            for field in ["aiModelId", "modelId"] {
                var changed = personal
                changed[field] = UUID().uuidString
                rejects { try call("save", ["meta": metadata(32000, state: "pending", model: changed, versioned: true)]) }
                var update = part(32000, full)
                update["meta"] = metadata(36000, state: "pending", model: changed, versioned: true)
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
            var late = part(32000, full)
            late["meta"] = saved[0]
            rejects { try call("append", late) }
            rejects { try call("save", ["meta": String(repeating: "x", count: 4097)]) }
            rejects { try call("save", ["meta": metadata(1, expires: now)]) }
            rejects { try read("mic", 0, 28001) }
            rejects { try read("video", 0, 1) }
            rejects { try read("mic", 1000, 999) }
            let unchanged = try rows()
            precondition(unchanged == saved)
            try call("save", ["meta": metadata(32000, state: "failed", expires: now + 10 * day, versioned: true)])
            let stored = try JSONSerialization.jsonObject(with: Data(rows()[0].utf8)) as! [String: Any]
            precondition(stored["expires"] as? Int64 == now + day)
            try call("save", ["meta":metadata(0, model: nil, versioned: true)], as: other)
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
            let input: [String: Any] = ["op":"save", "id":id, "workspaceId":"space", "memberId":"user",
                                        "meta":metadata(0, expires:deadline, model:nil, versioned:true)]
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
