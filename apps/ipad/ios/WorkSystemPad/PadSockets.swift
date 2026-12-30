import Foundation

struct PadEvent: Sendable {
    let id: String
    let type: String
    var text = ""
    var code = 0
}

/// Signal open after HTTP Upgrade, not on URLSessionTask.resume(). The desktop
/// event consumers use onopen as the boundary for resuming their initial reads.
private final class PadSocketDelegate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    let opened: @Sendable () -> Void
    init(opened: @escaping @Sendable () -> Void) { self.opened = opened }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol proto: String?) {
        opened()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct PadSocket {
    let task: URLSessionWebSocketTask
    let transport: URLSession
    let emit: @Sendable (PadEvent) async -> Void

    func cancel() {
        task.cancel(with: .goingAway, reason:nil)
        transport.invalidateAndCancel()
    }
}

extension PadSession {
    func subscribe(id: String, path: String, after: Int, fromLatest: Bool,
                   emit: @escaping @Sendable (PadEvent) async -> Void) throws {
        let current = try authenticated()
        guard UUID(uuidString:id) != nil, after >= 0, after <= 9_007_199_254_740_991,
              ["/ws", "/api/events"].contains(path), sockets[id] == nil, sockets.count < 32,
              var target = URLComponents(string:current.origin) else { throw PadFailure.badRequest }
        target.scheme = target.scheme == "https" ? "wss" : "ws"
        target.path = path
        target.query = "after=\(after)" + (after == 0 && fromLatest ? "&from=latest" : "")
        guard let url = target.url else { throw PadFailure.badAddress }
        var request = URLRequest(url:url)
        request.setValue(current.cookie, forHTTPHeaderField:"Cookie")
        request.setValue(current.origin, forHTTPHeaderField:"Origin")
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        let events = AsyncStream.makeStream(of: Void.self)
        let delegate = PadSocketDelegate { events.continuation.yield(()) }
        let session = URLSession(configuration:config, delegate:delegate, delegateQueue:nil)
        let ws = session.webSocketTask(with:request)
        ws.maximumMessageSize = 16 * 1024 * 1024
        sockets[id] = PadSocket(task:ws, transport:session, emit:emit)
        let handshake = Task {
            for await _ in events.stream {
                guard sockets[id]?.task === ws else { break }
                await emit(PadEvent(id:id, type:"open"))
                break
            }
        }
        ws.resume()
        Task {
            while sockets[id]?.task === ws {
                do {
                    let frame = try await ws.receive()
                    await handshake.value
                    guard sockets[id]?.task === ws else { break }
                    if case .string(let text) = frame {
                        await emit(PadEvent(id:id, type:"message", text:text))
                    }
                } catch { break }
            }
            events.continuation.finish()
            guard sockets[id]?.task === ws else { return }
            let code = (ws.response as? HTTPURLResponse)?.statusCode == 401 ? 4401 : ws.closeCode.rawValue
            unsubscribe(id)
            if code == 4401 { authenticationEnded(current) }
            await emit(PadEvent(id:id, type:"close", code: code == 0 ? 1006 : code))
        }
    }

    func unsubscribe(_ id: String) { sockets.removeValue(forKey:id)?.cancel() }

    func pauseEvents(notify: Bool) {
        let pending = sockets
        sockets.removeAll()
        for (id, socket) in pending {
            socket.cancel()
            if notify { Task { await socket.emit(PadEvent(id:id, type:"close", code:1001)) } }
        }
    }
}
