import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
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
        let window = UIWindow(windowScene: scene)
        let controller = WorkspaceController()
        window.rootViewController = controller
        self.window = window
        self.controller = controller
        window.makeKeyAndVisible()
    }

    func sceneDidEnterBackground(_ scene: UIScene) { controller?.pause() }
    func sceneWillEnterForeground(_ scene: UIScene) { controller?.resume() }
    func sceneDidDisconnect(_ scene: UIScene) { controller?.disconnect() }
}
