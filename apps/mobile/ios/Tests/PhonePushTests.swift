import Foundation
import UserNotifications
import os

// The injected vault, device and URL protocol keep these tests offline.
@MainActor
private final class Vault: SessionStorage {
    var bytes: Data?
    var failWrite = false
    func load() -> Data? { bytes }
    func save(_ data: Data) throws {
        if failWrite { throw MobileError.unavailable }
        bytes = data
    }
    func remove() { bytes = nil }
    var record: PushRecord? {
        struct Item: Decodable { let push: PushRecord? }
        guard let bytes else { return nil }
        return try? JSONDecoder().decode(Item.self, from: bytes).push
    }
}

@MainActor
private final class Device: PushDevice {
    var isActive = true
    var access = PushPermission.prompt
    var prompts = 0
    var requests = 0
    var stops = 0
    var delivered: [PushTap] = []
    var holdDelivery = false
    var deliveryReads = 0
    var deliveryLookup: CheckedContinuation<Void, Never>?
    var suspended: CheckedContinuation<Void, Never>?
    var holdPermission = false
    func permission() async -> PushPermission {
        if holdPermission { await withCheckedContinuation { suspended = $0 } }
        return access
    }
    func authorize() async -> PushPermission {
        prompts += 1
        access = .allowed
        return access
    }
    func settings() async -> Bool { true }
    func register() { requests += 1 }
    func unregister() { stops += 1 }
    func clearDelivered() { delivered.removeAll() }
    func deliveredTaps() async -> [PushTap] {
        deliveryReads += 1
        let snapshot = delivered
        if holdDelivery { await withCheckedContinuation { deliveryLookup = $0 } }
        return snapshot
    }
    func removeDelivered(binding: String, ids: Set<String>) async {
        delivered.removeAll { $0.binding == binding && ids.contains($0.id) }
    }
}

private let workspace = "cd701732-3ede-44f5-9900-733fb496ab9d"
private let origin = "https://one.invalid"
private let cookie = "ws-0123456789.session_token=fixture"
private let first = "80000000-0000-4000-b000-000000000001"
private let second = "80000000-0000-4000-b000-000000000002"
private let token = Data([0, 1, 2, 3, 4, 5, 10, 255])

private struct Exchange: Sendable {
    let command: String
    let origin: String
    let cookie: String?
    let body: Data
    var fields: [String: Any] { try! JSONSerialization.jsonObject(with: body) as! [String: Any] }
}

private struct Fixture: Sendable {
    var calls: [Exchange] = []
    var status = 200
    var available = #"{"available":true}"#
    var registration = 200
    var member = "member-a"
    var login = cookie
    var revoked = false
    var hold: DispatchSemaphore?
}

private final class Offline: URLProtocol {
    static let fixture = OSAllocatedUnfairLock(initialState: Fixture())

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        let command = url.lastPathComponent
        let source = request.value(forHTTPHeaderField: "Origin")!
        precondition(url.absoluteString == source + "/api/commands/" + command, "Unexpected redirect or request URL")
        precondition(request.httpMethod == "POST" && request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var part = [UInt8](repeating: 0, count: 4096)
            while true {
                let count = stream.read(&part, maxLength: part.count)
                if count <= 0 { break }
                body.append(contentsOf: part.prefix(count))
            }
        }
        let item = Exchange(command: command, origin: source,
                            cookie: request.value(forHTTPHeaderField: "Cookie"), body: body)
        let fixture = Self.fixture.withLock { state in
            state.calls.append(item)
            return state
        }
        var code = 200
        var headers = ["Content-Type": "application/json"]
        var json = "{}"
        switch command {
        case "auth.signIn":
            headers["Set-Cookie"] = fixture.login + "; Path=/; HttpOnly"
        case "me.get":
            code = fixture.revoked ? 401 : 200
            json = #"{"workspace":{"id":"\#(workspace)"},"member":{"id":"\#(fixture.member)","active":true}}"#
        case "auth.signOut":
            headers["Set-Cookie"] = "ws-0123456789.session_token=; Max-Age=0; Path=/"
        case "push.status":
            code = fixture.status
            json = fixture.available
        case "push.register":
            if let hold = fixture.hold { precondition(hold.wait(timeout: .now() + 5) == .success) }
            code = fixture.registration
            json = code == 503 ? #"{"error":{"code":"push_unavailable"}}"# : #"{"registered":true}"#
        case "push.unregister":
            json = #"{"removed":true}"#
        default: fatalError("Unexpected command")
        }
        if code == 307 {
            let target = URL(string: "https://blocked.invalid/")!
            let redirect = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil,
                                           headerFields: ["Location": target.absoluteString])!
            client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: target), redirectResponse: redirect)
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
private final class Phone {
    let vault: Vault
    let device = Device()
    let session: WorkspaceSession
    var events = 0
    var scope: [String: Any] = ["origin": origin, "workspaceId": workspace, "memberId": "member-a"]

    init(_ vault: Vault) {
        self.vault = vault
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Offline.self]
        config.timeoutIntervalForResource = 2
        session = WorkspaceSession(device: device, storage: vault, config: config,
                                   commandsURL: URL(fileURLWithPath: "../public/commands.json"))
        session.emit = { [weak self] message in
            precondition(message as? [String: String] == ["event": "pushChanged"])
            self?.events += 1
        }
    }

    @discardableResult
    func call(_ op: String, _ fields: [String: Any] = [:]) async throws -> Any {
        try await session.perform(op, args: scope.merging(fields) { _, new in new })
    }

    func command(_ name: String) async throws {
        try await call("command", ["name": name, "body": [String: Any]()])
    }

    func sync(_ state: String, prompt: Bool = false, previews: Bool = false, sound: Bool = false,
              extra: [String: Any] = [:]) async throws {
        let options: [String: Any] = ["previews": previews, "sound": sound, "requestPermission": prompt]
        let result = try await call("pushSync", options.merging(extra) { _, new in new })
        precondition(result as? [String: String] == ["state": state], "Unexpected push state, expected \(state)")
    }

    func visible(_ view: String) async throws {
        let reply = try await call("pushVisible", ["view": view])
        precondition(pushBool(reply) == true)
    }

    func expect(_ options: UNNotificationPresentationOptions, for notice: ForegroundPush,
                line: UInt = #line) async {
        let decision = await session.push.presentation(for: notice)
        precondition(decision.options == options, "Unexpected foreground presentation", line: line)
    }

    func delivered(_ expected: [String], extra: [String: Any] = [:]) async throws {
        let result = try await call("pushDelivered", extra)
        precondition(result as? [String] == expected, "Unexpected delivered IDs")
    }

    func open(_ id: String?, extra: [String: Any] = [:]) async throws {
        let result = try await call("pushOpen", extra)
        if let id { precondition(result as? [String: String] == ["id": id]) }
        else { precondition(result is NSNull) }
    }
}

@main @MainActor
private enum PhonePushTests {
    static func calls(_ command: String) -> [Exchange] {
        Offline.fixture.withLock { $0.calls.filter { $0.command == command } }
    }

    static func wait(_ condition: () -> Bool) async throws {
        for _ in 0..<500 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        fatalError("Timed out waiting for native work")
    }

    static func tap(_ binding: String, _ id: String) -> PushTap {
        PushTap(["wsBinding": binding, "wsNoticeId": id, "url": "https://ignored.invalid/"])!
    }

    static func mustFail(_ operation: () async throws -> Void) async {
        do { try await operation(); fatalError("Expected refusal") } catch {}
    }

    static func main() async throws {
        let vault = Vault()
        let phone = Phone(vault)
        try await phone.sync("unavailable", prompt: true)
        await mustFail { try await phone.call("bind", ["origin": "http://public.invalid", "localConfirmed": true]) }
        await mustFail { try await phone.call("bind", ["origin": "http://192.168.1.15"]) }
        try await phone.call("bind")
        try await phone.command("auth.signIn")
        try await phone.sync("unavailable", prompt: true)
        try await phone.command("me.get")
        await mustFail { try await phone.command("push.register") }
        await mustFail { try await phone.sync("unavailable", extra: ["previews": 1]) }
        try await phone.sync("unavailable", prompt: true, extra: ["origin": "https://other.invalid"])
        try await phone.sync("unavailable", prompt: true, extra: ["memberId": "member-b"])
        precondition(calls("push.status").isEmpty)
        Offline.fixture.withLock { $0.status = 404 }
        try await phone.sync("unavailable", prompt: true)
        Offline.fixture.withLock { $0.status = 200; $0.available = #"{"available":1}"# }
        try await phone.sync("unavailable", prompt: true)
        Offline.fixture.withLock { $0.available = #"{"available":false}"# }
        try await phone.sync("unavailable", prompt: true)
        precondition(phone.device.prompts == 0 && phone.device.requests == 0)
        precondition(vault.record?.previews == false && vault.record?.sound == false)
        Offline.fixture.withLock { $0.available = #"{"available":true}"# }
        try await phone.sync("prompt")
        try await phone.sync("pending", prompt: true)
        try await phone.sync("pending", prompt: true)
        precondition(phone.device.prompts == 1 && phone.device.requests == 1)
        let settings = try await phone.call("pushSettings")
        precondition(settings as? Bool == true)
        phone.session.push.registered(token)
        try await wait { phone.events == 1 }
        let post = calls("push.register").last!
        let data = post.fields
        let binding = data["binding"] as! String
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        precondition(post.cookie == cookie && post.origin == origin)
        precondition(calls("push.status").allSatisfy {
            $0.cookie == cookie && $0.fields as? [String: String] == ["platform": "iphone", "environment": environment]
        })
        precondition(data["platform"] as? String == "iphone" && data["environment"] as? String == environment)
        precondition(data["workspaceId"] as? String == workspace && data["memberId"] as? String == "member-a")
        precondition(data["token"] as? String == "0001020304050aff" && vault.record?.binding == binding)
        precondition(!String(decoding: vault.bytes!, as: UTF8.self).contains("0001020304050aff"))
        let prefs = data["preferences"] as! [String: Any]
        precondition(pushBool(prefs["sound"]) == false && pushBool(prefs["previews"]) == false)
        precondition(pushBool(prefs["quietHours"]) == false && prefs["pauseUntil"] as? Int == 0)
        precondition(prefs["quietStart"] as? String == "22:00" && prefs["quietEnd"] as? String == "08:00")
        let zone = TimeZone.current.identifier
        let expected = TimeZone.knownTimeZoneIdentifiers.contains(zone) ? zone : "Etc/UTC"
        precondition(prefs["timeZone"] as? String == expected)
        phone.session.push.registered(token)
        try await phone.sync("active", previews: true, sound: true)
        precondition(vault.record?.binding == binding && vault.record?.previews == true && vault.record?.sound == true)
        let count = calls("push.register").count
        phone.session.push.registered(Data(repeating: 17, count: 40))
        try await wait { phone.events == 2 && calls("push.register").count > count }
        let rotated = calls("push.register").last!.fields
        precondition(rotated["binding"] as? String == binding && rotated["token"] as? String == String(repeating: "11", count: 40))
        phone.device.delivered = [tap(binding, first)]
        try await phone.sync("active")
        precondition(phone.device.delivered.isEmpty)
        print("Passed authentication, old servers, permission gating, registration and rotation (\(environment))")
        try await taps(vault, binding)
        try await failures()
        try await pendingPermission()
        try await unsupportedAndDenied()
        try await clearDuringRegistration()
        try await foregroundAlerts()
        try await transitions()
    }

    static func taps(_ vault: Vault, _ binding: String) async throws {
        let phone = Phone(vault)
        let a = tap(binding, first)
        let b = tap(binding, second)
        let unrelated = tap(workspace, first)
        precondition(PushTap(["wsBinding": workspace.uppercased(), "wsNoticeId": first]) == nil)
        precondition(PushTap(["wsBinding": "10000000-0000-5000-b000-000000000001", "wsNoticeId": first]) == nil)
        precondition(PushTap(["wsBinding": binding, "wsNoticeId": "not-a-uuid"]) == nil)
        phone.session.push.tapped(unrelated)
        phone.session.push.tapped(a)
        phone.device.delivered = [unrelated, b, b]
        try await phone.call("restore")
        try await phone.open(nil)
        try await phone.delivered([])
        try await phone.command("me.get")
        try await phone.delivered([], extra: ["origin": "https://different.invalid"])
        try await phone.delivered([], extra: ["memberId": "different"])
        try await phone.delivered([], extra: ["workspaceId": first])
        precondition(phone.device.deliveryReads == 0)
        // The cold tap isn't in Notification Center anymore. Looking up only
        // delivered IDs must neither include it nor acknowledge it for JS.
        try await phone.delivered([second])
        try await phone.open(first)
        let many = (0..<105).map { _ in tap(binding, UUID().uuidString.lowercased()) }
        phone.device.delivered = [unrelated, b, b] + many
        try await phone.delivered([second] + many.prefix(99).map { $0.id })
        precondition(phone.device.delivered.count == 108)
        phone.session.push.tapped(a)
        phone.session.push.tapped(b)
        try await phone.open(nil, extra: ["memberId": "member-b"])
        try await phone.open(nil, extra: ["workspaceId": first])
        try await phone.open(first)
        await mustFail { try await phone.call("pushAck", ["id": first]) }
        try await phone.call("pushAck", ["noticeId": second])
        phone.device.delivered = [a, b, unrelated]
        await mustFail { try await phone.call("pushRemove", ["ids": [first, "bad"]]) }
        await mustFail { try await phone.call("pushRemove", ["ids": [first], "memberId": "other"]) }
        precondition(phone.device.delivered.count == 3)
        try await phone.call("pushRemove", ["ids": [first]])
        precondition(phone.device.delivered == [b, unrelated])
        try await phone.delivered([second])
        try await phone.open(first)
        try await phone.call("pushAck", ["id": "rpc.2", "noticeId": first])
        // Relaunch after the first acknowledgment while a second tap is pending.
        try await restoredTaps(vault, a)
    }

    static func restoredTaps(_ vault: Vault, _ acknowledged: PushTap) async throws {
        let binding = acknowledged.binding
        let phone = Phone(vault)
        phone.session.push.tapped(acknowledged)
        try await phone.call("restore")
        try await phone.open(nil)
        try await phone.command("me.get")
        try await phone.open(second)
        try await phone.call("pushAck", ["noticeId": second])
        try await phone.open(nil)
        phone.device.access = .allowed
        try await phone.sync("pending")
        phone.session.push.registered(token)
        try await phone.sync("active")
        precondition(vault.record?.binding == binding)
        phone.device.delivered = [tap(binding, first)]
        phone.device.holdDelivery = true
        let lookup = Task { try await phone.delivered([]) }
        try await wait { phone.device.deliveryLookup != nil }
        phone.device.access = .denied
        try await phone.sync("denied", prompt: true)
        phone.device.deliveryLookup?.resume()
        try await lookup.value
        try await wait { calls("push.unregister").contains { $0.fields["binding"] as? String == binding } }
        precondition(vault.record?.binding == nil && phone.device.stops == 1 && phone.device.delivered.isEmpty)
        print("Passed cold and warm taps, acknowledgment, delivered-only lookup, 100-ID cap, removal and revocation during lookup")
    }

    static func failures() async throws {
        let vault = Vault()
        // An installation upgraded from a version with no push fields.
        vault.bytes = try JSONSerialization.data(withJSONObject: ["origin": origin, "cookie": cookie])
        let phone = Phone(vault)
        try await phone.call("restore")
        try await phone.command("me.get")
        vault.failWrite = true
        try await phone.sync("failed", prompt: true)
        vault.failWrite = false
        Offline.fixture.withLock { $0.status = 307 }
        try await phone.sync("failed", prompt: true)
        precondition(phone.device.prompts == 0 && phone.device.requests == 0)
        let before = calls("push.status").count
        try await phone.sync("failed", prompt: true)
        precondition(calls("push.status").count == before)
        Offline.fixture.withLock { $0.status = 200 }
        phone.device.isActive = false
        phone.session.push.reconnected()
        phone.session.push.becameActive()
        await mustFail { try await phone.sync("failed", extra: ["retry": 1]) }
        try await phone.sync("failed", prompt: true, sound: true, extra: ["retry": false])
        precondition(calls("push.status").count == before && phone.device.prompts == 0)
        try await phone.sync("prompt", prompt: true, extra: ["retry": true])
        precondition(calls("push.status").count == before + 1 && phone.device.prompts == 0)
        // WebKit can announce visibility before sceneDidBecomeActive.
        // A passive update has newer preferences, but it does not withdraw
        // the request that is waiting for the scene.
        try await phone.sync("prompt", previews: true)
        try await phone.sync("prompt")
        precondition(phone.device.prompts == 0)
        phone.device.isActive = true
        phone.session.push.becameActive()
        try await wait { phone.device.requests == 1 }
        precondition(phone.device.prompts == 1 && vault.record?.previews == false)
        let registered = calls("push.register").count
        phone.session.push.registered(Data([1]))
        try await phone.sync("failed")
        try await wait { phone.device.requests == 2 }
        precondition(calls("push.register").count == registered)
        phone.session.push.registrationFailed(unavailable: true)
        try await phone.sync("unavailable")
        phone.session.push.registered(token)
        try await phone.call("clear")
        precondition(vault.bytes == nil && calls("push.register").count == registered)

        let next = Phone(Vault())
        next.device.access = .allowed
        try await next.call("bind")
        try await next.command("auth.signIn")
        try await next.command("me.get")
        try await next.sync("pending")
        Offline.fixture.withLock { $0.registration = 500 }
        next.session.push.registered(token)
        try await wait { next.events == 1 }
        try await next.sync("failed")
        let binding = next.vault.record!.binding!
        Offline.fixture.withLock { $0.registration = 200 }
        let writes = calls("push.register").count
        next.session.push.reconnected()
        try await next.sync("failed", sound: true)
        precondition(calls("push.register").count == writes)
        try await next.sync("active", sound: true, extra: ["retry": true])
        precondition(calls("push.register").count == writes + 1 && next.vault.record?.binding == binding)
        try await Task.sleep(for: .milliseconds(2150))
        precondition(calls("push.register").count == writes + 1, "Manual retry left a second delayed registration")
        next.session.push.tapped(tap(binding, second))
        Offline.fixture.withLock { $0.registration = 409 }
        try await next.sync("unavailable")
        try await next.open(nil)
        precondition(next.vault.record == nil && next.device.stops == 1)
        Offline.fixture.withLock { $0.registration = 200 }
        print("Passed legacy storage, redirect refusal, automatic backoff, explicit retry, simulator failure and stale registration")
    }

    static func pendingPermission() async throws {
        // Let a second sync change previews while the device is still
        // reporting its original permission state.
        let interrupted = Phone(Vault())
        try await interrupted.call("bind")
        try await interrupted.command("auth.signIn")
        try await interrupted.command("me.get")
        interrupted.device.holdPermission = true
        let request = Task { try await interrupted.sync("pending", prompt: true, previews: true) }
        try await wait { interrupted.device.suspended != nil }
        let refresh = Task { try await interrupted.sync("pending") }
        try await wait { interrupted.vault.record?.previews == false }
        interrupted.device.holdPermission = false
        interrupted.device.suspended?.resume()
        try await request.value
        try await refresh.value
        precondition(interrupted.device.prompts == 1 && interrupted.device.requests == 1)
        try await interrupted.call("clear")

        for reason in ["unsupported", "denied", "sign-out"] {
            let phone = Phone(Vault())
            try await phone.call("bind")
            try await phone.command("auth.signIn")
            try await phone.command("me.get")
            phone.device.isActive = false
            try await phone.sync("prompt", prompt: true)
            switch reason {
            case "unsupported":
                Offline.fixture.withLock { $0.available = #"{"available":false}"# }
                try await phone.sync("unavailable")
                Offline.fixture.withLock { $0.available = #"{"available":true}"# }
            case "denied":
                phone.device.access = .denied
                try await phone.sync("denied")
                phone.device.access = .prompt
            default:
                try await phone.call("clear")
                try await phone.call("bind")
                try await phone.command("auth.signIn")
                try await phone.command("me.get")
            }
            phone.device.isActive = true
            phone.session.push.becameActive()
            try await phone.sync("prompt")
            precondition(phone.device.prompts == 0 && phone.device.requests == 0)
            try await phone.call("clear")
        }
        print("Passed permission refresh and cancellation across server, device and session changes")
    }

    static func unsupportedAndDenied() async throws {
        let vault = Vault()
        let phone = Phone(vault)
        try await phone.call("bind")
        try await phone.command("auth.signIn")
        try await phone.command("me.get")
        phone.device.access = .allowed
        var prior = Set<String>()
        for condition in ["disabled", "old", "provider", "denied", "entitlement"] {
            try await phone.sync("pending")
            phone.session.push.registered(token)
            try await phone.sync("active")
            let binding = vault.record!.binding!
            precondition(prior.insert(binding).inserted)
            let app = condition == "entitlement" ? Phone(vault) : phone
            if app !== phone {
                app.device.access = .allowed
                try await app.call("restore")
                try await app.command("me.get")
                try await app.sync("pending")
            }
            app.device.delivered = [tap(binding, first)]
            app.session.push.tapped(tap(binding, second))
            try await app.open(second)
            let stops = app.device.stops
            switch condition {
            case "disabled": Offline.fixture.withLock { $0.available = #"{"available":false}"# }
            case "old": Offline.fixture.withLock { $0.status = 404 }
            case "provider": Offline.fixture.withLock { $0.registration = 503 }
            case "denied":
                Offline.fixture.withLock { $0.status = 500 }
                try await app.sync("failed")
                try await app.open(second)
                app.device.access = .denied
            default: app.session.push.registrationFailed(unavailable: true)
            }
            try await app.sync(condition == "denied" ? "denied" : "unavailable")
            try await wait { calls("push.unregister").contains { $0.fields["binding"] as? String == binding } }
            precondition(app.device.stops == stops + 1 && app.device.delivered.isEmpty)
            precondition(vault.record?.binding == nil && vault.record?.sound == false)
            try await app.delivered([])
            try await app.open(nil)
            Offline.fixture.withLock { $0.status = 200; $0.available = #"{"available":true}"#; $0.registration = 200 }
            app.device.access = .allowed
        }
        print("Passed stale cleanup for unsupported servers, unavailable providers, denial in backoff and missing APNs entitlement")
    }

    static func clearDuringRegistration() async throws {
        let phone = Phone(Vault())
        try await phone.call("bind")
        try await phone.command("auth.signIn")
        try await phone.command("me.get")
        try await phone.sync("pending", prompt: true)
        let sent = calls("push.register").count
        let release = DispatchSemaphore(value: 0)
        Offline.fixture.withLock { $0.hold = release }
        phone.session.push.registered(token)
        try await wait { calls("push.register").count > sent }
        let binding = phone.vault.record!.binding!
        try await phone.call("clear")
        precondition(phone.device.stops == 1 && phone.vault.bytes == nil)
        Offline.fixture.withLock { $0.hold = nil }
        release.signal()
        try await wait { calls("push.unregister").contains { $0.fields["binding"] as? String == binding } }
        try await phone.sync("unavailable")
        precondition(phone.events == 0 && phone.vault.bytes == nil)
        print("Passed local clear while registration was in flight")
    }

    static func foregroundAlerts() async throws {
        // Fixed SHA-256 vectors computed independently over UTF-8 notice ID,
        // LF, then the visible view. Every new event has its own digest.
        let thread = "8cf5831d49578c7dd3871b2377671bfe4311f2f83aa61e00aab64f5bfc7feba4"
        let anotherThread = "28d315f6a128ac457b195f9fb8e82d7584e7db2fe63345aa37eb9989e6bcbfe0"
        let nextEvent = "2fb3a60a29876d71aefc8c3f4f4b0ce4beb697c0182fb220c2f3d85fc324f263"
        let channel = "600ddd2563880ad400a451322ded0d300f0d4f55d4112a7ab92cfc83ca67b34c"
        let korean = "6b9de4ff6ce8c599d56e2a22f491fd4479e251344c2188c909523fd8bce075c3"
        let loud: UNNotificationPresentationOptions = [.banner, .list, .sound]
        let silent: UNNotificationPresentationOptions = [.banner, .list]
        let vault = Vault()
        let app = Phone(vault)
        app.device.access = .allowed
        try await app.call("bind")
        try await app.command("auth.signIn")
        try await app.command("me.get")
        try await app.sync("pending", previews: true, sound: true)
        try await app.visible("")
        app.session.push.registered(token)
        try await app.sync("active", previews: true, sound: true)
        let binding = vault.record!.binding!

        func alert(_ hash: String?, id: String = first, owner: String? = nil,
                   title: String = "Work System", subtitle: String = "", body: String = "You have a new notification.",
                   attachment: Bool = false, sound: Bool = true) -> ForegroundPush? {
            var payload = ["wsBinding": owner ?? binding, "wsNoticeId": id]
            payload["wsView"] = hash
            return ForegroundPush(payload: payload, title: title, subtitle: subtitle, body: body,
                                  hasAttachments: attachment, sound: sound)
        }

        let message = alert(thread, body: "Test message")!
        let generic = alert(thread)!
        await app.expect([], for: message)
        try await app.visible("")
        await app.expect(loud, for: message)
        await app.expect(silent, for: alert(thread, sound: false)!)
        await app.expect([], for: alert(thread, owner: workspace)!)
        for bad in [nil, "", thread.uppercased(), "thread:parent-1", String(thread.dropLast()), thread + "\n"] {
            precondition(alert(bad) == nil)
        }
        precondition(alert(thread, owner: "invalid") == nil && alert(thread, id: "invalid") == nil)
        try await app.visible("thread:parent-1")
        for bad in ["channel:", "thread:", "thread:\n", "other:parent-1"] {
            await mustFail { try await app.visible(bad) }
        }
        await mustFail { try await app.call("pushVisible", ["view": "", "memberId": "someone-else"]) }
        await app.expect([], for: message)
        await app.expect([], for: alert(nextEvent, id: second)!)
        await app.expect(loud, for: alert(anotherThread)!)
        await app.expect(loud, for: alert(channel)!)
        try await app.visible("channel:parent-1")
        await app.expect([], for: alert(channel)!)
        await app.expect(loud, for: message)
        try await app.visible("channel:한글")
        await app.expect([], for: alert(korean)!)
        await app.expect(loud, for: message)
        app.device.isActive = false
        await app.expect([], for: message)
        app.device.isActive = true
        app.device.access = .denied
        await app.expect([], for: message)
        app.device.access = .allowed

        // A foreground decision suspended on OS permissions uses the latest view.
        app.device.holdPermission = true
        let changing = Task { await app.expect([], for: message) }
        try await wait { app.device.suspended != nil }
        try await app.visible("thread:parent-1")
        app.device.holdPermission = false
        app.device.suspended?.resume()
        await changing.value
        try await app.visible("channel:parent-1")
        vault.failWrite = true
        try await app.sync("failed")
        await app.expect([], for: message)
        vault.failWrite = false
        Offline.fixture.withLock { $0.registration = 500 }
        try await app.sync("failed")
        await app.expect([], for: message)
        await app.expect([], for: alert(thread, title: "Sender")!)
        await app.expect([], for: alert(thread, subtitle: "Sender")!)
        await app.expect([], for: alert(thread, attachment: true)!)
        await app.expect(silent, for: generic)
        Offline.fixture.withLock { $0.registration = 200 }
        try await app.sync("active", sound: true, extra: ["retry": true])
        await app.expect(loud, for: generic)
        await app.expect([], for: message)
        precondition(!String(decoding: vault.bytes!, as: UTF8.self).contains("parent-1"))
        precondition(Offline.fixture.withLock { $0.calls.allSatisfy {
            !String(decoding: $0.body, as: UTF8.self).contains("parent-1")
        } })
        app.session.disconnect()
        await app.expect([], for: generic)

        let cold = Phone(vault)
        cold.device.access = .allowed
        cold.session.push.tapped(tap(workspace, first))
        cold.session.push.tapped(tap(binding, second))
        await cold.expect([], for: generic)
        try await cold.call("restore")
        try await cold.command("me.get")
        try await cold.open(second)
        try await cold.sync("pending", sound: true)
        await cold.expect([], for: generic)
        cold.session.push.registered(token)
        try await cold.sync("active", sound: true)
        await cold.expect([], for: generic)
        try await cold.visible("")
        await cold.expect(loud, for: generic)
        try await cold.call("pushAck", ["noticeId": second])
        try await cold.open(nil)
        cold.device.holdPermission = true
        let leaving = Task { await cold.expect([], for: generic) }
        try await wait { cold.device.suspended != nil }
        try await cold.command("auth.signOut")
        cold.device.holdPermission = false
        cold.device.suspended?.resume()
        await leaving.value
        try await cold.command("auth.signIn")
        try await cold.command("me.get")
        try await cold.sync("pending", sound: true)
        cold.session.push.registered(token)
        try await cold.sync("active", sound: true)
        let rebound = alert(thread, owner: vault.record!.binding!)!
        await cold.expect([], for: rebound)
        try await cold.visible("")
        await cold.expect([], for: generic)
        await cold.expect(loud, for: rebound)
        try await cold.call("clear")
        print("Passed NT-13 visible thread/channel, other events, redaction, sound, cold taps and logout during presentation")
    }

    static func transitions() async throws {
        let phone = Phone(Vault())
        let lan = "http://192.168.1.15:8001"
        phone.scope["origin"] = lan
        try await phone.call("bind", ["localConfirmed": true])
        try await phone.command("auth.signIn")
        try await phone.command("me.get")
        phone.device.access = .allowed
        try await phone.sync("pending")
        phone.session.push.registered(token)
        try await phone.sync("active")
        let binding = phone.vault.record!.binding!
        precondition(calls("push.register").last?.origin == lan)

        // Change settings while an older refresh is suspended. The older
        // call must not write its previews over a later opt-out.
        phone.device.holdPermission = true
        let older = Task { try await phone.sync("active", previews: true, sound: true) }
        try await wait { phone.device.suspended != nil }
        let newer = Task { try await phone.sync("active") }
        try await wait { phone.vault.record?.previews == false }
        phone.device.holdPermission = false
        phone.device.suspended?.resume()
        try await older.value
        try await newer.value
        let prefs = calls("push.register").last!.fields["preferences"] as! [String: Any]
        precondition(pushBool(prefs["previews"]) == false && pushBool(prefs["sound"]) == false)

        // Switch origin during permission lookup. A stale continuation and
        // late APNs callback must not send to either the old or new account.
        phone.session.push.tapped(tap(binding, first))
        phone.device.delivered = [tap(binding, second)]
        phone.device.holdDelivery = true
        let lookup = Task { try await phone.delivered([]) }
        try await wait { phone.device.deliveryLookup != nil }
        let count = calls("push.register").count
        phone.device.holdPermission = true
        phone.device.suspended = nil
        let old = Task { try await phone.sync("unavailable") }
        try await wait { phone.device.suspended != nil }
        Offline.fixture.withLock { $0.login = cookie + "-next"; $0.member = "member-b" }
        phone.scope["origin"] = origin
        phone.scope["memberId"] = "member-b"
        try await phone.call("bind")
        try await phone.command("auth.signIn")
        try await phone.command("me.get")
        phone.device.holdPermission = false
        phone.device.suspended?.resume()
        try await old.value
        phone.device.deliveryLookup?.resume()
        try await lookup.value
        phone.session.push.registered(token)
        try await phone.open(nil)
        try await wait { calls("push.unregister").contains { $0.origin == lan } }
        let removed = calls("push.unregister").last { $0.origin == lan }!
        precondition(removed.cookie == cookie && removed.fields["binding"] as? String == binding)
        precondition(removed.fields["memberId"] as? String == "member-a" && removed.fields.count == 3)
        precondition(calls("push.register").count == count)

        try await phone.sync("pending")
        phone.session.push.registered(token)
        try await phone.sync("active")
        let replacement = phone.vault.record!.binding!
        precondition(replacement != binding && calls("push.register").last?.cookie == cookie + "-next")
        phone.session.push.tapped(tap(binding, first))
        try await phone.open(nil)
        phone.session.push.tapped(tap(replacement, first))
        try await phone.open(first)
        try await phone.command("auth.signOut")
        try await phone.open(nil)
        try await wait { calls("push.unregister").contains { $0.fields["binding"] as? String == replacement } }
        try await phone.command("auth.signIn")
        try await phone.command("me.get")
        try await phone.sync("pending")
        phone.session.push.registered(token)
        try await phone.sync("active")
        let final = phone.vault.record!.binding!
        precondition(final != replacement)
        phone.session.push.tapped(tap(final, first))
        Offline.fixture.withLock { $0.revoked = true }
        try await phone.command("me.get")
        try await phone.open(nil)
        try await phone.sync("unavailable")
        precondition(phone.vault.record == nil)
        print("Passed trusted LAN, overlapping settings, account switch, logout, re-login and revocation")
    }
}
