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

/// This disposable simulator target collects real UIKit design comparisons for tab bar study v9.
/// Nothing in this target is linked into Work System.
final class StudyScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var controller: TabStudy?
    private var entries: [StudyFrame] = []
    private var index = 0
    /// main, reduced, contrast, contrast-landscape, or ax1 to ax5.
    private var run = "main"
    private var interaction = ""
    private var landscapeError = ""
    private var behindNatural: Bool?
    private let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]

    private static let sizes: [String: UIContentSizeCategory] = [
        "L": .large,
        "XXL": .extraExtraLarge,
        "AX1": .accessibilityMedium,
        "AX2": .accessibilityLarge,
        "AX3": .accessibilityExtraLarge,
        "AX4": .accessibilityExtraExtraLarge,
        "AX5": .accessibilityExtraExtraExtraLarge,
    ]

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-Reduced") {
            run = "reduced"
            if UIAccessibility.isReduceTransparencyEnabled {
                entries = StudyMatrix.reduced()
            }
        } else if args.contains("-Contrast") || args.contains("-ContrastLandscape") {
            let landscape = args.contains("-ContrastLandscape")
            run = landscape ? "contrast-landscape" : "contrast"
            if UIAccessibility.isDarkerSystemColorsEnabled {
                entries = StudyMatrix.contrast(landscape: landscape)
            }
        } else if let sample = args.first(where: { $0.hasPrefix("-AXRun") }), let step = Int(sample.suffix(1)) {
            run = "ax" + String(step)
            entries = StudyMatrix.accessibility(step: step)
        } else {
            entries = StudyMatrix.main()
        }
        present()
    }

    private func present() {
        guard index < entries.count else {
            try? Data("complete".utf8).write(to: base.appendingPathComponent("done"), options: .atomic)
            return
        }
        let item = entries[index]
        interaction = ""
        landscapeError = ""
        behindNatural = nil
        if item.select, let controller {
            if item.counts.isEmpty {
                interaction = "select-from-" + String(controller.selectedIndex)
                controller.selectedIndex = item.section
            } else {
                interaction = "counts-" + item.counts
                controller.setCounts(named: item.counts)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.markFrame() }
            return
        }
        let selected = TabStudy(variant: item.variant, section: item.section, unread: item.unread)
        let size = Self.sizes[item.size] ?? .large
        if size != .large { selected.traitOverrides.preferredContentSizeCategory = size }
        if item.bold { selected.traitOverrides.legibilityWeight = .bold }
        if item.contrast { selected.traitOverrides.accessibilityContrast = .high }
        controller = selected
        window?.overrideUserInterfaceStyle = item.dark ? .dark : .light
        window?.rootViewController = selected
        window?.makeKeyAndVisible()
        guard ProcessInfo.processInfo.arguments.contains("-CollectSamples") else { return }
        var settle = 0.85
        if item.rotate {
            interaction = "landscape"
            window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) { [weak self] error in
                self?.landscapeError = error.localizedDescription
            }
            settle = 1.7
        }
        if !item.counts.isEmpty {
            interaction = "counts-start-" + item.counts
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { selected.setCounts(named: item.counts) }
        }
        if item.scroll {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) { selected.showScrolledContent() }
        }
        if item.behind {
            // After the first layout, or after the rotation has settled.
            let start = item.rotate ? 1.3 : 0.4
            DispatchQueue.main.asyncAfter(deadline: .now() + start) { [weak self] in
                self?.behindNatural = selected.showContentBehindMarks()
            }
            settle = start + 0.7
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + settle) { [weak self] in self?.markFrame() }
    }

    private func markFrame() {
        guard let controller, let window else { return }
        let item = entries[index]
        let mode = item.dark ? "dark" : "light"
        let name = item.code + "-" + "\(mode)-\(item.section)"
        let screen = window.windowScene?.screen
        let counts = controller.unreadCounts
        let expected = StudyMatrix.expected(variant: item.variant, channels: counts[0] != 0, messages: counts[1],
                                            activity: counts[2], selected: controller.selectedIndex)
        var offset: CGFloat = 0
        if let navigation = controller.selectedViewController as? UINavigationController,
           let list = navigation.topViewController as? UITableViewController {
            offset = list.tableView.contentOffset.y
        }
        let report: [String: Any] = [
            "id": name, "variant": item.variant, "section": item.section, "unread": counts.contains(where: { $0 != 0 }),
            "code": item.code, "countSet": item.counts, "unreadCounts": counts,
            "run": run, "index": index, "planned": entries.count,
            "expected": expected,
            "layout": controller.layoutName,
            "behind": item.behind,
            "behindNatural": behindNatural.map { $0 ? "yes" : "no" } ?? "",
            "offset": Double(offset),
            "spokenValues": controller.spokenValues.map { $0 ?? "<none>" },
            "systemSize": UIApplication.shared.preferredContentSizeCategory.rawValue,
            "requestedSize": (Self.sizes[item.size] ?? .large).rawValue,
            "rootSize": controller.traitCollection.preferredContentSizeCategory.rawValue,
            "reduced": UIAccessibility.isReduceTransparencyEnabled,
            "systemContrast": UIAccessibility.isDarkerSystemColorsEnabled,
            "mode": mode, "screen": String(describing: window.bounds),
            "bar": String(describing: controller.tabBar.convert(controller.tabBar.bounds, to: window)),
            "scale": screen?.scale ?? 0,
            "selected": controller.selectedIndex,
            "badges": controller.badgeValues.map { $0 ?? "<none>" },
            "indicators": controller.indicators.map { $0 ?? "<none>" },
            "images": controller.tabBar.items?.map { String(describing: $0.image?.size) } ?? [],
            "accessibilityValues": controller.tabBar.items?.map { $0.accessibilityValue ?? "" } ?? [],
            "sizeCategory": controller.tabBar.traitCollection.preferredContentSizeCategory.rawValue,
            "bold": controller.tabBar.traitCollection.legibilityWeight == .bold,
            "accessibilityStudy": item.bold || item.contrast || item.size != "L" || item.useSystemSize,
            "extended": item.scroll || item.behind || !interaction.isEmpty,
            "contrast": controller.tabBar.traitCollection.accessibilityContrast == .high,
            "interaction": interaction,
            "landscapeError": landscapeError,
            "scrolled": item.scroll,
            "selectedImages": controller.tabBar.items?.map { String(describing: $0.selectedImage?.size) } ?? [],
            "items": controller.tabBar.items?.map { $0.accessibilityLabel ?? $0.title ?? "" } ?? [],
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

// MARK: matrix-begin (pure Swift, no UIKit. preflight.sh runs this section on the Mac)

/// One captured state. A frame with select continues the bar of the frame before it. Every other frame starts a new bar.
struct StudyFrame {
    var code: String
    var variant = "dots"
    /// The open tab: 0 Home, 1 DMs, 2 Activity, 3 Files, 4 Data.
    var section: Int
    var dark = false
    var unread = true
    /// L, XXL or AX1 to AX5, applied as a trait override on the tab bar controller.
    var size = "L"
    var bold = false
    var contrast = false
    /// Scrolls the list a fixed distance after the bar is on screen.
    var scroll = false
    /// Puts the first text line of an unread row exactly behind the marks.
    var behind = false
    /// Continues the previous frame. It opens section, or applies counts when counts is set.
    var select = false
    var rotate = false
    /// A TabStudy.countSets name, applied after the bar is on screen.
    var counts = ""
    /// Leaves the text size to the simulator's own setting.
    var useSystemSize = false
}

enum StudyMatrix {
    /// The 110 frames of a normal launch. Landscape runs last so every portrait frame is captured upright.
    static func main() -> [StudyFrame] {
        var frames: [StudyFrame] = []

        // A. Control, v8 count-9. A1 to A4 repeat v8's A1 to A4.
        // A5 to A8 are its MIX and TEN thresholds with Files open, so all three marks show.
        frames += [
            StudyFrame(code: "A1", variant: "count-9", section: 0),
            StudyFrame(code: "A2", variant: "count-9", section: 1),
            StudyFrame(code: "A3", variant: "count-9", section: 2),
            StudyFrame(code: "A4", variant: "count-9", section: 3, dark: true),
            StudyFrame(code: "A5", variant: "count-9", section: 3, counts: "nine"),
            StudyFrame(code: "A6", variant: "count-9", section: 3, select: true, counts: "ten"),
            StudyFrame(code: "A7", variant: "count-9", section: 3, select: true, counts: "mixed-low"),
            StudyFrame(code: "A8", variant: "count-9", section: 3, select: true, counts: "mixed-high"),
        ]

        // B. Proposal, dots. Every tab open in both themes with 24 and 128 unread, then the quiet and the hard states.
        // The open tab keeps its dot, so B1 to B3 and B6 to B8 show a dot on the lens beside the filled symbol.
        for section in 0...4 {
            frames.append(StudyFrame(code: "B" + String(section + 1), section: section))
        }
        for section in 0...4 {
            frames.append(StudyFrame(code: "B" + String(section + 6), section: section, dark: true))
        }
        frames += [
            // Nothing unread.
            StudyFrame(code: "B11", section: 3, unread: false),
            StudyFrame(code: "B12", section: 0, dark: true, unread: false),
            // One mark alone, beside the open tab and on the open tab.
            StudyFrame(code: "B13", section: 0, counts: "no-channels"),
            StudyFrame(code: "B14", section: 1, counts: "dm-only"),
            // Larger text, Bold Text and Increase Contrast.
            StudyFrame(code: "B15", section: 2, size: "XXL"),
            StudyFrame(code: "B16", section: 3, dark: true, bold: true),
            StudyFrame(code: "B17", section: 2, bold: true, contrast: true),
            StudyFrame(code: "B18", section: 3, dark: true, bold: true, contrast: true),
            // N-03. Unread list text exactly behind the marks, at the default size and at AX5 with Bold Text.
            StudyFrame(code: "B19", section: 0, behind: true),
            StudyFrame(code: "B20", section: 0, dark: true, behind: true),
            StudyFrame(code: "B21", section: 2, size: "AX5", bold: true, behind: true),
            StudyFrame(code: "B22", section: 2, dark: true, size: "AX5", bold: true, behind: true),
            // N-04. v8 D17 again: DMs open at AX5 with Bold Text and 9 unread on DMs and Activity.
            StudyFrame(code: "B23", section: 1, size: "AX5", bold: true, counts: "nine"),
            // The bar over a scrolled list. It must stay whole.
            StudyFrame(code: "B24", section: 0, scroll: true),
            StudyFrame(code: "B25", section: 0, dark: true, scroll: true),
        ]

        // C. Proposal, dots, changing on screen. Two selection cycles, then the counts series with Files open.
        frames.append(StudyFrame(code: "C1", section: 0))
        for (offset, section) in [1, 2, 3, 0].enumerated() {
            frames.append(StudyFrame(code: "C" + String(offset + 2), section: section, select: true))
        }
        frames.append(StudyFrame(code: "C6", section: 0, dark: true))
        for (offset, section) in [1, 2, 3].enumerated() {
            frames.append(StudyFrame(code: "C" + String(offset + 7), section: section, dark: true, select: true))
        }
        frames.append(StudyFrame(code: "C10", section: 3, counts: "read"))
        for (offset, counts) in ["one", "nine", "ten", "mixed-low", "mixed-high", "busy", "edge", "read"].enumerated() {
            frames.append(StudyFrame(code: "C" + String(offset + 11), section: 3, select: true, counts: counts))
        }
        frames.append(StudyFrame(code: "C19", section: 3, dark: true, counts: "few"))
        for (offset, counts) in ["nine", "ten", "read"].enumerated() {
            frames.append(StudyFrame(code: "C" + String(offset + 20), section: 3, dark: true, select: true, counts: counts))
        }

        // D. Comparison, dots-hide-open. The open tab hides its dot and shows it again when another tab opens.
        frames.append(StudyFrame(code: "D1", variant: "dots-hide-open", section: 0))
        for (offset, section) in [1, 2, 3, 0].enumerated() {
            frames.append(StudyFrame(code: "D" + String(offset + 2), variant: "dots-hide-open", section: section, select: true))
        }
        frames += [
            StudyFrame(code: "D6", variant: "dots-hide-open", section: 2, dark: true),
            StudyFrame(code: "D7", variant: "dots-hide-open", section: 1, dark: true),
            StudyFrame(code: "D8", variant: "dots-hide-open", section: 1),
            StudyFrame(code: "D9", variant: "dots-hide-open", section: 1, size: "AX5", bold: true, counts: "nine"),
        ]

        // E. The landscape routes in portrait. dots-gap must match B4 and B8 exactly.
        // dots-offset-a shows whether a bar appearance reproduces B4, B8 and B2, dots-offset-b where a -2, 2 offset lands.
        frames += [
            StudyFrame(code: "E1", variant: "dots-gap", section: 3),
            StudyFrame(code: "E2", variant: "dots-gap", section: 2, dark: true),
            StudyFrame(code: "E3", variant: "dots-offset-a", section: 3),
            StudyFrame(code: "E4", variant: "dots-offset-a", section: 2, dark: true),
            StudyFrame(code: "E5", variant: "dots-offset-a", section: 1),
            StudyFrame(code: "E6", variant: "dots-offset-b", section: 3),
            StudyFrame(code: "E7", variant: "dots-offset-b", section: 2, dark: true),
            StudyFrame(code: "E8", variant: "dots-offset-b", section: 1),
        ]

        // H. Legibility over list text. The same six states for the ring, the soft and the hard scroll edge effect.
        for (start, variant) in [(1, "dots-halo"), (7, "dots-soft"), (13, "dots-edge")] {
            frames += [
                StudyFrame(code: "H" + String(start), variant: variant, section: 3),
                StudyFrame(code: "H" + String(start + 1), variant: variant, section: 3, dark: true),
                StudyFrame(code: "H" + String(start + 2), variant: variant, section: 0, behind: true),
                StudyFrame(code: "H" + String(start + 3), variant: variant, section: 0, dark: true, behind: true),
                StudyFrame(code: "H" + String(start + 4), variant: variant, section: 2, size: "AX5", bold: true, behind: true),
                StudyFrame(code: "H" + String(start + 5), variant: variant, section: 2, dark: true, size: "AX5", bold: true, behind: true),
            ]
        }

        // L. Landscape. Four states for the default position and for each route, then the comparisons.
        for (start, variant) in [(1, "dots"), (5, "dots-gap"), (9, "dots-offset-a"), (13, "dots-offset-b")] {
            frames += [
                StudyFrame(code: "L" + String(start), variant: variant, section: 3, rotate: true),
                StudyFrame(code: "L" + String(start + 1), variant: variant, section: 2, rotate: true),
                StudyFrame(code: "L" + String(start + 2), variant: variant, section: 0, rotate: true),
                StudyFrame(code: "L" + String(start + 3), variant: variant, section: 3, dark: true, rotate: true),
            ]
        }
        frames += [
            StudyFrame(code: "L17", variant: "dots-hide-open", section: 2, rotate: true),
            StudyFrame(code: "L18", variant: "dots-hide-open", section: 1, rotate: true),
            StudyFrame(code: "L19", variant: "count-9", section: 3, rotate: true),
            StudyFrame(code: "L20", section: 3, bold: true, contrast: true, rotate: true),
        ]
        return frames
    }

    /// F. Launched with -Reduced while Reduce Transparency is on.
    static func reduced() -> [StudyFrame] {
        [
            StudyFrame(code: "F1", section: 3),
            StudyFrame(code: "F2", section: 0, behind: true),
            StudyFrame(code: "F3", section: 0, dark: true, size: "XXL", behind: true),
            StudyFrame(code: "F4", variant: "dots-halo", section: 0, behind: true),
            StudyFrame(code: "F5", variant: "dots-halo", section: 0, dark: true, behind: true),
        ]
    }

    /// K. Launched with -Contrast, or with -ContrastLandscape after the main run, while Increase Contrast is on
    /// in the simulator's own settings. The trait override in B17, B18 and L20 may not reach the glass itself.
    static func contrast(landscape: Bool) -> [StudyFrame] {
        if landscape {
            return [
                StudyFrame(code: "K7", section: 3, rotate: true),
                StudyFrame(code: "K8", section: 2, dark: true, rotate: true),
            ]
        }
        return [
            StudyFrame(code: "K1", section: 3),
            StudyFrame(code: "K2", section: 2, dark: true),
            StudyFrame(code: "K3", section: 0, behind: true),
            StudyFrame(code: "K4", section: 0, dark: true, behind: true),
            StudyFrame(code: "K5", variant: "dots-halo", section: 0, dark: true, behind: true),
            StudyFrame(code: "K6", variant: "count-9", section: 3),
        ]
    }

    /// G. Launched with -AXRun1 to -AXRun5 after the simulator's own text size was set to AX1 to AX5.
    /// Activity is open with unread text behind the marks. Step 5 adds dark and the N-04 state.
    static func accessibility(step: Int) -> [StudyFrame] {
        let prefix = "G" + String(step)
        var frames: [StudyFrame] = []
        for (offset, variant) in ["dots", "dots-halo", "dots-soft"].enumerated() {
            frames.append(StudyFrame(code: prefix + String(offset + 1), variant: variant, section: 2, behind: true, useSystemSize: true))
        }
        if step == 5 {
            for (offset, variant) in ["dots", "dots-halo", "dots-soft"].enumerated() {
                frames.append(StudyFrame(code: prefix + String(offset + 4), variant: variant, section: 2, dark: true, behind: true, useSystemSize: true))
            }
            frames += [
                StudyFrame(code: prefix + "7", section: 1, bold: true, counts: "nine", useSystemSize: true),
                StudyFrame(code: prefix + "8", variant: "dots-hide-open", section: 1, bold: true, counts: "nine", useSystemSize: true),
            ]
        }
        return frames
    }

    /// What each tab should show: "dot", a count, or "<none>". Written apart from TabMarks so the two can disagree.
    static func expected(variant: String, channels: Bool, messages: Int, activity: Int, selected: Int) -> [String] {
        let counts = [channels ? 1 : 0, messages, activity, 0, 0]
        return counts.indices.map { tab in
            let count = counts[tab]
            if count == 0 { return "<none>" }
            if variant == "count-9" {
                if tab == 0 { return selected == 0 ? "<none>" : "dot" }
                return count >= 10 ? "dot" : String(count)
            }
            if tab == selected && variant == "dots-hide-open" { return "<none>" }
            return "dot"
        }
    }
}

// MARK: matrix-end
