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

/// This disposable simulator target collects real UIKit frames for tab bar revision r1 (built on study v11).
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
    /// N-06. Set while a frame that turns from portrait waits upright for its bar.
    private var portraitSettled = false
    private var portraitError = ""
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
        // N-06. A frame that turns from portrait first puts the screen upright and waits, so its bar is created and laid
        // out in portrait before it turns, the way a person turns the phone.
        if item.fromPortrait && !portraitSettled && ProcessInfo.processInfo.arguments.contains("-CollectSamples") {
            portraitSettled = true
            portraitError = ""
            window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait)) { [weak self] error in
                self?.portraitError = "portrait: " + error.localizedDescription
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.present() }
            return
        }
        portraitSettled = false
        if !item.fromPortrait {
            portraitError = ""
        }
        interaction = ""
        landscapeError = ""
        behindNatural = nil
        if item.select, let controller {
            // A selection that continues a turned bar is reported as landscape, so the checker reads it as one.
            let prefix = controller.layoutName == "inline" ? "landscape-" : ""
            if item.counts.isEmpty {
                interaction = prefix + "select-from-" + String(controller.selectedIndex)
                controller.selectedIndex = item.section
            } else {
                interaction = prefix + "counts-" + item.counts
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
            let rotate: () -> Void = { [weak self] in
                self?.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) { [weak self] error in
                    self?.landscapeError = error.localizedDescription
                }
            }
            if item.fromPortrait {
                // The new bar stays upright on screen for a moment before it turns.
                interaction = "landscape-from-portrait"
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8, execute: rotate)
                settle = 2.5
            } else {
                rotate()
                settle = 1.7
            }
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
            "edge": controller.edgeName,
            "expectedEdge": StudyMatrix.expectedEdge(variant: item.variant),
            "markStyle": controller.markStyleName,
            "dmsStyle": controller.dmsStyle,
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
            "landscapeError": [portraitError, landscapeError].filter { !$0.isEmpty }.joined(separator: "; "),
            "fromPortrait": item.fromPortrait,
            "appearanceRebuilds": controller.appearanceRebuilds,
            "itemFrames": Self.itemFrames(of: controller.tabBar, in: window),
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

    /// N-06. Every visible control inside the tab bar, left to right, in window points: "label x y width height".
    /// UIKit's item views are private, so the report takes the controls it finds. The list is empty when there are none.
    private static func itemFrames(of bar: UITabBar, in window: UIWindow) -> [String] {
        var found: [(x: CGFloat, text: String)] = []
        var pending: [UIView] = bar.subviews
        while let view = pending.popLast() {
            pending += view.subviews
            guard view is UIControl, !view.isHidden, view.alpha > 0.01, view.bounds.width > 1 else { continue }
            let frame = view.convert(view.bounds, to: window)
            let numbers = [frame.minX, frame.minY, frame.width, frame.height].map { String(format: "%.1f", Double($0)) }
            found.append((frame.minX, ([view.accessibilityLabel ?? "?"] + numbers).joined(separator: " ")))
        }
        return found.sorted { $0.x < $1.x }.map { $0.text }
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
    /// With rotate. Puts the screen upright first and creates the bar there, then turns it to landscape (N-06).
    var fromPortrait = false
}

enum StudyMatrix {
    /// r1. 32 frames per phone: 14 portrait (P) and 18 landscape (Q). Landscape runs last so every portrait frame is
    /// captured upright. Each frame names the v11 frame it answers, so the two can be laid side by side.
    static func main() -> [StudyFrame] {
        var frames: [StudyFrame] = []
        // P. Portrait. N1 on the open DMs tab, N2 with list text at the bar's top edge, the N1 fallback.
        frames += [
            StudyFrame(code: "P1", variant: "rev", section: 1),                                   // v11 B2
            StudyFrame(code: "P2", variant: "rev", section: 1, dark: true),                       // v11 B7
            StudyFrame(code: "P3", variant: "rev", section: 1, bold: true, contrast: true),       // N1 with Bold Text and contrast
            StudyFrame(code: "P4", variant: "rev", section: 0),                                   // v11 C1
            StudyFrame(code: "P5", variant: "rev", section: 1, select: true),                     // v11 C2, a selection into DMs
            StudyFrame(code: "P6", variant: "rev", section: 1, size: "AX5", bold: true, counts: "nine"), // v11 B23
            StudyFrame(code: "P7", variant: "rev", section: 2, behind: true),                     // v11 H10, B3
            StudyFrame(code: "P8", variant: "rev", section: 2, dark: true, behind: true),         // v11 H11, B8
            StudyFrame(code: "P9", variant: "rev", section: 2, size: "XXL", behind: true),        // v11 H14, B15
            StudyFrame(code: "P10", variant: "rev", section: 2, size: "AX5", bold: true, behind: true), // v11 B21
            StudyFrame(code: "P11", variant: "rev", section: 1, behind: true),                    // v11 H12
            StudyFrame(code: "P12", variant: "rev", section: 3),                                  // v11 B4, DMs unselected beside Files
            StudyFrame(code: "P13", variant: "rev-small", section: 1),                            // N1 fallback, v11 B2
            StudyFrame(code: "P14", variant: "rev-small", section: 1, dark: true),                // N1 fallback, v11 B7
        ]
        // Q. Landscape. N7 with every tab open, N1 in landscape, N2 in landscape, the turned bar (N-06) and the
        // N7 alternative.
        frames += [
            StudyFrame(code: "Q1", variant: "rev", section: 3, rotate: true),                     // v11 L1
            StudyFrame(code: "Q2", variant: "rev", section: 3, dark: true, rotate: true),         // v11 L4
            StudyFrame(code: "Q3", variant: "rev", section: 4, rotate: true),                     // Data open
            StudyFrame(code: "Q4", variant: "rev", section: 4, dark: true, rotate: true),         // Data open, dark
            StudyFrame(code: "Q5", variant: "rev", section: 1, rotate: true),                     // v11 L5
            StudyFrame(code: "Q6", variant: "rev", section: 2, rotate: true),                     // v11 L2
            StudyFrame(code: "Q7", variant: "rev", section: 2, bold: true, rotate: true),         // v11 L18
            StudyFrame(code: "Q8", variant: "rev", section: 2, dark: true, rotate: true),         // v11 L6
            StudyFrame(code: "Q9", variant: "rev", section: 0, rotate: true),                     // v11 L3
            StudyFrame(code: "Q10", variant: "rev", section: 2, behind: true, rotate: true),      // v11 L7
            StudyFrame(code: "Q11", variant: "rev", section: 0, dark: true, behind: true, rotate: true), // v11 L8
            StudyFrame(code: "Q12", variant: "rev", section: 1, rotate: true, fromPortrait: true), // v11 L9
            StudyFrame(code: "Q13", variant: "rev", section: 2, select: true),                    // v11 L12, a selection after the turn
            StudyFrame(code: "Q14", variant: "rev", section: 3, bold: true, contrast: true, rotate: true), // v11 L20
            StudyFrame(code: "Q15", variant: "rev-high", section: 2, rotate: true),               // N7 alternative, v11 L2
            StudyFrame(code: "Q16", variant: "rev-high", section: 2, bold: true, rotate: true),   // N7 alternative, v11 L18
            StudyFrame(code: "Q17", variant: "rev-high", section: 1, rotate: true),               // N7 alternative, v11 L5
            StudyFrame(code: "Q18", variant: "rev-high", section: 3, dark: true, rotate: true),   // N7 alternative, v11 L4
        ]
        return frames
    }

    /// F. Launched with -Reduced while Reduce Transparency is on.
    static func reduced() -> [StudyFrame] {
        [
            StudyFrame(code: "F1", section: 3),
            StudyFrame(code: "F2", section: 0, behind: true),
            StudyFrame(code: "F3", section: 0, dark: true, size: "XXL", behind: true),
            StudyFrame(code: "F4", variant: "dots-glass", section: 0, behind: true),
            StudyFrame(code: "F5", variant: "dots-glass", section: 0, dark: true, behind: true),
        ]
    }

    /// K. Launched with -Contrast, or with -ContrastLandscape after the main run, while Increase Contrast is on
    /// in the simulator's own settings. The trait override in B17, B18 and L20 may not reach the glass itself.
    static func contrast(landscape: Bool) -> [StudyFrame] {
        if landscape {
            // r1. The two landscape frames of v11 with the system setting on (v11 K7 and K8).
            return [
                StudyFrame(code: "K7", variant: "rev", section: 3, rotate: true),
                StudyFrame(code: "K8", variant: "rev", section: 2, dark: true, rotate: true),
            ]
        }
        // r1 captures no portrait contrast run.
        return []
    }

    /// G. Launched with -AXRun1 to -AXRun5 after the simulator's own text size was set to AX1 to AX5.
    /// Unread text sits behind the marks. Each step shows Activity with the proposal and with v9's glass, then Home
    /// with the proposal. Step 5 adds the same three in dark and the N-04 state for dots and digits.
    static func accessibility(step: Int) -> [StudyFrame] {
        let prefix = "G" + String(step)
        let states: [(variant: String, section: Int)] = [("dots", 2), ("dots-glass", 2), ("dots", 0)]
        var frames: [StudyFrame] = []
        for (offset, state) in states.enumerated() {
            frames.append(StudyFrame(code: prefix + String(offset + 1), variant: state.variant, section: state.section,
                                     behind: true, useSystemSize: true))
        }
        if step == 5 {
            for (offset, state) in states.enumerated() {
                frames.append(StudyFrame(code: prefix + String(offset + 4), variant: state.variant, section: state.section,
                                         dark: true, behind: true, useSystemSize: true))
            }
            frames += [
                StudyFrame(code: prefix + "7", section: 1, bold: true, counts: "nine", useSystemSize: true),
                StudyFrame(code: prefix + "8", variant: "digits", section: 1, bold: true, counts: "nine", useSystemSize: true),
            ]
        }
        return frames
    }

    /// What each tab should show: "dot", a count, "9+", or "<none>". Written apart from TabMarks so the two can disagree.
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
            if variant == "digits" && tab > 0 { return count >= 10 ? "9+" : String(count) }
            return "dot"
        }
    }

    /// "hard" or "default". Written apart from TabMarks.hardEdge.
    static func expectedEdge(variant: String) -> String {
        if variant.hasPrefix("rev") { return "page" }
        return ["dots-glass", "count-9"].contains(variant) ? "default" : "hard"
    }
}

// MARK: matrix-end
