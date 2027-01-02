import Foundation

// Only binding metadata and preview exposure survive a process restart.
// An APNs token never enters preferences or WebKit.
struct NoticeBinding: Codable, Equatable {
    #if DEBUG
    static let environment = "sandbox"
    #else
    static let environment = "production"
    #endif
    static let destination = ["platform": "ipad", "environment": environment]

    let session: String
    let id: String
    let environment: String
    var enrolled: Bool
    // A timed-out request may still have enabled previews on the server.
    // Only an acknowledged opt-out can clear that possibility.
    var mayPreview: Bool?

    init(session: String) {
        self.session = session
        id = UUID().uuidString.lowercased()
        environment = Self.environment
        enrolled = false
        mayPreview = false
    }

    static func validID(_ value: String, binding: Bool = false) -> Bool {
        guard value.utf8.count == 36, let uuid = UUID(uuidString: value),
              uuid.uuidString.lowercased() == value, uuid.uuid.8 & 0xc0 == 0x80 else { return false }
        let version = uuid.uuid.6 >> 4
        return binding ? version == 4 : (1...8).contains(version)
    }

    func matches(_ token: String?) -> Bool {
        session == token && environment == Self.environment && Self.validID(id, binding: true)
    }

    func recipient(_ row: PadRegistration) throws -> [String: String] {
        guard matches(row.noticeFingerprint), let member = row.account,
              Self.validID(member.workspaceId), (1...256).contains(member.memberId.utf16.count),
              // The vault accepts HTTP only after the user confirms a local origin.
              (try? PadRegistration.checkedOrigin(row.origin, trustedLAN: true)) == row.origin
        else { throw PadFailure.denied }
        return ["binding": id, "workspaceId": member.workspaceId, "memberId": member.memberId]
    }

    func registration(_ row: PadRegistration, token: Data, device: NoticePreferences,
                      previews: Bool, sound: Bool, timeZone: TimeZone) throws -> Data {
        guard row.signedIn, device.valid, (8...512).contains(token.count),
              (1...128).contains(timeZone.identifier.utf8.count),
              timeZone.identifier.contains("/") || ["UTC", "GMT"].contains(timeZone.identifier) else { throw PadFailure.badRequest }
        var payload: PadObject = try recipient(row)
        for (key, value) in Self.destination { payload[key] = value }
        payload["token"] = token.map { String(format: "%02x", $0) }.joined()
        payload["preferences"] = [
            "previews": device.previews && previews, "sound": device.sound == true && sound,
            "pauseUntil": device.pauseUntil, "quietHours": device.quietHours,
            "quietStart": device.quietStart, "quietEnd": device.quietEnd, "timeZone": timeZone.identifier
        ] as PadObject
        return try padJSON(payload)
    }
}

struct NoticeTap: Equatable {
    let id: String
    let binding: String?
    let session: String?
    let account: String?

    init?(_ info: [AnyHashable: Any], remote: Bool) {
        if remote {
            guard info.keys.allSatisfy({ ["aps", "wsBinding", "wsNoticeId"].contains($0 as? String ?? "") }),
                  let nonce = info["wsBinding"] as? String, NoticeBinding.validID(nonce, binding: true),
                  let value = info["wsNoticeId"] as? String, NoticeBinding.validID(value) else { return nil }
            binding = nonce
            id = value
            account = nil
            session = nil
        } else {
            guard let scope = info["account"] as? String, let value = info["noticeId"] as? String,
                  !value.isEmpty, value.count <= 200 else { return nil }
            binding = nil
            id = value
            account = scope
            session = info["session"] as? String
        }
    }

    func matches(_ row: PadRegistration, current: NoticeBinding?) -> Bool {
        guard let token = row.noticeSession else { return false }
        if let binding { return current?.matches(token) == true && current?.id == binding }
        // Older local deliveries predate a session field.
        return account == row.noticeAccount && (session == nil || session == token)
    }
}

// Scene connection and the notification delegate may report the same tap.
// Keep it through WebKit startup and temporary failures until the workspace
// acknowledges the resolved target. A newer explicit tap takes precedence.
struct NoticeActivation {
    private(set) var pending: NoticeTap?
    private(set) var opening: NoticeTap?

    mutating func receive(_ tap: NoticeTap) {
        guard pending != tap else { return }
        pending = tap
        opening = nil
    }

    mutating func begin(_ tap: NoticeTap) -> Bool {
        guard pending == tap, opening == nil else { return false }
        opening = tap
        return true
    }

    mutating func retry(_ tap: NoticeTap) {
        if opening == tap { opening = nil }
    }

    mutating func failed(_ id: String, status: Int) {
        guard opening?.id == id else { return }
        opening = nil
        if [400, 401, 403, 404, 410].contains(status) { pending = nil }
    }

    mutating func acknowledge(_ id: String, row: PadRegistration, current: NoticeBinding?) -> Bool {
        guard let opening, opening.id == id, opening.matches(row, current: current) else { return false }
        self = Self()
        return true
    }
}

extension PadSession {
    // Neither a cached read nor an auth transition can authorize registration.
    func pushCommand(_ token: String, name: String, body: Data) async throws -> PadHTTP {
        try Task.checkCancellation()
        guard await currentNoticeSession(token), let active else {
            throw PadFailure.expired
        }
        try Task.checkCancellation()
        let reply = try await send(active, name: name, body: body, timeout: 8)
        guard await currentNoticeSession(token) else {
            throw PadFailure.expired
        }
        return reply
    }

    static func unregisterPush(_ row: PadRegistration, binding: NoticeBinding) async {
        guard row.signedIn, let body = try? padJSON(binding.recipient(row)) else { return }
        // A switch closes the selected workspace transport. Use its captured
        // credentials and the same redirect policy on an independent connection.
        let wire = padTransport()
        defer { wire.invalidateAndCancel() }
        for delay in [0, 2, 8] {
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            guard row.signedIn, !Task.isCancelled else { return }
            guard let reply = try? await exchange(row, name: "push.unregister", body: body, timeout: 5, over: wire)
            else { continue }
            // A cancelled registration may already have reached the server
            // but not committed yet. Retry an initial miss with the old nonce.
            if delay == 0, reply.ok, (try? padObject(reply.data))?["removed"] as? Bool == false { continue }
            if reply.status < 500 && reply.status != 429 { return }
        }
    }
}

@MainActor final class NoticePush {
    enum State: String { case active, pending, unavailable, failed, sync, saving }

    enum Permission: Equatable {
        case undetermined, denied, allowed(previews: Bool, sound: Bool)
    }

    struct Context {
        let row: PadRegistration
        let device: NoticePreferences
        let timeZone: TimeZone
        let current: @MainActor () async -> Bool
        let permission: @MainActor (_ prompt: Bool) async throws -> Permission
        let send: @MainActor (_ name: String, _ body: Data) async throws -> PadHTTP
        var allowPrompt = true
    }

    private struct Availability: Decodable { let available: Bool }
    private struct Confirmation: Decodable { let registered: Bool }
    private static let key = "ipad.notice-binding.v1"
    private let store: UserDefaults
    private let requestToken: () -> Void
    private let revoke: (PadRegistration, NoticeBinding) -> Void
    private let enrolled: () -> Void
    private let changed: (String) -> Void
    private var reported: (session: String, state: State)?
    private(set) var binding: NoticeBinding? {
        didSet {
            if let binding, let data = try? JSONEncoder().encode(binding) {
                store.set(data, forKey: Self.key)
            } else { store.removeObject(forKey: Self.key) }
        }
    }
    private var token: Data?
    private var requestingToken = false
    private var tokenUnavailable = false
    private var prompting: Int?
    private var context: Context?
    private var worker: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var revision = 0
    private static let delays = [3, 12, 45, 120]
    private var attempts = 0

    init(store: UserDefaults, requestToken: @escaping () -> Void,
         revoke: @escaping (PadRegistration, NoticeBinding) -> Void,
         enrolled: @escaping () -> Void, changed: @escaping (String) -> Void = { _ in }) {
        self.changed = changed
        self.store = store
        self.requestToken = requestToken
        self.revoke = revoke
        self.enrolled = enrolled
        if let data = store.data(forKey: Self.key) {
            binding = try? JSONDecoder().decode(NoticeBinding.self, from: data)
        }
    }

    func state(for session: String) -> State {
        guard let reported, reported.session == session else { return .pending }
        return reported.state
    }

    private func report(_ state: State, session: String) {
        guard reported?.session != session || reported?.state != state else { return }
        reported = (session, state)
        changed(session)
    }

    private var previewRisk: Bool {
        guard let context, let binding, binding.matches(context.row.noticeSession) else { return false }
        return !context.device.previews && binding.mayPreview != false
    }

    private func progress() {
        if let session = context?.row.noticeSession {
            report(previewRisk ? .saving : .pending, session: session)
        }
    }

    private func failed() {
        if let session = context?.row.noticeSession {
            report(previewRisk ? .sync : ownsBackground(session) ? .unavailable : .failed, session: session)
        }
    }

    func unreadable(_ row: PadRegistration) {
        guard let session = row.noticeSession else { return }
        let risk = previewRisk || state(for: session) == .sync
        if risk {
            // Keep the original binding and warning until a confirmed write.
            cancel()
            report(.sync, session: session)
        } else {
            end(row)
            report(.failed, session: session)
        }
    }

    func ownsBackground(_ session: String) -> Bool {
        binding?.matches(session) == true && binding?.enrolled == true
    }

    func sync(_ next: Context) {
        guard let session = next.row.noticeSession else { return }
        // Dismissing authorization can activate the scene before the OS
        // returns its answer. Don't invalidate that very request.
        if (!next.allowPrompt || prompting == revision), worker != nil, context?.row.noticeSession == session,
           context?.device == next.device, context?.timeZone == next.timeZone { return }
        if let prior = context?.row, prior.noticeFingerprint != session { end(prior) }
        if binding?.matches(session) == false { binding = nil }
        context = next
        if tokenUnavailable { unavailable(next.row, session: session); return }
        schedule()
    }

    func registrationFailed(_ error: Error) {
        guard requestingToken, let row = context?.row, let session = row.noticeSession else { return }
        let failure = error as NSError
        // Match the phone host. Neither a missing entitlement nor an
        // unsupported simulator can recover by registering every few seconds.
        guard failure.domain == NSCocoaErrorDomain, [3000, 3010].contains(failure.code) else {
            received(nil)
            return
        }
        tokenUnavailable = true
        unavailable(row, session: session)
    }

    func received(_ data: Data?) {
        guard context != nil else { return }
        guard let data, (8...512).contains(data.count) else {
            guard requestingToken else { return }
            requestingToken = false
            token = nil
            failed()
            if worker == nil && retry == nil { retryLater() }
            return
        }
        guard !tokenUnavailable, data != token else { return }
        requestingToken = false
        token = data
        schedule()
    }

    private func cancel() {
        context = nil
        revision += 1
        retry?.cancel()
        retry = nil
        worker?.cancel()
        worker = nil
        token = nil
        requestingToken = false
        reported = nil
    }

    func discard() {
        cancel()
        binding = nil
    }

    func end(_ row: PadRegistration) {
        if context?.row.noticeFingerprint == row.noticeFingerprint { cancel() }
        if let old = binding, old.matches(row.noticeFingerprint) {
            binding = nil
            revoke(row, old)
        }
    }

    // Serialize writes for the same binding. If settings change during a
    // request, send just the latest snapshot after that request finishes.
    private func schedule(reset: Bool = true) {
        revision += 1
        if reset { attempts = 0 }
        progress()
        retry?.cancel()
        retry = nil
        guard worker == nil else { return }
        worker = Task {
            while let context, !Task.isCancelled {
                let version = revision
                do {
                    try await synchronize(context, version: version)
                } catch {
                    if !Task.isCancelled, revision == version {
                        failed()
                        retryLater()
                    }
                }
                if version == revision { break }
            }
            if !Task.isCancelled { worker = nil }
        }
    }

    private func retryLater() {
        guard attempts < Self.delays.count else { failed(); return }
        let delay = Self.delays[attempts]
        attempts += 1
        retry = Task {
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            if !Task.isCancelled {
                requestingToken = false
                schedule(reset: false)
            }
        }
    }

    private func unavailable(_ row: PadRegistration, session: String) {
        // Preserve an unconfirmed opt-out until the server acknowledges it.
        if previewRisk {
            if tokenUnavailable { cancel() }
            binding?.enrolled = false
            report(.sync, session: session)
            return
        }
        end(row)
        report(.unavailable, session: session)
    }

    private func synchronize(_ next: Context, version: Int) async throws {
        guard let session = next.row.noticeSession, version == revision else { return }
        guard await next.current() else { throw PadFailure.expired }
        guard version == revision else { return }
        var candidate = binding ?? NoticeBinding(session: session)
        func unavailable() { self.unavailable(next.row, session: session) }
        guard (try? candidate.recipient(next.row)) != nil, next.device.valid else { unavailable(); return }
        var permission = try await next.permission(false)
        guard version == revision else { return }
        if permission == .denied {
            end(next.row)
            report(.unavailable, session: session)
            return
        }

        let status = try await next.send("push.status", padJSON(NoticeBinding.destination))
        guard !Task.isCancelled, version == revision else { return }
        guard await next.current() else { throw PadFailure.expired }
        guard version == revision else { return }
        if [401, 403].contains(status.status) {
            end(next.row)
            report(.unavailable, session: session)
            return
        }
        if [400, 404, 405, 501].contains(status.status) { unavailable(); return }
        guard status.ok else { throw PadFailure.connection }
        guard try JSONDecoder().decode(Availability.self, from: status.data).available else {
            unavailable()
            return
        }
        if permission == .undetermined && next.allowPrompt {
            prompting = version
            defer { if prompting == version { prompting = nil } }
            permission = try await next.permission(true)
        }
        guard !Task.isCancelled, version == revision else { return }
        guard await next.current() else { throw PadFailure.expired }
        guard version == revision else { return }
        guard case .allowed(let previews, let sound) = permission else {
            end(next.row)
            report(.unavailable, session: session)
            return
        }
        guard let token else {
            if !requestingToken {
                requestingToken = true
                requestToken()
            }
            if revision == version { retryLater() }
            return
        }
        let body = try candidate.registration(next.row, token: token, device: next.device,
                                              previews: previews, sound: sound, timeZone: next.timeZone)
        // Store before sending. A lost HTTP response must not orphan a valid
        // tap or prevent the next attempt from addressing the same binding.
        let sendsPreviews = previews && next.device.previews
        if sendsPreviews { candidate.mayPreview = true }
        binding = candidate
        let reply = try await next.send("push.register", body)
        guard !Task.isCancelled, binding == candidate else { return }
        guard await next.current() else { throw PadFailure.expired }
        guard !Task.isCancelled, binding == candidate else { return }
        if [401, 403].contains(reply.status) || (reply.status == 409 && attempts >= Self.delays.count) {
            end(next.row)
            report(.unavailable, session: session)
            return
        }
        if [404, 405, 501].contains(reply.status), version == revision { unavailable(); return }
        guard reply.ok, try JSONDecoder().decode(Confirmation.self, from: reply.data).registered else {
            throw PadFailure.connection
        }
        candidate.enrolled = true
        candidate.mayPreview = sendsPreviews
        binding = candidate
        enrolled()
        if version == revision { report(.active, session: session) }
        else { progress() }
    }
}

// A dismissed push is absent from Notification Center on return. Use the
// timestamps in the same authenticated unread pages used by the web client
// to distinguish replay from arrivals in the new foreground interval.
struct NoticeReplay {
    private var since = Date()
    private var live = Set<String>()
    private var protectedInterval = false

    mutating func resume(at time: Date = Date(), wasEnrolled: Bool = false) {
        since = time
        protectedInterval = wasEnrolled
        live.removeAll()
    }

    mutating func observe(_ notes: [UnreadNotice]) {
        if live.count > 1024 { live.removeAll() }
        for item in notes where !item.read && (item.date.map { $0 > since } == true) {
            live.insert(item.id)
        }
    }

    func permits(_ id: String, remote: Bool, foreground: Bool, refreshed: Bool) -> Bool {
        if refreshed { return !remote }
        if remote && !foreground { return false }
        if remote || protectedInterval { return live.contains(id) }
        return true
    }
}

// No token, credentials, preferences or notification content cross this
// bridge. Existing workspace listeners resolve IDs through notification.get.
enum NoticeScript {
    static let install = """
        (() => {
          const post = (action, values = {}) =>
            window.webkit.messageHandlers.tablet.postMessage({action, ...values}).catch(() => {});
          let ready;
          window.addEventListener("work-system:notification-ready", e => {
            ready = e.detail;
          });
          window.addEventListener("work-system:workspace-unread-stop", () => { ready = null; });
          window.addEventListener("work-system:open-notification", e => {
            const value = e.detail;
            if (ready && value?.workspaceId === ready.workspaceId && value?.memberId === ready.memberId)
              post("notices.opened", {noticeId: value.notificationId});
          });
          window.workSystemPadOpenNotice = (origin, workspace, member, id) => {
            if (window.workSystemWorkspaces?.origin !== origin || !ready ||
                ready.workspaceId !== workspace || ready.memberId !== member) return false;
            window.dispatchEvent(new CustomEvent("work-system:ipad-notice", {detail:id}));
            return true;
          };
          const sync = () => post("notices.sync");
          window.addEventListener("work-system:device-notifications-changed", sync);
          window.addEventListener("storage", e => {
            if (!e.key || e.key.startsWith("work-system:notifications:v1:")) sync();
          });
          window.addEventListener("online", () => post("notices.online"));
        })();
        """
}
