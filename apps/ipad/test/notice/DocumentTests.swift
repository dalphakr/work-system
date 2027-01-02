import Foundation
import JavaScriptCore

extension NoticeTests {
    static func documentRecovery() {
        var document = PadDocument()
        document.visit(.loading)
        precondition(document.action == .none)
        document.activate()
        // A load without a URL, didFinish or entryReady is still monitored.
        precondition(document.action == .watchLoad)
        precondition(document.failure == .unresponsive)
        let load = document.check()
        document.failed(code: -999, cancelled: true)
        precondition(document.revision == load && document.action == .watchLoad)
        document.visit(.mounted)
        precondition(document.action == .probe && !document.canReopen(load, recording: false))
        let first = document.check()
        document.resign(background: false)
        precondition(document.action == .none && !document.canReopen(first, recording: false))
        document.activate()
        precondition(document.action == .probe && !document.takeResume())
        let hung = document.check()
        precondition(!document.claimRestore(hung) && !document.canReopen(hung, recording: true))
        precondition(document.canReopen(hung, recording: false))
        document.keepWaiting(hung)
        precondition(!document.canReopen(hung, recording: false) && document.action == .probe)
        document.resign(background: true)
        document.activate()
        precondition(document.takeResume() && !document.takeResume())

        // The new visit and its failure both arrive under a system sheet.
        document.resign(background: false)
        document.visit(.loading)
        document.failed(code: 503, cancelled: false)
        precondition(document.action == .none)
        document.activate()
        precondition(document.action == .offerRetry(503) && document.failure == .visit)
        let failure = document.check()
        document.visit(.mounted)
        precondition(!document.canReopen(failure, recording: false) && document.action == .probe)
        document.visit(.loading)
        document.commit()
        document.failed(code: -1005, cancelled: false)
        precondition(document.action == .offerRetry(-1005) && document.failure == .startup)
        document.visit(.mounted)

        document.terminated(error: 2)
        let interrupted = document.check()
        precondition(document.action == .restore)
        document.resign(background: false)
        precondition(!document.claimRestore(interrupted) && document.action == .none)
        document.activate()
        let retry = document.check()
        precondition(!document.claimRestore(interrupted) && document.claimRestore(retry))
        precondition(document.action == .watchLoad && !document.claimRestore(retry))
        document.terminated(error: 2)
        precondition(document.action == .offerRetry(2) && document.failure == .startup)
        document.reset()
        document.resign(background: false)
        document.failedToStart("Check your iPad storage and try again.")
        precondition(document.action == .none)
        document.activate()
        precondition(document.failure == .startup && document.startupFailure != nil)
        document.reset()
        document.failed(code: 404, cancelled: false)
        precondition(document.action == .offerRetry(404) && document.failure == .startup)
        print("Cold mount, activation, background reconnect, cancellation, failure and single process recovery passed")

        let js = JSContext()!
        js.exceptionHandler = { _, _ in fatalError("Surface probe threw") }
        js.evaluateScript("""
            var root = null, entry = null;
            var focused = true, events = [];
            const document = {getElementById: id => id === 'root' ? root : null, hasFocus: () => focused};
            const window = {dispatchEvent: event => events.push(event.type)};
            function Event(type) { this.type = type; }
            function resume() { \(PadDocument.resume) }
            function probe() { return \(PadDocument.surface); }
            """)
        for state in [
            "probe() === 'empty'",
            "root = {hasAttribute: () => false, querySelector: s => entry}; probe() === 'empty'",
            "entry = {firstElementChild: null}; probe() === 'empty'",
            "entry.firstElementChild = {}; entry.querySelector = () => ({}); probe() === 'opening'",
            "entry.querySelector = () => null; probe() === 'ready'",
            "root.hasAttribute = () => true; probe() === 'retired'",
            "resume(); events.join() === 'work-system:ipad-resumed'",
            "focused = false; events = []; resume(); events.join() === 'focus,work-system:ipad-resumed'"
        ] {
            precondition(js.evaluateScript(state)?.toBool() == true)
        }
        print("Missing, empty, opening, interactive and retired entry checks passed")
    }
}

// Use the real room bridge with synthetic callbacks and no microphone or vault.
@MainActor private final class Recording: RoomDevice, RoomPage {
    let permission = "granted"
    let microphones = [["id": "default", "name": "Test"]]
    let foreground = true
    let attached = true
    let url = URL(string: "https://workspace.invalid/")
    var interrupt: (@MainActor (String) -> Void)?
    var reply = 0
    var delivery = 0
    func settings() async -> Bool { false }
    func requestPermission() async -> Bool { true }
    func begin(_ microphone: String, interrupted: @escaping @MainActor (String) -> Void) throws {
        interrupt = interrupted
    }
    func read(finish: Bool) -> RoomAudio.Batch {
        .init(chunks: finish ? [Data([0, 0])] : [], problem: nil, advanced: true)
    }
    func deliverRoomPacket(_ data: RoomTranscription.Packet) {
        if let seq = data["seq"] as? Int { reply = seq }
        if let n = data["delivery"] as? Int { delivery = n }
    }
}

extension NoticeTests {
    @MainActor static func recordingRecovery() async throws {
        let page = Recording()
        let room = RoomTranscription(device: page, vault: RoomVault(root: nil))
        room.attach(page, trusted: { $0 == page.url }, session: {
            RoomOwner(registration: "server", workspaceId: "workspace", memberId: "member")
        })
        var document = PadDocument()
        document.activate()
        document.visit(.mounted)
        let request = document.check()
        func safe() -> Bool { document.canReopen(request, recording: room.preventsDocumentReplacement) }
        func acknowledge() {
            room.receive(["op": "received", "delivery": page.delivery, "page": "document"])
        }
        for (index, op) in ["start", "pause", "resume", "resume", "stop", "vault"].enumerated() {
            let seq = index + 1
            let options = op == "vault" ?
                ["op": "save", "workspaceId": "workspace", "memberId": "member"] :
                ["id": "recording", "source": "room"]
            room.receive(["page": "document", "op": op, "options": options, "seq": seq])
            precondition(!safe())
            for _ in 0..<500 {
                if page.reply == seq { break }
                try await Task.sleep(for: .milliseconds(5))
            }
            precondition(page.reply == seq)
            if index == 2 { page.interrupt?("Interrupted") }
            if op == "pause" || op == "resume" || op == "stop" { acknowledge() }
            precondition(safe() == (op == "stop" || op == "vault"))
        }
        // Simulate a terminated web process with two operations queued in
        // the same run loop. An invalid payload avoids actual recording I/O.
        var ownerChecks = 0
        room.attach(page, trusted: { $0 == page.url }, session: {
            ownerChecks += 1
            return RoomOwner(registration: "server", workspaceId: "workspace", memberId: "member")
        })
        let save = ["op": "save", "workspaceId": "workspace", "memberId": "member"]
        let lastReply = page.reply
        for seq in 7...8 {
            room.receive(["page": "document", "op": "vault", "options": save, "seq": seq])
        }
        let drain = room.retireDocument()
        precondition(drain != nil)
        await drain?.value
        precondition(ownerChecks >= 4 && page.reply == lastReply && safe())
        print("Recording interruption, final acknowledgement and queued operations after termination passed")
    }
}
