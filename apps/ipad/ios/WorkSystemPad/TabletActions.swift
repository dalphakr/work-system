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
    private weak var owner: PadController?
    private var pending: (String,String)?

    private func status() async -> String {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .ephemeral, .provisional: return "granted"
        case .notDetermined: return "not-determined"
        default: return "denied"
        }
    }

    private func key(_ registration:PadRegistration) throws -> String {
        guard let active = registration.account else { throw PadFailure.denied }
        return digest(try padJSON([registration.origin,active.workspaceId,active.memberId]))
    }

    func perform(_ action:String, values:PadObject, session: PadSession, owner: PadController) async throws -> Any {
        let center = UNUserNotificationCenter.current()
        switch action {
        case "notices.status": return await status()
        case "notices.permission":
            _ = try await center.requestAuthorization(options:[.alert,.badge,.sound])
            return await status()
        case "notices.settings":
            if let url = URL(string:UIApplication.openNotificationSettingsURLString) {
                return await UIApplication.shared.open(url)
            }
            return false
        case "notices.stop":
            if self.owner === owner {
                account = nil
                self.owner = nil
                center.removeAllPendingNotificationRequests()
                center.removeAllDeliveredNotifications()
                try? await center.setBadgeCount(0)
            }
            return true
        default: break
        }
        let active = try await session.authenticated()
        let identity = try key(active)
        if action == "notices.start" {
            guard active.account?.memberId == values["accountId"] as? String else { throw PadFailure.denied }
            self.account = identity
            self.owner = owner
            if let pending, pending.0 == identity { await activate(pending.0, pending.1) }
            return await status()
        }
        guard account == identity, self.owner === owner else { throw PadFailure.denied }
        switch action {
        case "notices.badge":
            guard let number = values["count"] as? Int, number >= 0 else { throw PadFailure.badRequest }
            if await status() == "granted", account == identity { try await center.setBadgeCount(number) }
        case "notices.remove":
            guard let ids = values["ids"] as? [String] else { throw PadFailure.badRequest }
            let list = ids.map { identity + "." + $0 }
            center.removePendingNotificationRequests(withIdentifiers:list)
            center.removeDeliveredNotifications(withIdentifiers:list)
        case "notices.deliver":
            guard let notice = values["note"] as? PadObject, notice["enabled"] as? Bool == true,
                  notice["visible"] as? Bool == false, let id = notice["id"] as? String, !id.isEmpty,
                  let kind = notice["kind"] as? String,
                  notice["muted"] as? Bool == false || ["mention","agent_run"].contains(kind),
                  await status() == "granted", account == identity else { return false }
            let content = UNMutableNotificationContent()
            if notice["previews"] as? Bool == true {
                let actor = notice["actorName"] as? String ?? "Work System"
                let location = notice["location"] as? String ?? ""
                content.title = String((notice["direct"] as? Bool == true || location.isEmpty ?
                    actor : actor + " in " + location).prefix(120))
                let body = notice["plainText"] as? String ?? notice["sentence"] as? String ?? ""
                content.body = String(body.prefix(140))
            } else {
                content.title = "Work System"
                content.body = "You have a new notification."
            }
            if notice["sound"] as? Bool == true { content.sound = .default }
            content.userInfo = ["account":identity,"noticeId":id]
            try await center.add(UNNotificationRequest(identifier:identity + "." + id,content:content,trigger:nil))
        default: throw PadFailure.badRequest
        }
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
            willPresent notification: UNNotification,
            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner,.list,.sound,.badge])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                    withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        if let scope = info["account"] as? String, let id = info["noticeId"] as? String {
            Task { @MainActor in await self.activate(scope,id) }
        }
        completionHandler()
    }

    private func activate(_ scope:String,_ id:String) async {
        guard account == scope, let owner, let web = owner.browser, owner.allows(web.url) else {
            pending = (scope,id)
            return
        }
        pending = nil
        _ = try? await web.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('work-system:ipad-notice',{detail:notice}))",
            arguments:["notice":id],in:nil,contentWorld:.page)
    }
}
