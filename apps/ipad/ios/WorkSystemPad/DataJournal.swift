import Foundation

/// The database change set lives across sign-out, restart and loss of WebKit's
/// cache. A compare-and-swap prevents a delayed tab from losing a newer draft.
struct DataJournal {
    let root: URL
    func access(_ params: PadObject, as row: PadRegistration) throws -> PadResponse {
        guard let owner = row.account,
              params["expectedWorkspaceId"] as? String == owner.workspaceId,
              params["expectedMemberId"] as? String == owner.memberId else { throw PadFailure.denied }
        let scope = digest(try padJSON([row.origin,owner.workspaceId,owner.memberId]))
        let manager = FileManager.default
        var directory = root
        try manager.createDirectory(at:directory, withIntermediateDirectories:true,
                                    attributes:[.protectionKey:FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try directory.setResourceValues(flags)
        let file = root.appendingPathComponent(scope)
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
