import CryptoKit
import Foundation

/// Local work is independent of the network. Retain only the read results
/// needed to reopen an authenticated workspace, never a write or login result.
final class PadCache {
    private let root: URL
    private let entries: Set<String> = [
        "server.getInfo", "me.get", "projects.get", "projects.list", "projects.files.verifyAccess",
        "plugin.list", "projects.files.customTypes"
    ]

    init(root: URL) { self.root = root }

    static func disconnected(_ error: Error) -> Bool {
        guard let network = error as? URLError else { return false }
        return [.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed,
                .networkConnectionLost, .timedOut, .dataNotAllowed].contains(network.code)
    }

    private func address(_ row: PadRegistration, command: String, input: Data) throws -> URL? {
        guard entries.contains(command), let account = row.account, !row.cookie.isEmpty,
              row.expires.map({ $0 > Date() }) ?? true else { return nil }
        let key = try padJSON([row.origin, account.workspaceId, account.memberId])
        let args = try padObject(input)
        let label = digest(try padJSON([command, args] as [Any]))
        return root.appendingPathComponent(digest(key), isDirectory: true).appendingPathComponent(label)
    }

    private func key(_ row: PadRegistration) -> SymmetricKey {
        SymmetricKey(data: SHA256.hash(data: Data(("Work System offline cache\n" + row.deviceKey).utf8)))
    }

    func record(_ row: PadRegistration, command: String, input: Data, result: PadHTTP) {
        guard let url = try? address(row, command: command, input: input) else { return }
        if !result.ok {
            if [401, 403, 404].contains(result.status) { try? FileManager.default.removeItem(at: url) }
            return
        }
        do {
            let manager = FileManager.default
            var folder = url.deletingLastPathComponent()
            try manager.createDirectory(at: folder, withIntermediateDirectories: true)
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try folder.setResourceValues(flags)
            let box = try AES.GCM.seal(result.data, using: key(row), authenticating: Data(url.lastPathComponent.utf8))
            guard let bytes = box.combined else { return }
            try bytes.write(to: url, options: [.atomic, .completeFileProtection])
        } catch {
            // A full storage volume must not turn an acknowledged read into an error.
            try? FileManager.default.removeItem(at: url)
        }
    }

    func read(_ row: PadRegistration, command: String, input: Data, on error: URLError) throws -> PadResponse? {
        guard Self.disconnected(error), let url = try address(row, command: command, input: input),
              let data = try? Data(contentsOf: url),
              let box = try? AES.GCM.SealedBox(combined: data),
              let bytes = try? AES.GCM.open(box, using: key(row), authenticating: Data(url.lastPathComponent.utf8)) else { return nil }
        return PadResponse(status: 200, headers: ["content-type": "application/json"], body: bytes)
    }
}
