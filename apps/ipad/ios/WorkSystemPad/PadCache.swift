import CryptoKit
import Foundation

/// Local work is independent of the network. Retain only the read results
/// needed to reopen an authenticated workspace, never a write or login result.
final class PadCache {
    private let root: URL
    // The client can read server.getInfo before its first me.get succeeds.
    // Keep that public response in memory only until we know the account.
    private var pendingInfo = [UUID: (origin: String, result: PadHTTP)]()
    private let entries: Set<String> = [
        "server.getInfo", "me.get", "projects.get", "projects.list", "projects.files.verifyAccess",
        "plugin.list", "projects.files.customTypes", "editor.receipt"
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

    func purge(_ row: PadRegistration) {
        pendingInfo.removeValue(forKey: row.id)
        guard let account = row.account,
              let key = try? padJSON([row.origin, account.workspaceId, account.memberId]) else { return }
        try? FileManager.default.removeItem(at: root.appendingPathComponent(digest(key), isDirectory: true))
    }

    func revokeProject(_ row: PadRegistration, id: String) {
        guard let input = try? padJSON(["projectId": id]) else { return }
        for command in ["projects.get", "projects.files.verifyAccess"] {
            if let url = try? address(row, command: command, input: input) {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }

    func record(_ row: PadRegistration, command: String, input: Data, result: PadHTTP) {
        if command == "plugin.open" {
            recordEditor(row, input: input, response: result)
            return
        }
        if command == "server.getInfo", result.ok, (try? padObject(input).isEmpty) == true {
            if row.account == nil || row.cookie.isEmpty {
                pendingInfo[row.id] = (row.origin, result)
                return
            }
            pendingInfo.removeValue(forKey: row.id)
        }
        if command == "me.get", result.ok, row.account != nil, !row.cookie.isEmpty,
           let info = pendingInfo.removeValue(forKey: row.id), info.origin == row.origin {
            record(row, command: "server.getInfo", input: Data("{}".utf8), result: info.result)
        }
        if ["projects.get", "projects.files.verifyAccess"].contains(command),
           [401,403,404].contains(result.status),
           let id = (try? padObject(input))?["projectId"] as? String {
            revokeProject(row, id: id)
        }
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
        guard Self.disconnected(error) else { return nil }
        if command == "plugin.open" {
            return try confirmEditor(row, input: input)
        }
        guard let bytes = try unseal(row, command: command, input: input) else { return nil }
        return PadResponse(status: 200, headers: ["content-type": "application/json"], body: bytes)
    }

    private func unseal(_ row: PadRegistration, command: String, input: Data) throws -> Data? {
        guard let url = try address(row, command: command, input: input),
              let data = try? Data(contentsOf: url),
              let box = try? AES.GCM.SealedBox(combined: data),
              let bytes = try? AES.GCM.open(box, using: key(row), authenticating: Data(url.lastPathComponent.utf8)) else { return nil }
        return bytes
    }

    // Store a receipt for the exact downloaded editor, never a serialized
    // server view, file content, write permission or resource capability.
    private func receipt(_ row: PadRegistration, request: PadObject,
                         editor: PadObject) throws -> (Data, String)? {
        guard row.signedIn, request["entrypoint"] as? String == "file",
              request["fileSource"] as? String == "local",
              (request["path"] as? String ?? "/") == "/",
              request["fileKind"] as? String != "folder",
              request["projectId"] is String, request["filePath"] is String,
              ["attachmentId","threadId","parentViewId","referenceId","modal","ref",
               "refOrigin","remoteFolderEmbed","remoteFileEmbed","headDevice"].allSatisfy({ request[$0] == nil }),
              let id = request["pluginId"] as? String,
              let release = editor["releaseId"] as? String, let uri = editor["uri"] as? String,
              let hash = editor["sha256"] as? String,
              hash.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil,
              ["ui://markdown/viewer.html", "ui://pdf/file.html", "ui://text-editor/file.html",
               "ui://media/viewer.html"].contains(uri),
              let catalog = try unseal(row, command:"plugin.list", input:Data("{}".utf8)),
              let installations = try padObject(catalog)["plugins"] as? [PadObject],
              installations.contains(where: { item in
                  item["builtIn"] as? Bool == true && item["source"] as? String == "included" &&
                  item["status"] as? String == "enabled" && item["runOn"] is NSNull &&
                  item["id"] as? String == id && item["activeReleaseId"] as? String == release &&
                  (item["entrypoints"] as? [PadObject])?.contains(where: {
                      $0["type"] as? String == "file" && $0["resourceUri"] as? String == uri && $0["toolName"] is NSNull
                  }) == true
              }) else { return nil }
        let identity = ["session": digest(Data(row.cookie.utf8)), "pluginId": id,
                        "releaseId": release, "uri": uri]
        return (try padJSON(identity), hash)
    }

    private func recordEditor(_ row: PadRegistration, input: Data, response: PadHTTP) {
        guard let request = try? padObject(input) else { return }
        if [401,403,404].contains(response.status) {
            if let previous = request["cachedEditor"] as? PadObject,
               let (args, _) = try? receipt(row, request:request, editor:previous),
               let url = try? address(row, command:"editor.receipt", input:args) {
                try? FileManager.default.removeItem(at:url)
            }
            return
        }
        guard response.ok, let owner = row.account, let view = try? padObject(response.data),
              let context = view["hostContext"] as? PadObject,
              (context["member"] as? PadObject)?["id"] as? String == owner.memberId,
              (context["workspace"] as? PadObject)?["id"] as? String == owner.workspaceId,
              let file = context["file"] as? PadObject, file["attachment"] as? Bool != true,
              file["kind"] as? String != "folder", file["ref"] == nil,
              file["projectId"] as? String == request["projectId"] as? String,
              file["path"] as? String == request["filePath"] as? String,
              view["pluginId"] as? String == request["pluginId"] as? String,
              view["entrypoint"] as? String == "file", view["toolName"] is NSNull, view["result"] is NSNull,
              let editor = view["editor"] as? PadObject, let hash = editor["sha256"] as? String,
              let release = view["releaseId"] as? String,
              let uri = (view["resource"] as? PadObject)?["uri"] as? String,
              let (args, _) = try? receipt(row, request:request, editor:["releaseId":release,"uri":uri,"sha256":hash])
        else { return }
        record(row, command:"editor.receipt", input:args,
               result:PadHTTP(status:200, data:Data(hash.utf8), headers:response.headers))
    }

    func authorizedMedia(_ row: PadRegistration, lease: PadLease, name: String, uri: String, proof: Data) throws -> Bool {
        let identity = try padObject(proof)
        guard let app = identity["pluginId"] as? String,
              let editor = identity["cachedEditor"] as? PadObject,
              editor["uri"] as? String == "ui://media/viewer.html",
              let release = editor["releaseId"] as? String,
              let ext = name.split(separator:".").last?.lowercased(),
              !ext.isEmpty, !name.hasPrefix("/"), !name.contains("\\"),
              !name.split(separator:"/", omittingEmptySubsequences:false).contains(where:{
                  $0.isEmpty || $0 == "." || $0 == ".." || $0.lowercased() == ".git"
              }) else { return false }
        let query = try padJSON(["projectId":lease.project])
        let open: PadObject = ["pluginId":app, "cachedEditor":editor, "projectId":lease.project,
                               "filePath":name, "fileSource":"local", "entrypoint":"file"]
        guard try confirmEditor(row, input:padJSON(open)) != nil,
              let project = try unseal(row, command:"projects.get", input:query),
              let types = try unseal(row, command:"projects.files.customTypes", input:query),
              let fileTypes = try padObject(types)["types"] as? [PadObject],
              fileTypes.contains(where: {
                  $0["pluginId"] as? String == app && $0["releaseId"] as? String == release &&
                  $0["kind"] as? String == "file" && $0["extension"] as? String == ext
              }) else { return false }
        let info = try padObject(project)
        guard let identifier = info["identifier"] as? String, info["id"] as? String == lease.project,
              info["repository"] as? String == lease.repository, PadRepositories.writable(info) else { return false }
        let characters = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()/")
        guard let escaped = name.addingPercentEncoding(withAllowedCharacters:characters) else { return false }
        return uri == "ws-file://\(identifier)/\(escaped)"
    }

    private func confirmEditor(_ row: PadRegistration, input: Data) throws -> PadResponse? {
        guard let request = try? padObject(input),
              let project = request["projectId"] as? String,
              let editor = request["cachedEditor"] as? PadObject,
              let (args, hash) = try receipt(row, request:request, editor:editor),
              try unseal(row, command:"editor.receipt", input:args) == Data(hash.utf8),
              try unseal(row, command:"projects.files.verifyAccess", input:padJSON(["projectId": project])) != nil
        else { return nil }
        return .failure("offline_editor", "The downloaded editor is available offline.", 503)
    }
}
