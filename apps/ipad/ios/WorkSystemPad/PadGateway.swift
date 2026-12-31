import Foundation
import UniformTypeIdentifiers

struct PadMedia {
    enum Source {
        case remote(String)
        case repository(PadLease, String, String, RepositoryDisk.MediaID, Data?)
        case committed(PadLease, String, String, String, Data)
    }
    let view: String
    let source: Source
    let end = Date().addingTimeInterval(900)

    static func range(_ header: String?, size: Int) -> Range<Int>? {
        guard let header else { return 0..<size }
        guard size > 0, header.hasPrefix("bytes=") else { return nil }
        let fields = header.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
        guard fields.count == 2 else { return nil }
        if fields[0].isEmpty {
            guard let last = Int(fields[1]), last > 0 else { return nil }
            return max(0, size - last)..<size
        }
        guard let start = Int(fields[0]), start >= 0, start < size else { return nil }
        if fields[1].isEmpty { return start..<size }
        guard let end = Int(fields[1]), end >= start else { return nil }
        return start..<(min(end, size - 1) + 1)
    }
}

extension PadSession {
    // Rehydrate the same client after a tab URL change, including file names
    // with periods. API and bundle paths must never fall back to HTML.
    nonisolated static func clientPath(_ path: String) -> Bool {
        if path == "/" { return true }
        guard path.first == "/", !path.hasPrefix("//") else { return false }
        return ["projects","threads","apps","data","attachments","invite","reset"].contains(
            String(path.dropFirst().prefix(while:{ $0 != "/" })))
    }

    func respond(_ request: PadRequest, assets: URL) async -> PadResponse {
        do {
            try await beginRequest()
            defer { endRequest() }
            if request.method != "POST" {
                let path = String(request.target.prefix(while: { $0 != "?" }))
                if request.method == "GET", path.hasPrefix("/__ipad/setup/") {
                    return try creationForm(locator:String(path.dropFirst("/__ipad/setup/".count)))
                }
                if path.hasPrefix("/api/avatars/"),
                   path.range(of: #"^/api/avatars/[a-zA-Z0-9_-]{1,168}$"#, options: .regularExpression) != nil {
                    return try await upstream(path, request: request, avatar: true)
                }
                if path.hasPrefix("/api/local-media/") {
                    return try await mediaStream(String(path.dropFirst("/api/local-media/".count)), request)
                }
                return Self.asset(path, root: assets)
            }
            if request.target.hasPrefix("/api/commands/") {
                return try await command(request, name: String(request.target.dropFirst("/api/commands/".count)))
            }
            switch request.target {
            case "/__ipad/registrations": return registrations()
            case "/__ipad/unread": return await unreadRegistrations()
            case "/__ipad/registration/work": return try localWork(padObject(request.body), removing:false)
            case "/__ipad/registration/remove": return try localWork(padObject(request.body), removing:true)
            case "/__ipad/registration/address": return try await changeAddress(padObject(request.body))
            case "/__ipad/choose": return try await choose(padObject(request.body))
            case "/__ipad/folder": return try linkFolder(padObject(request.body))
            case "/__ipad/checkout": return try await repository(padObject(request.body))
            case "/__ipad/disk": return try await disk(request.body)
            case "/__ipad/git": return try await git(request.body)
            case "/__ipad/journal": return try journal.access(padObject(request.body), as: authenticated())
            case "/__ipad/runtime": return try await runtime(padObject(request.body))
            case "/__ipad/media": return try await openMedia(padObject(request.body))
            case "/__ipad/media/offline": return try await openMedia(padObject(request.body), offline:true)
            case "/__ipad/media/close":
                guard let id = try padObject(request.body)["viewId"] as? String else { throw PadFailure.badRequest }
                tickets = tickets.filter { $0.value.view != id }
                return .value(NSNull())
            default: return .failure("not_found", "Unknown workspace request.", 404)
            }
        } catch let e as PadFailure {
            switch e {
            case .expired: return .failure("unauthenticated", e.description, 401)
            case .denied: return .failure("forbidden", e.description, 403)
            case .locked: return .failure("locked", e.description, 423)
            default: return .failure("invalid_input", e.description)
            }
        } catch let error as URLError {
            if PadCache.disconnected(error) {
                return .failure("server_unreachable", PadFailure.connection.description, 503)
            }
            return .failure("transport_error", "The connection could not be verified.", 502)
        } catch is CancellationError {
            return .failure("cancelled", "The request was cancelled.", 499)
        } catch {
            return .failure("invalid_input", PadFailure.badRequest.description)
        }
    }

    private static func asset(_ path: String, root: URL) -> PadResponse {
        let name = clientPath(path) ? "index.html" : String(path.dropFirst())
        guard path.first == "/", !name.isEmpty, !name.hasPrefix("/"), !name.contains("\\"),
              !name.contains("%"), !name.split(separator: "/").contains(where: { $0.hasPrefix(".") })
        else { return PadResponse(status: 404) }
        let file = root.appendingPathComponent(name)
        let types = ["html":"text/html; charset=utf-8", "js":"text/javascript", "mjs":"text/javascript",
                     "css":"text/css", "json":"application/json", "wasm":"application/wasm", "svg":"image/svg+xml",
                     "woff2":"font/woff2", "woff":"font/woff", "ttf":"font/ttf", "txt":"text/plain",
                     "png":"image/png", "webp":"image/webp", "jpg":"image/jpeg", "ico":"image/x-icon",
                     "gif":"image/gif", "avif":"image/avif", "mp3":"audio/mpeg", "wav":"audio/wav", "bin":"application/octet-stream",
                     "onnx":"application/octet-stream"]
        guard let mime = types[file.pathExtension.lowercased()],
              let bytes = try? Data(contentsOf: file, options: .mappedIfSafe) else { return PadResponse(status:404) }
        var headers = ["content-type": mime]
        if file.pathExtension == "html" {
            // Built-in documents run inside opaque, sandboxed srcdoc frames.
            // Their embedded CSP restricts them further. No remote script or API.
            headers["content-security-policy"] = "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: data:; style-src 'self' 'unsafe-inline' blob: data:; img-src 'self' data: blob: https:; font-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self' blob: data: https:; media-src 'self' blob: data:; connect-src 'self' data: blob:; base-uri 'none'; form-action 'none'; object-src 'none'"
        }
        return PadResponse(status:200, headers:headers, body:bytes)
    }

    private func runtime(_ params: PadObject) async throws -> PadResponse {
        guard let name = params["name"] as? String,
              var input = params["input"] as? PadObject else { throw PadFailure.badRequest }
        let row = try authenticated()
        let proof = ["deviceId": row.deviceId, "deviceKey": row.deviceKey]
        switch name {
        case "plugin.verifyView": input["documentDevice"] = proof
        case "plugin.open": input["headDevice"] = proof
        case "projects.pull.reservePrivatePublication", "plugin.confirmLocalReferences", "plugin.runLocalDocumentQuery",
             "plugin.runLocalDocumentMetric", "plugin.listLocalDocumentDropdownOptions":
            input.merge(proof) { _, new in new }
        default: throw PadFailure.denied
        }
        let result = try await send(row, name: name, body: padJSON(input), runtime: true)
        guard result.ok else {
            return PadResponse(status: result.status, headers: ["content-type":"application/json"], body: result.data)
        }
        return .value(try JSONSerialization.jsonObject(with: result.data, options: .fragmentsAllowed))
    }

    private func upstream(_ path: String, request: PadRequest, avatar: Bool) async throws -> PadResponse {
        let row = try authenticated()
        guard let url = URL(string: row.origin + path) else { throw PadFailure.badAddress }
        let before = epoch
        var fetch = URLRequest(url:url)
        fetch.setValue(row.cookie, forHTTPHeaderField:"Cookie")
        if !avatar, let range = request.headers["range"] { fetch.setValue(range, forHTTPHeaderField:"Range") }
        if request.method == "HEAD" { fetch.httpMethod = "HEAD" }
        let (location, response) = try await wire.download(for: fetch)
        defer { try? FileManager.default.removeItem(at: location) }
        guard before == epoch, let result = response as? HTTPURLResponse, result.url == url else { throw PadFailure.expired }
        guard result.statusCode == 200 || result.statusCode == 206 else {
            return PadResponse(status: (400...599).contains(result.statusCode) ? result.statusCode : 502)
        }
        guard let mime = result.mimeType,
              ["image/png","image/jpeg","image/webp","image/gif","image/avif"].contains(mime) ||
              (!avatar && (mime.hasPrefix("audio/") || mime.hasPrefix("video/"))) else { throw PadFailure.denied }
        var fields = ["content-type":mime, "content-security-policy":"default-src 'none'; sandbox"]
        if !avatar { fields["cross-origin-resource-policy"] = "cross-origin" }
        for header in ["content-range", "accept-ranges", "etag"] {
            fields[header] = result.value(forHTTPHeaderField: header)
        }
        if request.method == "HEAD" { fields["content-length"] = result.value(forHTTPHeaderField: "content-length") }
        return PadResponse(status:result.statusCode, headers:fields, body:try Data(contentsOf:location, options:.alwaysMapped))
    }

    func ticket(_ media: PadMedia) throws -> String {
        let now = Date()
        tickets = tickets.filter { $0.value.end > now }
        let token = try deviceSecret()
        tickets[token] = media
        return localOrigin + "/api/local-media/" + token
    }

    private func verifyMedia(_ lease: PadLease, view: String, uri: String, path: String, ref: String?) async throws {
        let row = try authenticated()
        guard !view.hasPrefix("ipad-editor:") else { throw PadFailure.denied }
        let fields = ["viewId": view, "uri": uri, "operation": "media"]
        let result = try await send(row, name:"plugin.verifyView", body: padJSON(fields), runtime: true)
        guard result.ok else { throw PadFailure.denied }
        let proof = try padObject(result.data)
        guard proof["projectId"] as? String == lease.project,
              proof["memberId"] as? String == lease.account.memberId,
              proof["workspaceId"] as? String == lease.account.workspaceId,
              proof["fileSource"] as? String == "local",
              proof["filePath"] as? String == path, proof["ref"] as? String == ref,
              proof["resourceUri"] as? String == uri, repositories.leases[lease.key] != nil else { throw PadFailure.denied }
    }

    // A local stream ticket cannot outlive its lease, the file version, or
    // the disconnected session. On return the normal server view takes over.
    private func verifyOfflineMedia(_ lease: PadLease, path:String, uri:String, proof:Data) async throws {
        let row = try authenticated()
        _ = try repositories.resolve(lease.key, row)
        let version = epoch
        let probe = try padJSON(["projectId":lease.project])
        do {
            let response = try await send(row, name:"projects.files.verifyAccess", body:probe, timeout:8)
            if [401,403,404].contains(response.status) {
                cache.revokeProject(row, id: lease.project)
                repositories.revoke(lease.project)
            }
            throw PadFailure.denied
        } catch let error as URLError where PadCache.disconnected(error) {
            guard !Task.isCancelled, epoch == version, repositories.leases[lease.key] != nil,
                  try cache.authorizedMedia(authenticated(), lease:lease, name:path, uri:uri, proof:proof)
            else { throw PadFailure.denied }
        }
    }

    private func openMedia(_ data: PadObject, offline:Bool = false) async throws -> PadResponse {
        let lease = try repositories.resolve(data["lease"] as? String, authenticated())
        guard let path = data["path"] as? String, let view = data["viewId"] as? String,
              let uri = data["uri"] as? String else { throw PadFailure.badRequest }
        let ref = data["ref"] as? String
        var localProof: Data?
        if offline {
            guard Set(data.keys) == ["lease","path","uri","viewId","pluginId","cachedEditor"],
                  view.hasPrefix("ipad-editor:"), UUID(uuidString:String(view.dropFirst("ipad-editor:".count))) != nil,
                  let id = data["pluginId"] as? String, let editor = data["cachedEditor"] as? [String:String],
                  Set(editor.keys) == ["releaseId","sha256","uri"] else { throw PadFailure.denied }
            let proof = try padJSON(["pluginId":id,"cachedEditor":editor] as PadObject)
            try await verifyOfflineMedia(lease, path:path, uri:uri, proof:proof)
            localProof = proof
        } else {
            try await verifyMedia(lease, view: view, uri: uri, path: path, ref: ref)
        }
        let media: PadMedia
        let count: Int
        if let ref {
            guard let base64 = data["base64"] as? String, let blob = Data(base64Encoded: base64) else { throw PadFailure.badRequest }
            count = blob.count
            media = PadMedia(view:view, source:.committed(lease, path, uri, ref, blob))
        } else {
            let (id, _) = try await repositories.disk.media(scope:lease.scope, path:path, mount:lease.mount)
            count = id.size
            media = PadMedia(view:view, source:.repository(lease, path, uri, id, localProof))
        }
        guard repositories.leases[lease.key] != nil else { throw PadFailure.denied }
        let result: PadObject = ["url": try ticket(media), "expiresAt": ISO8601DateFormatter().string(from: media.end),
                                 "byteSize": count]
        return .value(result)
    }

    private func mediaStream(_ key: String, _ request: PadRequest) async throws -> PadResponse {
        guard let file = tickets[key], file.end > Date() else { return PadResponse(status: 404) }
        let path: String
        let size: Int
        let content: Data?
        let handle: FileHandle?
        switch file.source {
        case .remote(let address): return try await upstream(address, request:request, avatar:false)
        case .committed(let lease, let name, let uri, let ref, let data):
            try await verifyMedia(lease, view: file.view, uri: uri, path:name, ref:ref)
            path = name
            content = data
            handle = nil
            size = data.count
        case .repository(let lease, let name, let uri, let id, let proof):
            if let proof {
                try await verifyOfflineMedia(lease, path:name, uri:uri, proof:proof)
            } else {
                try await verifyMedia(lease, view: file.view, uri: uri, path:name, ref:nil)
            }
            path = name
            content = nil
            handle = try await repositories.disk.media(scope:lease.scope, path:name, match:id, mount:lease.mount).1
            size = id.size
        }
        guard tickets[key] != nil, let ext = path.split(separator:".").last,
              let type = UTType(filenameExtension:String(ext)), let mime = type.preferredMIMEType,
              (type.conforms(to:.movie) || type.conforms(to:.audio) ||
               ["image/gif","image/png","image/jpeg","image/webp","image/avif","image/heic"].contains(mime))
        else { throw PadFailure.denied }
        let header = request.headers["range"]
        var fields = ["accept-ranges":"bytes", "content-type":mime,"referrer-policy":"no-referrer",
                      "cross-origin-resource-policy":"cross-origin", "content-security-policy":"default-src 'none'; sandbox"]
        guard let range = PadMedia.range(header, size:size) else {
            fields["content-range"] = "bytes */\(size)"
            return PadResponse(status:416, headers:fields)
        }
        if header != nil { fields["content-range"] = "bytes \(range.lowerBound)-\(range.upperBound - 1)/\(size)" }
        return PadResponse(status: header == nil ? 200 : 206, headers:fields, length:range.count) { [weak self] write in
            defer { try? handle?.close() }
            try handle?.seek(toOffset:UInt64(range.lowerBound))
            var start = range.lowerBound
            while start < range.upperBound {
                try Task.checkCancellation()
                guard await self?.tickets[key] != nil, file.end > Date() else { throw PadFailure.denied }
                let last = min(start + 256 * 1024, range.upperBound)
                let slice = try handle?.read(upToCount:last-start) ?? content?.subdata(in:start..<last)
                guard let slice, !slice.isEmpty else { throw PadFailure.invalidReply }
                try await write(slice)
                start += slice.count
            }
        }
    }
}
