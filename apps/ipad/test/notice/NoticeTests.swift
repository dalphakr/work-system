import Foundation

// Runs with synthetic registrations and protocol replies. No vault or network.
@main enum NoticeTests {
    static let before = Date(timeIntervalSince1970: 1_735_689_600) // Jan 1 2025, UTC
    static let through = before.addingTimeInterval(900)
    static let me = #"{"member":{"id":"member","active":true},"workspace":{"id":"workspace"}}"#

    static func run(_ device: NoticePreferences = .defaults, identity: String = me,
                    banner: String = "all", cancel: String? = nil) async throws -> [NoticeBanner] {
        let window = NoticeWindow(session: "synthetic", since: before, device: device)
        var calls = [String]()
        let eligible = try await window.mentions(workspace: "workspace", member: "member", through: through) { command, data in
            calls.append(command)
            if command == cancel { withUnsafeCurrentTask { $0?.cancel() } }
            switch command {
            case "me.get": return Data(identity.utf8)
            case "preference.getConversation": return try padJSON(["banner":banner])
            case "notification.list":
                let input = try padObject(data)
                precondition(input["filter"] as? String == "unread" && input["limit"] as? Int == 50)
                let sample: PadObject = [
                    "type":"mention", "createdAt":"2025-01-01 00:05:03.045+00",
                    "actorId":"sender", "actor":["name":"Taylor"], "read":false,
                    "thread":["isPrivate":false,"body":"never copy raw body"] as PadObject,
                    "channelType":"workspace", "location":"General", "excerpt":"Hello"
                ]
                func note(_ id: String, _ patch: PadObject = [:]) -> PadObject {
                    sample.merging(patch) { _, value in value }.merging(["id": id]) { _, value in value }
                }
                return try padJSON([
                    note("new"), note("new"), note("read", ["read":true]),
                    note("old", ["createdAt":"2024-12-31T23:59:59.999Z"]),
                    note("boundary", ["createdAt":"2025-01-01T00:00:00Z"]),
                    note("future", ["createdAt":"2025-01-02T00:01:00Z"]),
                    note("private", ["thread":["isPrivate":true]]),
                    note("removed", ["thread":["isPrivate":false,"deletedAt":"2025-01-01T00:04:00Z"] as PadObject]),
                    note("self", ["actorId":"member"]), note("quiet", ["type":"reaction"]),
                    note("dmOnly", ["type":"dm"]), note("bad", ["createdAt":"yesterday"]),
                    note("agent", ["channelType":"dm", "createdAt":"2025-01-01T00:12:00Z",
                                   "actor":["name":"Taylor","agent":"Dot","cloudAgent":["id":"agent"]] as PadObject])
                ])
            default: fatalError("Unexpected command")
            }
        }
        if !device.valid || device.paused(through) {
            precondition(calls.isEmpty)
        } else if ["all", "mentions_replies_dms"].contains(banner) {
            precondition(calls == ["me.get", "preference.getConversation", "notification.list"])
        } else {
            precondition(calls == ["me.get", "preference.getConversation"])
        }
        return eligible
    }

    static func main() async throws {
        documentRecovery()
        try await recordingRecovery()
        try await push()
        try replayAndBridge()
        let member = PadAccount(workspaceId:"workspace", memberId:"member", workspaceName:"W", memberName:"M", email:"")
        var row = PadRegistration(id: UUID(), origin:"https://example.invalid", deviceKey:"", cookie:"fake", account:member)
        let token = row.noticeSession
        precondition(token != nil)
        row.cookie = "new"
        precondition(row.noticeSession != token)
        row.cookie = "fake"
        row.account?.memberId = "other"
        precondition(row.noticeSession != token)
        row.account = member
        row.expires = .distantPast
        precondition(row.noticeSession == nil)
        row.expires = nil
        row.cookie = ""
        precondition(row.noticeSession == nil)
        print("Session binding, rotation, member change, expiration and logout passed")

        let notes = try await run()
        precondition(notes.map(\.id) == ["new","agent"])
        precondition(notes.first?.sound == false)
        precondition(notes[0].text(allowPreview: true) == ("Taylor in General","Hello"))
        precondition(notes[1].text(allowPreview: true) == ("Dot","Hello"))
        let hidden = ("Work System","You have a new notification.")
        precondition(notes[0].text(allowPreview: false) == hidden)
        let muted = NoticePreferences(pauseUntil: 1_735_690_200_000, quietHours:false, quietStart:"21:30",
                                      quietEnd:"07:00", previews:false, sound:true)
        let privateNotes = try await run(muted, banner:"mentions_replies_dms")
        precondition(privateNotes.count == 1 && privateNotes[0].id == "agent")
        precondition(privateNotes[0].text(allowPreview:true) == hidden && privateNotes[0].sound)
        print("New unread mentions, hidden previews, paused arrivals, cloud alias and DM titles passed")

        var calendar = Calendar(identifier:.gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT:0)!
        let overnight = NoticePreferences(pauseUntil:0, quietHours:true, quietStart:"22:00",
                                         quietEnd:"08:00", previews:true, sound:nil)
        precondition(overnight.paused(before, calendar:calendar))
        precondition(overnight.paused(before.addingTimeInterval(-7200), calendar:calendar))
        precondition(!overnight.paused(before.addingTimeInterval(28800), calendar:calendar))
        let paused = NoticePreferences(pauseUntil:1_735_700_000_000, quietHours:false,
                                       quietStart:"22:00",quietEnd:"08:00",previews:false,sound:nil)
        let invalid = NoticePreferences(pauseUntil:0,quietHours:true,quietStart:"12:60",
                                        quietEnd:"14:00",previews:true,sound:true)
        for device in [paused, invalid] {
            let blocked = try await run(device)
            precondition(blocked.isEmpty)
        }
        for level in ["off", "unknown"] {
            let blocked = try await run(banner:level)
            precondition(blocked.isEmpty)
        }
        for other in [
            me.replacingOccurrences(of: #""id":"member""#, with: #""id":"other""#),
            me.replacingOccurrences(of: #""id":"workspace""#, with: #""id":"other""#),
            me.replacingOccurrences(of: "true", with: "false")
        ] {
            do { _ = try await run(identity:other); fatalError("Unexpected account accepted") }
            catch NoticeWindow.Failure.wrongMember {}
        }
        let daytime = NoticePreferences(pauseUntil: 0, quietHours: true, quietStart: "10:00",
                                        quietEnd: "10:30", previews: false, sound: nil)
        let persisted = try JSONEncoder().encode(NoticeWindow(session: "synthetic", since: before, device: daytime))
        let restored = try JSONDecoder().decode(NoticeWindow.self, from: persisted)
        precondition(restored.device.paused(before.addingTimeInterval(36000), calendar:calendar))
        precondition(!restored.device.paused(before.addingTimeInterval(37800), calendar:calendar))
        precondition(restored.since == before && !restored.device.previews && restored.device.sound == nil)
        print("Quiet-hour boundaries, snapshot restore, pending pause, malformed settings, off and account mismatch passed")

        for command in ["me.get","preference.getConversation","notification.list"] {
            let task = Task { try await run(cancel:command) }
            do { _ = try await task.value; fatalError("Expired task delivered") }
            catch is CancellationError {}
        }
        var receipts = NoticeReceipts(recent:[])
        precondition(receipts.claim("first:notice"))
        precondition(!receipts.claim("first:notice"))
        receipts = NoticeReceipts(recent: receipts.recent)
        precondition(!receipts.claim("first:notice"))
        precondition(receipts.claim("other:notice"))
        receipts.failed("other:notice")
        precondition(receipts.claim("other:notice"))
        print("Cancellation at every request, foreground replay, cold replay and failed submission retry passed")
    }
}
