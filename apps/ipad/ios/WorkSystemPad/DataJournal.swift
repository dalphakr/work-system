import Foundation

/// The database change set lives across sign-out, restart and loss of WebKit's
/// cache. A compare-and-swap prevents a delayed tab from losing a newer draft.
struct DataJournal {
    let root: URL
    private func location(for row: PadRegistration) throws -> URL {
        guard let owner = row.account else { throw PadFailure.denied }
        return root.appendingPathComponent(digest(try padJSON([row.localScope, owner.workspaceId, owner.memberId])))
    }

    func readWork(for row: PadRegistration) throws -> (count: Int, version: String?) {
        guard let account = row.account else { throw PadFailure.denied }
        let data: Data
        do { data = try Data(contentsOf: location(for: row)) }
        catch CocoaError.fileReadNoSuchFile { return (0, nil) }
        let saved = try padObject(data)
        guard saved["expectedMemberId"] as? String == account.memberId,
              saved["expectedWorkspaceId"] as? String == account.workspaceId,
              let changes = saved["rows"] as? [PadObject] else { throw PadFailure.invalidReply }
        return (changes.count, digest(data))
    }

    // Called on the session actor, with no suspension between the check,
    // the move and the Keychain update. Restore the journal if storage fails.
    func removeRegistration(_ row: PadRegistration, version: String?, save: () throws -> Void) throws {
        guard version != nil else { try save(); return }
        let file = try location(for: row)
        let staged = root.appendingPathComponent(UUID().uuidString)
        try FileManager.default.moveItem(at: file, to: staged)
        do { try save() }
        catch {
            try FileManager.default.moveItem(at: staged, to: file)
            throw error
        }
        try? FileManager.default.removeItem(at: staged)
    }

    func access(_ params: PadObject, as row: PadRegistration) throws -> PadResponse {
        guard let owner = row.account,
              params["expectedWorkspaceId"] as? String == owner.workspaceId,
              params["expectedMemberId"] as? String == owner.memberId else { throw PadFailure.denied }
        let manager = FileManager.default
        var directory = root
        try manager.createDirectory(at:directory, withIntermediateDirectories:true,
                                    attributes:[.protectionKey:FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try directory.setResourceValues(flags)
        let file = try location(for: row)
        let old: Data?
        do { old = try Data(contentsOf:file) }
        catch CocoaError.fileReadNoSuchFile { old = nil }
        let revision = old.map(digest)
        var reply: PadObject = ["workspaceId":owner.workspaceId,"memberId":owner.memberId]
        if let value = params["value"] as? PadObject {
            guard let base = params["expectedRevision"],
                  (base is NSNull && old == nil) || (revision != nil && base as? String == revision) else {
                return .failure("conflict", "Changes were updated on this iPad. Reload and try again.",409)
            }
            let bytes = try padJSON(value)
            try bytes.write(to:file, options:[.atomic,.completeFileProtection])
            reply["revision"] = digest(bytes)
            reply["value"] = value
        } else {
            reply["revision"] = revision as Any? ?? NSNull()
            reply["value"] = try old.map(padObject) as Any? ?? NSNull()
        }
        return .value(reply)
    }
}
