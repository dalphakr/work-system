import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = TabletNotices.shared
        BackgroundNotices.shared.register()
        NotificationCenter.default.addObserver(self, selector: #selector(timeZoneChanged(_:)),
                                               name: .NSSystemTimeZoneDidChange, object: nil)
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        TabletNotices.shared.push.received(token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        TabletNotices.shared.push.registrationFailed(error)
    }

    @objc private nonisolated func timeZoneChanged(_ notification: Notification) {
        Task { @MainActor in await TabletNotices.shared.sync() }
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        TabletNotices.shared.resumeNotices()
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Workspace", sessionRole: session.role)
        configuration.delegateClass = WorkspaceScene.self
        return configuration
    }
}

final class WorkspaceScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var controller: PadController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let controller = PadController()
        window.rootViewController = controller
        self.window = window
        self.controller = controller
        if let response = options.notificationResponse { TabletNotices.shared.receive(response) }
        if let url = options.urlContexts.first?.url { controller.receive(url) }
        window.makeKeyAndVisible()
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url { controller?.receive(url) }
    }

    func sceneWillResignActive(_ scene: UIScene) {
        controller?.resignActive()
        TabletNotices.shared.prepareForBackground()
    }
    func sceneDidEnterBackground(_ scene: UIScene) {
        controller?.pause()
        BackgroundNotices.shared.enterBackground()
    }
    func sceneWillEnterForeground(_ scene: UIScene) {
        TabletNotices.shared.enterForeground()
        controller?.resume()
    }
    func sceneDidBecomeActive(_ scene: UIScene) {
        BackgroundNotices.shared.cancel()
        controller?.becameActive()
        TabletNotices.shared.resumeNotices()
    }
    func sceneDidDisconnect(_ scene: UIScene) { controller?.disconnect() }
}
