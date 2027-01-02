import Foundation
import JavaScriptCore

private final class NoticeWire: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        precondition(url.absoluteString == "https://workspace.invalid/api/commands/push.unregister")
        precondition(request.httpMethod == "POST")
        precondition(request.value(forHTTPHeaderField: "Cookie") == "fixture=one")
        precondition(request.value(forHTTPHeaderField: "Origin") == "https://workspace.invalid")
        precondition(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let result = HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil,
                                     headerFields: ["Location": "https://other.invalid/"])!
        client?.urlProtocol(self, didReceive: result, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
}

// No APNs service, vault, permission prompt, Apple account or network.
@MainActor private final class Device {
    let suite = "app.work-system.ipad.tests." + UUID().uuidString
    lazy var defaults = UserDefaults(suiteName: suite)!
    var access = NoticePush.Permission.undetermined
    var available = true
    var status = 200
    var allowed = true
    var registered = true
    var requests = 0
    var prompts = 0
    var holdPrompt = false
    var promptReply: CheckedContinuation<Void, Never>?
    var revoked = [(PadRegistration, NoticeBinding)]()
    var enrollments = 0
    var changes = [String]()
    var calls = [String]()
    var posted = [PadObject]()
    var hold = false
    var release: CheckedContinuation<Void, Never>?
    var zone = TimeZone(identifier: "Asia/Seoul")!

    func client() -> NoticePush {
        NoticePush(store: defaults, requestToken: { self.requests += 1 },
                   revoke: { self.revoked.append(($0, $1)) },
                   enrolled: { self.enrollments += 1 }, changed: { self.changes.append($0) })
    }

    func context(_ row: PadRegistration, _ device: NoticePreferences = .defaults) -> NoticePush.Context {
        .init(row: row, device: device, timeZone: zone, current: { self.allowed }, permission: { prompt in
            if prompt {
                precondition(self.calls.last == "push.status" && self.available && self.status == 200)
                self.prompts += 1
                if self.holdPrompt { await withCheckedContinuation { self.promptReply = $0 } }
                self.access = .allowed(previews: true, sound: true)
            }
            return self.access
        }, send: { name, bytes in
            self.calls.append(name)
            let input = try padObject(bytes)
            let url = URL(string: row.origin + "/api/commands/" + name)!
            let code = name == "push.status" ? self.status : 200
            let reply = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: nil)!
            if name == "push.status" {
                precondition(input as? [String: String] == NoticeBinding.destination)
                return PadHTTP(status: code, data: try padJSON(["available": self.available]), headers: reply)
            }
            precondition(name == "push.register")
            self.posted.append(input)
            if self.hold { await withCheckedContinuation { self.release = $0 } }
            return PadHTTP(status: code, data: try padJSON(["registered": self.registered]), headers: reply)
        })
    }

    func wait(_ ready: () -> Bool) async throws {
        for _ in 0..<500 {
            if ready() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        fatalError("Timed out waiting for a synthetic notification transition")
    }
}

extension NoticeTests {
    @MainActor private static func restoredPermission(_ row: PadRegistration) async throws {
        let session = row.noticeSession!
        for code in [3000, 3010, 3001] {
            let device = Device()
            defer { device.defaults.removePersistentDomain(forName: device.suite) }
            device.holdPrompt = true
            let push = device.client()
            push.sync(device.context(row))
            try await device.wait { device.promptReply != nil }
            // Reactivation can precede the grant callback. These are the same
            // preferences, not a new permission or registration attempt.
            push.sync(device.context(row))
            push.sync(device.context(row))
            device.promptReply?.resume()
            device.promptReply = nil
            try await device.wait { device.requests == 1 }
            precondition(device.prompts == 1 && device.calls == ["push.status"])
            push.sync(device.context(row))
            try await device.wait { device.calls.count == 2 }
            precondition(device.requests == 1)
            push.registrationFailed(NSError(domain: NSCocoaErrorDomain, code: code))
            if code == 3001 {
                precondition(push.state(for: session) == .failed)
                var retry = device.context(row)
                retry.allowPrompt = false
                push.sync(retry)
                try await device.wait { device.requests == 2 }
                push.received(Data(repeating: 42, count: 32))
                try await device.wait { push.state(for: session) == .active }
                // A stale failure must not delete a newer valid token.
                push.registrationFailed(NSError(domain: NSCocoaErrorDomain, code: 3010))
                precondition(push.state(for: session) == .active && device.enrollments == 1)
            } else {
                precondition(push.state(for: session) == .unavailable)
                push.sync(device.context(row))
                precondition(push.state(for: session) == .unavailable && device.requests == 1)
                precondition(device.calls.count == 2 && device.posted.isEmpty)
            }
            push.end(row)
        }
        print("Prompt reactivation, pending token, permanent APNs failures and manual retry passed")
    }

    @MainActor static func push() async throws {
        let workspace = UUID().uuidString.lowercased()
        let who = PadAccount(workspaceId: workspace, memberId: "test-member", workspaceName: "Example",
                             memberName: "Fake Member", email: "")
        let row = PadRegistration(id: UUID(), origin: "https://workspace.invalid", deviceKey: "fixture",
                                  cookie: "fixture=one", account: who)
        let session = row.noticeSession!
        try await restoredPermission(row)
        let fake = Data([0, 1, 2, 3, 4, 5, 0xab, 0xff])
        let hidden = NoticePreferences(pauseUntil: 2_000_000_000_000, quietHours: true,
                                       quietStart: "21:30", quietEnd: "07:00", previews: false, sound: true)
        let fixture = Device()
        defer { fixture.defaults.removePersistentDomain(forName: fixture.suite) }
        let client = fixture.client()
        fixture.status = 404
        client.sync(fixture.context(row))
        try await fixture.wait { fixture.calls.count == 1 && client.state(for: session) == .unavailable }
        fixture.status = 200
        fixture.available = false
        client.sync(fixture.context(row))
        try await fixture.wait { fixture.calls.count == 2 && client.state(for: session) == .unavailable }
        precondition(fixture.prompts == 0 && fixture.requests == 0 && client.binding == nil)
        fixture.available = true
        client.sync(fixture.context(row))
        try await fixture.wait { fixture.requests == 1 }
        precondition(fixture.prompts == 1 && !client.ownsBackground(session))
        precondition(client.state(for: session) == .pending)
        client.received(nil)
        precondition(client.state(for: session) == .failed)
        client.received(Data(repeating: 0, count: 7))
        precondition(fixture.posted.isEmpty)
        client.received(fake)
        try await fixture.wait { fixture.enrollments == 1 }
        let binding = client.binding!
        precondition(binding.matches(session) && client.ownsBackground(session) && client.state(for: session) == .active)
        precondition(NoticeBinding.validID(binding.id, binding: true))
        let first = fixture.posted[0]
        precondition(Set(first.keys) == ["token", "platform", "environment", "workspaceId", "memberId", "binding", "preferences"])
        precondition(first["token"] as? String == "000102030405abff" && first["platform"] as? String == "ipad")
        precondition(first["workspaceId"] as? String == workspace && first["memberId"] as? String == who.memberId)
        #if DEBUG
        precondition(first["environment"] as? String == "sandbox")
        #else
        precondition(first["environment"] as? String == "production")
        #endif
        let prefs = first["preferences"] as! PadObject
        precondition(prefs["sound"] as? Bool == false && prefs["previews"] as? Bool == true)
        precondition(prefs["timeZone"] as? String == "Asia/Seoul")
        let stored = fixture.defaults.persistentDomain(forName: fixture.suite)!
        precondition(stored.count == 1)
        let record = try padObject(stored.values.first as! Data)
        precondition(Set(record.keys) == ["id", "enrolled", "session", "environment", "mayPreview"])
        precondition(record["session"] as? String == session && record["id"] as? String == binding.id)
        print("Unsupported server, permission ordering, malformed tokens, APNs payload and token-free persistence passed")

        let cold = fixture.client()
        precondition(cold.ownsBackground(session))
        fixture.status = 503
        cold.sync(fixture.context(row, hidden))
        precondition(cold.state(for: session) == .saving)
        try await fixture.wait { cold.state(for: session) == .sync }
        precondition(cold.state(for: "other") == .pending && cold.ownsBackground(session))
        cold.unreadable(row)
        precondition(cold.state(for: session) == .sync && cold.binding?.mayPreview == true)
        precondition(fixture.changes.allSatisfy { $0 == session })
        fixture.status = 200
        cold.sync(fixture.context(row, hidden))
        try await fixture.wait { fixture.requests == 2 }
        precondition(cold.state(for: session) == .saving)
        precondition(fixture.posted.count == 1)
        fixture.registered = false
        cold.received(fake)
        try await fixture.wait { cold.state(for: session) == .sync }
        precondition(cold.binding?.mayPreview == true && fixture.client().binding?.mayPreview == true)
        fixture.registered = true
        var retry = fixture.context(row, hidden)
        retry.allowPrompt = false
        cold.sync(retry)
        precondition(cold.state(for: session) == .saving)
        try await fixture.wait { fixture.enrollments == 2 }
        precondition(cold.state(for: session) == .active && cold.binding?.mayPreview == false)
        precondition(fixture.client().binding?.mayPreview == false)
        print("R2 state scope, offline opt-out, pending exposure, failed write and acknowledged retry passed")
        let quiet = fixture.posted.last!["preferences"] as! PadObject
        precondition(quiet["previews"] as? Bool == false && quiet["sound"] as? Bool == true)
        precondition(quiet["quietHours"] as? Bool == true && quiet["quietStart"] as? String == "21:30")
        precondition(quiet["quietEnd"] as? String == "07:00" && quiet["pauseUntil"] as? Int64 == hidden.pauseUntil)
        fixture.access = .allowed(previews: false, sound: false)
        fixture.zone = TimeZone(identifier: "America/Chicago")!
        cold.sync(fixture.context(row))
        try await fixture.wait { fixture.enrollments == 3 }
        let osHidden = fixture.posted.last!["preferences"] as! PadObject
        precondition(osHidden["previews"] as? Bool == false && osHidden["sound"] as? Bool == false)
        precondition(osHidden["timeZone"] as? String == "America/Chicago")
        cold.received(Data(repeating: 12, count: 36))
        try await fixture.wait { fixture.enrollments == 4 }
        precondition(fixture.posted.last!["token"] as? String == String(repeating: "0c", count: 36))
        precondition(fixture.posted.allSatisfy { $0["binding"] as? String == binding.id })
        let id = UUID().uuidString.lowercased()
        let payload = ["wsBinding": binding.id, "wsNoticeId": id]
        let tap = NoticeTap(payload, remote: true)!
        precondition(tap.matches(row, current: cold.binding) && tap.id == id)
        precondition(!tap.matches(row, current: nil))
        precondition(!tap.matches(row, current: NoticeBinding(session: session)))
        precondition(NoticeTap(payload, remote: false) == nil)
        precondition(NoticeTap(["account": row.noticeAccount!, "noticeId": id], remote: true) == nil)
        for patch in [["url": "https://other.invalid"], ["wsBinding": binding.id.uppercased()],
                      ["wsBinding": "11111111-1111-7111-8111-111111111111"], ["wsNoticeId": "../run"],
                      ["wsNoticeId": "00000000-0000-0000-0000-000000000000"]] {
            precondition(NoticeTap(payload.merging(patch) { _, v in v }, remote: true) == nil)
        }
        let local = NoticeTap(["account": row.noticeAccount!, "session": session, "noticeId": id], remote: false)!
        precondition(local.matches(row, current: nil))
        var inbox = NoticeActivation()
        inbox.receive(tap)
        precondition(inbox.pending == tap && inbox.begin(tap))
        inbox.receive(tap)
        precondition(!inbox.begin(tap))
        inbox.retry(tap)
        precondition(inbox.begin(tap))
        inbox.failed(id, status: 0)
        precondition(inbox.pending == tap && inbox.begin(tap))
        precondition(!inbox.acknowledge("wrong", row: row, current: binding))
        precondition(!inbox.acknowledge(id, row: row, current: nil))
        precondition(inbox.acknowledge(id, row: row, current: cold.binding))
        precondition(!inbox.begin(tap) && inbox.pending == nil)
        inbox.receive(tap)
        precondition(inbox.begin(tap))
        inbox.failed(id, status: 403)
        precondition(inbox.pending == nil && inbox.opening == nil)
        print("Scene and delegate tap deduplication, interrupted lookup, acknowledgement and revoked target passed")
        for update in 0...5 {
            var other = row
            switch update {
            case 0: other.origin = "https://other.invalid"
            case 1: other.account?.memberId = "other"
            case 2: other.account?.workspaceId = UUID().uuidString.lowercased()
            case 3: other.cookie = "fixture=renewed"
            case 4: other.expires = .distantPast
            default: other.cookie = ""
            }
            precondition(!tap.matches(other, current: binding) && !local.matches(other, current: nil))
            precondition((try? binding.registration(other, token: fake, device: hidden, previews: true,
                                                    sound: true, timeZone: fixture.zone)) == nil)
        }
        print("Cold launch, session and account checks, token rotation, system privacy, quiet hours and time zone passed")

        fixture.hold = true
        cold.sync(fixture.context(row))
        try await fixture.wait { fixture.release != nil }
        cold.sync(fixture.context(row))
        cold.sync(fixture.context(row, hidden))
        cold.sync(retry)
        fixture.hold = false
        fixture.release?.resume()
        fixture.release = nil
        try await fixture.wait { fixture.enrollments == 6 }
        let latest = fixture.posted.last!["preferences"] as! PadObject
        precondition(latest["quietHours"] as? Bool == true && cold.binding?.id == binding.id)
        fixture.access = .denied
        cold.sync(fixture.context(row))
        try await fixture.wait { cold.binding == nil }
        precondition(fixture.revoked.count == 1 && fixture.revoked[0].1.id == binding.id)
        precondition(fixture.client().binding == nil)
        fixture.access = .allowed(previews: true, sound: true)
        fixture.hold = true
        cold.sync(fixture.context(row))
        cold.received(fake)
        try await fixture.wait { fixture.release != nil }
        let stale = cold.binding!
        precondition(!stale.enrolled && stale.id != binding.id)
        var second = row
        second.cookie = "fixture=next"
        second.account?.memberId = "next"
        cold.sync(fixture.context(second))
        fixture.hold = false
        fixture.release?.resume()
        fixture.release = nil
        try await fixture.wait { fixture.requests == 3 }
        precondition(fixture.revoked.count == 2 && fixture.revoked[1].0.cookie == row.cookie)
        let cleanup = try stale.recipient(fixture.revoked[1].0)
        precondition(cleanup == ["binding": stale.id, "workspaceId": workspace, "memberId": who.memberId])
        precondition((try? stale.recipient(second)) == nil && !cold.ownsBackground(session))
        cold.received(fake)
        try await fixture.wait { cold.ownsBackground(second.noticeSession!) }
        precondition(cold.binding?.id != stale.id && fixture.enrollments == 7)
        precondition(!tap.matches(second, current: cold.binding))
        cold.end(row)
        precondition(cold.ownsBackground(second.noticeSession!))
        cold.end(second)
        cold.received(fake)
        precondition(cold.binding == nil && fixture.client().binding == nil)
        fixture.access = .undetermined
        var silent = fixture.context(second)
        silent.allowPrompt = false
        cold.sync(silent)
        try await fixture.wait { cold.state(for: second.noticeSession!) == .unavailable }
        precondition(fixture.prompts == 1 && fixture.requests == 3)
        print("Serialized preference changes, denial, stale registration completion, switch, rebind and logout passed")

        for (origin, valid) in [("http://192.168.0.25:8090", true), ("http://server.local", true),
                                ("http://example.invalid", false), ("https://name@server.invalid", false),
                                ("https://server.invalid/path", false)] {
            var copy = row
            copy.origin = origin
            let link = NoticeBinding(session: copy.noticeSession!)
            precondition(((try? link.recipient(copy)) != nil) == valid)
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let clientSession = PadSession(root: root, state: PadVault(saved: [row], selected: row.id), persist: { _ in })
        for name in ["push.register", "push.unregister", "push.status"] {
            let request = PadRequest(method: "POST", target: "/api/commands/" + name, headers: [:], body: Data())
            let result = await clientSession.respond(request, assets: root)
            precondition(result.status == 403)
        }
        await clientSession.authenticationEnded(second)
        let unchanged = try await clientSession.authenticated()
        precondition(unchanged.noticeSession == session)
        await clientSession.authenticationEnded(row)
        let loggedOut = await clientSession.active
        precondition(loggedOut?.cookie == "" && loggedOut?.noticeSession == nil)
        await clientSession.stop()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [NoticeWire.self]
        config.httpCookieStorage = nil
        let wire = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { wire.invalidateAndCancel() }
        do {
            _ = try await PadSession.exchange(row, name: "push.unregister", body: padJSON(cleanup),
                                              timeout: 2, over: wire)
            fatalError("Redirect accepted")
        } catch PadFailure.invalidReply {}
        print("Origin, cookie, redirect, stale socket logout and WebKit push command isolation passed")
    }
}

extension NoticeTests {
    @MainActor static func replayAndBridge() throws {
        let agent = UUID().uuidString.lowercased()
        let reply = UUID().uuidString.lowercased()
        let mention = UUID().uuidString.lowercased()
        let notices: [PadObject] = [
            ["id": mention, "createdAt": "2024-12-31 23:59:59.600+00", "type": "mention"],
            ["id": agent, "createdAt": "2025-01-01T00:00:00.001Z", "type": "agent_run"],
            ["id": reply, "createdAt": "2025-01-01T00:00:00Z", "type": "reply"]
        ].map { item in
            let fields: PadObject = ["actor": ["name": "Taylor", "agent": "Cloud",
                                               "cloudAgent": ["id": "example"]] as PadObject,
                                     "read": false, "thread": ["isPrivate": false], "excerpt": "Test",
                                     "channelType": "workspace", "location": "General"]
            return fields.merging(item) { _, value in value }
        }
        let page = try JSONDecoder().decode([UnreadNotice].self, from: padJSON(notices))
        var replay = NoticeReplay()
        replay.resume(at: before, wasEnrolled: true)
        replay.observe(page)
        precondition(replay.permits(agent, remote: true, foreground: true, refreshed: false))
        precondition(!replay.permits(agent, remote: true, foreground: false, refreshed: false))
        precondition(!replay.permits(agent, remote: true, foreground: false, refreshed: true))
        for prior in [mention, reply] {
            precondition(!replay.permits(prior, remote: true, foreground: true, refreshed: false))
            precondition(!replay.permits(prior, remote: false, foreground: true, refreshed: false))
        }
        replay.resume(at: through, wasEnrolled: true)
        replay.observe(page)
        precondition(!replay.permits(agent, remote: true, foreground: true, refreshed: false))
        replay.resume(at: through)
        precondition(replay.permits(mention, remote: false, foreground: false, refreshed: true))
        precondition(replay.permits(reply, remote: false, foreground: true, refreshed: false))
        print("APNs background precedence, dismissed alerts at reconnect, live cloud Agent and legacy fallback passed")

        // Execute exactly the document-start script with the workspace events.
        // No browser profile, server or device permission is used.
        let js = JSContext()!
        js.exceptionHandler = { _, _ in fatalError("Unexpected bridge exception") }
        js.evaluateScript("""
            var calls = [], lookups = [], handlers = {};
            class CustomEvent { constructor(type, options) { this.type = type; Object.assign(this, options); } }
            var window = {
              workSystemWorkspaces: {origin: "https://workspace.invalid"},
              webkit: {messageHandlers: {tablet: {postMessage: input => {
                calls.push(input); return Promise.resolve();
              }}}},
              addEventListener: (name, f) => (handlers[name] ??= []).push(f),
              dispatchEvent: e => (handlers[e.type] ?? []).forEach(f => f(e))
            };
            function emit(type, detail) { window.dispatchEvent(new CustomEvent(type, {detail})); }
            const identity = {workspaceId:"workspace", memberId:"member"};
            const open = (member = 'member') =>
              window.workSystemPadOpenNotice("https://workspace.invalid", "workspace", member, "notice");
            """)
        js.evaluateScript(NoticeScript.install)
        func check(_ source: String) { precondition(js.evaluateScript(source)?.toBool() == true) }
        check("!open() && lookups.length === 0")
        js.evaluateScript("""
            window.addEventListener("work-system:ipad-notice", event => lookups.push(event.detail));
            emit("work-system:notification-ready", identity);
            """)
        check("!open('other') && !window.workSystemPadOpenNotice('https://other.invalid', 'workspace', 'member', 'x')")
        check("open() && lookups.join() === 'notice' && calls.length === 0")
        js.evaluateScript("""
            emit("work-system:open-notification", {...identity, memberId:"other", notificationId:"notice"});
            emit("work-system:open-notification", {...identity, notificationId:"notice"});
            emit("work-system:device-notifications-changed");
            window.dispatchEvent({type:'storage',key:'work-system:notifications:v1:fixture'});
            window.dispatchEvent({type:'storage',key:'unrelated'});
            emit("online");
            emit("work-system:workspace-unread-stop");
            """)
        check("!open() && calls[0].noticeId === 'notice'")
        check("calls.map(c => c.action).join() === 'notices.opened,notices.sync,notices.sync,notices.online'")
        print("Injected bridge readiness, scoped taps, acknowledgement, preference and reconnect signals passed")
    }
}
