import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = TabletNotices.shared
        return true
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
        window.makeKeyAndVisible()
    }

    func sceneDidEnterBackground(_ scene: UIScene) { controller?.pause() }
    func sceneWillEnterForeground(_ scene: UIScene) { controller?.resume() }
    func sceneDidDisconnect(_ scene: UIScene) { controller?.disconnect() }
}
