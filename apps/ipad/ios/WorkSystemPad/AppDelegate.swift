import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = TabletNotices.shared
        BackgroundNotices.shared.register()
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

    func sceneWillResignActive(_ scene: UIScene) { TabletNotices.shared.prepareForBackground() }
    func sceneDidEnterBackground(_ scene: UIScene) {
        controller?.pause()
        BackgroundNotices.shared.enterBackground()
    }
    func sceneWillEnterForeground(_ scene: UIScene) {
        BackgroundNotices.shared.cancel()
        controller?.resume()
        TabletNotices.shared.reconcile()
    }
    func sceneDidBecomeActive(_ scene: UIScene) { BackgroundNotices.shared.cancel() }
    func sceneDidDisconnect(_ scene: UIScene) { controller?.disconnect() }
}
