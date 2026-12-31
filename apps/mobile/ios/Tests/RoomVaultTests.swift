import Foundation

@main enum RoomVaultTests {
    static func main() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let now: Int64 = 1_900_000_000_000
        let day: Int64 = 86_400_000
        let alice = RoomOwner(registration: "https://one.invalid", workspaceId: "team", memberId: "alice")
        let tablet = RoomOwner(registration: UUID().uuidString + "/https://one.invalid",
                               workspaceId: "team", memberId: "alice")
        let others = [
            RoomOwner(registration: "https://two.invalid", workspaceId: "team", memberId: "alice"),
            RoomOwner(registration: alice.registration, workspaceId: "another", memberId: "alice"),
            RoomOwner(registration: alice.registration, workspaceId: "team", memberId: "bob")
        ]
        let id = UUID().uuidString
        let pcm = Data(repeating: 117, count: 128_000)
        func request(_ op: String, _ user: RoomOwner = alice, start: Int64 = 0,
                     bytes: Data? = nil, until: Int64 = now + day, state: String = "recording",
                     legacy: Bool = false, edits: [String: Any] = [:]) -> RoomVault.Request {
            let scope = [user.workspaceId, user.memberId, user == tablet ? "ipad" : user.registration]
            let data = try! JSONSerialization.data(withJSONObject: scope, options: .withoutEscapingSlashes)
            var fields: [String: Any] = [
                "id": id, "scope": String(decoding: data, as: UTF8.self), "state": state, "expires": until,
                "channelId": "unpublished", "language": "en", "source": "room", "isPrivate": true,
                "durationMs": start + 4000, "incomplete": false
            ]
            if !legacy { fields["modelSelectionVersion"] = 1 }
            fields.merge(edits) { _, new in new }
            let meta = String(decoding: try! JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
            return RoomVault.Request(op: op, workspaceId: user.workspaceId, memberId: user.memberId,
                id: id, meta: meta, track: "mic", startMs: start, pcm: (bytes ?? pcm).base64EncodedString(),
                from: start, to: start + 28_000)
        }
        func reject(_ db: RoomVault, _ input: RoomVault.Request, _ user: RoomOwner = alice) async {
            do {
                _ = try await db.apply(input, owner: user)
                preconditionFailure("Unexpected access")
            } catch {}
        }
        func list(_ db: RoomVault, _ user: RoomOwner = alice) async throws -> [String] {
            guard case .rows(let rows) = try await db.apply(request("list", user), owner: user)
            else { preconditionFailure() }
            return rows
        }

        let choice: [String: Any] = ["scope": "workspace", "selectionKey": "route_A",
                                     "confirmedCost": true, "allowPrivate": true]
        let alternative = choice.merging(["selectionKey": "route_B"]) { $1 }
        let approved: [String: Any] = ["scope": "workspace", "allowPrivate": true]
        do {
            let db = RoomVault(root: folder, clock: { now })
            await reject(db, request("save", legacy: true))
            for invalid: Any in [0, true, "1", NSNull()] {
                await reject(db, request("save", edits: ["modelSelectionVersion": invalid]))
            }
            await reject(db, request("save", edits: ["scope": #"["team","alice","ipad"]"#]))
            await reject(db, request("save", tablet, edits: ["scope": #"["team","alice","https://one.invalid"]"#]), tablet)
            _ = try await db.apply(request("save", until: now + 3 * day), owner: alice)
            await reject(db, request("save", edits: ["model": choice]))
            await reject(db, request("save", edits: ["queuedModel": choice]))
            for i in 0...7 {
                _ = try await db.apply(request("append", start: Int64(i * 4000)), owner: alice)
            }
            _ = try await db.apply(request("append"), owner: alice)
            await reject(db, request("append", bytes: Data([0, 0])))
            await reject(db, request("append", start: 32_000, bytes: Data([1])))
            let captured = try await list(db)
            precondition(captured.count == 1 && captured[0].contains("32000"))
            _ = try await db.apply(request("save", start: 28000, state: "pending"), owner: alice)
            _ = try await db.apply(request("save", tablet, state: "processing"), owner: tablet)
            _ = try await db.apply(request("save", tablet, state: "processing", edits: ["queuedModel": choice]),
                                   owner: tablet)
            await reject(db, request("list", others[2]))
            for other in others {
                let hidden = try await list(db, other)
                precondition(hidden.isEmpty)
                await reject(db, request("read", other), other)
                _ = try await db.apply(request("forget", other), owner: other)
                _ = try await db.apply(request("save", other), owner: other)
                _ = try await db.apply(request("append", other), owner: other)
            }
        }

        let reopened = RoomVault(root: folder, clock: { now + 2000 })
        let metadata = try await list(reopened)
        precondition(metadata.count == 1 && metadata[0].contains("pending") && !metadata[0].contains(#""model""#))
        let outstanding = try await list(reopened, tablet)
        precondition(outstanding.count == 1 && outstanding[0].contains("queuedModel"))
        await reject(reopened, request("save", tablet, state: "processing", edits: ["model": alternative]), tablet)
        _ = try await reopened.apply(request("save", tablet, state: "processing", edits: ["model": choice]), owner: tablet)
        await reject(reopened, request("save", tablet, state: "processing"), tablet)
        func pending(_ edits: [String: Any] = [:], op: String = "save") -> RoomVault.Request {
            request(op, start: 28000, state: "pending", edits: edits)
        }
        for (field, bad) in ["confirmedCost": 1, "allowPrivate": false, "selectionKey": "abc\n",
                             "scope": "personal", "apiKey": "unexpected"] as [String: Any] {
            let invalid = choice.merging([field: bad]) { $1 }
            await reject(reopened, pending(["queuedModel": invalid]))
            await reject(reopened, pending(["model": invalid]))
        }
        await reject(reopened, pending(["model": choice.filter { $0.key != "allowPrivate" }]))
        await reject(reopened, pending(["model": choice, "queuedModel": choice]))
        await reject(reopened, pending(["model": choice, "channelId": "changed"]))
        await reject(reopened, pending(["model": choice, "durationMs": 2000]))
        await reject(reopened, pending(["queuedModel": choice], op: "append"))
        _ = try await reopened.apply(pending(["queuedModel": choice]), owner: alice)
        await reject(reopened, pending(["queuedModel": alternative]))
        await reject(reopened, pending(["model": choice.filter { $0.key != "confirmedCost" }]))
        _ = try await reopened.apply(pending(), owner: alice)
        _ = try await reopened.apply(pending(["model": alternative]), owner: alice)
        await reject(reopened, pending(["model": choice]))
        await reject(reopened, pending())
        guard case .chunks(let parts) = try await reopened.apply(request("read"), owner: alice)
        else { preconditionFailure() }
        precondition(parts.count == 7 && parts.last?.0 == 24_000)
        precondition(parts.allSatisfy { Data(base64Encoded: $0.1) == pcm })
        let file = try Data(contentsOf: folder.appendingPathComponent("meetings.sqlite"))
        precondition(file.range(of: Data("unpublished".utf8)) == nil)
        precondition(file.range(of: Data("one.invalid".utf8)) == nil && file.range(of: pcm) == nil)
        precondition(file.range(of: Data("route_A".utf8)) == nil)
        _ = try await reopened.apply(request("forget"), owner: alice)
        _ = try await reopened.apply(request("forget"), owner: alice)
        await reject(reopened, request("read"))
        await reject(reopened, request("append"))
        _ = try await reopened.apply(request("save", state: "failed", legacy: true, edits: ["model": approved]), owner: alice)
        await reject(reopened, request("save", state: "failed", edits: ["queuedModel": choice]))
        _ = try await reopened.apply(request("save", state: "failed", edits: ["model": choice]), owner: alice)
        await reject(reopened, request("save", state: "failed", legacy: true, edits: ["model": approved]))
        let remaining = try await list(reopened, others[0])
        precondition(remaining.count == 1)
        _ = try await reopened.apply(request("save", others[0], until: now + day * 2), owner: others[0])

        // Cleanup cannot require an authenticated session or a usable key.
        let keyURL = folder.appendingPathComponent("recording.key")
        try FileManager.default.removeItem(at: keyURL)
        let expired = RoomVault(root: folder, clock: { now + day + 1 })
        try await expired.sweep()
        for user in others {
            let rows = try await list(expired, user)
            precondition(rows.isEmpty)
            await reject(expired, request("read", user), user)
        }
        precondition(!FileManager.default.fileExists(atPath: keyURL.path))
        print("Phone and tablet vaults passed offline restart, selection, consent, legacy upgrade, isolation, audio and expiry.")
    }
}
