import Darwin
import Foundation
import Network
import os

struct PadRequest: Sendable {
    let method: String
    let target: String
    let headers: [String: String]
    let body: Data
}

struct PadResponse: Sendable {
    typealias Write = @Sendable (Data) async throws -> Void
    typealias Stream = @Sendable (Write) async throws -> Void

    let status: Int
    let headers: [String: String]
    let body: Data
    fileprivate let length: Int?
    fileprivate let stream: Stream?

    init(status: Int, headers: [String: String] = [:], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
        length = body.count
        stream = nil
    }

    /// Await each write before producing the next chunk. Pass nil for an unknown length.
    init(status: Int, headers: [String: String] = [:], length: Int?, stream: @escaping Stream) {
        self.status = status
        self.headers = headers
        body = Data()
        self.length = length
        self.stream = stream
    }
}

/// One authenticated origin per private WebKit store. The handler owns route and
/// upstream selection. Each TCP connection serves exactly one HTTP/1.1 request.
final class PadLoopback: Sendable {
    static let cookieName = "ws_pad_nonce"
    typealias Handler = @Sendable (PadRequest) async -> PadResponse

    private struct State {
        var started = false
        var stopped = false
        var ready: CheckedContinuation<UInt16, Error>?
        var clients: [ObjectIdentifier: Task<Void, Never>] = [:]
        var pendingAuthentication = Set<ObjectIdentifier>()
        var reserved = 0
    }

    private let state = OSAllocatedUnfairLock(initialState: State())
    private let queue = DispatchQueue(label: "work-system.ipad.loopback")
    private let listener: NWListener
    private let port: UInt16
    private let nonce: String
    private let handler: Handler

    init(port: UInt16, nonce: String, handler: @escaping Handler) throws {
        guard port == 0 || port >= 1024, let endpoint = NWEndpoint.Port(rawValue: port),
              (43...128).contains(nonce.utf8.count),
              nonce.utf8.allSatisfy({ $0 < 128 && (isalnum(Int32($0)) != 0 || $0 == 45 || $0 == 95) })
        else { throw URLError(.badURL) }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: endpoint)
        parameters.requiredInterfaceType = .loopback
        // Binding the IPv4 address and interface and checking every peer
        // also works across the simulator's separate WebKit network process.
        listener = try NWListener(using: parameters)
        self.port = port
        self.nonce = nonce
        self.handler = handler
        listener.stateUpdateHandler = { [weak self] event in
            guard let self else { return }
            switch event {
            case .ready:
                guard let bound = self.listener.port?.rawValue, bound >= 1024,
                      self.port == 0 || bound == self.port else {
                    self.close(URLError(.cannotConnectToHost))
                    return
                }
                self.state.withLock { state in
                    state.ready?.resume(returning: bound)
                    state.ready = nil
                }
            case .waiting(let error):
                // Fail a blocked initial bind, but let a bound listener recover
                // when iPadOS restores the interface after suspension.
                if self.state.withLock({ $0.ready != nil }) { self.close(error) }
            case .failed(let error): self.close(error)
            case .cancelled: self.stop()
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] client in
            guard let self, let port = self.listener.port?.rawValue,
                  Self.loopbackPeer(client.endpoint) else {
                client.cancel()
                return
            }
            self.accept(client, host: "127.0.0.1:\(port)")
        }
    }

    private static func loopbackPeer(_ endpoint: NWEndpoint) -> Bool {
        guard case .hostPort(let host, _) = endpoint else { return false }
        switch host {
        case .ipv4(let address): return address.rawValue == IPv4Address.loopback.rawValue
        case .ipv6(let address):
            return address.rawValue == IPv6Address.loopback.rawValue ||
                address.rawValue == Data(repeating:0,count:10) + Data([255,255,127,0,0,1])
        default: return false
        }
    }

    func start() async throws -> UInt16 {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { ready in
                state.withLock { state in
                    guard !state.started, !state.stopped else {
                        ready.resume(throwing: URLError(.cancelled))
                        return
                    }
                    state.started = true
                    state.ready = ready
                    listener.start(queue: queue)
                }
            }
        } onCancel: { stop() }
    }

    var stopped: Bool { state.withLock { $0.stopped } }

    // A failed NWListener is terminal. Only replace a dead listener and
    // never choose a different origin for an existing document.
    func replacement(on bound: UInt16) throws -> PadLoopback {
        guard stopped, bound >= 1024, port == 0 || port == bound else { throw URLError(.badURL) }
        return try PadLoopback(port: bound, nonce: nonce, handler: handler)
    }

    deinit { stop() }

    func stop() { close(URLError(.cancelled)) }

    private func close(_ error: Error) {
        let clients = state.withLock { state -> [Task<Void, Never>] in
            guard !state.stopped else { return [] }
            state.stopped = true
            state.ready?.resume(throwing: error)
            state.ready = nil
            if state.started { listener.cancel() }
            return Array(state.clients.values)
        }
        for task in clients { task.cancel() }
    }

    private func accept(_ client: NWConnection, host: String) {
        let id = ObjectIdentifier(client)
        state.withLock { pool in
            // Keep the partial-header limit separate from authenticated requests.
            // WebKit can replace a whole batch of reads while their cancelled
            // predecessors still occupy URLSession connections.
            guard !pool.stopped, pool.pendingAuthentication.count < 16, pool.clients.count < 64
            else { client.cancel(); return }
            pool.pendingAuthentication.insert(id)
            let deadline = DispatchSource.makeTimerSource(queue: queue)
            deadline.setEventHandler { [state] in state.withLock { $0.clients[id] }?.cancel() }
            deadline.schedule(deadline: .now() + 8)
            deadline.activate()
            client.start(queue: queue)
            pool.clients[id] = Task { [state, nonce, handler] in
                var reserved = 0
                defer {
                    deadline.cancel()
                    client.cancel()
                    state.withLock { [reserved] in
                        $0.pendingAuthentication.remove(id)
                        $0.reserved -= reserved
                        $0.clients[id] = nil
                    }
                }
                await withTaskCancellationHandler {
                    do {
                        let (head, initial) = try await client.readHead(host: host, nonce: nonce)
                        try state.withLock { pool in
                            pool.pendingAuthentication.remove(id)
                            guard head.length <= RequestHead.maxJSON - pool.reserved else { throw Refused(503) }
                            pool.reserved += head.length
                        }
                        reserved = head.length
                        var data = initial
                        // Absolute deadlines prevent a trickle of bytes keeping a slot.
                        deadline.schedule(deadline: .now() + 60)
                        while data.count < head.length {
                            let remaining = head.length - data.count
                            let chunk = try await client.read(maximum: min(128 * 1024, remaining + 1))
                            guard chunk.count <= remaining else { throw Refused() }
                            data.append(chunk)
                        }
                        try Task.checkCancellation()
                        deadline.schedule(deadline: .now() + 300)
                        let request = PadRequest(method: head.method, target: head.target,
                                                 headers: head.headers, body: data)
                        let response = await handler(request)
                        try await client.respond(response, headOnly: head.method == "HEAD",
                                                 launchNonce: head.launch ? nonce : nil)
                    } catch let error as Refused {
                        try? await client.respond(PadResponse(status: error.status), headOnly: true)
                    } catch {
                        // A closed peer or failed stream cannot receive a second response.
                    }
                } onCancel: { client.forceCancel() }
            }
        }
    }
}

private struct Refused: Error {
    let status: Int
    init(_ status: Int = 400) { self.status = status }
}

private struct RequestHead {
    // Node 22 buffer.constants.MAX_STRING_LENGTH is the desktop prepareAssets
    // ceiling and the largest JSON payload that the workspace can parse.
    static let maxJSON = (1 << 29) - 24
    static let maxHead = 16 * 1024

    let method: String
    let target: String
    let headers: [String: String]
    let length: Int
    let launch: Bool

    init(bytes: Data, host: String, nonce: String) throws {
        guard bytes.allSatisfy({ (32...126).contains($0) || $0 == 13 || $0 == 10 }) else { throw Refused() }
        let lines = String(decoding: bytes, as: UTF8.self).components(separatedBy: "\r\n")
        let first = lines[0].components(separatedBy: " ")
        guard first.count == 3, first[2] == "HTTP/1.1", Self.safeTarget(first[1]) else { throw Refused() }
        method = first[0]
        target = first[1]
        guard ["GET", "HEAD", "POST"].contains(method) else { throw Refused(405) }

        var fields = [String: String]()
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { throw Refused() }
            let key = line[..<colon].lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            guard validField(key, value), fields[key] == nil else { throw Refused() }
            fields[key] = value
        }
        let origin = "http://" + host
        guard fields["host"] == host else { throw Refused(403) }
        // An opaque, sandboxed audio/video frame cannot send a SameSite cookie.
        // Only a time-limited random capability can identify media. It never
        // identifies a file path, workspace, or arbitrary upstream resource.
        let media = method != "POST" &&
            target.range(of: #"^/api/local-media/[a-f0-9]{64}$"#, options: .regularExpression) != nil
        let handoff = method == "GET" &&
            target.range(of: #"^/__ipad/setup/[a-f0-9]{64}$"#, options:.regularExpression) != nil
        launch = method == "GET" && target == "/" &&
            Self.authenticated(fields["x-work-system-launch"].map { PadLoopback.cookieName + "=" + $0 },nonce)
        if launch {
            guard fields["origin"] == nil || fields["origin"] == origin,
                  (fields["sec-fetch-dest"] ?? "document") == "document" else { throw Refused(403) }
        } else if handoff {
            // Safari can fetch the sealed GitHub form once, only as a document.
            // The request path contains the ciphertext digest, never the key.
            guard fields["origin"] == nil, fields["referer"] == nil,
                  (fields["sec-fetch-dest"] ?? "document") == "document"
            else { throw Refused(403) }
        } else if media {
            guard fields["origin"] == nil || fields["origin"] == "null" || fields["origin"] == origin,
                  ["audio", "video", "image", "empty"].contains(fields["sec-fetch-dest"] ?? "empty")
            else { throw Refused(403) }
        } else {
            guard Self.authenticated(fields["cookie"], nonce),
                  fields["origin"] == origin || (method != "POST" && fields["origin"] == nil),
                  fields["referer"].map({ $0.hasPrefix(origin + "/") || $0 == origin }) ?? true,
                  ["same-origin", "none"].contains(fields["sec-fetch-site"] ?? "same-origin")
            else { throw Refused(403) }
        }

        let forbidden = ["transfer-encoding", "te", "trailer", "upgrade", "expect", "content-encoding",
                         "authorization", "proxy-authorization", "proxy-connection", "forwarded",
                         "x-http-method-override", "x-method-override", "x-original-url", "x-rewrite-url"]
        guard !forbidden.contains(where: { fields[$0] != nil }),
              !fields.keys.contains(where: { $0.hasPrefix("x-forwarded-") }),
              ["close", "keep-alive"].contains(fields["connection"]?.lowercased() ?? "close")
        else { throw Refused() }
        if let range = fields["range"], !Self.singleRange(range) { throw Refused(416) }
        guard let count = decimal(fields["content-length"] ?? "0") else { throw Refused() }
        if method == "POST" {
            guard fields["content-length"] != nil else { throw Refused(411) }
            guard fields["sec-fetch-site"] != "none",
                  ["cors", "same-origin"].contains(fields["sec-fetch-mode"] ?? "cors")
            else { throw Refused(403) }
            let type = fields["content-type"]?.lowercased().components(separatedBy: ";")
                .map { $0.trimmingCharacters(in: .whitespaces) }
            guard type == ["application/json"] || type == ["application/json", "charset=utf-8"]
            else { throw Refused(415) }
            let path = String(target.prefix { $0 != "?" })
            guard count <= Self.bodyLimit(path) else { throw Refused(413) }
        } else if count != 0 { throw Refused() }
        length = count
        let allowed = ["accept", "range", "content-type", "content-length", "sec-fetch-dest",
                       "sec-fetch-mode", "x-work-system-run-harness", "x-work-system-host-ticket"]
        headers = fields.filter { allowed.contains($0.key) }
    }

    private static func authenticated(_ cookie: String?, _ nonce: String) -> Bool {
        let prefix = PadLoopback.cookieName + "="
        let matches = cookie?.components(separatedBy: ";").map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { $0.hasPrefix(prefix) } ?? []
        guard matches.count == 1 else { return false }
        let value = String(matches[0].dropFirst(prefix.count))
        guard value.utf8.count == nonce.utf8.count else { return false }
        return value.withCString { actual in
            nonce.withCString { expected in timingsafe_bcmp(actual, expected, nonce.utf8.count) == 0 }
        }
    }

    private static func safeTarget(_ raw: String) -> Bool {
        guard raw.hasPrefix("/"), !raw.contains("#"), !raw.contains("\\"),
              raw.utf8.allSatisfy({ (33...126).contains($0) }) else { return false }
        let parts = raw.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        guard !parts[0].contains("//"),
              let decoded = raw.removingPercentEncoding,
              !decoded.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { return false }
        return parts[0].split(separator: "/").allSatisfy {
            guard let segment = $0.removingPercentEncoding, segment != ".", segment != ".." else { return false }
            return segment.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\%?#:")) == nil
        }
    }

    private static func singleRange(_ value: String) -> Bool {
        let pair = value.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
        guard value.lowercased().hasPrefix("bytes="), pair.count == 2 else { return false }
        if pair[0].isEmpty { return (decimal(String(pair[1])) ?? 0) > 0 }
        guard let start = decimal(String(pair[0])) else { return false }
        return pair[1].isEmpty || start <= (decimal(String(pair[1])) ?? -1)
    }

    // Keep these in sync with apps/local/src/http.ts, the desktop gateway and project media.
    private static func bodyLimit(_ target: String) -> Int {
        switch target {
        case "/api/project-media": return 32 * 1024
        case "/api/commands/auth.signIn": return 64 * 1024
        case "/api/commands/local.plugin.prepareAssets": return maxJSON
        case "/api/commands/local.saveImage", "/api/commands/local.plugin.saveImage": return 28 * 1024 * 1024
        case "/api/commands/local.files.export": return (100 * 1024 * 1024 + 2) / 3 * 4 + 64 * 1024
        default: return target.hasPrefix("/api/commands/local.") ? 1 << 21 : maxJSON
        }
    }
}

private func decimal(_ value: String) -> Int? {
    value.utf8.allSatisfy { (48...57).contains($0) } ? Int(value) : nil
}

private func validField(_ key: String, _ value: String) -> Bool {
    !key.isEmpty && key.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
        && value.utf8.allSatisfy { (32...126).contains($0) }
}

private extension NWConnection {
    func read(maximum: Int) async throws -> Data {
        try Task.checkCancellation()
        return try await withCheckedThrowingContinuation { result in
            receive(minimumIncompleteLength: 1, maximumLength: maximum) { bytes, _, _, error in
                if let error { result.resume(throwing: error) }
                else if let bytes, !bytes.isEmpty { result.resume(returning: bytes) }
                else { result.resume(throwing: Refused()) }
            }
        }
    }

    func readHead(host: String, nonce: String) async throws -> (RequestHead, Data) {
        var data = Data()
        let marker = Data("\r\n\r\n".utf8)
        while data.count < RequestHead.maxHead {
            let start = max(0, data.count - 3)
            data.append(try await read(maximum: RequestHead.maxHead - data.count))
            if let end = data.range(of: marker, in: start..<data.count) {
                let head = try RequestHead(bytes: data[..<end.lowerBound], host: host, nonce: nonce)
                let body = Data(data[end.upperBound...])
                guard body.count <= head.length else { throw Refused() }
                return (head, body)
            }
        }
        throw Refused(431)
    }

    func write(_ bytes: Data?, final: Bool = false) async throws {
        try Task.checkCancellation()
        try await withCheckedThrowingContinuation { (result: CheckedContinuation<Void, Error>) in
            send(content: bytes, contentContext: final ? .finalMessage : .defaultMessage,
                 completion: .contentProcessed { error in
                     if let error { result.resume(throwing: error) }
                     else { result.resume() }
                 })
        }
    }

    func respond(_ response: PadResponse, headOnly: Bool, launchNonce: String? = nil) async throws {
        let status = response.status
        guard (200...299).contains(status) || status == 304 || (400...599).contains(status),
              (response.length ?? 0) >= 0 else { throw Refused(502) }
        let allowed = ["content-type", "content-range", "accept-ranges", "content-disposition",
                       "content-security-policy", "etag", "last-modified", "x-work-system-revision",
                       "allow", "retry-after"]
        var fields = [String: String]()
        var referrer = "same-origin"
        for (name, value) in response.headers {
            let key = name.lowercased()
            guard validField(key, value), fields[key] == nil else { throw Refused(502) }
            if key == "referrer-policy" && value == "no-referrer" { referrer = value }
            if allowed.contains(key) || key == "content-length" { fields[key] = value }
        }
        var length = response.length
        if let declared = fields.removeValue(forKey: "content-length") {
            guard let size = decimal(declared), headOnly || length == nil || size == length
            else { throw Refused(502) }
            length = size
        }
        let noBody = status == 204 || status == 304 || status == 205
        if status == 205 {
            fields["content-length"] = "0"
        } else if !noBody {
            if let length { fields["content-length"] = String(length) }
            else if !headOnly { fields["transfer-encoding"] = "chunked" }
        }
        var head = "HTTP/1.1 \(status) \r\n"
        head += "Connection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
        let policy = response.headers["cross-origin-resource-policy"] == "cross-origin" ? "cross-origin" : "same-origin"
        head += "Referrer-Policy: \(referrer)\r\nCross-Origin-Resource-Policy: \(policy)\r\n"
        if let launchNonce, status == 200, fields["content-type"]?.hasPrefix("text/html") == true {
            head += "Set-Cookie: \(PadLoopback.cookieName)=\(launchNonce); HttpOnly; SameSite=Strict; Path=/\r\n"
        }
        for (name, value) in fields { head += "\(name): \(value)\r\n" }
        head += "\r\n"
        guard head.utf8.count <= RequestHead.maxHead else { throw Refused(502) }
        // Send short ordinary responses with a single graceful final write.
        if !headOnly, !noBody, response.stream == nil, response.body.count <= 128 * 1024 {
            var bytes = Data(head.utf8)
            bytes.append(response.body)
            try await write(bytes, final:true)
            return
        }
        try await write(Data(head.utf8), final: headOnly || noBody)
        if headOnly || noBody { return }

        let writer = ResponseWriter(client: self, remaining: length)
        if let stream = response.stream { try await stream { try await writer.append($0) } }
        else { try await writer.append(response.body) }
        try await writer.finish()
    }
}

/// Backpressure on each send bounds the amount enqueued in Network.framework.
private actor ResponseWriter {
    let client: NWConnection
    var remaining: Int?
    var busy = false

    init(client: NWConnection, remaining: Int?) {
        self.client = client
        self.remaining = remaining
    }

    func append(_ chunk: Data) async throws {
        guard !busy else { throw URLError(.badServerResponse) }
        busy = true
        defer { busy = false }
        if let remaining {
            guard chunk.count <= remaining else { throw URLError(.badServerResponse) }
            self.remaining = remaining - chunk.count
        }
        var bytes = chunk
        while !bytes.isEmpty {
            let block = bytes.prefix(128 * 1024)
            if remaining == nil {
                var frame = Data((String(block.count, radix: 16) + "\r\n").utf8)
                frame.append(block)
                frame.append(contentsOf: [13, 10])
                try await client.write(frame)
            } else {
                try await client.write(block)
            }
            bytes = bytes.dropFirst(block.count)
        }
    }

    func finish() async throws {
        guard !busy, remaining == nil || remaining == 0 else { throw URLError(.badServerResponse) }
        try await client.write(remaining == nil ? Data("0\r\n\r\n".utf8) : nil, final: true)
    }
}
