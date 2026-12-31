import Foundation

@main enum RoomVaultTests {
    static func main() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let now: Int64 = 1_900_000_000_000
        let day: Int64 = 86_400_000
        let alice = RoomOwner(registration: "server-A", workspaceId: "team", memberId: "alice")
        let others = [
            RoomOwner(registration: "server-B", workspaceId: "team", memberId: "alice"),
            RoomOwner(registration: "server-A", workspaceId: "another", memberId: "alice"),
            RoomOwner(registration: "server-A", workspaceId: "team", memberId: "bob")
        ]
        let id = UUID().uuidString
        let pcm = Data(repeating: 117, count: 128_000)
        func request(_ op: String, _ user: RoomOwner = alice, start: Int64 = 0,
                     marker: String = "unpublished", bytes: Data? = nil,
                     until: Int64 = now + day) -> RoomVault.Request {
            let meta = #"{"id":"\#(id)","state":"recording","scope":"\#(marker)","expires":\#(until)}"#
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

        do {
            let db = RoomVault(root: folder, clock: { now })
            _ = try await db.apply(request("save", until: now + 3 * day), owner: alice)
            for i in 0...7 {
                _ = try await db.apply(request("append", start: Int64(i * 4000), marker: "part-\(i)"), owner: alice)
            }
            _ = try await db.apply(request("append", marker: "old"), owner: alice)
            await reject(db, request("append", marker: "bad", bytes: Data([0, 0])))
            await reject(db, request("append", start: 32_000, marker: "invalid", bytes: Data([1])))
            await reject(db, request("list", others[2]))
            for other in others {
                let hidden = try await list(db, other)
                precondition(hidden.isEmpty)
                await reject(db, request("read", other), other)
                _ = try await db.apply(request("forget", other), owner: other)
                _ = try await db.apply(request("save", other, marker: "unpublished"), owner: other)
                _ = try await db.apply(request("append", other), owner: other)
            }
        }

        let reopened = RoomVault(root: folder, clock: { now + 2000 })
        let metadata = try await list(reopened)
        precondition(metadata.count == 1 && metadata[0].contains("part-7"))
        guard case .chunks(let parts) = try await reopened.apply(request("read"), owner: alice)
        else { preconditionFailure() }
        precondition(parts.count == 7 && parts.last?.0 == 24_000)
        precondition(parts.allSatisfy { Data(base64Encoded: $0.1) == pcm })
        let file = try Data(contentsOf: folder.appendingPathComponent("meetings.sqlite"))
        precondition(file.range(of: Data("unpublished".utf8)) == nil)
        precondition(file.range(of: Data("server-A".utf8)) == nil && file.range(of: pcm) == nil)
        _ = try await reopened.apply(request("forget"), owner: alice)
        _ = try await reopened.apply(request("forget"), owner: alice)
        await reject(reopened, request("read"))
        await reject(reopened, request("append"))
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
        print("Room vault passed restart, registration and account isolation, replay, 28 s reads, forget and keyless expiry.")
    }
}
