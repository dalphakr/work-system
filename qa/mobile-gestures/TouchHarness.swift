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
    private var changes = [[String:Any]]()
    private var lastKey = ""
    private var link: CADisplayLink?
    private let run = ProcessInfo.processInfo.environment["TOUCH_CASE"] ?? "none"
    private let folder = FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]

    func recordTransitions() {
        link = CADisplayLink(target:self,selector:#selector(observeDisplay))
        link?.add(to:.main,forMode:.common)
    }

    @objc private func observeDisplay() {
        guard let root = rootViewController as? TabStudy else { return }
        let chosen = root.selectedIndex
        let dark = root.traitCollection.userInterfaceStyle == .dark
        let reduced = UIAccessibility.isReduceTransparencyEnabled
        let key = "\(chosen)/\(dark)/\(reduced)/\(root.layoutName)/\(root.markStyleName)/\(root.edgeName)"
        guard key != lastKey else { return }
        lastKey = key
        let badges = root.badgeValues.map { $0 ?? "" }
        let values = root.spokenValues.map { $0 ?? "" }
        let entry: [String: Any] = [
            "time": Date().timeIntervalSince1970, "selected":chosen, "layout":root.layoutName, "style":root.markStyleName, "edge":root.edgeName,
            "dark":dark, "reduced":reduced, "badges":badges, "spokenValues":values,
            "indicators":root.indicators.map { $0 ?? "" },
        ]
        changes.append(entry)
        let output=folder.appendingPathComponent(run+"-transitions.json")
        let copy=changes
        DispatchQueue.main.async {
            try? JSONSerialization.data(withJSONObject:copy,options:.sortedKeys).write(to:output,options:.atomic)
        }
    }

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
        DispatchQueue.main.async {
            let output=self.folder.appendingPathComponent(self.run+"-events.json")
            try? JSONSerialization.data(withJSONObject:snapshot,options:.sortedKeys).write(to:output,options:.atomic)
        }
    }
}

final class TouchScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let run = ProcessInfo.processInfo.environment["TOUCH_CASE"] ?? "base"
        let primary = run == "counts"
        let settings = run.hasPrefix("F")
        let glass = run == "F4" || run == "F5"
        let comparison = run == "hide" || run == "hideDark"
        let variant = primary ? "count-9" : (glass ? "dots-glass" : (comparison ? "dots-hide-open" : "dots"))
        let screen = TabStudy(variant: variant, section: run == "F1" ? 3 : 0, unread: true)
        if run == "F3" || run == "F5" {
            screen.traitOverrides.preferredContentSizeCategory = .extraExtraLarge
        } else if settings {
            screen.traitOverrides.preferredContentSizeCategory = .large
        }
        let window = StudyWindow(windowScene: scene)
        self.window = window
        if run != "system" {
            window.overrideUserInterfaceStyle = run == "F3" || run == "F5" || run == "dark" || run == "hideDark" ? .dark : .light
        }
        window.rootViewController = screen
        window.makeKeyAndVisible()
        window.recordTransitions()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.42) {
            let behind = settings && run != "F1"
            let natural = behind ? screen.showContentBehindMarks() : false
            let facts: [String:Any] = [
                "case": run, "variant": variant, "selected":screen.selectedIndex,
                "layout":screen.layoutName, "indicators":screen.indicators.map { $0 ?? "" },
                "behind":behind, "natural":natural, "reduced": UIAccessibility.isReduceTransparencyEnabled,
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
