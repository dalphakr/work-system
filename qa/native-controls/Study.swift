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

/// This disposable simulator target collects real UIKit design comparisons for tab bar study v11.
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
    /// The 110 frames of a normal launch. Landscape runs last so every portrait frame is captured upright.
    /// A to D keep v9's states frame for frame, so every one of them can be laid beside its v9 render.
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
        // The marks are v9's. What changes from v9's B frames is the list behind the bar, which now ends at the bar.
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
            // N-04. DMs open at AX5 with Bold Text and 9 unread on DMs and Activity.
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

        // E. Comparison, digits. The largest count mark the bar can try. It starts with 3 on DMs and 9+ on Activity.
        // E2, E5 and E8 put a numeral on the open DMs tab, E3 and E6 put one beside the open Activity lens.
        frames += [
            StudyFrame(code: "E1", variant: "digits", section: 3),
            StudyFrame(code: "E2", variant: "digits", section: 1),
            StudyFrame(code: "E3", variant: "digits", section: 2),
            StudyFrame(code: "E4", variant: "digits", section: 0, dark: true),
            StudyFrame(code: "E5", variant: "digits", section: 1, counts: "busy"),
            StudyFrame(code: "E6", variant: "digits", section: 2, counts: "busy"),
            StudyFrame(code: "E7", variant: "digits", section: 1, dark: true, counts: "nine"),
            StudyFrame(code: "E8", variant: "digits", section: 1, size: "AX5", bold: true, counts: "nine"),
        ]

        // H. N-03, unread list text exactly behind the marks. H1 to H9 keep the default edge effect (v9's look),
        // H10 to H18 are the proposal in the states B19 to B22 do not cover.
        frames += [
            StudyFrame(code: "H1", variant: "dots-glass", section: 0, behind: true),
            StudyFrame(code: "H2", variant: "dots-glass", section: 0, dark: true, behind: true),
            StudyFrame(code: "H3", variant: "dots-glass", section: 2, behind: true),
            StudyFrame(code: "H4", variant: "dots-glass", section: 2, dark: true, behind: true),
            StudyFrame(code: "H5", variant: "dots-glass", section: 2, size: "AX5", bold: true, behind: true),
            StudyFrame(code: "H6", variant: "dots-glass", section: 2, dark: true, size: "AX5", bold: true, behind: true),
            StudyFrame(code: "H7", variant: "dots-glass", section: 1, behind: true),
            StudyFrame(code: "H8", variant: "dots-glass", section: 2, size: "XXL", behind: true),
            StudyFrame(code: "H9", variant: "dots-glass", section: 3),
            StudyFrame(code: "H10", section: 2, behind: true),
            StudyFrame(code: "H11", section: 2, dark: true, behind: true),
            StudyFrame(code: "H12", section: 1, behind: true),
            StudyFrame(code: "H13", section: 1, dark: true, behind: true),
            StudyFrame(code: "H14", section: 2, size: "XXL", behind: true),
            StudyFrame(code: "H15", section: 2, size: "AX3", bold: true, behind: true),
            StudyFrame(code: "H16", section: 0, dark: true, size: "XXL", behind: true),
            StudyFrame(code: "H17", section: 2, dark: true, bold: true, behind: true),
            StudyFrame(code: "H18", section: 1, size: "AX5", bold: true, behind: true),
        ]

        // L. Landscape. L1 to L8, L14 and L16 to L20 keep v10's frames. L1 is the first frame to turn a bar that is on
        // screen in portrait, without a pause. L9 to L13 and L15 test N-06 with the bar upright on screen first.
        frames += [
            StudyFrame(code: "L1", section: 3, rotate: true),
            StudyFrame(code: "L2", section: 2, rotate: true),
            StudyFrame(code: "L3", section: 0, rotate: true),
            StudyFrame(code: "L4", section: 3, dark: true, rotate: true),
            StudyFrame(code: "L5", section: 1, rotate: true),
            StudyFrame(code: "L6", section: 2, dark: true, rotate: true),
            // The hard edge effect in landscape, where the bar is narrower than the screen.
            StudyFrame(code: "L7", section: 2, behind: true, rotate: true),
            StudyFrame(code: "L8", section: 0, dark: true, behind: true, rotate: true),
            // N-06. The proposal turned from portrait with a marked tab open in both themes, then a selection after the turn.
            StudyFrame(code: "L9", section: 1, rotate: true, fromPortrait: true),
            StudyFrame(code: "L10", section: 2, dark: true, rotate: true, fromPortrait: true),
            StudyFrame(code: "L11", section: 0, rotate: true, fromPortrait: true),
            StudyFrame(code: "L12", section: 1, select: true),
            // v10's behaviour in the state of L9.
            StudyFrame(code: "L13", variant: "dots-norebuild", section: 1, rotate: true, fromPortrait: true),
            // The fallback. The system's own place for the dot, and the open tab hides its dot.
            StudyFrame(code: "L14", variant: "dots-hide-open", section: 1, rotate: true),
            // N-06. digits sets no bar appearance and keeps the scroll edge interaction, so it tells the two causes apart.
            StudyFrame(code: "L15", variant: "digits", section: 3, rotate: true, fromPortrait: true),
            StudyFrame(code: "L16", variant: "digits", section: 2, rotate: true),
            StudyFrame(code: "L17", variant: "dots-glass", section: 2, behind: true, rotate: true),
            // Bold Text widens the titles and the item widths stay as they are.
            StudyFrame(code: "L18", section: 2, bold: true, rotate: true),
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
            StudyFrame(code: "F4", variant: "dots-glass", section: 0, behind: true),
            StudyFrame(code: "F5", variant: "dots-glass", section: 0, dark: true, behind: true),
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
            StudyFrame(code: "K5", variant: "dots-glass", section: 0, dark: true, behind: true),
            StudyFrame(code: "K6", variant: "count-9", section: 3),
        ]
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
        ["dots-glass", "count-9"].contains(variant) ? "default" : "hard"
    }
}

// MARK: matrix-end
