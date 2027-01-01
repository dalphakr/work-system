import AVFAudio
import Foundation

@MainActor
private final class TestDevice: RoomDevice {
    var permission = "granted"
    let microphones = [["id": "default", "name": "Test input"]]
    var foreground = true
    var opened = 0
    var closed = 0
    var requests = 0
    var wait = false
    var response: CheckedContinuation<Bool, Never>?
    var interrupt: (@MainActor (String) -> Void)?

    func requestPermission() async -> Bool {
        requests += 1
        if wait { return await withCheckedContinuation { response = $0 } }
        return permission == "granted"
    }

    func settings() async -> Bool { false }

    func begin(_ microphone: String, interrupted: @escaping @MainActor (String) -> Void) throws {
        precondition(opened == closed)
        opened += 1
        interrupt = interrupted
    }

    func read(finish: Bool) -> RoomAudio.Batch {
        precondition(opened == closed + 1)
        if !finish { return .init(chunks: [], problem: nil, advanced: true) }
        closed += 1
        interrupt = nil
        return .init(chunks: [Data(repeating: 7, count: 3202)], problem: nil, advanced: true)
    }
}

@MainActor
private final class TestPage: RoomPage {
    var url = URL(string: "https://example.invalid/")
    var attached = true
    var authorized = true
    var packets = [RoomTranscription.Packet]()
    func deliverRoomPacket(_ data: RoomTranscription.Packet) { packets.append(data) }
    func detail(_ index: Int) -> RoomTranscription.Packet {
        packets[index]["detail"] as! RoomTranscription.Packet
    }
}

@main enum RoomBridgeTests {
    @MainActor static func main() async throws {
        let device = TestDevice()
        let page = TestPage()
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let recorder = RoomTranscription(device: device, vault: RoomVault(root: folder))
        recorder.attach(page, trusted: { $0?.host == "example.invalid" }, session: {
            page.authorized ? RoomOwner(registration: "server", workspaceId: "workspace", memberId: "member") : nil
        })
        var seq = 0
        @MainActor func request(_ op: String, _ args: RoomTranscription.Packet = ["id": "room1"]) {
            seq += 1
            recorder.receive(["op": op, "options": args, "seq": seq, "page": "document"])
        }
        @MainActor func waitFor(_ condition: () -> Bool) async throws {
            for _ in 0..<3000 {
                if condition() { return }
                try await Task.sleep(for: .milliseconds(5))
            }
            precondition(condition())
        }
        @MainActor func reply(error: Bool = false) async throws {
            try await waitFor { page.packets.last?["seq"] as? Int == seq }
            precondition((page.packets.last?["error"] != nil) == error)
        }
        let room = ["id": "room1", "source": "room"]
        request("devices")
        try await reply()
        request("start", ["id": "room1", "source": "call"])
        try await reply(error: true)
        request("start", ["id": "room1", "source": "room", "microphoneId": "gone"])
        try await reply(error: true)
        page.authorized = false
        request("start", room)
        try await reply(error: true)
        precondition(device.requests == 0)
        page.authorized = true
        let recording = UUID().uuidString
        let metadata: RoomTranscription.Packet = [
            "id": recording, "expires": 1_500_000_000_000, "scope": #"["workspace","member","server"]"#,
            "channelId": "channel", "language": "en", "source": "room", "isPrivate": true,
            "durationMs": 0, "incomplete": false, "state": "recording", "modelSelectionVersion": 1
        ]
        var scope: RoomTranscription.Packet = ["op": "save", "workspaceId": "workspace", "memberId": "member",
            "id": recording, "meta": String(decoding: try JSONSerialization.data(withJSONObject: metadata), as: UTF8.self)]
        request("vault", scope)
        try await reply()
        scope["op"] = "list"
        request("vault", scope)
        try await reply()
        let list = page.packets.last?["value"] as? RoomTranscription.Packet
        precondition((list?["rows"] as? [String])?.count == 1)
        precondition(list?["deleteAfterOrganizing"] as? Bool == false)
        var preference: RoomTranscription.Packet = ["op": "retention", "workspaceId": "workspace", "memberId": "member"]
        for invalid: Any in [NSNull(), "true", 0, 1] {
            preference["deleteAfterOrganizing"] = invalid
            request("vault", preference)
            try await reply(error: true)
        }
        preference["deleteAfterOrganizing"] = true
        page.authorized = false
        request("vault", preference)
        try await reply(error: true)
        page.authorized = true
        request("vault", preference)
        try await reply()
        let stored = page.packets.last?["value"] as? RoomTranscription.Packet
        precondition(stored?["deleteAfterOrganizing"] as? Bool == true)
        request("vault", scope)
        try await reply()
        let current = page.packets.last?["value"] as? RoomTranscription.Packet
        precondition(current?["deleteAfterOrganizing"] as? Bool == true)
        precondition(current?["rows"] as? [String] == list?["rows"] as? [String])
        scope["memberId"] = "stranger"
        request("vault", scope)
        try await reply(error: true)
        device.permission = "denied"
        request("start", room)
        try await reply(error: true)
        device.permission = "granted"
        device.wait = true
        request("start", room)
        try await waitFor { device.response != nil }
        recorder.background()
        try await reply(error: true)
        device.response?.resume(returning: true)
        device.wait = false
        await Task.yield()
        precondition(device.opened == 0)

        request("start", room)
        try await reply()
        request("pause", ["id": "another"])
        try await reply(error: true)
        recorder.receive(["page": "stale", "op": "stop", "seq": 100, "options": room])
        precondition(device.closed == 0)
        request("pause")
        try await reply()
        let tail = page.detail(page.packets.count - 2)
        precondition(tail["startMs"] as? Int == 0 && tail["track"] as? String == "mic")
        precondition(Data(base64Encoded: tail["pcm"] as! String)?.count == 3202)
        request("resume")
        try await reply()
        device.interrupt?("Audio interrupted.")
        precondition(page.detail(page.packets.count - 2)["startMs"] as? Int == 100)
        precondition(page.detail(page.packets.count - 1)["type"] as? String == "interrupted")
        precondition(device.opened == 2 && device.closed == 2)
        request("resume")
        try await reply()
        request("stop")
        try await reply()
        precondition(page.detail(page.packets.count - 2)["startMs"] as? Int == 200)
        request("start", room)
        try await reply()
        recorder.closeSession()
        precondition(device.opened == 4 && device.closed == 4)
        precondition(page.detail(page.packets.count - 1)["type"] as? String == "ended")
        request("recognize", ["language": "ko-KR", "pcm": "", "final": true])
        try await reply()
        precondition((page.packets.last?["value"] as? [RoomTranscription.Packet])?.isEmpty == true)
        request("recognize", ["language": "ko-KR", "pcm": "AQ==", "final": true])
        try await reply(error: true)
        // Optional host integration fixture. Never enter the legacy system
        // authorization path or require a locale download in CI.
        if #available(macOS 26, *), CommandLine.arguments.count == 2 {
            request("prepareSpeech", ["language": "ko-KR"])
            try await reply()
            precondition(page.packets.last?["value"] as? Bool == true)
            let clip = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
            let converter = RoomAudio(format: clip.processingFormat)!
            let buffer = AVAudioPCMBuffer(pcmFormat: clip.processingFormat, frameCapacity: 1024)!
            var bytes = Data()
            while clip.framePosition < clip.length {
                try clip.read(into: buffer)
                converter.append(buffer)
                for chunk in converter.take().chunks { bytes.append(chunk) }
            }
            for chunk in converter.take(finish: true).chunks { bytes.append(chunk) }
            let duration = bytes.count / 32
            precondition(duration > 0 && duration <= 25000)
            for final in [false, true] {
                request("recognize", ["language": "ko-KR", "pcm": bytes.base64EncodedString(), "final": final])
                try await reply()
                let spans = page.packets.last?["value"] as! [RoomTranscription.Packet]
                precondition(!spans.isEmpty)
                var previous = 0
                for item in spans {
                    let start = item["startMs"] as! Int
                    let end = item["endMs"] as! Int
                    precondition(start >= previous && start < end && end <= duration)
                    precondition(!(item["text"] as! String).isEmpty)
                    previous = start
                }
                print("Local recognition, final=\(final), \(spans.count) spans in \(duration) ms.")
            }
        }
        request("start", room)
        try await reply()
        page.attached = false
        try await waitFor { device.closed == 5 }
        print("Room bridge authorization, lifecycle, speech validation and final delivery passed.")
    }
}
