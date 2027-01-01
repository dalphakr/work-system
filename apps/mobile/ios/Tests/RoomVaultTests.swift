import Foundation

@main enum RoomVaultTests {
    static func main() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        // An old timestamp must still authenticate after multiple restarts.
        let stamp: Int64 = 1_500_000_000_000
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
                     bytes: Data? = nil, state: String = "recording", legacy: Bool = false,
                     edits: [String: Any] = [:], recording: String = id, enabled: Bool? = nil) -> RoomVault.Request {
            let scope = [user.workspaceId, user.memberId, user == tablet ? "ipad" : user.registration]
            let data = try! JSONSerialization.data(withJSONObject: scope, options: .withoutEscapingSlashes)
            var fields: [String: Any] = [
                "id": recording, "scope": String(decoding: data, as: UTF8.self), "state": state, "expires": stamp,
                "channelId": "unpublished", "language": "en", "source": "room", "isPrivate": true,
                "durationMs": start + 4000, "incomplete": false
            ]
            if !legacy { fields["modelSelectionVersion"] = 1 }
            fields.merge(edits) { _, new in new }
            let meta = String(decoding: try! JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
            return RoomVault.Request(op: op, workspaceId: user.workspaceId, memberId: user.memberId,
                id: recording, meta: meta, track: "mic", startMs: start, pcm: (bytes ?? pcm).base64EncodedString(),
                from: start, to: start + 28_000, deleteAfterOrganizing: enabled)
        }
        func reject(_ db: RoomVault, _ input: RoomVault.Request, _ user: RoomOwner = alice) async {
            do {
                _ = try await db.apply(input, owner: user)
                preconditionFailure("Unexpected access")
            } catch {}
        }
        func list(_ db: RoomVault, _ user: RoomOwner = alice, enabled: Bool = false) async throws -> [String] {
            guard case .rows(let rows, let flag) = try await db.apply(request("list", user), owner: user)
            else { preconditionFailure() }
            precondition(flag == enabled)
            return rows
        }

        let choice: [String: Any] = ["scope": "workspace", "selectionKey": "route_A",
                                     "confirmedCost": true, "allowPrivate": true]
        let alternative = choice.merging(["selectionKey": "route_B"]) { $1 }
        let approved: [String: Any] = ["scope": "workspace", "allowPrivate": true]
        do {
            let db = RoomVault(root: folder)
            let initial = try await list(db)
            precondition(initial.isEmpty)
            await reject(db, request("retention"))
            await reject(db, request("retention", others[2], enabled: true))
            await reject(db, request("save", state: "archived"))
            await reject(db, request("save", legacy: true))
            for invalid: Any in [0, true, "1", NSNull()] {
                await reject(db, request("save", edits: ["modelSelectionVersion": invalid]))
                await reject(db, request("save", edits: ["expires": invalid]))
            }
            await reject(db, request("save", edits: ["scope": #"["team","alice","ipad"]"#]))
            await reject(db, request("save", tablet, edits: ["scope": #"["team","alice","https://one.invalid"]"#]), tablet)
            _ = try await db.apply(request("save"), owner: alice)
            await reject(db, request("save", edits: ["expires": stamp + 1]))
            await reject(db, request("append", edits: ["expires": stamp - 1]))
            await reject(db, request("save", edits: ["durationMs": day + 1]))
            await reject(db, request("append", start: day, edits: ["durationMs": day]))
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
                _ = try await db.apply(request("save", other), owner: other)
                _ = try await db.apply(request("append", other), owner: other)
            }
            guard case .retention(true) = try await db.apply(request("retention", enabled: true), owner: alice)
            else { preconditionFailure() }
        }

        let reopened = RoomVault(root: folder)
        let metadata = try await list(reopened, enabled: true)
        precondition(metadata.count == 1 && metadata[0].contains("pending") && !metadata[0].contains(#""model""#))
        precondition(metadata[0].contains(String(stamp)))
        let outstanding = try await list(reopened, tablet)
        precondition(outstanding.count == 1 && outstanding[0].contains("queuedModel"))
        _ = try await reopened.apply(request("retention", tablet, enabled: true), owner: tablet)
        let otherTablet = RoomOwner(registration: UUID().uuidString + "/https://one.invalid",
                                    workspaceId: "team", memberId: "alice")
        let isolated = try await list(reopened, otherTablet)
        precondition(isolated.isEmpty)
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
        let archive = request("save", start: 28000, state: "archived", edits: ["model": alternative])
        await reject(reopened, request("save", start: 28000, state: "archived", edits: ["model": choice]))
        await reject(reopened, request("save", start: 28000, state: "archived"))
        await reject(reopened, request("save", state: "archived", edits: ["model": alternative]))
        _ = try await reopened.apply(archive, owner: alice)
        guard case .retention(false) = try await reopened.apply(request("retention", enabled: false), owner: alice)
        else { preconditionFailure() }
        let restored = RoomVault(root: folder)
        let keptOnTablet = try await list(restored, tablet, enabled: true)
        precondition(keptOnTablet.count == 1 && keptOnTablet[0].contains("route_A"))
        let archived = try await list(restored)
        precondition(archived.count == 1 && archived[0].contains("archived") && archived[0].contains("route_B"))
        _ = try await restored.apply(request("retention", enabled: true), owner: alice)
        let unchanged = try await list(restored, enabled: true)
        precondition(unchanged == archived)
        await reject(restored, archive)
        await reject(restored, pending(["model": alternative]))
        await reject(restored, request("append"))
        guard case .chunks(let parts) = try await restored.apply(request("read"), owner: alice)
        else { preconditionFailure() }
        precondition(parts.count == 7 && parts.last?.0 == 24_000)
        precondition(parts.allSatisfy { Data(base64Encoded: $0.1) == pcm })
        let file = try Data(contentsOf: folder.appendingPathComponent("meetings.sqlite"))
        precondition(file.range(of: Data("unpublished".utf8)) == nil)
        precondition(file.range(of: Data("one.invalid".utf8)) == nil && file.range(of: pcm) == nil)
        precondition(file.range(of: Data("route_A".utf8)) == nil)
        _ = try await restored.apply(request("forget"), owner: alice)
        _ = try await restored.apply(request("forget"), owner: alice)
        let deleted = RoomVault(root: folder)
        await reject(deleted, request("read"))
        await reject(deleted, request("append"))
        await reject(deleted, request("save"))
        await reject(deleted, pending())
        await reject(deleted, archive)
        let removed = try await list(deleted, enabled: true)
        precondition(removed.isEmpty)

        let legacyId = UUID().uuidString
        let legacy = request("save", state: "failed", legacy: true, edits: ["model": approved], recording: legacyId)
        _ = try await deleted.apply(legacy, owner: alice)
        await reject(deleted, request("save", state: "failed", edits: ["queuedModel": choice], recording: legacyId))
        _ = try await deleted.apply(request("save", state: "failed", edits: ["model": choice], recording: legacyId),
                                    owner: alice)
        await reject(deleted, legacy)
        _ = try await deleted.apply(request("save", state: "archived", edits: ["model": choice], recording: legacyId),
                                    owner: alice)

        // The same UUID under a different registration, workspace or member is independent.
        for (i, user) in others.enumerated() {
            let rows = try await list(deleted, user)
            precondition(rows.count == 1)
            let state = ["recording", "failed", "pending"][i]
            let edits = ["incomplete": i == 0]
            _ = try await deleted.apply(request("save", user, state: state, edits: edits), owner: user)
            await reject(deleted, request("save", user, state: "archived", edits: ["channelId": "other"]), user)
            _ = try await deleted.apply(request("save", user, state: "archived", edits: edits), owner: user)
            await reject(deleted, request("save", user, state: state, edits: edits), user)
            await reject(deleted, request("append", user), user)
            guard case .chunks(let original) = try await deleted.apply(request("read", user), owner: user)
            else { preconditionFailure() }
            precondition(original.count == 1)
        }
        let discarded = UUID().uuidString
        _ = try await deleted.apply(request("save", recording: discarded), owner: alice)
        _ = try await deleted.apply(request("save", state: "discarding", recording: discarded), owner: alice)
        await reject(deleted, request("save", state: "archived", recording: discarded))
        _ = try await deleted.apply(request("forget", recording: discarded), owner: alice)
        await reject(deleted, request("save", recording: discarded))
        print("Phone and tablet vaults passed retention, restart, selection, consent, legacy upgrade, isolation, archive and discard.")
    }
}
