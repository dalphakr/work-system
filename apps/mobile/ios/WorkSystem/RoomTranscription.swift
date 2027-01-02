import AVFAudio
import Foundation
import WebKit
#if os(iOS)
import UIKit
#endif

@MainActor
protocol RoomDevice: AnyObject {
    var permission: String { get }
    var microphones: [[String: String]] { get }
    var foreground: Bool { get }
    func requestPermission() async -> Bool
    func settings() async -> Bool
    func begin(_ microphone: String, interrupted: @escaping @MainActor (String) -> Void) throws
    func read(finish: Bool) -> RoomAudio.Batch
}

@MainActor
protocol RoomPage: AnyObject {
    var url: URL? { get }
    var attached: Bool { get }
    func deliverRoomPacket(_ data: [String: Any])
}

extension WKWebView: RoomPage {
    var attached: Bool { window != nil }
    func deliverRoomPacket(_ data: [String: Any]) {
        // Use the same ordered channel for events and replies, including
        // the last audio event and the response to pause or stop.
        callAsyncJavaScript("window.__workSystemRoomReceive?.(packet)",
                            arguments: ["packet": data], in: nil, in: .page, completionHandler: nil)
    }
}

@MainActor
final class RoomTranscription: NSObject, WKScriptMessageHandler {
    typealias Packet = [String: Any]
    private let device: RoomDevice
    private let key = UUID().uuidString
    private weak var browser: RoomPage?
    private var trusted: (URL?) -> Bool = { _ in false }
    private var session: () async -> RoomOwner? = { nil }
    private let vault: RoomVault
    private var transactions: [Int: Task<Void, Never>] = [:]
    private var lastTransaction: Task<Void, Never>?
    private var page: String?
    private var speech: [Int: Task<Void, Never>] = [:]
    private var starting: Int?
    private var resuming = false
    private var id: String?
    private var microphone = "default"
    private var samples = 0
    private var delivery = 0
    private var received = 0
    private var timer: Timer?
    private var lastInput = ContinuousClock.now

    // A paused or interrupted session still owns its recording. A final
    // delivery or save can also outlive the microphone.
    var preventsDocumentReplacement: Bool {
        id != nil || starting != nil || timer != nil || delivery > received ||
            !transactions.isEmpty || !speech.isEmpty
    }

    init(device: RoomDevice, vault: RoomVault = .shared) {
        self.device = device
        self.vault = vault
    }

    func install(in scripts: WKUserContentController) {
        guard let file = Bundle.main.url(forResource: "RoomTranscription", withExtension: "js"),
              let source = try? String(contentsOf: file, encoding: .utf8) else { return }
        scripts.add(self, name: "roomCapture")
        scripts.addUserScript(WKUserScript(
            source: source.replacingOccurrences(of: "__WORK_SYSTEM_ROOM_KEY__", with: key),
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func attach(_ view: RoomPage, trusted: @escaping (URL?) -> Bool,
                session: @escaping () async -> RoomOwner?) {
        reset()
        browser = view
        self.trusted = trusted
        self.session = session
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo
        guard let browser, browser === message.webView, frame.isMainFrame,
              trusted(browser.url), trusted(frame.request.url),
              let url = frame.request.url,
              url.scheme != "http" || (frame.securityOrigin.protocol == "http" &&
                  frame.securityOrigin.host == url.host && frame.securityOrigin.port == url.port),
              let text = message.body as? String, text.utf8.count <= 1_070_000,
              let packet = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? Packet,
              packet["key"] as? String == key else { return }
        receive(packet)
    }

    func receive(_ packet: Packet) {
        guard let browser, browser.attached, trusted(browser.url),
              let document = packet["page"] as? String, !document.isEmpty,
              document.count < 64, page == nil || page == document else { return }
        page = document
        handle(packet)
    }

    // A scene may be locked during a live recording. Never open a new
    // microphone from a permission prompt which outlived its visible scene.
    func background() {
        cancelStart()
    }

    private func cancelStart() {
        guard let seq = starting else { return }
        starting = nil
        if !resuming { id = nil }
        fail(seq, "Microphone access was cancelled.")
    }

    func reset() {
        page = nil
        closeSession()
        delivery = 0
        received = 0
    }

    // WebKit has died, but the workspace and recording vault are still alive.
    // Stop capture immediately and finish already accepted operations in order.
    // The replacement document cannot receive replies from the old page.
    func retireDocument() -> Task<Void, Never>? {
        let drain = transactions.isEmpty ? nil : lastTransaction
        transactions.removeAll()
        reset()
        return drain
    }

    func closeSession() {
        cancelStart()
        if timer != nil { _ = release() }
        if let id { send(["detail": ["id": id, "type": "ended", "message": "The workspace session ended."]]) }
        id = nil
        for (seq, task) in speech {
            task.cancel()
            fail(seq, "The workspace session ended.")
        }
        speech.removeAll()
        for (seq, task) in transactions {
            task.cancel()
            fail(seq, "The workspace session ended.")
        }
        transactions.removeAll()
        lastTransaction = nil
    }

    private func send(_ packet: Packet) {
        guard let page, let browser, trusted(browser.url) else { return }
        var data = packet
        data["page"] = page
        browser.deliverRoomPacket(data)
    }

    private func fail(_ seq: Int, _ text: String) { send(["seq": seq, "error": text]) }

    private func handle(_ packet: Packet) {
        guard let op = packet["op"] as? String else { return }
        if op == "detach" { reset(); return }
        if op == "received" {
            if let n = packet["delivery"] as? Int, n > received, n <= delivery { received = n }
            return
        }
        guard let seq = packet["seq"] as? Int else { return }
        let options = packet["options"] as? Packet ?? [:]
        switch op {
        case "devices":
            let devices: Packet = ["microphones": device.microphones, "apps": [], "permission": device.permission]
            send(["seq": seq, "value": devices])
        case "settings":
            guard device.foreground else { fail(seq, "Return to Work System first."); return }
            Task { [weak self, page] in
                guard let self else { return }
                let opened = await device.settings()
                guard page == self.page else { return }
                if opened { send(["seq": seq]) } else { fail(seq, "Couldn’t open Settings.") }
            }
        case "vault":
            transact(seq, options: options)
        case "prepareSpeech", "recognize":
            processSpeech(seq, prepare: op == "prepareSpeech", options: options)
        default:
            guard let name = options["id"] as? String, !name.isEmpty, name.utf8.count <= 256 else {
                fail(seq, "Invalid recording identifier.")
                return
            }
            if op == "start" {
                guard options["source"] as? String == "room", options["appId"] == nil else {
                    fail(seq, "This device can record only an in-person meeting. Select a Mac for call audio.")
                    return
                }
                guard id == nil, starting == nil else { fail(seq, "A recording is already open."); return }
                guard let input = (options["microphoneId"] ?? "default") as? String,
                      device.microphones.contains(where: { $0["id"] == input }) else {
                    fail(seq, "The selected microphone is unavailable.")
                    return
                }
                id = name
                samples = 0
                microphone = input
                start(seq, resume: false)
                return
            }
            guard id == name else { fail(seq, "This recording is no longer open."); return }
            switch op {
            case "resume":
                guard timer == nil, starting == nil else { fail(seq, "The microphone is already in use."); return }
                start(seq, resume: true)
            case "pause", "stop":
                cancelStart()
                if timer != nil { deliver(release()) }
                if op == "stop" { id = nil }
                send(["seq": seq])
            default: fail(seq, "Unknown recording action.")
            }
        }
    }

    private func transact(_ seq: Int, options: Packet) {
        guard let bytes = try? JSONSerialization.data(withJSONObject: options),
              let input = try? JSONDecoder().decode(RoomVault.Request.self, from: bytes) else {
            fail(seq, "Invalid local recording request.")
            return
        }
        // Order writes and forget even if the registration check suspends.
        let previous = lastTransaction
        let task = Task { [weak self] in
            guard let self else { return }
            defer { if !Task.isCancelled { transactions.removeValue(forKey: seq) } }
            guard let owner = await session(), !Task.isCancelled else {
                if !Task.isCancelled { fail(seq, "The workspace session ended.") }
                return
            }
            await previous?.value
            do {
                try Task.checkCancellation()
                guard await session() == owner else { throw CancellationError() }
                let reply = try await vault.apply(input, owner: owner)
                guard await session() == owner, !Task.isCancelled else {
                    if !Task.isCancelled { fail(seq, "The workspace session changed.") }
                    return
                }
                send(["seq": seq, "value": reply.value])
            } catch {
                if !Task.isCancelled { fail(seq, "Couldn’t access this recording on the device.") }
            }
        }
        transactions[seq] = task
        lastTransaction = task
    }

    private func processSpeech(_ seq: Int, prepare: Bool, options: Packet) {
        guard let language = options["language"] as? String, !language.isEmpty, language.count <= 64,
              speech.count < 4 else { fail(seq, "Check the language or wait for the current clip."); return }
        speech[seq] = Task { [weak self] in
            guard let self else { return }
            defer { if !Task.isCancelled { speech.removeValue(forKey: seq) } }
            guard let owner = await session(), !Task.isCancelled else {
                if !Task.isCancelled { fail(seq, "The workspace session ended.") }
                return
            }
            do {
                let result: Any
                if prepare {
                    guard device.foreground else { send(["seq": seq, "value": false]); return }
                    result = try await WorkSystemSpeech.prepare(language)
                } else {
                    guard let pcm = options["pcm"] as? String, pcm.utf8.count <= 1_066_668,
                          let final = options["final"] as? Bool else {
                        fail(seq, "Expected up to 25 seconds of mono 16 kHz PCM.")
                        return
                    }
                    result = try await WorkSystemSpeech.recognize(language, pcm: pcm, final: final)
                }
                guard await session() == owner else { throw CancellationError() }
                if !Task.isCancelled { send(["seq": seq, "value": result]) }
            } catch {
                guard !Task.isCancelled else { return }
                if prepare { send(["seq": seq, "value": false]) }
                else { fail(seq, "On-device speech recognition failed for this clip.") }
            }
        }
    }

    private func start(_ seq: Int, resume: Bool) {
        starting = seq
        resuming = resume
        Task { [weak self, page] in
            guard let self, self.page == page, starting == seq else { return }
            @MainActor func reject(_ text: String) {
                guard self.page == page, self.starting == seq else { return }
                self.starting = nil
                if !resume { self.id = nil }
                self.fail(seq, text)
            }
            guard device.foreground, let owner = await session(), self.page == page, starting == seq,
                  device.foreground else { reject("Return to the signed-in workspace first."); return }
            guard await device.requestPermission() else {
                reject("Allow microphone access in Settings and try again.")
                return
            }
            guard self.page == page, starting == seq, await session() == owner, self.page == page,
                  starting == seq, device.foreground, browser?.attached == true, trusted(browser?.url) else {
                reject("Return to the signed-in workspace first.")
                return
            }
            do {
                try device.begin(microphone) { [weak self] reason in self?.interrupt(reason) }
            } catch {
                reject("The microphone is unavailable or muted. Check the input and try again.")
                return
            }
            starting = nil
            lastInput = .now
            let poll = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.poll() }
            }
            timer = poll
            RunLoop.main.add(poll, forMode: .common)
            send(["seq": seq])
        }
    }

    private func poll() {
        guard timer != nil else { return }
        guard let browser, trusted(browser.url), browser.attached else { reset(); return }
        let batch = device.read(finish: false)
        deliver(batch)
        if batch.advanced { lastInput = .now }
        if let reason = batch.problem { interrupt(reason) }
        else if delivery - received >= 8 { interrupt("Return to the meeting to resume recording.") }
        else if lastInput.duration(to: .now) > .seconds(3) { interrupt("The microphone stopped supplying audio.") }
    }

    private func release() -> RoomAudio.Batch {
        timer?.invalidate()
        timer = nil
        return device.read(finish: true)
    }

    private func deliver(_ batch: RoomAudio.Batch) {
        guard let id else { return }
        for chunk in batch.chunks {
            delivery += 1
            let detail: Packet = ["id": id, "type": "audio", "track": "mic",
                                  "startMs": samples / 16, "pcm": chunk.base64EncodedString()]
            samples += chunk.count / 2
            send(["delivery": delivery, "detail": detail])
        }
    }

    private func interrupt(_ message: String) {
        guard timer != nil, let id else { return }
        deliver(release())
        send(["detail": ["id": id, "type": "interrupted", "message": message]])
    }
}

#if os(iOS)
@MainActor
final class AppleRoomDevice: RoomDevice {
    private let session = AVAudioSession.sharedInstance()
    private var previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    private var engine: AVAudioEngine?
    private var audio: RoomAudio?
    private var observers = [NSObjectProtocol]()
    private var route: String?
    private var interrupted: (@MainActor (String) -> Void)?

    var foreground: Bool { UIApplication.shared.applicationState == .active }

    var permission: String {
        if #available(iOS 17, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return "granted"
            case .denied: return "denied"
            default: return "unknown"
            }
        }
        switch session.recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        default: return "unknown"
        }
    }

    var microphones: [[String: String]] {
        var result = [["id": "default", "name": "System microphone"]]
        // Do not activate or reconfigure the audio session during discovery.
        if permission == "granted" {
            for input in session.availableInputs ?? [] {
                result.append(["id": input.uid, "name": input.portName])
            }
        }
        return result
    }

    func requestPermission() async -> Bool {
        if permission != "unknown" { return permission == "granted" }
        let granted: Bool
        if #available(iOS 17, *) {
            granted = await AVAudioApplication.requestRecordPermission()
        } else {
            granted = await withCheckedContinuation { reply in
                session.requestRecordPermission { reply.resume(returning: $0) }
            }
        }
        // The authorization callback can precede the scene becoming active.
        for _ in 0..<20 where granted && UIApplication.shared.applicationState == .inactive {
            try? await Task.sleep(for: .milliseconds(50))
        }
        return granted
    }

    func settings() async -> Bool {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return false }
        return await UIApplication.shared.open(url)
    }

    private var muted: Bool {
        if #available(iOS 17, *) { return AVAudioApplication.shared.isInputMuted }
        return false
    }

    func begin(_ microphone: String, interrupted: @escaping @MainActor (String) -> Void) throws {
        guard foreground, permission == "granted", !muted else { throw Failure.unavailable }
        previous = (session.category, session.mode, session.categoryOptions)
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetooth, .defaultToSpeaker])
            try session.setActive(true)
            if microphone == "default" {
                try session.setPreferredInput(nil)
            } else {
                guard let target = session.availableInputs?.first(where: { $0.uid == microphone }) else {
                    throw Failure.unavailable
                }
                try session.setPreferredInput(target)
            }
            guard session.isInputAvailable, let active = session.currentRoute.inputs.first,
                  microphone == "default" || microphone == active.uid else { throw Failure.unavailable }
            route = active.uid
            let engine = AVAudioEngine()
            let node = engine.inputNode
            let format = node.outputFormat(forBus: 0)
            guard node.inputFormat(forBus: 0).channelCount > 0, let audio = RoomAudio(format: format) else {
                throw Failure.unavailable
            }
            self.audio = audio
            self.engine = engine
            Self.tap(node, format: format, audio: audio)
            engine.prepare()
            try engine.start()
            self.interrupted = interrupted
            observe(AVAudioSession.interruptionNotification) { note in
                (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
            }
            observe(AVAudioSession.mediaServicesWereLostNotification)
            observe(AVAudioSession.mediaServicesWereResetNotification)
            observe(.AVAudioEngineConfigurationChange, object: engine)
            observe(AVAudioSession.routeChangeNotification) { note in
                let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
                return reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue ||
                    reason == AVAudioSession.RouteChangeReason.newDeviceAvailable.rawValue
            }
        } catch {
            _ = read(finish: true)
            throw error
        }
    }

    private enum Failure: Error { case unavailable }

    // Audio callbacks run on an engine thread, outside the main actor.
    private nonisolated static func tap(_ node: AVAudioInputNode, format: AVAudioFormat, audio: RoomAudio) {
        node.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in audio.append(buffer) }
    }

    private func observe(_ name: Notification.Name, object: AnyObject? = nil,
                         relevant: @escaping (Notification) -> Bool = { _ in true }) {
        let token = NotificationCenter.default.addObserver(forName: name, object: object, queue: .main) {
            [weak self, weak engine] note in
            guard relevant(note) else { return }
            MainActor.assumeIsolated {
                guard let self, let engine, self.engine === engine else { return }
                self.interrupted?("Recording was interrupted. Check your microphone and resume.")
            }
        }
        observers.append(token)
    }

    func read(finish: Bool) -> RoomAudio.Batch {
        if finish {
            observers.forEach { NotificationCenter.default.removeObserver($0) }
            observers.removeAll()
            interrupted = nil
            engine?.stop()
            engine?.inputNode.removeTap(onBus: 0)
            engine = nil
            route = nil
            try? session.setPreferredInput(nil)
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            if let (category, mode, options) = previous {
                try? session.setCategory(category, mode: mode, options: options)
            }
            previous = nil
        }
        let batch = audio?.take(finish: finish) ?? RoomAudio.Batch(chunks: [], problem: nil, advanced: false)
        if finish { audio = nil }
        else if muted || permission != "granted" || session.currentRoute.inputs.first?.uid != route ||
                    engine?.isRunning != true {
            return .init(chunks: batch.chunks, problem: "Check the microphone input and mute settings, then resume.",
                         advanced: batch.advanced)
        }
        return batch
    }
}
#endif
