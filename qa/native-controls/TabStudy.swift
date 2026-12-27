import UIKit

/// Root tab bar revision r1 for the Work System iPhone app, built on study v11. Design code only. Nothing here is linked
/// into the app. r1 answers the independent review of v11 (reviews/crit-native/v11/ledger.tsv) with three variants:
/// - rev       N1, the open DMs tab draws bubble.left.and.bubble.right.fill in hierarchical rendering, so the back bubble
///             takes the secondary opacity. N7, the landscape dot is 5.3 pt and sits raised at the top right of the
///             title instead of on its middle line. N2, the list ends at the bar's top edge with a 12 pt return to the
///             page colour, as the app's web page draws it, and nothing of the list reaches the glass.
/// - rev-small N1 fallback. DMs draws both symbols at 20 pt instead of the bar's own size, fill unchanged.
/// - rev-high  N7 alternative. A 4.9 pt landscape dot placed higher and a little further from the title.
/// Everything else is v11: the bar, the five tabs, the portrait marks, the mark rule and the N-06 rebuild.
/// UIKit draws the bar, its Liquid Glass, the selection lens and every mark in every variant.
///
/// v10 kept v9's one dot per tab and added two things. Its real frames (renders/v10, 512 frames on four phones) and its
/// tap run (216 frames and three screen recordings on the same phones) confirm both.
/// - In landscape the dot is 6 pt across and sits on the middle line of the title, about 3 pt after its last letter.
/// - Every list under the bar draws the hard scroll edge effect at its bottom edge, so no text reads through the bar.
/// They leave one finding, N-06. When a bar that is on screen in portrait turns to landscape, UIKit lays its five items
/// out over about 428 pt instead of the 388 pt of a bar created in landscape, and re-spaces the whole bar at the first
/// tap, under the finger. v11 changes one thing. The variants that draw through a bar appearance assign it again once the
/// item layout has changed, on the next turn of the main loop and again when the rotation ends.
/// The other variants are comparisons. TabMarks.variants describes each one.
final class TabStudy: UITabBarController, UITabBarControllerDelegate {
    /// The variant names. TabMarks.variants describes each one.
    static let variants: [String] = TabMarks.variants

    /// Named unread sets for setCounts(named:). Each is (channels, messages, activity).
    static let countSets: [String: (channels: Bool, messages: Int, activity: Int)] = TabMarks.countSets

    private let variant: String
    private var channels: Bool
    private var messages: Int
    private var activity: Int
    /// The item layout the marks were last styled for. The size of the dot depends on it.
    private var styledInline: Bool?
    /// See bindEdgeEffect().
    private var edgeElement: UIInteraction?
    /// N-06. The item layout the bar appearance was last assigned for. nil until the first assignment.
    private var appearanceInline: Bool?
    /// N-06. True while a rebuild waits for the next turn of the main loop.
    private var rebuildPending = false
    /// N-06. How often the bar appearance was assigned again after a change of item layout. The report reads it.
    private(set) var appearanceRebuilds = 0
    /// r1 N2. The page colour behind and under the bar, with its 12 pt return above the bar's top edge.
    private var pageEnd: PageEndView?
    /// r1 N1. The ink the hierarchical DMs symbol was last drawn with. It is resolved for the current theme and contrast.
    private var hierarchicalInk: UIColor?

    private var control: Bool { variant == "count-9" }

    /// The size and the place of the dot in one item layout.
    /// Offsets use UIKit's sign as measured on iOS 26.5 in renders/v9 (E6 to E8 and L9 to L16). A positive horizontal
    /// value moves the badge left and a positive vertical value moves it down, point for point, in both layouts.
    private struct DotLayout {
        /// U+25CF in the system font is 0.79 of the font size across, 7.1 pt at 9 pt and 6.0 pt at 7.6 pt.
        var font: CGFloat
        var offset: UIOffset
    }

    /// Portrait. UIKit's own position, 5.8 pt right of and above the top right corner of the symbol.
    private let stacked = DotLayout(font: 9, offset: .zero)

    /// Landscape. UIKit's own position is 4.2 pt after the end of the title and 11.5 pt above its middle line.
    private var inline: DotLayout {
        switch variant {
        case "rev", "rev-small":
            // r1 N7. Calibrated from v11's frames: UIKit's own place at 9 pt (L14) and the 7.6 pt dot at (-2.5, 11.9)
            // (L2, L3, L5). Expected: a 5.3 pt dot whose left edge is 0.3 pt after the title's last letter and whose
            // bottom is level with the top of the capitals, 3.9 pt from the open Activity lens rim.
            return DotLayout(font: 6.9, offset: UIOffset(horizontal: -0.1, vertical: 5.6))
        case "rev-high":
            // r1 N7 alternative. A 4.9 pt dot, 0.6 pt after the title and 1.6 pt above the capitals, 3.2 pt from the rim.
            return DotLayout(font: 6.3, offset: UIOffset(horizontal: -0.6, vertical: 4.6))
        case "dots", "dots-glass", "dots-norebuild":
            // 2.2 pt right and 11.5 pt down put a 6 pt dot on the middle line, 3.4 pt after the last letter and 3.6 pt
            // before the end of the lens. A badge shrinks with its font, by an expected 0.5 pt and 0.8 pt here, and
            // half of that is added. L1 to L8 against L9 to L12 show the real shift.
            return DotLayout(font: 7.6, offset: UIOffset(horizontal: -2.5, vertical: 11.9))
        default:
            return DotLayout(font: 9, offset: .zero)
        }
    }

    /// The dots variants draw their marks through one bar appearance, the only place UIKit takes a badge offset.
    /// renders/v9 E3 to E5 show that this appearance leaves every other pixel of the bar as it was.
    /// digits and the control need two badge styles in one bar, so they style each item and set no appearance.
    private var usesAppearance: Bool { variant.hasPrefix("dots") || variant.hasPrefix("rev") }

    /// N-06. Every appearance variant but dots-norebuild, which keeps v10's behaviour for comparison.
    private var rebuildsAfterRotation: Bool { usesAppearance && variant != "dots-norebuild" }

    /// Unknown variant names fall back to dots.
    init(variant: String, section: Int, unread: Bool) {
        self.variant = Self.variants.contains(variant) ? variant : "dots"
        let start = TabMarks.startingCounts(variant: self.variant, unread: unread)
        channels = unread
        messages = start.messages
        activity = start.activity
        super.init(nibName: nil, bundle: nil)
        let extended = !control
        let hardEdge = TabMarks.hardEdge(self.variant)
        let pageEnds = TabMarks.pageEnd(self.variant)
        viewControllers = Destination.allCases.map { destination in
            let list = StudyList(destination: destination, unread: unread, extended: extended, hardEdge: hardEdge,
                                 pageEnd: pageEnds)
            let navigation = UINavigationController(rootViewController: list)
            navigation.tabBarItem = item(for: destination)
            return navigation
        }
        selectedIndex = min(max(section, 0), Destination.allCases.count - 1)
        // Taps reach the marks through the delegate. A harness may replace it and call applyBadges() itself.
        delegate = self
        // The bar never minimises, because a minimised bar hides the other tabs' marks. The control keeps v8's default.
        if !control, #available(iOS 26.0, *) {
            tabBarMinimizeBehavior = .never
        }
        applyBadges()
    }

    required init?(coder: NSCoder) {
        fatalError("TabStudy is created in code")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // The product tint is monochrome in every variant.
        view.tintColor = .label
        if usesAppearance {
            assign(dotAppearance())
            appearanceInline = inlineLayout
        }
        if TabMarks.pageEnd(variant) {
            let end = PageEndView()
            (tabBar.superview ?? view).insertSubview(end, belowSubview: tabBar)
            pageEnd = end
        }
        // Theme, rotation, Bold Text, Increase Contrast and text size changes restyle the marks.
        let traits: [UITrait] = [
            UITraitUserInterfaceStyle.self, UITraitVerticalSizeClass.self, UITraitHorizontalSizeClass.self,
            UITraitLegibilityWeight.self, UITraitAccessibilityContrast.self, UITraitPreferredContentSizeCategory.self,
        ]
        registerForTraitChanges(traits) { (controller: TabStudy, _: UITraitCollection) in
            controller.applyBadges()
        }
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        applyBadges()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        applyBadges()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        let layoutBefore = inlineLayout
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            guard let self else { return }
            // N-06. A rotation that changed the item layout always ends with one more rebuild, at the final size.
            if self.inlineLayout != layoutBefore {
                self.rebuildAppearance(force: true)
            }
            self.applyBadges()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutPageEnd()
        if styledInline != inlineLayout {
            applyBadges()
        }
    }

    /// r1 N2. The page colour covers everything from 12 pt above the bar's top edge to the bottom of the screen, full
    /// width, under the bar and over the list. The app's web page draws the same: its list ends at the bar's top edge
    /// and the strip behind the bar is page. Re-inserted under the bar on every layout, so a tab change cannot put a
    /// list above it.
    private func layoutPageEnd() {
        guard let end = pageEnd, let host = tabBar.superview ?? view else { return }
        if end.superview !== host || host.subviews.firstIndex(of: end) != host.subviews.firstIndex(of: tabBar).map({ $0 - 1 }) {
            host.insertSubview(end, belowSubview: tabBar)
        }
        let bar = tabBar.convert(tabBar.bounds, to: host)
        let top = bar.minY - PageEndView.ret
        end.frame = CGRect(x: 0, y: top, width: host.bounds.width, height: max(0, host.bounds.maxY - top))
    }

    // The control and dots-hide-open depend on the selection, so every way the selection changes refreshes the marks.
    override var selectedIndex: Int {
        didSet { applyBadges() }
    }

    override var selectedViewController: UIViewController? {
        didSet { applyBadges() }
    }

    // A real tap changes the selection without the public setters. UIKit reports it here.
    // v8 overrode tabBar(_:didSelect:) and called super, which crashed on the first real tap.
    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        applyBadges()
    }

    /// Changes the unread state after the bar is on screen, the way the app updates it from the server.
    /// true restores the variant's own counts (24 and 128, 3 and 12 in digits, 3 and 5 in the control), false clears everything.
    func setUnread(_ unread: Bool) {
        let start = TabMarks.startingCounts(variant: variant, unread: unread)
        channels = unread
        messages = start.messages
        activity = start.activity
        applyBadges()
    }

    /// Sets real counts after the bar is on screen. The list under the bar keeps the look it was created with.
    func setCounts(channels: Bool, messages: Int, activity: Int) {
        self.channels = channels
        self.messages = max(0, messages)
        self.activity = max(0, activity)
        applyBadges()
    }

    /// Sets one of countSets by name. Unknown names change nothing.
    func setCounts(named name: String) {
        guard let set = Self.countSets[name] else { return }
        setCounts(channels: set.channels, messages: set.messages, activity: set.activity)
    }

    /// Scrolls the selected list down so the bar sits over scrolled content.
    func showScrolledContent() {
        guard let navigation = selectedViewController as? UINavigationController,
              let list = navigation.topViewController as? UITableViewController else { return }
        let table = list.tableView!
        let bottom = max(0, table.contentSize.height - table.bounds.height + table.adjustedContentInset.bottom)
        table.setContentOffset(CGPoint(x: 0, y: min(bottom, 480)), animated: true)
    }

    /// Scrolls the selected list so the first text line of an unread row sits exactly behind the marks,
    /// the worst case for review finding N-03. Returns true when the list can really rest there.
    @discardableResult
    func showContentBehindMarks() -> Bool {
        guard let navigation = selectedViewController as? UINavigationController,
              let list = navigation.topViewController as? StudyList else { return false }
        view.layoutIfNeeded()
        // The centre of the dots below the top of the bar, measured in renders/v9: 13.5 pt in portrait, 11.5 pt at
        // UIKit's own place in landscape, and 11.5 pt lower on the middle line of the title.
        var centre: CGFloat = 13.5
        if inlineLayout {
            centre = inline.offset.vertical > 0 ? 23 : 11.5
        }
        let bar: UITabBar = tabBar
        return list.alignUnreadRow { table in
            bar.convert(CGPoint(x: 0, y: centre), to: table).y
        }
    }

    /// The badge each tab item carries right now, in tab order. nil means no badge.
    var badgeValues: [String?] {
        (tabBar.items ?? []).map { $0.badgeValue }
    }

    /// What each tab shows, in tab order: "dot", a count or "9+" (digits and the control), or nil.
    var indicators: [String?] {
        Destination.allCases.map { TabMarks.indicator(mark(for: $0)) }
    }

    /// The spoken value each tab item carries right now, in tab order. nil means none.
    var spokenValues: [String?] {
        (tabBar.items ?? []).map { $0.accessibilityValue }
    }

    /// The counts behind the marks: channels (1 or 0), messages, activity.
    var unreadCounts: [Int] {
        [channels ? 1 : 0, messages, activity]
    }

    /// "inline" while UIKit lays each item out side by side (iPhone landscape), "stacked" otherwise.
    var layoutName: String {
        inlineLayout ? "inline" : "stacked"
    }

    /// "hard" where the lists draw the hard scroll edge effect behind the bar, "default" where they keep UIKit's own.
    var edgeName: String {
        if TabMarks.pageEnd(variant) { return "page" }
        return TabMarks.hardEdge(variant) ? "hard" : "default"
    }

    /// The dot's font size and badge offset in the layout on screen, for the report. "items" where each item is styled.
    var markStyleName: String {
        guard usesAppearance else { return "items" }
        let layout = inlineLayout ? inline : stacked
        return "font \(layout.font), offset \(layout.offset.horizontal) \(layout.offset.vertical)"
    }

    /// Restyles every mark from the current counts, selection and layout. Safe to call at any time.
    func applyBadges() {
        styledInline = inlineLayout
        refreshHierarchicalInk()
        for (index, controller) in (viewControllers ?? []).enumerated() {
            guard let destination = Destination(rawValue: index) else { continue }
            style(controller.tabBarItem, for: destination)
        }
        // The bar's own items, in case UIKit holds copies of the controllers' items.
        for (index, item) in (tabBar.items ?? []).enumerated() {
            guard let destination = Destination(rawValue: index) else { continue }
            style(item, for: destination)
        }
        bindEdgeEffect()
        scheduleAppearanceRebuild()
    }

    /// N-06. UIKit keeps the item layout a bar had before it turned until something assigns its appearance or changes the
    /// selection. The rebuild waits for the next turn of the main loop, so the trait changes of one rotation cause one
    /// rebuild, and the transition's completion adds the last one.
    private func scheduleAppearanceRebuild() {
        guard rebuildsAfterRotation, isViewLoaded, !rebuildPending,
              let assigned = appearanceInline, assigned != inlineLayout else { return }
        rebuildPending = true
        DispatchQueue.main.async { [weak self] in
            self?.rebuildAppearance(force: false)
        }
    }

    /// Assigns the bar appearance again for the item layout on screen, then lays the bar out and restyles every mark.
    private func rebuildAppearance(force: Bool) {
        rebuildPending = false
        guard rebuildsAfterRotation, isViewLoaded else { return }
        guard force || appearanceInline != inlineLayout else { return }
        appearanceInline = inlineLayout
        appearanceRebuilds += 1
        // UIKit may skip an appearance equal to the current one, so a plain one goes first. Both are set in the same turn
        // of the main loop, so no frame draws the plain one.
        assign(UITabBarAppearance())
        assign(dotAppearance())
        tabBar.setNeedsLayout()
        tabBar.layoutIfNeeded()
        applyBadges()
    }

    /// UIKit draws a scroll edge effect behind navigation bars by itself. renders/v9 show that the hard effect also
    /// reaches behind the floating tab bar when the bar is declared as an element over the bottom edge of the open list
    /// (H15 to H18), and that without it list text reads through the glass (B19 to B22, G).
    private func bindEdgeEffect() {
        guard TabMarks.hardEdge(variant), isViewLoaded, #available(iOS 26.0, *) else { return }
        guard let navigation = selectedViewController as? UINavigationController,
              let list = navigation.topViewController as? UITableViewController else { return }
        let element: UIScrollEdgeElementContainerInteraction
        if let existing = edgeElement as? UIScrollEdgeElementContainerInteraction {
            element = existing
        } else {
            element = UIScrollEdgeElementContainerInteraction()
            element.edge = .bottom
            tabBar.addInteraction(element)
            edgeElement = element
        }
        if element.scrollView !== list.tableView {
            element.scrollView = list.tableView
        }
    }

    private var inlineLayout: Bool {
        traitCollection.verticalSizeClass == .compact || traitCollection.horizontalSizeClass == .regular
    }

    /// r1 N1. How the DMs symbols are drawn: "hierarchical" (rev, rev-high), "small" (rev-small) or "fill" (v11).
    var dmsStyle: String {
        switch variant {
        case "rev", "rev-high": return "hierarchical"
        case "rev-small": return "small"
        default: return "fill"
        }
    }

    /// r1 N1. The open DMs symbol in hierarchical rendering. The front bubble takes the full ink and the back bubble the
    /// symbol's secondary opacity. The ink is resolved for the current traits and the image is drawn as it is, because
    /// the bar would otherwise tint it as a template and flatten the two layers into one.
    private func hierarchicalDMs() -> UIImage? {
        let ink = UIColor.label.resolvedColor(with: traitCollection)
        hierarchicalInk = ink
        let configuration = UIImage.SymbolConfiguration(weight: .light)
            .applying(UIImage.SymbolConfiguration(hierarchicalColor: ink))
        return UIImage(systemName: Destination.messages.symbol(filled: true), withConfiguration: configuration)?
            .withRenderingMode(.alwaysOriginal)
    }

    /// r1 N1. Redraws the hierarchical DMs symbol when the theme or the contrast changes its ink.
    private func refreshHierarchicalInk() {
        guard dmsStyle == "hierarchical" else { return }
        let ink = UIColor.label.resolvedColor(with: traitCollection)
        if let current = hierarchicalInk, current.isEqual(ink) { return }
        let image = hierarchicalDMs()
        viewControllers?[Destination.messages.rawValue].tabBarItem.selectedImage = image
        tabBar.items?[Destination.messages.rawValue].selectedImage = image
    }

    private func item(for destination: Destination) -> UITabBarItem {
        var weight = UIImage.SymbolConfiguration(weight: .light)
        if destination == .messages && dmsStyle == "small" {
            // 20 pt against the bar's 23 pt: 0.87 of the size, about 0.76 of the ink.
            weight = UIImage.SymbolConfiguration(pointSize: 20, weight: .light)
        }
        let image = UIImage(systemName: destination.symbol(filled: false), withConfiguration: weight)
        var selected = UIImage(systemName: destination.symbol(filled: true), withConfiguration: weight)
        if destination == .messages && dmsStyle == "hierarchical" {
            selected = hierarchicalDMs()
        }
        // The accessible name is the title, so voice control finds the word on screen. DMs also answers to its full name.
        let item = UITabBarItem(title: destination.title, image: image, selectedImage: selected)
        if destination == .messages {
            item.accessibilityUserInputLabels = ["DMs", "Direct messages"]
        }
        item.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: 10, weight: .regular)], for: .normal)
        item.setTitleTextAttributes([.font: UIFont.systemFont(ofSize: 10, weight: .medium)], for: .selected)
        style(item, for: destination)
        return item
    }

    private func mark(for destination: Destination) -> TabMarks.Mark {
        TabMarks.mark(variant: variant, tab: destination.rawValue, channels: channels, messages: messages,
                      activity: activity, selected: selectedIndex, inline: inlineLayout)
    }

    /// Every mark is label ink on a clear badge, except the control's count discs.
    /// The dots variants repeat on each item what the bar appearance says for the layout on screen, so the result
    /// does not depend on which of the two UIKit reads first.
    private func style(_ item: UITabBarItem, for destination: Destination) {
        let mark = mark(for: destination)
        item.badgeValue = mark.text
        // iOS 26 may not announce badges by itself, so the spoken value is explicit. It stays while the mark is hidden.
        item.accessibilityValue = mark.spoken
        let numeral = mark.text != nil && mark.text != TabMarks.dot
        let attributes: [NSAttributedString.Key: Any]
        if numeral && control {
            item.badgeColor = .label
            attributes = [.foregroundColor: UIColor.systemBackground, .font: UIFont.systemFont(ofSize: 10, weight: .semibold)]
        } else if numeral {
            // digits. A bare numeral the size of a tab title, one step heavier.
            item.badgeColor = .clear
            attributes = [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 10, weight: .semibold)]
        } else {
            item.badgeColor = .clear
            attributes = dotAttributes((inlineLayout ? inline : stacked).font)
        }
        item.setBadgeTextAttributes(attributes, for: .normal)
        item.setBadgeTextAttributes(attributes, for: .selected)
    }

    private func dotAttributes(_ font: CGFloat) -> [NSAttributedString.Key: Any] {
        [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: font)]
    }

    /// One appearance for the whole bar. Every badge in it is the same clear dot, so no selection can restyle a mark.
    private func dotAppearance() -> UITabBarAppearance {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        let inline = self.inline
        let layouts: [(UITabBarItemAppearance, DotLayout)] = [
            (appearance.stackedLayoutAppearance, stacked),
            (appearance.inlineLayoutAppearance, inline),
            (appearance.compactInlineLayoutAppearance, inline),
        ]
        for (layout, dot) in layouts {
            for state in [layout.normal, layout.selected, layout.focused, layout.disabled] {
                state.badgeBackgroundColor = .clear
                state.badgeTextAttributes = dotAttributes(dot.font)
                state.badgePositionAdjustment = dot.offset
            }
            layout.normal.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .regular)]
            layout.selected.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .medium)]
        }
        return appearance
    }

    private func assign(_ appearance: UITabBarAppearance) {
        tabBar.standardAppearance = appearance
        tabBar.scrollEdgeAppearance = appearance
    }
}

// MARK: marks-begin (pure Swift, no UIKit. preflight.sh runs this section on the Mac)

/// The mark rule of every variant. It is free of UIKit so the preflight can run it and the app can take it as it is.
enum TabMarks {
    /// dots           Proposal. A dot on every tab with unread items, open or not, whatever the count. In landscape the dot
    ///                is 6 pt on the middle line of the title. The lists draw the hard scroll edge effect behind the bar.
    ///                The bar appearance is assigned again after every change of item layout (N-06).
    /// dots-glass     Comparison for N-03. dots over lists that keep UIKit's default scroll edge effect, as v9 drew them.
    /// dots-norebuild Comparison for N-06. dots exactly as v10 drew it, without the rebuild after a change of item layout.
    /// dots-hide-open Comparison for Q-01 and the landscape fallback. The open tab hides its dot, as v8 did for Home,
    ///                and in landscape the dots keep UIKit's own place above the end of the title.
    /// digits         Comparison for N-02. Home keeps the dot. DMs and Activity show a bare numeral, 1 to 9, then 9+.
    /// count-9        Control. v8's final bar, unchanged, so its frames can be compared with renders/v8 and renders/v9.
    /// rev            r1 proposal. dots with the hierarchical DMs symbol, the raised landscape dot and the page end (N1, N7, N2).
    /// rev-small      r1 N1 fallback. rev with both DMs symbols at 20 pt and the plain fill.
    /// rev-high       r1 N7 alternative. rev with a 4.9 pt landscape dot placed higher.
    static let variants: [String] = ["dots", "dots-glass", "dots-norebuild", "dots-hide-open", "digits", "count-9",
                                     "rev", "rev-small", "rev-high"]

    /// Named unread sets. Each is (channels, messages, activity).
    static let countSets: [String: (channels: Bool, messages: Int, activity: Int)] = [
        "read": (false, 0, 0),
        "few": (true, 3, 5),
        "one": (true, 1, 1),
        "nine": (true, 9, 9),
        "ten": (true, 10, 10),
        "mixed-low": (true, 9, 12),
        "mixed-high": (true, 12, 3),
        "busy": (true, 24, 128),
        "edge": (true, 99, 100),
        "no-channels": (false, 2, 0),
        "dm-only": (false, 5, 0),
    ]

    static let dot = "\u{25CF}"
    /// What digits shows for 10 or more. Two characters are the widest mark the comparison tries.
    static let more = "9+"

    struct Mark: Equatable {
        /// The badge text UIKit draws. nil draws nothing.
        var text: String? = nil
        /// The accessibility value. It keeps the full number whatever the badge shows.
        var spoken: String? = nil
    }

    /// The lists under the bar draw the hard scroll edge effect. dots-glass and the control keep v9's and v8's glass.
    static func hardEdge(_ variant: String) -> Bool {
        variant != "dots-glass" && variant != "count-9" && !pageEnd(variant)
    }

    /// r1 N2. The list ends at the bar's top edge with a 12 pt return to the page colour. No scroll edge effect is drawn.
    static func pageEnd(_ variant: String) -> Bool {
        variant.hasPrefix("rev")
    }

    /// tab is 0 Home, 1 DMs, 2 Activity, 3 Files, 4 Data. selected is the open tab.
    /// inline is UIKit's side-by-side item layout, which iPhones use in landscape. No v10 variant changes its text
    /// with the layout. The size and the place of the dot change there, and TabStudy draws those.
    static func mark(variant: String, tab: Int, channels: Bool, messages: Int, activity: Int,
                     selected: Int, inline: Bool) -> Mark {
        let open = selected == tab
        if variant == "count-9" {
            return control(tab: tab, channels: channels, messages: messages, activity: activity, open: open)
        }
        guard let spoken = spoken(tab: tab, channels: channels, messages: messages, activity: activity) else {
            return Mark()
        }
        // The comparison hides the open tab's dot. VoiceOver still hears the value.
        if open && variant == "dots-hide-open" {
            return Mark(text: nil, spoken: spoken)
        }
        if variant == "digits" && tab != 0 {
            let value = tab == 1 ? messages : activity
            return Mark(text: value > 9 ? more : String(value), spoken: spoken)
        }
        return Mark(text: dot, spoken: spoken)
    }

    /// "dot", a count, "9+", or nil for no mark.
    static func indicator(_ mark: Mark) -> String? {
        guard let text = mark.text else { return nil }
        return text == dot ? "dot" : text
    }

    /// The counts a study starts with. Dots must not depend on the count, so they start with 24 and 128.
    /// digits starts with 3 and 12, one numeral of each kind.
    static func startingCounts(variant: String, unread: Bool) -> (messages: Int, activity: Int) {
        guard unread else { return (0, 0) }
        switch variant {
        case "count-9": return (3, 5)
        case "digits": return (3, 12)
        default: return (24, 128)
        }
    }

    /// Home's signal is channel unread. Mentions are counted once, on Activity. DMs count unread messages.
    private static func spoken(tab: Int, channels: Bool, messages: Int, activity: Int) -> String? {
        switch tab {
        case 0: return channels ? "Unread channels" : nil
        case 1: return counted(messages, one: "unread message", many: "unread messages")
        case 2: return counted(activity, one: "unread notification", many: "unread notifications")
        default: return nil
        }
    }

    private static func counted(_ value: Int, one: String, many: String) -> String? {
        guard value > 0 else { return nil }
        if value > 99 { return "More than 99 " + many }
        return value == 1 ? "1 " + one : "\(value) " + many
    }

    /// v8 count-9, unchanged. Home's dot hides while Home is open and has no spoken value then.
    /// DMs and Activity show a digit for 1 to 9 and the dot from 10, open or not.
    private static func control(tab: Int, channels: Bool, messages: Int, activity: Int, open: Bool) -> Mark {
        switch tab {
        case 0:
            return channels && !open ? Mark(text: dot, spoken: "Unread channels") : Mark()
        case 1, 2:
            let value = tab == 1 ? messages : activity
            guard let spoken = spoken(tab: tab, channels: channels, messages: messages, activity: activity) else {
                return Mark()
            }
            return Mark(text: value > 9 ? dot : String(value), spoken: spoken)
        default:
            return Mark()
        }
    }
}

// MARK: marks-end

private enum Destination: Int, CaseIterable {
    case home, messages, activity, files, data

    var title: String { ["Home", "DMs", "Activity", "Files", "Data"][rawValue] }
    var heading: String { ["Home", "Direct messages", "Activity", "Files", "Data"][rawValue] }

    func symbol(filled: Bool) -> String {
        let base = ["house", "bubble.left.and.bubble.right", "bell", "folder", "cylinder.split.1x2"][rawValue]
        return filled ? base + ".fill" : base
    }
}

/// Realistic root screen under the bar, with system navigation bar items (workspace menu, screen action, Search).
/// extended adds the unread rows the dots variants need behind the bar. The control keeps v8's lists row for row.
/// hardEdge ends the list at the top of the bar with UIKit's hard scroll edge effect.
private final class StudyList: UITableViewController {
    private struct Row {
        var title: String
        var symbol: String
        var detail: String? = nil
        var subtitle: String? = nil
        var bold = false
        var indent = false
        var muted = false
    }

    private struct Section {
        var header: String?
        var rows: [Row]
    }

    private let destination: Destination
    private let sections: [Section]
    private let hardEdge: Bool
    private let pageEnd: Bool

    init(destination: Destination, unread: Bool, extended: Bool, hardEdge: Bool, pageEnd: Bool = false) {
        self.destination = destination
        self.sections = StudyList.content(for: destination, unread: unread, extended: extended)
        self.hardEdge = hardEdge
        self.pageEnd = pageEnd
        super.init(style: .plain)
    }

    required init?(coder: NSCoder) {
        fatalError("StudyList is created in code")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.separatorStyle = .none
        tableView.sectionHeaderTopPadding = 8
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "row")
        navigationItem.leftBarButtonItem = UIBarButtonItem(title: "Northwind", image: nil, primaryAction: nil, menu: workspaceMenu())
        navigationItem.rightBarButtonItems = trailingItems()
        if destination != .home {
            tableView.tableHeaderView = titleHeader(destination.heading)
        }
        // Every variant but dots-glass and the control. The hard effect ends the list at the top of the bar,
        // so no row reads through the glass. UIKit's default lets the list run on behind it.
        if hardEdge, #available(iOS 26.0, *) {
            tableView.bottomEdgeEffect.style = .hard
        }
        // r1 N2. The app's web view has no scroll edge effect at the bottom. The page end draws the edge instead.
        if pageEnd, #available(iOS 26.0, *) {
            tableView.bottomEdgeEffect.isHidden = true
        }
    }

    /// Moves the first text line of an unread row to the height band(table) returns, in the table's content coordinates.
    /// It prefers the longest unread title the list can really rest on and returns false when it had to overscroll.
    func alignUnreadRow(behind band: (UITableView) -> CGFloat) -> Bool {
        var candidates: [(path: IndexPath, length: Int)] = []
        for (sectionIndex, section) in sections.enumerated() {
            for (rowIndex, row) in section.rows.enumerated() where row.bold {
                candidates.append((IndexPath(row: rowIndex, section: sectionIndex), row.title.count))
            }
        }
        if candidates.isEmpty, let last = sections.indices.last, !sections[last].rows.isEmpty {
            // A read list has no unread row. Its last row stands in.
            candidates = [(IndexPath(row: sections[last].rows.count - 1, section: last), 0)]
        }
        candidates.sort { $0.length > $1.length }
        var best: (path: IndexPath, overscroll: CGFloat)?
        for candidate in candidates {
            guard let overscroll = align(candidate.path, behind: band) else { continue }
            if overscroll == 0 { return true }
            if best == nil || overscroll < best!.overscroll {
                best = (candidate.path, overscroll)
            }
        }
        if let best {
            _ = align(best.path, behind: band)
        }
        return false
    }

    /// Returns how far past its resting range the list had to go, 0 when it rests there, nil when the row never loaded.
    private func align(_ path: IndexPath, behind band: (UITableView) -> CGFloat) -> CGFloat? {
        let table = tableView!
        table.scrollToRow(at: path, at: .bottom, animated: false)
        // Rows measure themselves as they come on screen, so the first pass can land a little off.
        for _ in 0..<3 {
            table.layoutIfNeeded()
            guard let cell = table.cellForRow(at: path) else { return nil }
            let text = (cell.contentView as? UIListContentView)?.textLayoutGuide?.layoutFrame
            let body = UIFont.systemFont(ofSize: 17, weight: .semibold)
            let font = UIFontMetrics(forTextStyle: .body).scaledFont(for: body, compatibleWith: cell.traitCollection)
            let line = cell.frame.minY + (text?.minY ?? 11) + font.lineHeight / 2
            table.contentOffset.y += line - band(table)
        }
        table.layoutIfNeeded()
        let lowest = -table.adjustedContentInset.top
        let highest = max(lowest, table.contentSize.height - table.bounds.height + table.adjustedContentInset.bottom)
        let offset = table.contentOffset.y
        if offset < lowest - 0.5 { return lowest - offset }
        if offset > highest + 0.5 { return offset - highest }
        return 0
    }

    private func workspaceMenu() -> UIMenu {
        let profile = UIAction(title: "Jinsu Choi", image: UIImage(systemName: "person.crop.circle")) { _ in }
        profile.subtitle = "jinsu@example.test"
        let general = UIMenu(options: .displayInline, children: [
            UIAction(title: "Settings", image: UIImage(systemName: "gearshape")) { _ in },
            UIAction(title: "About Work System", image: UIImage(systemName: "info.circle")) { _ in },
        ])
        let signOut = UIAction(title: "Sign out", image: UIImage(systemName: "rectangle.portrait.and.arrow.right"), attributes: .destructive) { _ in }
        return UIMenu(title: "northwind.example.test", children: [profile, general, signOut])
    }

    /// Rightmost first, so Search is always last.
    private func trailingItems() -> [UIBarButtonItem] {
        let search = UIBarButtonItem(image: UIImage(systemName: "magnifyingglass"), style: .plain, target: nil, action: nil)
        search.accessibilityLabel = "Search"
        switch destination {
        case .messages:
            let compose = UIBarButtonItem(image: UIImage(systemName: "square.and.pencil"), style: .plain, target: nil, action: nil)
            compose.accessibilityLabel = "New message"
            return [search, compose]
        case .activity:
            let readAll = UIBarButtonItem(image: UIImage(systemName: "checkmark.circle"), style: .plain, target: nil, action: nil)
            readAll.accessibilityLabel = "Mark all as read"
            return [search, readAll]
        default:
            return [search]
        }
    }

    private func titleHeader(_ text: String) -> UIView {
        let container = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 52))
        let label = UILabel(frame: container.bounds.inset(by: UIEdgeInsets(top: 8, left: 16, bottom: 12, right: 16)))
        label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        label.text = text
        label.font = UIFontMetrics(forTextStyle: .title2).scaledFont(for: .systemFont(ofSize: 22, weight: .semibold))
        label.adjustsFontForContentSizeCategory = true
        label.accessibilityTraits = .header
        container.addSubview(label)
        return container
    }

    override func numberOfSections(in tableView: UITableView) -> Int {
        sections.count
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        sections[section].rows.count
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        sections[section].header
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let row = sections[indexPath.section].rows[indexPath.row]
        let cell = tableView.dequeueReusableCell(withIdentifier: "row", for: indexPath)
        var content = row.subtitle == nil ? UIListContentConfiguration.valueCell() : UIListContentConfiguration.subtitleCell()
        content.text = row.title
        content.secondaryText = row.subtitle ?? row.detail
        content.image = UIImage(systemName: row.symbol)
        content.imageProperties.tintColor = row.muted ? .tertiaryLabel : .secondaryLabel
        let weight: UIFont.Weight = row.bold ? .semibold : .regular
        content.textProperties.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17, weight: weight))
        content.textProperties.adjustsFontForContentSizeCategory = true
        content.textProperties.color = row.muted ? .secondaryLabel : .label
        content.textProperties.numberOfLines = 2
        content.secondaryTextProperties.color = .secondaryLabel
        content.secondaryTextProperties.numberOfLines = 2
        if row.indent {
            content.directionalLayoutMargins.leading += 36
        }
        cell.contentConfiguration = content
        cell.accessoryType = destination == .files || destination == .data ? .disclosureIndicator : .none
        return cell
    }

    private static func content(for destination: Destination, unread: Bool, extended: Bool) -> [Section] {
        switch destination {
        case .home:
            var payments = [
                Row(title: "Payments", symbol: "chevron.down", bold: true),
                Row(title: "Issues", symbol: "checklist", indent: true),
                Row(title: "incidents", symbol: "number", detail: unread ? "2" : nil, bold: unread, indent: true),
                Row(title: "reconciliation-and-settlement-reports", symbol: "number", indent: true),
            ]
            if extended {
                // A long unread channel name, so heavy text can pass behind the DMs and Activity marks.
                payments.append(Row(title: "launch-readiness-review", symbol: "number", detail: unread ? "4" : nil, bold: unread, indent: true))
            }
            return [
                Section(header: nil, rows: [
                    Row(title: "Threads", symbol: "text.bubble", detail: unread ? "1" : nil, bold: unread),
                    Row(title: "Sent", symbol: "arrow.up.message"),
                    Row(title: "Later", symbol: "bookmark", detail: "2"),
                    Row(title: "My issues", symbol: "checklist"),
                ]),
                Section(header: "Workspace", rows: [
                    Row(title: "general", symbol: "number"),
                    Row(title: "announcements", symbol: "number", detail: unread ? "2" : nil, bold: unread),
                    Row(title: "design", symbol: "number", detail: unread ? "1" : nil, bold: unread),
                    Row(title: "help-it", symbol: "number", muted: true),
                    Row(title: "random", symbol: "number"),
                ]),
                Section(header: "Projects", rows: [
                    Row(title: "Dashboard", symbol: "chevron.down", bold: true),
                    Row(title: "Issues", symbol: "checklist", indent: true),
                    Row(title: "general", symbol: "number", indent: true),
                    Row(title: "discussion", symbol: "number", detail: unread ? "3" : nil, bold: unread, indent: true),
                ] + payments + [
                    Row(title: "Mobile app", symbol: "chevron.right", detail: unread ? "1" : nil, bold: true),
                ]),
            ]
        case .messages:
            return [Section(header: nil, rows: [
                Row(title: "Anna Park", symbol: "person.crop.circle", subtitle: "Are we ready for the review?", bold: unread),
                Row(title: "Launch team", symbol: "person.2.circle", subtitle: "Mina: I’ll check the numbers.", bold: unread),
                Row(title: "@scout", symbol: "cpu", subtitle: "The nightly export finished with 2 warnings.", bold: unread),
                Row(title: "Mina Kim", symbol: "person.crop.circle", subtitle: "You: The table can stay above the fold if the labels wrap."),
                Row(title: "Sofia Hernández-Villanueva", symbol: "person.crop.circle", subtitle: "한글 입력도 확인했습니다. 내일 다시 볼게요."),
                Row(title: "Jinsu Choi (you)", symbol: "person.crop.circle", subtitle: "Draft for the June campaign summary"),
                Row(title: "Emma Wilson", symbol: "person.crop.circle", subtitle: "Attachment"),
                Row(title: "Hana Sato", symbol: "person.crop.circle", subtitle: "Thanks for the handover notes."),
            ])]
        case .activity:
            var rows = [
                Row(title: "Anna Park mentioned you in Dashboard › # discussion", symbol: "at", subtitle: "Kicking off the mobile pass on the client dashboard.", bold: unread),
                Row(title: "Mina Kim replied to your thread", symbol: "arrowshape.turn.up.left", subtitle: "The table can stay above the fold if the labels wrap.", bold: unread),
                Row(title: "@scout replied in a thread you follow", symbol: "cpu", subtitle: "I compared the two table layouts.", bold: unread),
                Row(title: "Anna Park assigned DSH-001 to you", symbol: "checklist", subtitle: "Redesign the client dashboard"),
                Row(title: "James and 2 others reacted to your thread", symbol: "face.smiling", subtitle: "Spacing tokens for mobile are merged."),
                Row(title: "Emma Wilson shared your thread to # design", symbol: "square.and.arrow.up", subtitle: "Dark mode screenshots are ready for review."),
            ]
            if extended {
                // Two older unread items, so heavy text reaches the bar at the accessibility sizes.
                rows += [
                    Row(title: "Hana Sato mentioned you in Payments › # incidents", symbol: "at", subtitle: "Can you confirm the settlement window before the 5 pm cutoff?", bold: unread),
                    Row(title: "Sofia Hernández-Villanueva replied to your thread", symbol: "arrowshape.turn.up.left", subtitle: "한글 입력도 확인했습니다. 내일 다시 볼게요.", bold: unread),
                ]
            }
            return [Section(header: nil, rows: rows)]
        case .files:
            return [Section(header: "Project files", rows: [
                Row(title: "Dashboard", symbol: "folder", subtitle: "main"),
                Row(title: "Payments", symbol: "folder", subtitle: "main"),
                Row(title: "Mobile app", symbol: "folder", subtitle: "release/0.2"),
                Row(title: "Customer portal replatforming and migration", symbol: "folder", subtitle: "main"),
            ])]
        case .data:
            return [Section(header: "Tables", rows: [
                Row(title: "orders", symbol: "tablecells", subtitle: "Warehouse · sales"),
                Row(title: "customers", symbol: "tablecells", subtitle: "Warehouse · crm"),
                Row(title: "campaign_budget", symbol: "tablecells", subtitle: "Marketing · spring_sale"),
                Row(title: "events", symbol: "tablecells", subtitle: "Analytics · product"),
            ])]
        }
    }
}


/// r1 N2. The page under and behind the bar. Clear at its top, the page colour 12 pt lower at the bar's top edge, then
/// solid to the bottom of the screen. It takes no touches. The colours follow the theme and Increase Contrast.
private final class PageEndView: UIView {
    /// The return above the bar's top edge, as the app's page draws it (mobile.css, 12 px after the last row).
    static let ret: CGFloat = 12
    private let fade = CAGradientLayer()
    private let solid = CALayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        layer.addSublayer(fade)
        layer.addSublayer(solid)
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (view: PageEndView, _: UITraitCollection) in
            view.recolour()
        }
        recolour()
    }

    required init?(coder: NSCoder) {
        fatalError("PageEndView is created in code")
    }

    private func recolour() {
        let page = UIColor.systemBackground.resolvedColor(with: traitCollection)
        // Same steps as the page's CSS return: clear, 22% at a third, 62% at two thirds, solid at the edge.
        fade.colors = [page.withAlphaComponent(0).cgColor, page.withAlphaComponent(0.22).cgColor,
                       page.withAlphaComponent(0.62).cgColor, page.cgColor]
        fade.locations = [0, 0.375, 0.6875, 1]
        solid.backgroundColor = page.cgColor
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fade.frame = CGRect(x: 0, y: 0, width: bounds.width, height: min(Self.ret, bounds.height))
        solid.frame = CGRect(x: 0, y: Self.ret, width: bounds.width, height: max(0, bounds.height - Self.ret))
        CATransaction.commit()
    }
}
