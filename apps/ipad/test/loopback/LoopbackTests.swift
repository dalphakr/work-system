import Darwin
import Foundation
import os

private struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

private func check(_ ok: Bool, _ message: String, line: UInt = #line) throws {
    if !ok { throw Failure("Line \(line): \(message)") }
}

// Raw sockets preserve duplicate headers, request delimiters and half-closed bodies.
private final class Socket {
    private let fd = socket(AF_INET, SOCK_STREAM, 0)

    init(_ port: UInt16) throws {
        guard fd >= 0 else { throw Failure("socket") }
        var yes: Int32 = 1
        var limit = timeval(tv_sec: 12, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes)))
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout.size(ofValue: limit)))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, socklen_t(MemoryLayout.size(ofValue: limit)))
        var peer = sockaddr_in()
        peer.sin_family = sa_family_t(AF_INET)
        peer.sin_port = port.bigEndian
        peer.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
        let size = socklen_t(MemoryLayout.size(ofValue: peer))
        peer.sin_len = UInt8(size)
        let code = withUnsafePointer(to: &peer) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, size) }
        }
        if code != 0 { throw Failure("connect: \(errno)") }
    }

    deinit { close(fd) }

    func send(_ message: String) throws {
        try Data(message.utf8).withUnsafeBytes { buffer in
            var offset = 0
            while offset < buffer.count {
                let n = Darwin.send(fd, buffer.baseAddress!.advanced(by: offset), buffer.count - offset, 0)
                guard n > 0 else { throw Failure("send: \(errno)") }
                offset += n
            }
        }
    }

    func read(halfClose: Bool = false) throws -> Data {
        if halfClose { shutdown(fd, SHUT_WR) }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 32768)
        while true {
            let count = recv(fd, &buffer, 32768, 0)
            if count == 0 || (count == -1 && errno == ECONNRESET) { return data }
            guard count > 0 else { throw Failure("recv: \(errno)") }
            data.append(buffer, count: count)
        }
    }
}

private struct Fixture {
    let port: UInt16
    var host: String { "127.0.0.1:\(port)" }
    var origin: String { "http://" + host }
    static let nonce = String(repeating: "aB_3-", count: 10)
    var cookie: String { "\(PadLoopback.cookieName)=\(Fixture.nonce)" }

    func request(_ target: String = "/", method: String = "GET", extra: [String] = []) -> String {
        (["\(method) \(target) HTTP/1.1", "Host: \(host)", "Cookie: \(cookie)"] + extra + ["", ""])
            .joined(separator: "\r\n")
    }

    func post(_ target: String, count: Int, extra: [String] = []) -> String {
        request(target, method: "POST", extra: [
            "Origin: \(origin)", "Content-Type: application/json", "Content-Length: \(count)"
        ] + extra)
    }

    @discardableResult
    func expect(_ status: Int, _ raw: String, _ tail: String? = nil, halfClose: Bool = false,
                line: UInt = #line) throws -> String {
        let conn = try Socket(port)
        try conn.send(raw)
        if let tail {
            usleep(20_000)
            try conn.send(tail)
        }
        let response = String(decoding: try conn.read(halfClose: halfClose), as: UTF8.self)
        try check(response.hasPrefix("HTTP/1.1 \(status) "),
                  "Expected \(status), received \(response.prefix(60))", line: line)
        return response
    }
}

@main
private enum Tests {
    static func main() async {
        do { try await run() }
        catch { print("Loopback test failed: \(error)"); exit(1) }
    }

    static func run() async throws {
        let calls = OSAllocatedUnfairLock(initialState: 0)
        let pending = OSAllocatedUnfairLock(initialState: false)
        let burst = OSAllocatedUnfairLock(initialState: (waiting: 0, release: false))
        let listener = try PadLoopback(port: 0, nonce: Fixture.nonce) { req in
            calls.withLock { $0 += 1 }
            guard req.headers["cookie"] == nil, req.headers["x-unknown"] == nil else {
                return PadResponse(status: 500)
            }
            switch req.target {
            case "/":
                return PadResponse(status: 200, headers: [
                    "Content-Type": "text/html", "Set-Cookie": "session=server",
                    "Location": "https://example.invalid", "Access-Control-Allow-Origin": "*"
                ], body: Data("ready".utf8))
            case "/projects/ABC/files/%EC%84%9C%EC%9A%B8.md?ref=primary%2Ffeature":
                return PadResponse(status: 200)
            case "/unsafe":
                return PadResponse(status: 200, headers: ["Content-Type": "text/plain\r\nSet-Cookie: n=v"])
            case "/bad-length":
                return PadResponse(status: 200, headers: ["Content-Length": "9"], body: Data([1]))
            case "/overflow":
                return PadResponse(status: 200, length: 3) { write in
                    try await write(Data("abcd".utf8))
                }
            case "/pending-read":
                burst.withLock { $0.waiting += 1 }
                while !burst.withLock({ $0.release }), !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 5_000_000)
                }
                return PadResponse(status: 204)
            case "/long-poll":
                pending.withLock { $0 = true }
                defer { pending.withLock { $0 = false } }
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                return PadResponse(status: 200)
            case "/api/commands/local.echo":
                return PadResponse(status: 200, body: req.body)
            case "/media" where req.headers["range"] == "bytes=10-15":
                return PadResponse(status: 206, headers: ["Content-Range": "bytes 10-15/16"], length: 6) { write in
                    try await write(Data("abc".utf8))
                    try await write(Data("def".utf8))
                }
            case "/feed":
                return PadResponse(status: 200, length: nil) { write in
                    try await write(Data("first".utf8))
                    try await write(Data("last".utf8))
                }
            default: return PadResponse(status: 404)
            }
        }
        defer { listener.stop() }
        let f = Fixture(port: try await listener.start())
        let info = Process()
        info.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        info.arguments = ["-a", "-p", "\(getpid())", "-nP", "-iTCP:\(f.port)", "-sTCP:LISTEN", "-Fn"]
        let pipe = Pipe()
        info.standardOutput = pipe
        try info.run()
        info.waitUntilExit()
        let addresses = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            .split(separator: "\n").filter { $0.hasPrefix("n") }
        try check(addresses == ["n\(f.host)"], "Unexpected listener address: \(addresses)")
        let page = try f.expect(200, f.request())
        try check(page.hasSuffix("\r\n\r\nready") && !page.lowercased().contains("set-cookie") &&
                  !page.contains("example.invalid") && !page.lowercased().contains("access-control"),
                  "Unexpected response fields")
        let launch = f.request().replacingOccurrences(of: "Cookie: \(f.cookie)", with: "X-Work-System-Launch: \(Fixture.nonce)")
        let firstDocument = try f.expect(200, launch)
        try check(firstDocument.contains("Set-Cookie: \(f.cookie); HttpOnly; SameSite=Strict; Path=/\r\n") &&
                  !firstDocument.contains("session=server"), "Only a local launch may establish the host session")
        try f.expect(403, launch.replacingOccurrences(of: Fixture.nonce, with: "wrong"))
        try f.expect(403, launch.replacingOccurrences(of: "GET / ", with: "GET /media "))
        try f.expect(403, launch.replacingOccurrences(of: "Host:", with: "Sec-Fetch-Dest: image\r\nHost:"))
        let media = try f.expect(206, f.request("/media", extra: ["Range: bytes=10-15"]))
        try check(media.contains("content-range: bytes 10-15/16") && media.hasSuffix("abcdef"), "Media range")
        let head = try f.expect(206, f.request("/media", method: "HEAD", extra: ["Range: bytes=10-15"]))
        try check(head.contains("content-length: 6") && head.hasSuffix("\r\n\r\n"), "HEAD")
        let feed = try f.expect(200, f.request("/feed"))
        try check(feed.hasSuffix("5\r\nfirst\r\n4\r\nlast\r\n0\r\n\r\n"), "Chunked stream")
        let payload = "{\"message\":\"서울\"}"
        let body = try f.expect(200, f.post("/api/commands/local.echo", count: payload.utf8.count), payload)
        try check(body.hasSuffix(payload), "Split POST")
        try check(calls.withLock { $0 } == 6, "Callback count")
        print("Loopback address, GET, HEAD, range, POST and streaming passed.")
        try rejectInvalidRequests(f)
        try check(calls.withLock { $0 } == 6, "An invalid request reached the handler")
        try f.expect(200, f.request("/projects/ABC/files/%EC%84%9C%EC%9A%B8.md?ref=primary%2Ffeature",
                                   extra: ["X-Unknown: unused", "Sec-Fetch-Site: same-origin"]))
        try f.expect(502, f.request("/unsafe"))
        try f.expect(502, f.request("/bad-length"))
        let overflow = try f.expect(200, f.request("/overflow"))
        try check(overflow.hasSuffix("\r\n\r\n"), "Oversized stream emitted bytes")
        try await testFoundation(f)
        print("Invalid requests stayed outside the handler. Header isolation and large body passed.")
        // The next group of reads used to lose its connection while a
        // preceding group of already authenticated requests was finishing.
        var batch = [Socket]()
        for i in 1...24 {
            let client = try Socket(f.port)
            try client.send(f.request("/pending-read"))
            batch.append(client)
            for _ in 0..<100 where burst.withLock({ $0.waiting }) < i {
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            try check(burst.withLock({ $0.waiting }) == i, "Lost authenticated request at \(i)")
        }
        try f.expect(403, f.request().replacingOccurrences(of: f.cookie, with:"invalid=1"))
        try f.expect(200, f.request())
        burst.withLock { $0.release = true }
        for client in batch {
            let response = String(decoding: try client.read(), as: UTF8.self)
            try check(response.hasPrefix("HTTP/1.1 204"), "Queued response did not finish")
        }
        print("Authenticated bursts leave room to validate new headers.")
        try await testLifecycle(f, listener: listener, pending: pending)
    }

    private static func rejectInvalidRequests(_ f: Fixture) throws {
        let base = f.request()
        let post = f.post("/api/commands/local.echo", count: 2)
        for raw in [
            base.replacingOccurrences(of: f.host, with: "localhost:\(f.port)"),
            base.replacingOccurrences(of: f.host, with: "127.0.0.1:1"),
            base.replacingOccurrences(of: f.cookie, with: "wrong=value"),
            base.replacingOccurrences(of: f.cookie, with: f.cookie + "X"),
            base.replacingOccurrences(of: f.cookie, with: f.cookie + "; " + f.cookie),
            f.request(extra: ["Origin: null"]),
            f.request(extra: ["Referer: \(f.origin).invalid/"]),
            f.request(extra: ["Sec-Fetch-Site: cross-site"]),
            post.replacingOccurrences(of: "Origin: \(f.origin)\r\n", with: ""),
            post.replacingOccurrences(of: f.origin, with: "http://127.0.0.1:1"),
            post.replacingOccurrences(of: f.origin, with: "null"),
            f.post("/", count: 2, extra: ["Sec-Fetch-Mode: no-cors"])
        ] { try f.expect(403, raw) }
        for target in ["//host", "http://example.invalid/a", "/../a", "/a/.", "/a/%2E%2e/b",
                       "/a%2fb", "/%252e%252e/a", "/a\\b", "/%5Cb", "/%00", "/%ZZ", "/#hello"] {
            try f.expect(400, f.request(target))
        }
        for field in ["HOST: \(f.host)", "Cookie: \(f.cookie)", "Transfer-Encoding: chunked",
                      "Host : bad", "Missing separator", "X: a\nb", " X: folded", "TE: trailers",
                      "Upgrade: websocket", "Authorization: Bearer test", "Content-Encoding: gzip",
                      "Content-Length: -1", "Content-Length: +4", "Content-Length: 1, 1",
                      "Content-Length: 1", "Forwarded: host=name", "Connection: custom"] {
            try f.expect(400, f.request(extra: [field]))
        }
        try f.expect(405, f.request(method: "PUT"))
        try f.expect(400, post.replacingOccurrences(of: "Content-Length: 2", with: "Content-Length: 2\r\ncontent-length: 2"))
        try f.expect(411, post.replacingOccurrences(of: "Content-Length: 2\r\n", with: ""))
        try f.expect(415, post.replacingOccurrences(of: "application/json", with: "text/plain"))
        try f.expect(400, post + "{", halfClose: true)
        try f.expect(400, post, "{}x")
        try f.expect(413, f.post("/api/commands/local.echo?x=1", count: 2097153))
        try f.expect(416, f.request("/media", extra: ["Range: bytes=2-1"]))
        try f.expect(416, f.request("/media", extra: ["Range: bytes=0-1,2-3"]))
        try f.expect(431, "GET /" + String(repeating: "a", count: 16 * 1024))
        let limits = ["/api/project-media": 32768, "/api/commands/auth.signIn": 65536,
                      "/api/commands/local.echo": 2097152, "/api/commands/local.saveImage": 29360128,
                      "/api/commands/local.plugin.saveImage": 29360128,
                      "/api/commands/local.files.export": 139875672,
                      "/api/commands/local.plugin.prepareAssets": 536870888,
                      "/api/commands/thread.get": 536870888]
        for (route, size) in limits { try f.expect(413, f.post(route, count: size + 1)) }
        let held = try Socket(f.port)
        try held.send(f.post("/api/commands/local.plugin.prepareAssets", count: 536870888))
        usleep(50_000)
        try f.expect(503, post)
        try check(String(decoding: try held.read(halfClose: true), as: UTF8.self).hasPrefix("HTTP/1.1 400 "),
                  "Incomplete body was accepted")
    }

    private static func testFoundation(_ f: Fixture) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 5
        config.connectionProxyDictionary = [:]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: URL(string: f.origin + "/api/commands/local.echo")!)
        request.httpMethod = "POST"
        request.setValue(f.cookie, forHTTPHeaderField: "Cookie")
        request.setValue(f.origin, forHTTPHeaderField: "Origin")
        request.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        let payload = Data(("\"" + String(repeating: "a", count: 2097150) + "\"").utf8)
        request.httpBody = payload
        let (data, response) = try await session.data(for: request)
        try check((response as? HTTPURLResponse)?.statusCode == 200 && data == payload, "2 MiB boundary")
        var stream = URLRequest(url: URL(string: f.origin + "/feed")!)
        stream.setValue(f.cookie, forHTTPHeaderField: "Cookie")
        let (items, _) = try await session.data(for: stream)
        try check(items == Data("firstlast".utf8), "Stream decoding")
    }

    private static func testLifecycle(_ f: Fixture, listener: PadLoopback,
                                      pending: OSAllocatedUnfairLock<Bool>) async throws {
        let handler: PadLoopback.Handler = { _ in PadResponse(status: 204) }
        try check((try? PadLoopback(port: 0, nonce: "short", handler: handler)) == nil, "Short nonce")
        try check((try? PadLoopback(port: 80, nonce: Fixture.nonce, handler: handler)) == nil, "Reserved port")
        let conflict = try PadLoopback(port: f.port, nonce: Fixture.nonce, handler: handler)
        defer { conflict.stop() }
        try check((try? await conflict.start()) == nil, "Bound to a port already in use")
        let longPoll = try Socket(f.port)
        try longPoll.send(f.request("/long-poll"))
        for _ in 0..<100 where !pending.withLock({ $0 }) { try await Task.sleep(nanoseconds: 10_000_000) }
        try check(pending.withLock { $0 }, "Long poll did not start")
        listener.stop()
        try check(try longPoll.read().isEmpty, "Pending response survived stop")
        for _ in 0..<100 where pending.withLock({ $0 }) { try await Task.sleep(nanoseconds: 10_000_000) }
        try check(!pending.withLock { $0 }, "Handler survived stop")
        try await Task.sleep(nanoseconds: 100_000_000)
        let resumed = try listener.replacement(on: f.port)
        defer { resumed.stop() }
        try check(try await resumed.start() == f.port, "Resume changed the origin")
        try check((try? resumed.replacement(on: f.port)) == nil, "Replaced a healthy listener")
        try f.expect(200, f.request())
        try f.expect(403, f.request().replacingOccurrences(of: Fixture.nonce, with: "invalid"))
        resumed.stop()
        try await Task.sleep(nanoseconds: 100_000_000)
        let nextNonce = String(Fixture.nonce.reversed())
        let replacement = try PadLoopback(port: f.port, nonce: nextNonce, handler: handler)
        defer { replacement.stop() }
        try check(try await replacement.start() == f.port, "Stable port")
        try f.expect(403, f.request())
        let valid = f.request().replacingOccurrences(of: Fixture.nonce, with: nextNonce)
        try f.expect(204, valid)
        print("Port exclusivity, cancellation, nonce rotation and stable restart passed.")

        // Hold all slots with partial headers, then verify that the original
        // absolute header deadline reclaims them without a restart.
        let idle = try (0..<16).map { _ in try Socket(f.port) }
        for conn in idle { try conn.send("GET / HTTP/1.1\r\n") }
        try await Task.sleep(nanoseconds: 100_000_000)
        let excess = try Socket(f.port)
        let clock = ContinuousClock()
        let started = clock.now
        try check(try excess.read().isEmpty, "Connection cap")
        try check(started.duration(to: clock.now) < .seconds(2), "Connection cap took too long")
        for conn in idle { try check(try conn.read().isEmpty, "Partial request dispatched") }
        let elapsed = started.duration(to: clock.now)
        try check(elapsed > .seconds(6) && elapsed < .seconds(11), "Header deadline")
        try f.expect(204, valid)
        print("Connection cap, partial header timeout and recovery passed.")
    }
}
