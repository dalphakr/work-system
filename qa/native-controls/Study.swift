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
    private let additive: [(Int, Bool, Bool, UIContentSizeCategory, Bool, Bool, Bool)] = [
        // Section, unread, dark, text, bold, increased contrast, scrolled content
        (4, true, true, .large, false, false, false),
        (1, false, false, .large, false, false, false),
        (2, false, true, .large, false, false, false),
        (4, false, true, .large, false, false, false),
        (3, true, false, .large, true, false, false),
        (0, true, true, .extraExtraLarge, false, false, false),
        (2, true, false, .accessibilityMedium, false, false, false),
        (2, true, true, .accessibilityLarge, false, false, false),
        (3, true, false, .accessibilityExtraLarge, false, false, false),
        (3, true, true, .accessibilityExtraExtraLarge, true, false, false),
        (0, true, false, .accessibilityExtraExtraExtraLarge, true, true, true),
        (3, true, true, .large, false, true, false),
        (0, true, false, .large, false, false, true),
        (0, true, true, .large, false, false, true)
    ]
    private struct Frame {
        var code: String
        var name: String = "count-9-busy"
        var section: Int
        var dark: Bool
        var unread: Bool = true
        var size: UIContentSizeCategory = .large
        var bold = false
        var contrast = false
        var scroll = false
        var dynamic = false
        var select = false
        var rotate = false
        var counts = ""
        var useSystemSize = false
    }
    private var entries: [Frame] = []
    private var interaction = ""
    private var landscapeError = ""
    private let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-Reduced") {
            if UIAccessibility.isReduceTransparencyEnabled {
                entries = [Frame(code:"F1",section:3,dark:false),
                           Frame(code:"F2",section:3,dark:false,scroll:true),
                           Frame(code:"F3",section:3,dark:true,size:.extraExtraLarge,scroll:true)]
            }
        } else if let sample = args.first(where: { $0.hasPrefix("-AXRun") }) {
            entries = [Frame(code: "G" + String(sample.suffix(1)), section: 2, dark: false, useSystemSize:true)]
        } else {
            matrix()
        }
        present()
    }

    private func matrix() {
        let primary = "count-9"
        for (n, section) in [0, 1, 2].enumerated() {
            entries.append(Frame(code:"A" + String(n+1), name:primary, section:section,dark:false))
        }
        entries += [Frame(code:"A4",name:primary,section:3,dark:true),
                    Frame(code:"A5",name:primary,section:3,dark:true,size:.accessibilityExtraExtraExtraLarge,bold:true,dynamic:true),
                    Frame(code:"A7",name:"dot-small",section:2,dark:false),
                    Frame(code:"A8",name:"dot-small",section:3,dark:true)]
        for (n, section) in [3, 0, 1, 2, 4].enumerated() {
            entries.append(Frame(code:"B" + String(n+14), section:section,dark:false,unread:section != 3))
        }
        entries += [Frame(code:"B19",section:3,dark:true),Frame(code:"B20",section:0,dark:true,unread:false)]
        let changed: [(Int,Bool,Bool)] = [(3,true,false),(0,true,true),(1,true,true),(2,true,true),(0,false,false),(3,false,true)]
        for (n,s) in changed.enumerated() {
            entries.append(Frame(code:"B" + String(n+40),section:s.0,dark:s.2,unread:s.1,dynamic:true))
        }
        entries += [Frame(code:"B56",section:0,dark:false,size:.accessibilityExtraExtraExtraLarge,bold:true,dynamic:true),
                    Frame(code:"B57",section:3,dark:true,size:.accessibilityExtraExtraExtraLarge,bold:true,dynamic:true)]
        for (n,s) in additive.enumerated() {
            entries.append(Frame(code:"B"+String(n+88),section:s.0,dark:s.2,unread:s.1,size:s.3,bold:s.4,contrast:s.5,scroll:s.6,dynamic:true))
        }
        for (n, section) in [0, 1, 2, 3, 0, 0, 1, 2, 3].enumerated() {
            entries.append(Frame(code:"C" + String(n+5),section:section,dark:n>=5,select:n != 0 && n != 5))
        }
        entries += [Frame(code:"C14",section:2,dark:false,bold:true,contrast:true),
                    Frame(code:"C15",section:3,dark:true,bold:true,contrast:true)]
        let series: [(Int,Int,Bool,[String])] = [
            (1,2,false,["read","one","nine","ten","mixed-low","mixed-high","busy","edge","read"]),
            (10,3,true,["few","nine","ten","busy","read"]),
            (15,0,false,["no-channels","busy"]),
            (17,1,false,["nine","ten","busy"])]
        for (start, section, dark, sets) in series {
            for (n, counts) in sets.enumerated() {
                entries.append(Frame(code:"D"+String(start+n),name:primary,section:section,dark:dark,unread:false,
                                     size:start==17 ? .accessibilityExtraExtraExtraLarge : .large,
                                     bold:start==17,select:n>0,counts:counts))
            }
        }
        for (k,variant) in ["count-9-plus-busy","open-clear-busy"].enumerated(){
            for (n,section) in [1,2,3,2,3,3].enumerated(){
                entries.append(Frame(code:"E"+String(k*7+n+1),name:variant,section:section,dark:n==3 || n==4,
                                     size:n==5 ? .accessibilityExtraExtraExtraLarge : .large, bold:n==5))
            }
        }
        // Run rotated scenes last so the portrait comparisons have the same orientation.
        entries += [Frame(code:"A6",name:primary,section:3,dark:false,rotate:true),
                    Frame(code:"C1",section:3,dark:false,rotate:true),
                    Frame(code:"C2",section:3,dark:true,rotate:true),
                    Frame(code:"C3",section:1,dark:false,rotate:true),
                    Frame(code:"C4",section:2,dark:false,rotate:true),
                    Frame(code:"E7",name:"count-9-plus-busy",section:3,dark:false,rotate:true),
                    Frame(code:"E14",name:"open-clear-busy",section:3,dark:false,rotate:true)]
        precondition(entries.count == 85)
    }

    private func present() {
        guard index < entries.count else {
            try? Data("complete".utf8).write(to:base.appendingPathComponent("done"),options:.atomic)
            return
        }
        let item = entries[index]
        interaction = ""
        landscapeError = ""
        if item.select, let controller {
            if item.counts.isEmpty {
                interaction = "select-from-" + String(controller.selectedIndex)
                controller.selectedIndex = item.section
            } else {
                interaction = "counts-" + item.counts
                controller.setCounts(named: item.counts)
            }
            DispatchQueue.main.asyncAfter(deadline:.now()+1) { [weak self] in self?.markFrame() }
            return
        }
        let selected = TabStudy(variant:item.name, section:item.section, unread:item.unread)
        if item.size != .large { selected.traitOverrides.preferredContentSizeCategory = item.size }
        if item.bold { selected.traitOverrides.legibilityWeight = .bold }
        if item.contrast { selected.traitOverrides.accessibilityContrast = .high }
        controller = selected
        window?.overrideUserInterfaceStyle = item.dark ? .dark : .light
        window?.rootViewController = selected
        window?.makeKeyAndVisible()
        guard ProcessInfo.processInfo.arguments.contains("-CollectSamples") else { return }
        if item.rotate {
            interaction = "landscape"
            window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) { [weak self] error in
                self?.landscapeError = error.localizedDescription
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.7) { [weak self] in self?.markFrame() }
            return
        }
        if item.dynamic {
            selected.setUnread(!item.unread)
            DispatchQueue.main.asyncAfter(deadline:.now()+0.1) { selected.setUnread(item.unread) }
        }
        if !item.counts.isEmpty {
            interaction = "counts-start-" + item.counts
            DispatchQueue.main.asyncAfter(deadline:.now()+0.15) { selected.setCounts(named:item.counts) }
        }
        if item.scroll {
            DispatchQueue.main.asyncAfter(deadline:.now()+0.22) { selected.showScrolledContent() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now()+0.85) { [weak self] in self?.markFrame() }
    }

    private func markFrame() {
        guard let controller, let window else { return }
        let item = entries[index]
        let mode = item.dark ? "dark" : "light"
        let name = item.code + "-" + "\(mode)-\(item.section)"
        let screen = window.windowScene?.screen
        let badgeValues = controller.badgeValues.map { $0 ?? "<none>" }
        let report: [String: Any] = [
            "id": name, "variant": item.name, "section": item.section, "unread": controller.unreadCounts.contains(where: { $0 != 0 }),
            "code": item.code, "countSet": item.counts, "unreadCounts": controller.unreadCounts,
            "spokenValues": controller.spokenValues.map { $0 ?? "<none>" },
            "systemSize": UIApplication.shared.preferredContentSizeCategory.rawValue,
            "requestedSize": item.size.rawValue,
            "rootSize": controller.traitCollection.preferredContentSizeCategory.rawValue,
            "reduced": UIAccessibility.isReduceTransparencyEnabled,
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
            "accessibilityStudy": item.bold || item.contrast || item.size != .large || item.useSystemSize,
            "extended": item.dynamic || item.scroll || !interaction.isEmpty,
            "contrast": controller.tabBar.traitCollection.accessibilityContrast == .high,
            "interaction": interaction,
            "landscapeError": landscapeError,
            "scrolled": item.scroll,
            "selectedImages": controller.tabBar.items?.map { String(describing: $0.selectedImage?.size) } ?? [],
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
