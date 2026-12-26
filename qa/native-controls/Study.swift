import UIKit

@main
final class StudyApp: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let value = UISceneConfiguration(name: "Study", sessionRole: session.role)
        value.delegateClass = StudyScene.self
        return value
    }
}

/// This disposable simulator target collects real UIKit design comparisons.
/// Nothing in this target is linked into Work System.
final class StudyScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var controller: TabStudy?
    private var index = 0
    private var entries = [(name: String, section: Int, unread: Bool, dark: Bool)]()
    private var updateStart = 0
    private var largeStart = 0
    private let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
        for name in TabStudy.variants {
            for section in [3, 0, 1, 2, 4] {
                entries.append((name, section, section != 3, false))
            }
            entries.append((name, 3, true, true))
            entries.append((name, 0, false, true))
        }
        updateStart = entries.count
        for name in TabStudy.variants {
            entries.append((name, 3, true, false))
            entries.append((name, 0, true, true))
            entries.append((name, 1, true, true))
            entries.append((name, 2, true, true))
            entries.append((name, 0, false, false))
            entries.append((name, 3, false, true))
        }
        largeStart = entries.count
        for name in TabStudy.variants {
            entries.append((name, 0, true, false))
            entries.append((name, 3, true, true))
        }
        present()
    }

    private func present() {
        guard index < entries.count else {
            try? Data("complete".utf8).write(to: base.appendingPathComponent("done"), options: .atomic)
            return
        }
        let item = entries[index]
        let selected = TabStudy(variant: item.name, section: item.section, unread: item.unread)
        if index >= largeStart {
            selected.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
            selected.traitOverrides.legibilityWeight = .bold
        }
        controller = selected
        window?.overrideUserInterfaceStyle = item.dark ? .dark : .light
        window?.rootViewController = selected
        window?.makeKeyAndVisible()
        guard ProcessInfo.processInfo.arguments.contains("-CollectSamples") else { return }
        if index >= updateStart {
            selected.setUnread(!item.unread)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                selected.setUnread(item.unread)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.85) { [weak self] in self?.markFrame() }
    }

    private func markFrame() {
        guard let controller, let window else { return }
        let item = entries[index]
        let mode = item.dark ? "dark" : "light"
        let name = String(format: "%02d-", index) + "\(mode)-\(item.section)"
        let screen = window.windowScene?.screen
        let badgeValues = controller.badgeValues.map { $0 ?? "<none>" }
        let report: [String: Any] = [
            "id": name, "variant": item.name, "section": item.section, "unread": item.unread,
            "mode": mode, "screen": String(describing: window.bounds),
            "bar": String(describing: controller.tabBar.convert(controller.tabBar.bounds, to: window)),
            "scale": screen?.scale ?? 0,
            "selected": controller.selectedIndex,
            "badges": badgeValues,
            "indicators": controller.indicators.map { $0 ?? "<none>" },
            "images": controller.tabBar.items?.map { String(describing: $0.image?.size) } ?? [],
            "accessibilityValues": controller.tabBar.items?.map { $0.accessibilityValue ?? "" } ?? [],
            "sizeCategory": controller.tabBar.traitCollection.preferredContentSizeCategory.rawValue,
            "bold": controller.tabBar.traitCollection.legibilityWeight == .bold,
            "accessibilityStudy": index >= largeStart,
            "items": controller.tabBar.items?.map { $0.accessibilityLabel ?? $0.title ?? "" } ?? []
        ]
        do {
            let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])
            try data.write(to: base.appendingPathComponent(name + ".json"), options: .atomic)
            try Data(name.utf8).write(to: base.appendingPathComponent("ready"), options: .atomic)
        } catch { return }
        advance()
    }

    private func advance() {
        let path = base.appendingPathComponent("advance")
        if FileManager.default.fileExists(atPath: path.path) {
            try? FileManager.default.removeItem(at: path)
            index += 1
            present()
        } else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.advance() }
        }
    }
}
