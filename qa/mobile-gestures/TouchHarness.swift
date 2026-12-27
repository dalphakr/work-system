import UIKit

@main
final class TouchApp: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Study", sessionRole: session.role)
        config.delegateClass = TouchScene.self
        return config
    }
}

// This isolated fixture has synthetic tab buttons and a read-only table.
// Keep input delivery separate from the selected-state readout.
final class StudyWindow: UIWindow {
    private var log = [[String:Any]]()
    override func sendEvent(_ event: UIEvent) {
        super.sendEvent(event)
        guard event.type == .touches, let touch = event.allTouches?.first,
              touch.phase == .began || touch.phase == .ended || touch.phase == .cancelled else { return }
        let location=touch.location(in:self)
        guard let controller=rootViewController as? UITabBarController else { return }
        let now=Date().timeIntervalSince1970
        let row:[String:Any] = ["time":now,"phase":touch.phase.rawValue,"x":location.x,"y":location.y,"selected":controller.selectedIndex]
        log.append(row)
        let snapshot=log
        let run=ProcessInfo.processInfo.environment["TOUCH_CASE"] ?? "none"
        DispatchQueue.main.async {
            let output=FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0].appendingPathComponent(run+"-events.json")
            try? JSONSerialization.data(withJSONObject:snapshot,options:.sortedKeys).write(to:output,options:.atomic)
        }
    }
}

final class TouchScene: UIResponder, UIWindowSceneDelegate, UITabBarControllerDelegate {
    func tabBarController(_ controller: UITabBarController, didSelect viewController: UIViewController) {
        (controller as? TabStudy)?.applyBadges()
    }
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let run = ProcessInfo.processInfo.environment["TOUCH_CASE"] ?? "base"
        let primary = run == "counts"
        let settings = run.hasPrefix("F")
        let screen = TabStudy(variant: primary ? "count-9" : "count-9-busy", section: settings ? 3 : 0, unread: true)
        screen.delegate = self
        if run == "F3" {
            screen.traitOverrides.preferredContentSizeCategory = .extraExtraLarge
        } else if settings {
            screen.traitOverrides.preferredContentSizeCategory = .large
        }
        let window = StudyWindow(windowScene: scene)
        self.window = window
        window.overrideUserInterfaceStyle = run == "F3" || run == "dark" ? .dark : .light
        window.rootViewController = screen
        window.makeKeyAndVisible()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.42) {
            if run == "F2" || run == "F3" { screen.showScrolledContent() }
            let facts: [String:Any] = [
                "case": run, "reduced": UIAccessibility.isReduceTransparencyEnabled,
                "system": UIApplication.shared.preferredContentSizeCategory.rawValue,
                "root": screen.traitCollection.preferredContentSizeCategory.rawValue,
                "effective": screen.tabBar.traitCollection.preferredContentSizeCategory.rawValue,
                "counts": screen.unreadCounts,
                "badges": screen.badgeValues.map { $0 ?? "" },
                "values": screen.spokenValues.map { $0 ?? "" },
                "time": Date().timeIntervalSince1970,
            ]
            let path = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            let url = path.appendingPathComponent("\(run)-traits.json")
            try? JSONSerialization.data(withJSONObject:facts, options:.sortedKeys).write(to:url, options:.atomic)
        }
    }
}
