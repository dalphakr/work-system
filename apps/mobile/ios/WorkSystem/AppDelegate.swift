import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        Task { try? await RoomVault.shared.sweep() }
        UNUserNotificationCenter.current().delegate = ApplePush.shared
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        WorkspaceSession.shared.push.registered(token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        let failure = error as NSError
        // Missing entitlement or a simulator without APNs support.
        let unavailable = failure.domain == NSCocoaErrorDomain && [3000, 3010].contains(failure.code)
        WorkspaceSession.shared.push.registrationFailed(unavailable: unavailable)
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
    private var controller: WorkspaceController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        if let response = options.notificationResponse, let tap = ApplePush.tap(response) {
            WorkspaceSession.shared.push.tapped(tap)
        }
        let window = UIWindow(windowScene: scene)
        let controller = WorkspaceController()
        window.rootViewController = controller
        self.window = window
        self.controller = controller
        window.makeKeyAndVisible()
    }

    func sceneDidBecomeActive(_ scene: UIScene) { WorkspaceSession.shared.push.becameActive() }
    func sceneDidEnterBackground(_ scene: UIScene) { controller?.pause() }
    func sceneWillEnterForeground(_ scene: UIScene) { controller?.resume() }
    func sceneDidDisconnect(_ scene: UIScene) { controller?.disconnect() }
}
