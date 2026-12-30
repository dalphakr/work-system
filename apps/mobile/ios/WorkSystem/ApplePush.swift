import UserNotifications
#if os(iOS)
import UIKit
#endif

extension PushPresentation {
    var options: UNNotificationPresentationOptions {
        switch self {
        case .suppress: return []
        case .silent: return [.banner, .list]
        case .sound: return [.banner, .list, .sound]
        }
    }
}

@MainActor
final class ApplePush: NSObject, UNUserNotificationCenterDelegate, PushDevice {
    static let shared = ApplePush()

    func permission() async -> PushPermission {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined: return .prompt
        case .authorized, .provisional: break
        #if os(iOS)
        case .ephemeral: break
        #endif
        default: return .denied
        }
        return settings.alertSetting == .enabled || settings.notificationCenterSetting == .enabled ||
            settings.lockScreenSetting == .enabled ? .allowed : .denied
    }

    func authorize() async throws -> PushPermission {
        guard try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        else { return .denied }
        return await permission()
    }

    var isActive: Bool {
        #if os(iOS)
        UIApplication.shared.applicationState == .active
        #else
        false
        #endif
    }

    func settings() async -> Bool {
        #if os(iOS)
        guard let url = URL(string: UIApplication.openNotificationSettingsURLString) else { return false }
        return await UIApplication.shared.open(url)
        #else
        return false
        #endif
    }

    func register() {
        #if os(iOS)
        UIApplication.shared.registerForRemoteNotifications()
        #endif
    }

    func unregister() {
        #if os(iOS)
        UIApplication.shared.unregisterForRemoteNotifications()
        #endif
    }

    func clearDelivered() {
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }

    private nonisolated static func remote(_ request: UNNotificationRequest) -> PushTap? {
        guard request.trigger is UNPushNotificationTrigger else { return nil }
        return PushTap(request.content.userInfo)
    }

    func deliveredTaps() async -> [PushTap] {
        let notices = await UNUserNotificationCenter.current().deliveredNotifications()
        return notices.compactMap { Self.remote($0.request) }
    }

    func removeDelivered(binding: String, ids: Set<String>) async {
        let center = UNUserNotificationCenter.current()
        let notices = await center.deliveredNotifications()
        let identifiers = notices.compactMap { notification -> String? in
            let request = notification.request
            guard let tap = Self.remote(request), tap.binding == binding, ids.contains(tap.id) else { return nil }
            return request.identifier
        }
        if !identifiers.isEmpty { center.removeDeliveredNotifications(withIdentifiers: identifiers) }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                           willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let request = notification.request
        let content = request.content
        guard request.trigger is UNPushNotificationTrigger,
              let notice = ForegroundPush(payload: content.userInfo, title: content.title,
                                          subtitle: content.subtitle, body: content.body,
                                          hasAttachments: !content.attachments.isEmpty,
                                          sound: content.sound != nil) else { return [] }
        let decision = await WorkspaceSession.shared.push.presentation(for: notice)
        return decision.options
    }

    nonisolated static func tap(_ response: UNNotificationResponse) -> PushTap? {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return nil }
        return remote(response.notification.request)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                           didReceive response: UNNotificationResponse) async {
        if let tap = Self.tap(response) { await WorkspaceSession.shared.push.tapped(tap) }
    }
}
