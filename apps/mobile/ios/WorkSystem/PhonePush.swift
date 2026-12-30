import Foundation

@MainActor
protocol PushDevice: AnyObject {
    func permission() async -> PushPermission
    var isActive: Bool { get }
    func authorize() async throws -> PushPermission
    func settings() async -> Bool
    func register()
    func unregister()
    func clearDelivered()
    func deliveredTaps() async -> [PushTap]
    func removeDelivered(binding: String, ids: Set<String>) async
}

enum PushPermission { case prompt, allowed, denied }
enum PushPresentation: Sendable { case suppress, silent, sound }

@MainActor
final class PhonePush {
    private enum State: String { case active, denied, prompt, unavailable, failed, pending }

    private let device: PushDevice
    private let store: (PushRecord?) throws -> Void
    private let changed: () -> Void
    private var account: PushAccount?
    private var endpoint: PushEndpoint?
    private var record: PushRecord?
    private var coldTaps: [PushTap] = []
    private var lastState: State?
    // A restored binding can receive cold taps. Foreground alerts also need
    // a successful enrollment and a view from this instance of the client.
    private var enrolledBinding: String?
    private var visibleView: String?
    private var preferencesStored = true

    private var wantsPrompt = false
    private var token: Data?
    private var awaitingToken: Task<Void, Never>?
    private var acceptingToken = false
    private var tokenUnavailable = false
    private var worker: Task<State, Never>?
    private var writing: Task<Void, Error>?
    private var retry: Task<Void, Never>?
    private var failures = 0
    private var revision = 0
    private var generation = 0

    init(device: PushDevice, store: @escaping (PushRecord?) throws -> Void, changed: @escaping () -> Void) {
        self.device = device
        self.store = store
        self.changed = changed
    }

    func authenticate(_ identity: PushAccount, saved: PushRecord?, server: PushEndpoint) {
        if account == identity { return }
        if account != nil || (saved != nil && (saved?.account != identity || saved?.valid != true)) {
            reset(saved: saved, server: server)
            try? store(nil)
        } else {
            record = saved
        }
        account = identity
        endpoint = server
        for tap in coldTaps { enqueue(tap) }
        coldTaps.removeAll()
    }

    // An account transition also invalidates responses from work already in
    // flight. A keychain record can exist before the first me.get on relaunch.
    func reset(saved: PushRecord? = nil, server: PushEndpoint? = nil) {
        generation += 1
        worker?.cancel()
        worker = nil
        cancelRetry()
        stopDevice(wasBound: saved?.binding != nil)
        lastState = nil
        if let previous = record ?? saved { (endpoint ?? server)?.unregister(previous, after: writing) }
        writing = nil
        endpoint = nil
        account = nil
        record = nil
        wantsPrompt = false
        tokenUnavailable = false
    }

    private func stopDevice(wasBound: Bool = false) {
        enrolledBinding = nil
        forgetView()
        if acceptingToken || record?.binding != nil || wasBound {
            device.unregister()
            device.clearDelivered()
        }
        awaitingToken?.cancel()
        awaitingToken = nil
        acceptingToken = false
        token = nil
        coldTaps.removeAll()
    }

    // Keep the authenticated identity and the user's preferences for a
    // future opt-in, but retire this binding everywhere it could be used.
    private func retireSubscription() {
        guard var current = record, current.binding != nil || acceptingToken else { return }
        stopDevice()
        endpoint?.unregister(current, after: writing)
        current.binding = nil
        current.pending.removeAll()
        current.acknowledged.removeAll()
        record = current
        try? store(current)
    }

    func forgetView() {
        visibleView = nil
    }

    private func setVisible(_ value: Any?) throws {
        guard let view = value as? String else { throw MobileError.invalidResponse }
        if !view.isEmpty {
            let parts = view.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2, parts[0] == "thread" || parts[0] == "channel",
                  !parts[1].isEmpty, view.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil
            else { throw MobileError.invalidResponse }
        }
        // JS resends the current view once registration is active. Never
        // attach an early route to a future registration.
        guard let enrolledBinding, record?.binding == enrolledBinding else { return }
        visibleView = view
    }

    func presentation(for notice: ForegroundPush) async -> PushPresentation {
        guard device.isActive, enrolledBinding == notice.tap.binding, visibleView != nil,
              await device.permission() == .allowed else { return .suppress }
        // Recheck scope, visibility and local preferences after the OS call.
        guard !Task.isCancelled, device.isActive, preferencesStored,
              let current = record, current.account == account, current.valid,
              current.binding == notice.tap.binding, enrolledBinding == notice.tap.binding,
              let view = visibleView, !notice.matches(view),
              current.previews || notice.redacted else { return .suppress }
        return current.sound && notice.sound ? .sound : .silent
    }

    private func deliveredIDs() async -> [String] {
        guard let binding = record?.binding else { return [] }
        let start = generation
        let delivered = await device.deliveredTaps()
        // The OS lookup can complete after logout, a rebind or revocation.
        guard start == generation, record?.binding == binding, !Task.isCancelled else { return [] }
        var seen = Set<String>()
        var ids: [String] = []
        for notice in delivered where notice.binding == binding && seen.insert(notice.id).inserted {
            ids.append(notice.id)
            if ids.count == 100 { break }
        }
        return ids
    }

    func tapped(_ tap: PushTap) {
        // The scene and notification delegate can both report the cold tap.
        // Wait for the authenticated owner before attaching it to a session.
        if account == nil {
            guard !coldTaps.contains(tap) else { return }
            if coldTaps.count >= 32 { coldTaps.removeFirst() }
            coldTaps.append(tap)
        } else if enqueue(tap) {
            changed()
        }
    }

    @discardableResult
    private func enqueue(_ tap: PushTap) -> Bool {
        guard var current = record, current.binding == tap.binding,
              !current.pending.contains(tap.id), !current.acknowledged.contains(tap.id) else { return false }
        if current.pending.count >= 32 { current.pending.removeFirst() }
        current.pending.append(tap.id)
        record = current
        try? store(current)
        return true
    }

    func perform(_ op: String, _ args: [String: Any]) async throws -> Any {
        if op == "pushSettings" { return await device.settings() }
        guard let account, account.matches(args) else {
            if op == "pushOpen" { return NSNull() }
            if op == "pushDelivered" { return [String]() }
            if op == "pushSync" { return ["state": State.unavailable.rawValue] }
            throw MobileError.staleSession
        }
        switch op {
        case "pushVisible":
            try setVisible(args["view"])
            return true
        case "pushSync":
            guard let previews = pushBool(args["previews"]), let sound = pushBool(args["sound"]),
                  let prompt = pushBool(args["requestPermission"]),
                  let retryNow = pushBool(args["retry"] ?? false) else { throw MobileError.invalidResponse }
            var next = record ?? PushRecord(account: account, previews: previews, sound: sound)
            next.previews = previews
            next.sound = sound
            if record != next {
                if record?.previews == true && !previews { device.clearDelivered() }
                do { try store(next) } catch {
                    preferencesStored = false
                    return ["state": State.failed.rawValue]
                }
                record = next
                revision += 1
            }
            preferencesStored = true
            if retryNow {
                cancelRetry()
                tokenUnavailable = false
            }
            // A resume or visibility refresh may arrive before the scene is
            // active. Its passive check must not cancel the first request.
            // Authorization, refusal, unsupported servers and reset clear it.
            if prompt && !wantsPrompt {
                wantsPrompt = true
                revision += 1
            }
            let start = generation
            let state = await run()
            guard generation == start else { return ["state": State.unavailable.rawValue] }
            lastState = state
            return ["state": state.rawValue]
        case "pushOpen":
            guard let current = record, current.binding != nil, let id = current.pending.first else { return NSNull() }
            return ["id": id]
        case "pushAck":
            // The bridge reserves the envelope's id for its RPC correlation.
            guard let id = args["noticeId"] as? String, PushTap.validID(id) else {
                throw MobileError.invalidResponse
            }
            if var current = record, current.binding != nil, current.pending.first == id {
                if current.acknowledged.count >= 32 { current.acknowledged.removeFirst() }
                current.acknowledged.append(current.pending.removeFirst())
                try store(current)
                record = current
                if !current.pending.isEmpty { changed() }
            }
            return true
        case "pushDelivered":
            return await deliveredIDs()
        case "pushRemove":
            guard let ids = args["ids"] as? [String], ids.allSatisfy(PushTap.validID) else {
                throw MobileError.invalidResponse
            }
            if let binding = record?.binding, !ids.isEmpty {
                await device.removeDelivered(binding: binding, ids: Set(ids))
            }
            return true
        default: throw MobileError.unavailable
        }
    }

    // Coalesce sync calls. Finish an older registration before sending newer
    // preferences or a rotated token so the last write always wins.
    private func run() async -> State {
        if let worker { return await worker.value }
        let job = Task { () -> State in
            while !Task.isCancelled {
                let version = revision
                let state: State
                do {
                    state = try await synchronize(version)
                } catch PushEndpoint.Failure.revoked {
                    guard !Task.isCancelled else { return .unavailable }
                    reset()
                    try? store(nil)
                    changed()
                    return .unavailable
                } catch PushEndpoint.Failure.unsupported {
                    state = .unavailable
                } catch {
                    state = .failed
                }
                guard !Task.isCancelled else { return .unavailable }
                if version != revision { continue }
                worker = nil
                if state == .active { enrolledBinding = record?.binding }
                if state == .unavailable || state == .denied {
                    wantsPrompt = false
                    retireSubscription()
                }
                if state == .failed { scheduleRetry() }
                else if state != .pending { cancelRetry() }
                return state
            }
            return .unavailable
        }
        worker = job
        return await job.value
    }

    private func synchronize(_ version: Int) async throws -> State {
        guard let endpoint, record != nil, !tokenUnavailable else { return .unavailable }
        var permission = await device.permission()
        try Task.checkCancellation()
        guard revision == version else { return .pending }
        if permission == .denied { return .denied }
        if permission == .prompt { retireSubscription() }
        // Recheck local revocation even during backoff. Only an explicit
        // retry may advance the next network or APNs attempt.
        guard retry == nil else { return .failed }
        guard try await endpoint.available() else { return .unavailable }
        try Task.checkCancellation()
        guard revision == version else { return .pending }
        if permission == .prompt {
            guard wantsPrompt, device.isActive else { return .prompt }
            permission = try await device.authorize()
            try Task.checkCancellation()
            guard revision == version else { return .pending }
        }
        wantsPrompt = false
        guard permission == .allowed else { return permission == .denied ? .denied : .prompt }
        guard let token else {
            if awaitingToken == nil {
                acceptingToken = true
                awaitingToken = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(20))
                    guard !Task.isCancelled else { return }
                    self?.registrationFailed()
                }
                device.register()
            }
            return .pending
        }
        guard var current = record else { return .unavailable }
        if current.binding == nil {
            current.binding = UUID().uuidString.lowercased()
            try store(current)
            record = current
        }
        let start = generation
        let write = Task { [current] in
            guard generation == start else { throw CancellationError() }
            try await endpoint.register(current, token: token)
        }
        writing = write
        defer { if generation == start { writing = nil } }
        try await write.value
        return .active
    }

    func registered(_ data: Data) {
        guard acceptingToken, record != nil, token != data else { return }
        guard (8...512).contains(data.count) else { registrationFailed(); return }
        awaitingToken?.cancel()
        awaitingToken = nil
        token = data
        lastState = .pending
        revision += 1
        if retry == nil { refresh() }
    }

    func registrationFailed(unavailable: Bool = false) {
        guard acceptingToken, awaitingToken != nil else { return }
        awaitingToken?.cancel()
        awaitingToken = nil
        tokenUnavailable = unavailable
        revision += 1
        if unavailable {
            cancelRetry()
            retireSubscription()
        } else {
            scheduleRetry()
        }
        publish(unavailable ? .unavailable : .failed)
    }

    private func publish(_ state: State) {
        guard lastState != state else { return }
        lastState = state
        changed()
    }

    private func refresh() {
        let start = generation
        Task { [weak self] in
            guard let self, generation == start else { return }
            let result = await run()
            if generation == start, result != .pending { publish(result) }
        }
    }

    private func scheduleRetry() {
        let delays = [2, 8, 30]
        guard failures < delays.count, retry == nil else { return }
        let delay = delays[failures]
        failures += 1
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            retry = nil
            refresh()
        }
    }

    private func cancelRetry() {
        retry?.cancel()
        retry = nil
        failures = 0
    }

    func reconnected() {
        if failures > 0 && retry == nil { refresh() }
    }

    func becameActive() {
        if wantsPrompt || failures > 0 { refresh() }
    }
}
