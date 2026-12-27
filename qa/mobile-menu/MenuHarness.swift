import UIKit

@main
final class StudyApp: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Menu", sessionRole: session.role)
        config.delegateClass = StudyScene.self
        return config
    }
}

final class StudyScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        self.window = window
        let tabs = TabStudy(variant:"dots",section:0,unread:true)
        window.rootViewController = tabs
        window.makeKeyAndVisible()
        let step = ProcessInfo.processInfo.environment["MENU_CASE"] ?? "unknown"
        DispatchQueue.main.asyncAfter(deadline:.now()+0.5) {
            let t = window.traitCollection
            let status:[String:Any] = [
                "step":step,
                "dark":t.userInterfaceStyle == .dark,
                "rootSize":tabs.traitCollection.preferredContentSizeCategory.rawValue,
                "systemSize":UIApplication.shared.preferredContentSizeCategory.rawValue,
                "body":UIFont.preferredFont(forTextStyle:.body,compatibleWith:t).pointSize,
                "width":window.bounds.width, "height":window.bounds.height,
                "safe":[window.safeAreaInsets.top,window.safeAreaInsets.right,window.safeAreaInsets.bottom,window.safeAreaInsets.left],
            ]
            let directory=FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]
            try? JSONSerialization.data(withJSONObject: status, options:.sortedKeys)
                .write(to:directory.appendingPathComponent(step+"-menu.json"),options:.atomic)
        }
    }
}
