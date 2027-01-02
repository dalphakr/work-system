import Foundation
import UserNotifications
import WebKit

// Mirrors notification-preferences.ts. Only an absent record means defaults.
// A missing snapshot, malformed preference or inaccessible store fails closed.
struct NoticePreferences: Codable, Equatable {
    let pauseUntil: Int64
    let quietHours: Bool
    let quietStart: String
    let quietEnd: String
    let previews: Bool
    let sound: Bool?

    static let defaults = Self(pauseUntil: 0, quietHours: false, quietStart: "22:00",
                               quietEnd: "08:00", previews: true, sound: false)

    var valid: Bool {
        pauseUntil >= 0 && pauseUntil <= 8_640_000_000_000_000 && quietStart != quietEnd &&
        [quietStart, quietEnd].allSatisfy {
            $0.range(of: #"^([01][0-9]|2[0-3]):(00|30)$"#, options: .regularExpression) != nil
        }
    }

    func paused(_ date: Date, calendar: Calendar = .autoupdatingCurrent) -> Bool {
        if date.timeIntervalSince1970 * 1000 < Double(pauseUntil) { return true }
        guard quietHours else { return false }
        let time = String(format: "%02d:%02d", calendar.component(.hour, from: date),
                          calendar.component(.minute, from: date))
        return quietStart < quietEnd ? quietStart <= time && time < quietEnd
                                     : quietStart <= time || time < quietEnd
    }
}

struct NoticeBanner {
    let id: String
    let actor: String
    let location: String
    let body: String
    let previews: Bool
    let sound: Bool

    func text(allowPreview: Bool) -> (title: String, body: String) {
        guard previews, allowPreview else { return ("Work System", "You have a new notification.") }
        let title = location.isEmpty ? actor : actor + " in " + location
        return (String(title.prefix(120)), String(body.prefix(140)))
    }
}

// Read only the server's permission-filtered summary. Never derive a preview
// from raw Markdown, an attachment, or a cached thread.
struct UnreadNotice: Decodable {
    struct Post: Decodable { let isPrivate: Bool; let deletedAt: String? }
    struct Actor: Decodable {
        struct CloudAgent: Decodable { let id: String }
        let name: String
        let agent: String?
        let cloudAgent: CloudAgent?
    }
    let id, type, createdAt, channelType, location, excerpt: String
    let actorId: String?
    let read: Bool
    let actor: Actor
    let thread: Post

    var date: Date? {
        // The command accepts ISO instants and PostgreSQL timestamptz strings.
        var time = createdAt.replacingOccurrences(of: " ", with: "T")
        if time.range(of: #"[+-][0-9]{2}$"#, options: .regularExpression) != nil { time += ":00" }
        return try? Date.ISO8601FormatStyle(includingFractionalSeconds: time.contains(".")).parse(time)
    }
}

struct NoticeWindow: Codable {
    let session: String
    var since: Date
    let device: NoticePreferences

    enum Failure: Error { case wrongMember }

    // Authenticated reads only. A new window starts at each background entry.
    // Advance past muted intervals even when the user enables banners later.
    func mentions(workspace: String, member: String, through now: Date,
                  query: (String, Data) async throws -> Data) async throws -> [NoticeBanner] {
        struct Identity: Decodable {
            struct Member: Decodable { let id: String; let active: Bool }
            struct Workspace: Decodable { let id: String }
            let member: Member
            let workspace: Workspace
        }
        struct Preferences: Decodable { let banner: String }
        guard device.valid, since < now, !device.paused(now) else { return [] }
        let reader = JSONDecoder()
        let empty = Data("{}".utf8)
        try Task.checkCancellation()
        let me = try reader.decode(Identity.self, from: await query("me.get", empty))
        guard me.member.active, me.member.id == member, me.workspace.id == workspace else {
            throw Failure.wrongMember
        }
        try Task.checkCancellation()
        let prefs = try reader.decode(Preferences.self, from: await query("preference.getConversation", empty))
        // NT-13 explicitly allows mentions in muted channels and DMs.
        guard ["all", "mentions_replies_dms"].contains(prefs.banner) else { return [] }
        try Task.checkCancellation()
        let input = Data(#"{"filter":"unread","limit":50,"offset":0}"#.utf8)
        let page = try reader.decode([UnreadNotice].self, from: await query("notification.list", input))
        try Task.checkCancellation()
        var ids = Set<String>()
        return page.compactMap { note in
            guard note.type == "mention", !note.read, !note.thread.isPrivate, note.thread.deletedAt == nil,
                  note.actorId != member, !note.id.isEmpty, note.id.count <= 200,
                  let date = note.date, date > since, date <= now, !device.paused(date),
                  ids.insert(note.id).inserted else { return nil }
            let name = note.actor.cloudAgent == nil ? note.actor.name : (note.actor.agent ?? "Agent")
            return NoticeBanner(id: note.id, actor: name, location: note.channelType == "dm" ? "" : note.location,
                                body: note.excerpt.isEmpty ? name + " mentioned you" : note.excerpt,
                                previews: device.previews, sound: device.sound == true)
        }
    }
}

// Claim before awaiting the OS. A dismissed banner must also stay dismissed
// when WebSocket replay reaches the foreground bridge.
struct NoticeReceipts {
    private(set) var recent: [String]

    mutating func claim(_ receipt: String) -> Bool {
        guard !recent.contains(receipt) else { return false }
        recent.append(receipt)
        if recent.count > 512 { recent.removeFirst(recent.count - 512) }
        return true
    }

    mutating func failed(_ receipt: String) { recent.removeAll { $0 == receipt } }
}

extension PadRegistration {
    var noticeAccount: String? { signedIn ? noticeIdentity : nil }

    private var noticeIdentity: String? {
        guard !cookie.isEmpty, let account,
              let bytes = try? padJSON([origin, account.workspaceId, account.memberId]) else { return nil }
        return digest(bytes)
    }

    // A subsequent sign-in by the same member cannot inherit an old task.
    var noticeSession: String? { signedIn ? noticeFingerprint : nil }

    // An expired row can locate its old binding for removal, never for a read.
    var noticeFingerprint: String? {
        guard let noticeAccount = noticeIdentity, let bytes = try? padJSON([noticeAccount, id.uuidString, cookie]) else { return nil }
        return digest(bytes)
    }
}

extension PadSession {
    func permitsNotices(_ session: String) -> Bool {
        !authTransition && active?.noticeSession == session
    }

    func currentNoticeSession(_ session: String) async -> Bool {
        guard permitsNotices(session), (try? await PadVault.read().active?.noticeSession) == session else { return false }
        return permitsNotices(session)
    }

    // A cold launch rebuilds the web client's list of shown IDs from scratch.
    // Reconcile native deliveries without treating a partial page as proof of removal.
    func reconcileMentions(account: String, binding: NoticeBinding?,
                           received: @MainActor ([String]) -> Void) async throws {
        guard let row = active, row.noticeAccount == account, let token = row.noticeSession else { return }
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications().compactMap { item -> (String, String)? in
            let request = item.request
            let info = request.content.userInfo
            let remote = request.trigger is UNPushNotificationTrigger
            guard remote || info["refreshed"] as? Bool == true,
                  let tap = NoticeTap(info, remote: remote), tap.matches(row, current: binding) else { return nil }
            return (tap.id, request.identifier)
        }
        guard !delivered.isEmpty, permitsNotices(token), !Task.isCancelled else { return }
        await received(delivered.map { $0.0 })
        let input = Data(#"{"filter":"unread","limit":100,"offset":0}"#.utf8)
        let bytes = try await noticeRead(token, command: "notification.list", input: input)
        let page = try JSONDecoder().decode([UnreadNotice].self, from: bytes)
        guard page.count < 100, permitsNotices(token), !Task.isCancelled else { return }
        let ids = Set(page.map(\.id))
        let removed = delivered.compactMap { ids.contains($0.0) ? nil : $0.1 }
        if !removed.isEmpty { center.removeDeliveredNotifications(withIdentifiers: removed) }
    }

    fileprivate func noticeRead(_ session: String, command: String, input: Data) async throws -> Data {
        try Task.checkCancellation()
        guard permitsNotices(session), try await PadVault.read().active?.noticeSession == session,
              permitsNotices(session), let active else { throw PadFailure.expired }
        try Task.checkCancellation()
        // send bypasses offline fallback, cache writes and cookie renewal.
        let reply = try await send(active, name: command, body: input, timeout: 5)
        guard permitsNotices(session),
              reply.status != 401, reply.status != 403 else { throw PadFailure.expired }
        guard reply.ok else { throw PadFailure.invalidReply }
        return reply.data
    }
}

extension UNNotificationSettings {
    var permitsNotice: Bool {
        switch authorizationStatus {
        case .authorized, .provisional: break
        #if os(iOS)
        case .ephemeral: break
        #endif
        default: return false
        }
        return alertSetting == .enabled || notificationCenterSetting == .enabled || lockScreenSetting == .enabled
    }
}

@MainActor extension NoticePreferences {
    static func capture(in web: WKWebView, origin: String, member: PadAccount,
                        receive: @escaping @MainActor (NoticePreferences?) -> Void) {
        web.callAsyncJavaScript("""
            if (window.workSystemWorkspaces?.origin !== origin) return null;
            const scope = JSON.stringify([workspace, member]);
            let raw = localStorage.getItem("work-system:notifications:v1:" + origin + ":" + scope);
            if (raw === null) {
                const layout = JSON.parse(localStorage.getItem("work-system:shell:v1:" + scope));
                const saved = layout?.deviceNotifications;
                if (saved?.origin === origin) {
                    if (typeof saved.value !== "string") return null;
                    raw = saved.value;
                }
            }
            return raw === null ? false : raw;
            """, arguments: ["origin": origin, "workspace": member.workspaceId, "member": member.memberId],
            in: nil, in: .page) { result in
                guard case .success(let value) = result else { receive(nil); return }
                if let raw = value as? String,
                   let parsed = try? JSONDecoder().decode(Self.self, from: Data(raw.utf8)), parsed.valid {
                    receive(parsed)
                } else if value as? Bool == false {
                    receive(.defaults)
                } else { receive(nil) }
            }
    }
}

#if os(iOS)
import BackgroundTasks
import UIKit

@MainActor final class BackgroundNotices {
    static let shared = BackgroundNotices()
    private let identifier = "app.work-system.ipad.mentions"
    private let storage = "ipad.mention-window.v1"
    private var registered = false
    private var generation = 0
    private var snapshot: NoticeWindow?
    private var entered: Date?
    private var work: Task<Void, Never>?

    func register() {
        registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            MainActor.assumeIsolated { self.launch(task) }
        }
    }

    // The top-level client is still in the foreground here. Never spin up
    // WebKit or attempt to access localStorage from a background task.
    func prepare(owner: PadController, session: String, origin: String, member: PadAccount) {
        guard registered, UIApplication.shared.backgroundRefreshStatus == .available,
              let web = owner.browser, owner.allows(web.url), !web.isLoading,
              !TabletNotices.shared.push.ownsBackground(session) else { return }
        let revision = generation
        NoticePreferences.capture(in: web, origin: origin, member: member) { [weak owner, weak web] device in
            guard self.generation == revision, let device, let web, owner?.browser === web,
                  owner?.allows(web.url) == true else { return }
            self.snapshot = NoticeWindow(session: session, since: Date(), device: device)
            self.arm()
        }
    }

    func enterBackground() {
        entered = Date()
        arm()
    }

    private func arm() {
        guard let entered, var snapshot, !TabletNotices.shared.push.ownsBackground(snapshot.session) else { return }
        snapshot.since = entered
        let revision = generation
        Task {
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            // A prompt can resign activity without ever entering background.
            // Validate the captured scope before scheduling real background work.
            guard settings.permitsNotice, let row = try? await PadVault.read().active,
                  row.noticeSession == snapshot.session, revision == generation,
                  !TabletNotices.shared.push.ownsBackground(snapshot.session),
                  let encoded = try? JSONEncoder().encode(snapshot) else { return }
            UserDefaults.standard.set(encoded, forKey: storage)
            schedule()
        }
    }

    func cancel() {
        generation += 1
        work?.cancel()
        entered = nil
        snapshot = nil
        UserDefaults.standard.removeObject(forKey: storage)
        if registered { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier) }
    }

    private func schedule() {
        guard UIApplication.shared.backgroundRefreshStatus == .available else { return }
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    private func launch(_ task: BGTask) {
        guard task is BGAppRefreshTask, work == nil,
              UIApplication.shared.applicationState == .background,
              UIApplication.shared.backgroundRefreshStatus == .available,
              let data = UserDefaults.standard.data(forKey: storage),
              let window = try? JSONDecoder().decode(NoticeWindow.self, from: data),
              window.device.valid, !TabletNotices.shared.push.ownsBackground(window.session) else { task.setTaskCompleted(success: false); return }
        let job = Task { @MainActor in
            var success = false
            defer {
                self.work = nil
                task.expirationHandler = nil
                task.setTaskCompleted(success: success && !Task.isCancelled)
            }
            do {
                try Task.checkCancellation()
                schedule()
                try await refresh(window)
                success = true
            } catch PadFailure.expired, NoticeWindow.Failure.wrongMember {
                if !Task.isCancelled { cancel() }
            } catch {
                // A locked vault, cancellation or network failure cannot
                // authorize a banner. Keep the foreground path independent.
            }
        }
        work = job
        task.expirationHandler = { @Sendable in job.cancel() }
    }

    private func refresh(_ window: NoticeWindow) async throws {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        try Task.checkCancellation()
        guard settings.permitsNotice else { cancel(); return }
        let vault = try await PadVault.read()
        try Task.checkCancellation()
        guard let row = vault.active, let member = row.account,
              row.noticeSession == window.session else { throw PadFailure.expired }
        let live = TabletNotices.shared.liveSession
        let client = live ?? PadSession(root: URL.applicationSupportDirectory, state: vault,
                                        persist: { _ in throw PadFailure.denied })
        let wire = await client.wire
        defer { if live == nil { wire.invalidateAndCancel() } }
        let now = Date()
        let banners = try await window.mentions(workspace: member.workspaceId, member: member.memberId, through: now) {
            try await client.noticeRead(window.session, command: $0, input: $1)
        }
        for banner in banners {
            try Task.checkCancellation()
            try await TabletNotices.shared.post(banner, registration: row, session: client, refreshed: true) {
                UIApplication.shared.applicationState == .background &&
                UIApplication.shared.backgroundRefreshStatus == .available && !window.device.paused(Date())
            }
        }
        try Task.checkCancellation()
        var next = window
        next.since = max(now, window.since)
        UserDefaults.standard.set(try JSONEncoder().encode(next), forKey: storage)
    }
}
#endif
