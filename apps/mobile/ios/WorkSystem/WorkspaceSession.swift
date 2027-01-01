import CryptoKit
import Foundation
import Security

enum MobileError: Error {
    case unavailable, invalidAddress, staleSession, invalidResponse
}

enum WorkspaceAddress {
    static func isLocal(_ host: String) -> Bool {
        let name = host.lowercased()
        if name == "localhost" || name.hasSuffix(".local") || name == "[::1]" || name == "::1" { return true }
        if name.range(of: #"^\[?(f[cd][a-f0-9]{2}|fe[89ab][a-f0-9]):[a-f0-9:]+\]?$"#, options: .regularExpression) != nil {
            return true
        }
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        let numbers = parts.compactMap { UInt8($0) }
        guard numbers.count == 4, parts.count == 4,
              numbers.map({ String($0) }).joined(separator: ".") == name else { return false }
        let pair = numbers[0...1]
        return numbers[0] == 10 || numbers[0] == 127 ||
            (numbers[0] == 172 && (16...31).contains(numbers[1])) ||
            pair == [192, 168] || pair == [169, 254]
    }

    static func check(_ value: String, localConfirmed: Bool) throws -> URL {
        guard let url = URL(string: value), let components = URLComponents(string: value),
              let scheme = components.scheme, let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil, components.path.isEmpty,
              components.port.map({ (1...65535).contains($0) }) ?? true,
              value == scheme + "://" + host + (components.port.map { ":" + String($0) } ?? ""),
              scheme == "https" || (scheme == "http" && localConfirmed && isLocal(host)) else {
            throw MobileError.invalidAddress
        }
        return url
    }
}

private struct Registration: Codable {
    let origin: String
    var cookie: String
    var push: PushRecord?

    @MainActor func persist(to store: SessionStorage) throws {
        try store.save(JSONEncoder().encode(self))
    }
}

@MainActor
protocol SessionStorage {
    func load() throws -> Data?
    func save(_ data: Data) throws
    func remove() throws
}

private struct DeviceSessionStorage: SessionStorage {
    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "app.work-system.mobile") + ".session",
            kSecAttrAccount as String: "workspace",
        ]
    }

    func load() throws -> Data? {
        guard UserDefaults.standard.bool(forKey: "registered") else { return nil }
        var search = query
        search[kSecReturnData as String] = true
        var item: CFTypeRef?
        let result = SecItemCopyMatching(search as CFDictionary, &item)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let data = item as? Data else { throw MobileError.unavailable }
        return data
    }

    func save(_ data: Data) throws {
        let fields: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(fields) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw MobileError.unavailable }
        UserDefaults.standard.set(true, forKey: "registered")
    }

    func remove() throws {
        UserDefaults.standard.removeObject(forKey: "registered")
        let result = SecItemDelete(query as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw MobileError.unavailable }
    }
}

private final class TransportDelegate: NSObject, URLSessionDownloadDelegate {
    private let progress: (@Sendable (Int64, Int64) -> Void)?

    init(progress: (@Sendable (Int64, Int64) -> Void)? = nil) {
        self.progress = progress
        super.init()
    }

    // URLSession owns the download URL until its async download returns. Do not
    // expose that URL or the workspace credentials to the document.
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {}

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        let limit = MediaTransfer.limit(downloadTask.response)
        if totalBytesWritten > limit || totalBytesExpectedToWrite > limit {
            downloadTask.cancel()
            return
        }
        guard let progress, (downloadTask.response as? HTTPURLResponse)?.statusCode == 200,
              totalBytesExpectedToWrite > 0, bytesWritten > 0,
              totalBytesWritten >= bytesWritten, totalBytesWritten <= totalBytesExpectedToWrite else { return }
        // Send the first and last count, and at most one event per percent in between.
        let step = max(262_144, totalBytesExpectedToWrite / 100)
        if totalBytesWritten == bytesWritten || totalBytesWritten == totalBytesExpectedToWrite ||
           totalBytesWritten / step > (totalBytesWritten - bytesWritten) / step {
            progress(totalBytesWritten, totalBytesExpectedToWrite)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private final class MediaTransfer {
    private let file: FileHandle
    private let size: Int
    private let mime: String
    private let revision: String
    private var offset = 0

    static func limit(_ response: URLResponse?) -> Int64 {
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { return 65_536 }
        let type = response?.mimeType ?? ""
        if type == "application/pdf" { return 50 << 20 }
        if type.hasPrefix("audio/") || type.hasPrefix("video/") { return 100 << 20 }
        return 0
    }

    init(_ url: URL, response: HTTPURLResponse) throws {
        guard let type = response.mimeType, let count = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              Self.limit(response) > 0, count == response.expectedContentLength, count <= Self.limit(response),
              let sha = response.value(forHTTPHeaderField: "X-Work-System-Revision"),
              sha.range(of: #"^[0-9a-f]{40}(?:[0-9a-f]{24})?$"#, options: .regularExpression) != nil
        else { throw MobileError.invalidResponse }
        file = try FileHandle(forReadingFrom: url)
        size = count
        mime = type
        revision = sha
    }

    var metadata: [String: Any] {
        ["status": 200, "size": size, "mime": mime, "revision": revision]
    }

    func next(from position: Int) throws -> [String: Any] {
        guard offset == position, offset < size,
              let part = try file.read(upToCount: min(size - offset, 192 * 1024)), !part.isEmpty
        else { throw MobileError.invalidResponse }
        offset += part.count
        return ["offset": position, "data": part.base64EncodedString()]
    }

    deinit { try? file.close() }
}

@MainActor
final class WorkspaceSession {
    // The phone has a single workspace scene. Retain cold taps even while
    // there is no web view, including a scene or WebKit process restart.
    static let shared = WorkspaceSession(
        device: ApplePush.shared, storage: DeviceSessionStorage(), config: .ephemeral,
        commandsURL: Bundle.main.url(forResource: "commands", withExtension: "json", subdirectory: "dist")
    )
    private let device: PushDevice
    private let storage: SessionStorage
    lazy var push = PhonePush(device: device, store: { [weak self] record in
        guard let self, var current = self.registration, !current.cookie.isEmpty,
              record == nil || record?.account.origin == current.origin else { throw MobileError.staleSession }
        current.push = record
        try current.persist(to: self.storage)
        self.registration = current
    }, changed: { [weak self] in self?.emit?(["event": "pushChanged"]) })

    private let commands: Set<String>
    private var registration: Registration?
    private var generation = 0
    private var transfers: [String: MediaTransfer] = [:]
    private var socket: URLSessionWebSocketTask?
    private let transport: URLSession
    var emit: (([String: Any]) -> Void)?
    var recordingSessionEnded: (() -> Void)?
    private(set) var recordingAccount: PushAccount?

    init(device: PushDevice, storage: SessionStorage, config: URLSessionConfiguration, commandsURL: URL?) {
        self.device = device
        self.storage = storage
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 75
        transport = URLSession(configuration: config, delegate: TransportDelegate(), delegateQueue: nil)
        if let path = commandsURL,
           let data = try? Data(contentsOf: path),
           let names = try? JSONDecoder().decode([String].self, from: data) {
            commands = Set(names)
        } else { commands = [] }
    }

    private func pushEndpoint() -> PushEndpoint? {
        guard let current = registration, !current.cookie.isEmpty,
              let base = try? request(current.origin, path: "/api/commands/") else { return nil }
        return PushEndpoint(transport: transport, base: base)
    }

    private func endAccountSession() {
        recordingAccount = nil
        recordingSessionEnded?()
        push.reset(saved: registration?.push, server: pushEndpoint())
        registration?.push = nil
    }

    private func clear() throws {
        endAccountSession()
        disconnect()
        generation += 1
        registration = nil
        try storage.remove()
    }

    func disconnect() {
        push.forgetView()
        stop()
        transfers.removeAll()
    }

    func stop() {
        let previous = socket
        socket = nil
        previous?.cancel(with: .goingAway, reason: nil)
    }

    private func request(_ origin: String, path: String, socket: Bool = false) throws -> URLRequest {
        guard let current = registration, current.origin == origin,
              var parsed = URLComponents(string: origin + path) else { throw MobileError.staleSession }
        if socket {
            guard !current.cookie.isEmpty else { throw MobileError.staleSession }
            parsed.scheme = parsed.scheme == "https" ? "wss" : "ws"
        }
        guard let url = parsed.url else { throw MobileError.invalidAddress }
        var request = URLRequest(url: url)
        request.setValue(origin, forHTTPHeaderField: "Origin")
        if !current.cookie.isEmpty { request.setValue(current.cookie, forHTTPHeaderField: "Cookie") }
        return request
    }

    private func stream(_ origin: String, id: String, after: Int) throws {
        stop()
        guard after >= 0 else { throw MobileError.invalidResponse }
        let path = "/api/events?after=\(after)" + (after == 0 ? "&from=latest" : "")
        let ws = transport.webSocketTask(with: try request(origin, path: path, socket: true))
        socket = ws
        ws.resume()
        // Reading must start before waiting for the pong. A workspace can
        // send events.ready immediately after upgrading the connection.
        ws.sendPing { [weak self, weak ws] error in
            Task { @MainActor in
                guard let self, let ws, self.socket === ws else { return }
                if error == nil {
                    self.push.reconnected()
                    self.emit?(["event": "online", "stream": id])
                } else {
                    self.stop()
                    self.emit?(["event": "offline", "stream": id])
                }
            }
        }
        Task { [weak self, weak ws] in
            guard let ws else { return }
            do {
                while self?.socket === ws {
                    let message = try await ws.receive()
                    guard self?.socket === ws else { break }
                    if case .string(let text) = message,
                       let data = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] {
                        self?.emit?(["event": "push", "stream": id, "data": data])
                    }
                }
            } catch {
                if self?.socket === ws {
                    self?.socket = nil
                    self?.emit?(["event": "offline", "stream": id])
                }
            }
        }
    }

    private func media(_ op: String, origin: String, args: [String: Any]) async throws -> Any {
        guard let session = registration, session.origin == origin, !session.cookie.isEmpty,
              let token = args["transfer"] as? String, UUID(uuidString: token) != nil
        else { throw MobileError.staleSession }
        if op == "mediaClose" {
            transfers.removeValue(forKey: token)
            return true
        }
        if op == "mediaRead" {
            guard let transfer = transfers[token], let position = args["offset"] as? Int
            else { throw MobileError.invalidResponse }
            return try transfer.next(from: position)
        }
        guard let body = args["body"] as? [String: Any], transfers.count < 4, transfers[token] == nil
        else { throw MobileError.invalidResponse }
        let start = generation
        var post = try request(origin, path: "/api/project-media")
        post.httpMethod = "POST"
        post.setValue("application/json", forHTTPHeaderField: "Content-Type")
        post.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        post.httpBody = try JSONSerialization.data(withJSONObject: body)
        let delegate = TransportDelegate { [weak self] received, total in
            Task { @MainActor [weak self] in
                guard let self, self.generation == start else { return }
                self.emit?(["event": "mediaProgress", "token": token,
                            "transferred": received, "total": total])
            }
        }
        let (url, answer) = try await transport.download(for: post, delegate: delegate)
        // Closing the last file handle also releases the file on cancellation.
        defer { try? FileManager.default.removeItem(at: url) }
        try Task.checkCancellation()
        guard generation == start, registration?.cookie == session.cookie,
              let http = answer as? HTTPURLResponse, http.url == post.url,
              transfers.count < 4, transfers[token] == nil else { throw MobileError.staleSession }
        if http.statusCode == 204 {
            return ["status": 204, "revision": http.value(forHTTPHeaderField: "X-Work-System-Revision") ?? ""] as [String: Any]
        }
        if http.statusCode != 200 {
            let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
            let error = bytes.count < 65_536 ? try? JSONSerialization.jsonObject(with: bytes) : nil
            return ["status": http.statusCode, "body": error ?? NSNull()] as [String: Any]
        }
        let transfer = try MediaTransfer(url, response: http)
        transfers[token] = transfer
        return transfer.metadata
    }

    func perform(_ op: String, args: [String: Any]) async throws -> Any {
        let origin = args["origin"] as? String ?? ""
        switch op {
        case "restore":
            let restored = try storage.load().map { try JSONDecoder().decode(Registration.self, from: $0) }
            if let restored { _ = try WorkspaceAddress.check(restored.origin, localConfirmed: true) }
            if let previous = registration,
               previous.origin != restored?.origin || previous.cookie != restored?.cookie {
                endAccountSession()
                generation += 1
            }
            registration = restored
            var device: [String: Any] = ["platform": "ios", "origin": registration?.origin as Any? ?? NSNull()]
            if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
               let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String {
                device["appVersion"] = "\(version) (\(build))"
            }
            return device
        case "bind":
            _ = try WorkspaceAddress.check(origin, localConfirmed: args["localConfirmed"] as? Bool ?? false)
            if origin != registration?.origin {
                try clear()
                let current = Registration(origin: origin, cookie: "")
                try current.persist(to: storage)
                registration = current
            }
            return true
        case "pushSync", "pushVisible", "pushSettings", "pushOpen", "pushAck", "pushDelivered", "pushRemove":
            return try await push.perform(op, args)
        case "homeRowsKey":
            guard let current = registration, current.origin == origin, !current.cookie.isEmpty,
                  let workspace = args["workspace"] as? String, !workspace.isEmpty,
                  let member = args["member"] as? String, !member.isEmpty else {
                throw MobileError.staleSession
            }
            let scope = try JSONSerialization.data(withJSONObject: [origin, workspace, member],
                                                   options: [.withoutEscapingSlashes])
            return SHA256.hash(data: scope).map { String(format: "%02x", $0) }.joined()
        case "clear": try clear(); return true
        case "stream":
            guard let streamId = args["stream"] as? String, let after = args["after"] as? Int else {
                throw MobileError.invalidResponse
            }
            try stream(origin, id: streamId, after: after)
            return true
        case "stop": stop(); return true
        case "mediaOpen", "mediaRead", "mediaClose":
            return try await media(op, origin: origin, args: args)
        case "command", "avatar": break
        default: throw MobileError.unavailable
        }

        var message: URLRequest
        if op == "avatar" {
            guard let path = args["path"] as? String,
                  path.range(of: #"^/api/avatars/[a-zA-Z0-9_-]+(?:\?v=[a-f0-9]+)?$"#, options: .regularExpression) != nil else {
                throw MobileError.invalidResponse
            }
            message = try request(origin, path: path)
        } else {
            guard let name = args["name"] as? String, !name.hasPrefix("push."), commands.contains(name),
                  let body = args["body"] as? [String: Any] else { throw MobileError.unavailable }
            if name == "thread.create" {
                guard let visibility = body["visibility"] as? String,
                      visibility == "public" || (visibility == "private" && body["sendToChannel"] as? Bool == false),
                      body["pull_request"] == nil, body["review"] == nil else { throw MobileError.unavailable }
            } else if name == "agentRun.list" {
                guard body["state"] as? String == "active" else { throw MobileError.unavailable }
            } else if name == "thread.publish" {
                guard Set(body.keys).subtracting(["expectedPublicationRevision"]) == ["threadId", "scope", "includeWorkLogs", "expectedMemberId", "expectedWorkspaceId"],
                      body["expectedPublicationRevision"] == nil ||
                        (body["expectedPublicationRevision"] as? String)?.range(of: #"^[a-f0-9]{64}$"#, options:.regularExpression) != nil else {
                    throw MobileError.unavailable
                }
            } else if name == "projects.issue.update" {
                guard body["requestId"] == nil, body["confirmMerges"] == nil else {
                    throw MobileError.unavailable
                }
                if let status = body["status"] as? String,
                   !["backlog", "todo", "in_progress"].contains(status),
                   body["issueOnly"] as? Bool != true {
                    throw MobileError.unavailable
                }
            }
            message = try request(origin, path: "/api/commands/" + name)
            message.httpMethod = "POST"
            message.setValue("application/json", forHTTPHeaderField: "Content-Type")
            message.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let command = op == "command" ? args["name"] as? String : nil
        if command == "auth.signOut" {
            // Capture the old cookie before sign-out can expire or replace it.
            generation += 1
            endAccountSession()
            try? registration?.persist(to: storage)
        }
        let start = generation
        let data: Data
        let result: URLResponse
        do {
            (data, result) = try await transport.data(for: message)
        } catch let error as URLError {
            // A socket pooled before suspension can be stale when opening
            // a table. Repeat only a read whose connection failed before a
            // response. Never retry HTTP errors, edits or session changes.
            guard op == "command", let name = args["name"] as? String,
                  ["table.rows", "table.describe", "table.list", "schema.list"].contains(name),
                  error.code == .networkConnectionLost || error.code == .timedOut,
                  generation == start, registration?.origin == origin,
                  !Task.isCancelled else { throw error }
            (data, result) = try await transport.data(for: message)
        }
        try Task.checkCancellation()
        guard generation == start, let response = result as? HTTPURLResponse else {
            throw MobileError.staleSession
        }
        if op == "avatar" {
            guard response.statusCode == 200, response.mimeType == "image/webp" else {
                throw MobileError.invalidResponse
            }
            return "data:image/webp;base64," + data.base64EncodedString()
        }
        if (response.statusCode == 401 || (response.statusCode == 403 && command == "me.get")) &&
            command != "auth.signIn" && registration?.cookie.isEmpty == false {
            endAccountSession()
            try? registration?.persist(to: storage)
        }
        let resultBody = try JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
        if (200...299).contains(response.statusCode), let url = message.url,
           let header = response.value(forHTTPHeaderField: "Set-Cookie") {
            let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url)
            for cookie in cookies where cookie.name.range(of: #"^(?:__Secure-)?ws-[a-f0-9]{10}\.session_token$"#, options: .regularExpression) != nil {
                guard !cookie.isSecure || url.scheme == "https" else { continue }
                let next = cookie.expiresDate.map({$0 <= Date()}) == true ? "" : cookie.name + "=" + cookie.value
                if registration?.cookie != next {
                    generation += 1
                    endAccountSession()
                    registration?.cookie = next
                }
                try registration?.persist(to: storage)
            }
        }
        if command == "me.get", (200...299).contains(response.statusCode), let endpoint = pushEndpoint() {
            if let identity = PushAccount(origin: origin, session: resultBody) {
                if let previous = recordingAccount, previous != identity { recordingSessionEnded?() }
                recordingAccount = identity
                push.authenticate(identity, saved: registration?.push, server: endpoint)
            } else {
                endAccountSession()
                try? registration?.persist(to: storage)
            }
        }
        return ["status": response.statusCode, "body": resultBody] as [String: Any]
    }
}
