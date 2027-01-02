import UIKit
import UserNotifications
import WebKit
import QuickLook
import UniformTypeIdentifiers

/// All device presentation belongs to the top-level workspace web view. Neither
/// a preview nor the web content inside an installed app gets this handler.
@MainActor final class TabletActions: NSObject, UIDocumentPickerDelegate, QLPreviewControllerDataSource,
                                      @preconcurrency QLPreviewControllerDelegate {
    private var completion: CheckedContinuation<Bool, Never>?
    private var output: URL?
    private var selection: CheckedContinuation<URL?, Never>?

    func folder(from owner:UIViewController, start:URL? = nil) async throws -> URL? {
        guard owner.presentedViewController == nil, selection == nil, completion == nil else { throw PadFailure.badRequest }
        let panel = UIDocumentPickerViewController(forOpeningContentTypes:[.folder], asCopy:false)
        panel.allowsMultipleSelection = false
        panel.directoryURL = start ?? (try? PadLocation.documents())
        panel.delegate = self
        return await withCheckedContinuation { continuation in
            selection = continuation
            owner.present(panel, animated:true)
        }
    }

    func openExternal(_ url: URL) {
        guard ["https","http","mailto"].contains(url.scheme?.lowercased() ?? ""),
              url.user == nil, url.password == nil, url.host != "127.0.0.1" else { return }
        UIApplication.shared.open(url)
    }

    func perform(_ action: String, values: PadObject, from owner: UIViewController) async throws -> Bool {
        guard owner.presentedViewController == nil else { throw PadFailure.badRequest }
        if action == "confirmAddress", let origin = values["origin"] as? String {
            let http = values["unencrypted"] as? Bool == true
            _ = try PadRegistration.checkedOrigin(origin, trustedLAN:http)
            let text = http ? "\(origin) uses unencrypted HTTP. Only continue on a trusted local network."
                            : "Open this workspace link on \(origin)?"
            let alert = UIAlertController(title: http ? "Connect over HTTP?" : "Check the server",
                                          message:text, preferredStyle:.alert)
            return await withCheckedContinuation { result in
                alert.addAction(UIAlertAction(title:"Cancel", style:.cancel) { _ in result.resume(returning:false) })
                alert.addAction(UIAlertAction(title:"Continue", style:.default) { _ in result.resume(returning:true) })
                owner.present(alert, animated:true)
            }
        }
        if action == "external", let value = values["url"] as? String, let url = URL(string:value) {
            openExternal(url)
            return true
        }
        guard let name = values["name"] as? String, !name.isEmpty, !name.hasPrefix("."),
              !name.utf8.contains(47), !name.utf8.contains(92), !name.contains(":"),
              name.utf8.count <= 255, name.rangeOfCharacter(from:.controlCharacters) == nil,
              let value = values["base64"] as? String,
              let data = Data(base64Encoded:value) else { throw PadFailure.badRequest }
        if action == "print" {
            guard data.count <= 100 * 1024 * 1024, UIPrintInteractionController.isPrintingAvailable,
                  UIPrintInteractionController.canPrint(data) else { throw PadFailure.badRequest }
            let panel = UIPrintInteractionController.shared
            let job = UIPrintInfo(dictionary:nil)
            job.jobName = name
            job.outputType = .general
            panel.printInfo = job
            panel.printingItem = data
            let box = CGRect(x:owner.view.bounds.midX, y:owner.view.bounds.minY+12, width:1, height:1)
            return await withCheckedContinuation { result in
                panel.present(from:box, in:owner.view, animated:true) { _, printed, _ in
                    panel.printingItem = nil
                    result.resume(returning:printed)
                }
            }
        }
        guard ["export","preview"].contains(action), completion == nil else { throw PadFailure.badRequest }
        let manager = FileManager.default
        let folder = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory:true)
        try manager.createDirectory(at:folder, withIntermediateDirectories:true)
        defer {
            try? manager.removeItem(at:folder)
            output = nil
        }
        let url = folder.appendingPathComponent(name)
        try data.write(to:url, options:[.atomic,.completeFileProtection])
        output = url
        if action == "preview" {
            guard QLPreviewController.canPreview(url as NSURL) else { throw PadFailure.badRequest }
            let panel = QLPreviewController()
            panel.dataSource = self
            panel.delegate = self
            return await withCheckedContinuation {
                completion = $0
                owner.present(panel, animated:true)
            }
        }
        let panel = UIDocumentPickerViewController(forExporting:[url], asCopy:true)
        panel.delegate = self
        return await withCheckedContinuation {
            completion = $0
            owner.present(panel, animated:true)
        }
    }

    private func finish(_ success: Bool) {
        let result = completion
        completion = nil
        result?.resume(returning:success)
    }
    private func selected(_ url: URL?) {
        let request = selection
        selection = nil
        if let request { request.resume(returning:url) }
        else { finish(url != nil) }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { selected(nil) }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { selected(urls.first) }
    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { output == nil ? 0 : 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        (output ?? FileManager.default.temporaryDirectory) as NSURL
    }
    func previewControllerDidDismiss(_ controller: QLPreviewController) { finish(true) }
    func previewController(_ controller: QLPreviewController, editingModeFor previewItem: QLPreviewItem) -> QLPreviewItemEditingMode {
        .disabled
    }
}

/// A banner contains only what the workspace's notification policy has already
/// allowed. Native activation carries an opaque ID; the workspace must read
/// the notification again with its current permissions before navigating.
@MainActor final class TabletNotices: NSObject, UNUserNotificationCenterDelegate {
    static let shared = TabletNotices()
    private var account: String?
    private var attachedScope: (origin: String, member: PadAccount)?
    private weak var owner: PadController?
    private var sessionID: String?
    private var activation = NoticeActivation()
    private var incomingTap: Task<Void, Never>?
    private var previewsEnabled: Bool?
    private var replay = NoticeReplay()
    private var generation = 0
    private var capture = 0
    private var deferredSync: Task<Void, Never>?
    private var expiry: Task<Void, Never>?
    private var prompted = false
    private var authorizing = false
    private static let receiptKey = "ipad.notice-receipts.v1"
    private var receipts = NoticeReceipts(recent: UserDefaults.standard.stringArray(forKey: TabletNotices.receiptKey) ?? [])
    var liveSession: PadSession? { owner?.session }
    private var reconciliation: Task<Void, Never>?
    private var systemNotices = Set<String>()
    private(set) lazy var push = NoticePush(store: .standard, requestToken: {
        UIApplication.shared.registerForRemoteNotifications()
    }, revoke: { [weak self] row, binding in
        UIApplication.shared.unregisterForRemoteNotifications()
        self?.clearDeliveries()
        Task { await PadSession.unregisterPush(row, binding: binding) }
    }, enrolled: {
        BackgroundNotices.shared.cancel()
    }, changed: { [weak self] session in
        self?.pushChanged(session)
    })

    private func pushChanged(_ session: String) {
        guard sessionID == session, let client = liveSession else { return }
        Task {
            guard await client.currentNoticeSession(session), sessionID == session, liveSession === client,
                  let owner, let web = owner.browser, owner.allows(web.url) else { return }
            _ = try? await web.evaluateJavaScript("window.dispatchEvent(new Event('work-system:ipad-push-changed')); void 0")
        }
    }

    func enterForeground() {
        replay.resume(wasEnrolled: push.binding?.enrolled == true)
        BackgroundNotices.shared.cancel()
    }

    func documentReady(_ controller: PadController) {
        if owner === controller { resumeNotices() }
    }

    func resumeNotices() {
        guard UIApplication.shared.applicationState == .active else { return }
        Task { await sync() }
        reconcile()
        openIfReady()
    }

    private func reconcile() {
        guard let account, let liveSession else { return }
        reconciliation?.cancel()
        let binding = push.binding
        let token = sessionID
        reconciliation = Task {
            try? await liveSession.reconcileMentions(account: account, binding: binding) { ids in
                guard !Task.isCancelled, token == self.sessionID else { return }
                self.systemNotices = Set(ids)
                for id in ids { _ = self.claim(account + "." + id) }
            }
        }
    }

    private func permission(prompt: Bool) async throws -> NoticePush.Permission {
        let center = UNUserNotificationCenter.current()
        var settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined, prompt, !prompted,
           UIApplication.shared.applicationState == .active, !Task.isCancelled {
            prompted = true
            authorizing = true
            let controller = owner
            defer {
                authorizing = false
                if controller === owner { controller?.checkSurface() }
            }
            do { _ = try await center.requestAuthorization(options: [.alert, .badge, .sound]) }
            catch { prompted = false; throw error }
            settings = await center.notificationSettings()
        }
        if settings.authorizationStatus == .notDetermined { return .undetermined }
        guard settings.permitsNotice else { return .denied }
        return .allowed(previews: settings.showPreviewsSetting == .always ||
                        settings.showPreviewsSetting == .whenAuthenticated, sound: settings.soundSetting == .enabled)
    }

    // Copy device preferences from the authenticated main document. Changes
    // are coalesced without holding up the workspace or its notification list.
    private func settingsChanged() {
        // The storage event and the explicit web retry can arrive together.
        deferredSync?.cancel()
        deferredSync = Task {
            do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
            await sync(allowPrompt: false)
        }
    }

    @discardableResult
    func sync(allowPrompt: Bool = true) async -> Bool {
        deferredSync?.cancel()
        deferredSync = nil
        guard owner != nil || push.binding != nil else { return false }
        capture += 1
        let request = capture
        let record = push.binding
        guard let vault = try? await PadVault.read(), request == capture else { return false }
        // Retire a previous account before a new capture can replace its
        // binding. This also runs on cold launch without a mounted owner.
        if let record, record == push.binding, !record.matches(vault.active?.noticeSession) {
            if let previous = vault.saved.first(where: { record.matches($0.noticeFingerprint) }) {
                push.end(previous)
            } else {
                push.discard()
                UIApplication.shared.unregisterForRemoteNotifications()
                clearDeliveries()
            }
        }
        guard let owner, let client = owner.session, let web = owner.browser, !web.isLoading,
              owner.allows(web.url), let row = vault.active,
              let token = row.noticeSession, token == sessionID, let member = row.account else { return false }
        NoticePreferences.capture(in: web, origin: row.origin, member: member) { [weak owner, weak web] device in
            guard self.capture == request, let owner, let web, self.owner === owner,
                  owner.browser === web, owner.allows(web.url), self.sessionID == token else { return }
            if device?.previews != true, self.previewsEnabled != false {
                let center = UNUserNotificationCenter.current()
                center.removeAllPendingNotificationRequests()
                center.removeAllDeliveredNotifications()
            }
            self.previewsEnabled = device?.previews == true
            guard let device else { self.push.unreadable(row); return }
            self.push.sync(.init(row: row, device: device, timeZone: .current, current: { [weak self] in
                guard await client.currentNoticeSession(token) else { return false }
                return self?.sessionID == token && self?.liveSession === client
            }, permission: { [weak self] prompt in
                guard let self else { throw PadFailure.expired }
                return try await self.permission(prompt: prompt)
            }, send: { name, body in
                try await client.pushCommand(token, name: name, body: body)
            }, allowPrompt: allowPrompt))
        }
        return true
    }

    func changed(from previous: PadRegistration, to next: PadRegistration?, client: PadSession) {
        push.end(previous)
        guard sessionID == previous.noticeFingerprint || sessionID == nil else { return }
        let renewal = next?.noticeAccount != nil && next?.noticeAccount == previous.noticeAccount &&
            previous.id == next?.id && liveSession === client
        stop()
        if renewal, let next, let controller = owner, controller.session === client {
            attach(controller, row: next)
        } else { owner = nil }
    }

    // React unmount and WebKit replacement do not end the native session.
    // Hold a tap until the new document attaches its authenticated listener.
    func detach(_ controller: PadController) {
        guard owner === controller else { return }
        capture += 1
        deferredSync?.cancel()
        generation += 1
        if let opening = activation.opening { activation.retry(opening) }
        owner = nil
        reconciliation?.cancel()
    }

    private func attach(_ controller: PadController, row: PadRegistration) {
        owner = controller
        sessionID = row.noticeSession
        account = row.noticeAccount
        attachedScope = row.account.map { (row.origin, $0) }
        expiry?.cancel()
        if let end = row.expires, let token = row.noticeSession {
            expiry = Task {
                do { try await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow))) }
                catch { return }
                guard token == sessionID, let client = liveSession, let current = await client.active,
                      current.noticeFingerprint == token, current.noticeSession == nil else { return }
                push.end(current)
                stop()
            }
        }
        resumeNotices()
    }

    func prepareForBackground() {
        reconciliation?.cancel()
        guard !authorizing, let owner, let attachedScope, let sessionID else { return }
        BackgroundNotices.shared.prepare(owner: owner, session: sessionID,
                                         origin: attachedScope.origin, member: attachedScope.member)
    }

    private func status() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        if settings.authorizationStatus == .notDetermined { return "not-determined" }
        return settings.permitsNotice ? "granted" : "denied"
    }

    private func stop() {
        generation += 1
        capture += 1
        deferredSync?.cancel()
        reconciliation?.cancel()
        expiry?.cancel()
        account = nil
        attachedScope = nil
        sessionID = nil
        previewsEnabled = nil
        replay.resume()
        clearDeliveries()
    }

    private func clearDeliveries() {
        incomingTap?.cancel()
        activation = NoticeActivation()
        systemNotices.removeAll()
        BackgroundNotices.shared.cancel()
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
        Task { try? await center.setBadgeCount(0) }
    }

    private func claim(_ identifier: String) -> Bool {
        guard receipts.claim(digest(Data(identifier.utf8))) else { return false }
        UserDefaults.standard.set(receipts.recent, forKey: Self.receiptKey)
        return true
    }

    func post(_ banner: NoticeBanner, registration: PadRegistration, session client: PadSession,
              refreshed: Bool = false, valid: () -> Bool) async throws {
        let revision = generation
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        try Task.checkCancellation()
        guard settings.permitsNotice, let identity = registration.noticeAccount,
              let session = registration.noticeSession, try await PadVault.read().active?.noticeSession == session,
              await client.permitsNotices(session),
              !Task.isCancelled, revision == generation, valid() else { return }
        let identifier = identity + "." + banner.id
        guard claim(identifier),
              replay.permits(banner.id, remote: push.ownsBackground(session),
                             foreground: UIApplication.shared.applicationState == .active, refreshed: refreshed) else { return }
        let content = UNMutableNotificationContent()
        let preview = settings.showPreviewsSetting == .always || settings.showPreviewsSetting == .whenAuthenticated
        let text = banner.text(allowPreview: preview && previewsEnabled != false)
        content.title = text.title
        content.body = text.body
        if banner.sound && settings.soundSetting == .enabled { content.sound = .default }
        content.userInfo = ["account": identity, "session": session, "noticeId": banner.id, "refreshed": refreshed]
        do {
            try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
        } catch {
            receipts.failed(digest(Data(identifier.utf8)))
            UserDefaults.standard.set(receipts.recent, forKey: Self.receiptKey)
            throw error
        }
        // Logout, expiry and workspace replacement can race an in-flight add.
        if !(await client.currentNoticeSession(session)) || generation != revision {
            center.removePendingNotificationRequests(withIdentifiers: [identifier])
            center.removeDeliveredNotifications(withIdentifiers: [identifier])
        }
    }

    func perform(_ action:String, values:PadObject, session: PadSession, owner: PadController) async throws -> Any {
        let center = UNUserNotificationCenter.current()
        switch action {
        case "notices.status": return await status()
        case "notices.settings":
            if let url = URL(string:UIApplication.openNotificationSettingsURLString) {
                return await UIApplication.shared.open(url)
            }
            return false
        case "notices.stop":
            detach(owner)
            return true
        default: break
        }
        let revision = generation
        let active = try await session.authenticated()
        guard let identity = active.noticeAccount, let token = active.noticeSession,
              await session.permitsNotices(token), generation == revision, owner.session === session else {
            throw PadFailure.denied
        }
        if action == "notices.start" {
            guard active.account?.memberId == values["accountId"] as? String else { throw PadFailure.denied }
            if let sessionID, sessionID != token { stop() }
            attach(owner, row: active)
            return await status()
        }
        guard account == identity, sessionID == token, self.owner === owner else { throw PadFailure.denied }
        switch action {
        case "notices.permission":
            // Keep explicit opt-in to local banners available on old servers.
            _ = try await permission(prompt: true)
            await sync()
            return await status()
        case "notices.pushStatus": return push.state(for: token).rawValue
        case "notices.pushRetry": return await sync(allowPrompt: false)
        case "notices.sync": settingsChanged()
        case "notices.online": resumeNotices()
        case "notices.opened":
            if let id = values["noticeId"] as? String,
               activation.acknowledge(id, row: active, current: push.binding) {
                _ = claim("opened." + token + "." + id)
            }
        case "notices.badge":
            guard let number = values["count"] as? Int, number >= 0 else { throw PadFailure.badRequest }
            let settings = await center.notificationSettings()
            if settings.badgeSetting == .enabled, await session.permitsNotices(token),
               generation == revision, account == identity { try await center.setBadgeCount(number) }
        case "notices.remove":
            guard let ids = values["ids"] as? [String] else { throw PadFailure.badRequest }
            remove(ids, row: active)
        case "notices.deliver":
            guard let notice = values["note"] as? PadObject, notice["enabled"] as? Bool == true,
                  notice["visible"] as? Bool == false, let id = notice["id"] as? String, !id.isEmpty,
                  let kind = notice["kind"] as? String,
                  !["reaction", "share"].contains(kind),
                  notice["muted"] as? Bool == false || ["mention","agent_run"].contains(kind) else { return false }
            let banner = NoticeBanner(id: id, actor: notice["actorName"] as? String ?? "Work System",
                location: notice["direct"] as? Bool == true ? "" : (notice["location"] as? String ?? ""),
                body: notice["plainText"] as? String ?? notice["sentence"] as? String ?? "",
                previews: notice["previews"] as? Bool == true, sound: notice["sound"] as? Bool == true)
            try await post(banner, registration: active, session: session) {
                self.generation == revision && self.account == identity && self.owner === owner
            }
        default: throw PadFailure.badRequest
        }
        return true
    }

    private func remove(_ ids: [String], row: PadRegistration) {
        guard let identity = row.noticeAccount, !ids.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        systemNotices.subtract(ids)
        let list = ids.map { identity + "." + $0 }
        center.removePendingNotificationRequests(withIdentifiers: list)
        center.removeDeliveredNotifications(withIdentifiers: list)
        guard let binding = push.binding, binding.matches(row.noticeSession) else { return }
        let selected = Set(ids)
        Task {
            let delivered = await center.deliveredNotifications()
            guard push.binding == binding, row.noticeSession == sessionID else { return }
            let matches = delivered.compactMap { item -> String? in
                let request = item.request
                guard request.trigger is UNPushNotificationTrigger,
                      let tap = NoticeTap(request.content.userInfo, remote: true),
                      tap.matches(row, current: binding), selected.contains(tap.id) else { return nil }
                return request.identifier
            }
            if !matches.isEmpty { center.removeDeliveredNotifications(withIdentifiers: matches) }
        }
    }

    func observed(command: String, input: Data, status: Int, data: Data, session: String) async {
        guard session == sessionID, let params = try? padObject(input) else { return }
        if command == "notification.get", let id = params["id"] as? String, !(200..<300).contains(status) {
            activation.failed(id, status: status)
            return
        }
        guard (200..<300).contains(status) else { return }
        switch command {
        case "notification.list":
            guard params["filter"] as? String == "unread",
                  let notes = try? JSONDecoder().decode([UnreadNotice].self, from: data) else { return }
            replay.observe(notes)
            // Only the full unfiltered first page proves a delivery was
            // read elsewhere. An inbox filter or a cursor cannot prove it.
            if !systemNotices.isEmpty, notes.count < 100, params["limit"] as? Int == 100,
               params["offset"] as? Int == 0, Set(params.keys) == ["filter", "limit", "offset"],
               let row = try? await PadVault.read().active, row.noticeSession == session, session == sessionID {
                remove(Array(systemNotices.subtracting(notes.map(\.id))), row: row)
            }
            openIfReady()
        case "notification.markRead":
            if let ids = params["ids"] as? [String], let row = try? await PadVault.read().active,
               row.noticeSession == session, session == sessionID { remove(ids, row: row) }
        case "notification.markAllRead": reconcile()
        default: break
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
            willPresent notification: UNNotification,
            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // The active document applies visibility, muted-channel and cloud
        // Agent policy. A concurrent APNs alert must never bypass that policy.
        guard !(notification.request.trigger is UNPushNotificationTrigger),
              let tap = NoticeTap(notification.request.content.userInfo, remote: false) else {
            completionHandler([])
            return
        }
        Task { @MainActor in
            guard let row = try? await PadVault.read().active, self.sessionID == row.noticeSession,
                  tap.matches(row, current: nil) else { completionHandler([]); return }
            completionHandler([.banner,.list,.sound,.badge])
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                    withCompletionHandler completionHandler: @escaping () -> Void) {
        Task { @MainActor in
            self.receive(response)
            completionHandler()
        }
    }

    func receive(_ response: UNNotificationResponse) {
        let request = response.notification.request
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let tap = NoticeTap(request.content.userInfo, remote: request.trigger is UNPushNotificationTrigger),
              activation.pending != tap else { return }
        // Preserve tap order even if the vault is locked or slow.
        incomingTap?.cancel()
        incomingTap = Task {
            if let vault = try? await PadVault.read() {
                guard let row = vault.active, tap.matches(row, current: push.binding) else { return }
            }
            guard !Task.isCancelled else { return }
            activation.receive(tap)
            openIfReady()
        }
    }

    private func openIfReady() {
        guard let tap = activation.pending, activation.opening == nil, UIApplication.shared.applicationState == .active else { return }
        Task {
            guard let row = try? await PadVault.read().active, let member = row.account,
                  let token = row.noticeSession, let identity = row.noticeAccount,
                  activation.pending == tap, activation.opening == nil,
                  UIApplication.shared.applicationState == .active else { return }
            guard tap.matches(row, current: push.binding),
                  !receipts.recent.contains(digest(Data(("opened." + token + "." + tap.id).utf8))) else {
                activation = NoticeActivation()
                return
            }
            _ = claim(identity + "." + tap.id)
            guard sessionID == token, let owner, let client = owner.session,
                  let web = owner.browser, owner.allows(web.url), !web.isLoading, activation.begin(tap) else { return }
            let current = await client.currentNoticeSession(token)
            guard current, self.activation.opening == tap, self.owner === owner, owner.browser === web,
                  self.sessionID == token, owner.allows(web.url), UIApplication.shared.applicationState == .active else {
                self.activation.retry(tap)
                return
            }
            let accepted = try? await web.callAsyncJavaScript(
                "return window.workSystemPadOpenNotice?.(origin, workspace, member, notice) === true",
                arguments: ["origin": row.origin, "workspace": member.workspaceId,
                            "member": member.memberId, "notice": tap.id], in: nil, contentWorld: .page)
            // The matching work-system:open-notification event acknowledges
            // the lookup. A document that is still loading keeps the tap.
            if accepted as? Bool != true { self.activation.retry(tap) }
        }
    }
}
