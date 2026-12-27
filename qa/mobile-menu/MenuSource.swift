import UIKit

/// Root tab bar study v9 for the Work System iPhone app. Design code only. Nothing here is linked into the app.
/// UIKit draws the bar, its Liquid Glass, the selection lens and every mark in every variant.
///
/// v8's count-9 showed a digit disc for 1 to 9 and Home's dot from 10, so the larger count carried the weaker mark
/// (review T3 MIX, TEN). On 375 pt phones the one-digit disc on DMs reached the open Activity lens (N-05), in landscape
/// the open tab's mark sat on the lens edge (N-01), and with Bold Text the disc met the filled glyph (N-04).
/// v9 keeps v8's bar (short titles, light symbols, the filled symbol on the open tab) and changes only the marks.
/// - One mark. A tab with unread items shows a 7 pt ink dot, whatever the count. The spoken value keeps the number.
/// - A mark is state. It shows while the tab has unread items and a change of selection never changes it.
///   v8 hid Home's dot while Home was open. The unread rows can be below the fold or under a pushed list.
/// - No mark is wider than the dot and nothing changes between 9 and 10, so no mark reaches a neighbouring lens.
/// - The other variants are comparisons and candidates for the landscape position and for legibility over list text.
final class TabStudy: UITabBarController, UITabBarControllerDelegate {
    /// The variant names. TabMarks.variants describes each one.
    static let variants: [String] = TabMarks.variants

    /// Named unread sets for setCounts(named:). Each is (channels, messages, activity).
    static let countSets: [String: (channels: Bool, messages: Int, activity: Int)] = TabMarks.countSets

    private let variant: String
    private var channels: Bool
    private var messages: Int
    private var activity: Int
    /// The item layout the marks were last styled for. dots-gap depends on it.
    private var styledInline: Bool?
    /// dots-soft and dots-edge only. See bindEdgeEffect().
    private var edgeElement: UIInteraction?

    private var control: Bool { variant == "count-9" }

    /// The scroll edge effect the lists draw behind the bar: "soft", "hard", or "" for UIKit's default.
    private var edge: String {
        switch variant {
        case "dots-soft": return "soft"
        case "dots-edge": return "hard"
        default: return ""
        }
    }

    /// Unknown variant names fall back to dots.
    init(variant: String, section: Int, unread: Bool) {
        self.variant = Self.variants.contains(variant) ? variant : "dots"
        let start = TabMarks.startingCounts(variant: self.variant, unread: unread)
        channels = unread
        messages = start.messages
        activity = start.activity
        super.init(nibName: nil, bundle: nil)
        let extended = !control
        let edge = self.edge
        viewControllers = Destination.allCases.map { destination in
            let list = StudyList(destination: destination, unread: unread, extended: extended, edge: edge)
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
        if variant == "dots-offset-a" {
            assign(dotAppearance(stacked: .zero, inline: UIOffset(horizontal: 3, vertical: 10.5)))
        } else if variant == "dots-offset-b" {
            assign(dotAppearance(stacked: UIOffset(horizontal: -2, vertical: 2), inline: UIOffset(horizontal: 4, vertical: 3)))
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
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            self?.applyBadges()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if styledInline != inlineLayout {
            applyBadges()
        }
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
    /// true restores the variant's own counts (24 and 128, or 3 and 5 in the control), false clears everything.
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
    /// the worst case for review T3 N-03. Returns true when the list can really rest there.
    @discardableResult
    func showContentBehindMarks() -> Bool {
        guard let navigation = selectedViewController as? UINavigationController,
              let list = navigation.topViewController as? StudyList else { return false }
        view.layoutIfNeeded()
        // The centre of the dots below the top of the bar, measured in renders/v8.
        let centre: CGFloat = inlineLayout ? 11.5 : 13.5
        let bar: UITabBar = tabBar
        return list.alignUnreadRow { table in
            bar.convert(CGPoint(x: 0, y: centre), to: table).y
        }
    }

    /// The badge each tab item carries right now, in tab order. nil means no badge.
    var badgeValues: [String?] {
        (tabBar.items ?? []).map { $0.badgeValue }
    }

    /// What each tab shows, in tab order: "dot", a count (control only), or nil.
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

    /// Restyles every mark from the current counts, selection and layout. Safe to call at any time.
    func applyBadges() {
        styledInline = inlineLayout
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
    }

    /// dots-soft and dots-edge only. UIKit draws a scroll edge effect behind navigation bars by itself. v8's frames
    /// show none behind the floating tab bar, so the bar is declared as an element over the bottom edge of the open list.
    private func bindEdgeEffect() {
        guard !edge.isEmpty, isViewLoaded, #available(iOS 26.0, *) else { return }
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

    private func item(for destination: Destination) -> UITabBarItem {
        let weight = UIImage.SymbolConfiguration(weight: .light)
        let image = UIImage(systemName: destination.symbol(filled: false), withConfiguration: weight)
        let selected = UIImage(systemName: destination.symbol(filled: true), withConfiguration: weight)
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

    /// Marks are styled on each item. A dot is label ink on a clear badge. Only the control still draws count discs.
    private func style(_ item: UITabBarItem, for destination: Destination) {
        let mark = mark(for: destination)
        item.badgeValue = mark.text
        // iOS 26 may not announce badges by itself, so the spoken value is explicit. It stays while the mark is hidden.
        item.accessibilityValue = mark.spoken
        let attributes: [NSAttributedString.Key: Any]
        if control && destination != .home && mark.text != TabMarks.dot {
            item.badgeColor = .label
            attributes = [.foregroundColor: UIColor.systemBackground, .font: UIFont.systemFont(ofSize: 10, weight: .semibold)]
        } else {
            item.badgeColor = .clear
            attributes = dotAttributes
        }
        item.setBadgeTextAttributes(attributes, for: .normal)
        item.setBadgeTextAttributes(attributes, for: .selected)
    }

    /// U+25CF in the system font is a 7.1 pt disc at 9 pt and an 8.7 pt disc at 11 pt.
    private var dotAttributes: [NSAttributedString.Key: Any] {
        guard variant == "dots-halo" else {
            return [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 9)]
        }
        // A 1.5 pt stroke centred on the 8.7 pt outline leaves 7.1 pt of ink inside a ring that ends at 10.2 pt.
        // The ring has the colour of the glass at rest, so it only shows where list text passes behind the dot.
        return [
            .foregroundColor: UIColor.label,
            .font: UIFont.systemFont(ofSize: 11),
            .strokeColor: Self.restingGlass,
            .strokeWidth: -13.6,
        ]
    }

    /// The bar's glass with nothing behind it, measured in renders/v8: white in light, 25 of 255 in dark.
    private static let restingGlass = UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(white: 25.0 / 255.0, alpha: 1) : .white
    }

    /// One appearance for the whole bar. Every badge is the same clear dot, so no selection can restyle a mark.
    /// The v5 and v7 appearance failures both needed two badge styles in one bar.
    private func dotAppearance(stacked: UIOffset, inline: UIOffset) -> UITabBarAppearance {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        let layouts: [(UITabBarItemAppearance, UIOffset)] = [
            (appearance.stackedLayoutAppearance, stacked),
            (appearance.inlineLayoutAppearance, inline),
            (appearance.compactInlineLayoutAppearance, inline),
        ]
        for (layout, offset) in layouts {
            for state in [layout.normal, layout.selected, layout.focused, layout.disabled] {
                state.badgeBackgroundColor = .clear
                state.badgeTextAttributes = dotAttributes
                state.badgePositionAdjustment = offset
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
    /// dots           Proposal. A dot on every tab with unread items, open or not. Styled on the items, no bar appearance.
    /// dots-hide-open Comparison. The open tab hides its dot, as v8 did for Home.
    /// dots-gap       Landscape route A. dots, and in the inline layout an en space in front of the dot moves it off the title.
    /// dots-offset-a  Landscape route B. dots drawn through one bar appearance. Stacked offset 0, 0. Inline offset 3, 10.5,
    ///                which should put the dot on the middle line of the title.
    /// dots-offset-b  Landscape route B, second calibration point. Stacked offset -2, 2 and inline offset 4, 3.
    /// dots-halo      Legibility. dots with a 1.5 pt ring in the resting glass colour around each dot.
    /// dots-soft      Legibility. dots over lists that draw the soft scroll edge effect behind the bar.
    /// dots-edge      Legibility. dots over lists that draw the hard scroll edge effect behind the bar.
    /// count-9        Control. v8's final bar, unchanged, so its frames can be compared with renders/v8.
    static let variants: [String] = [
        "dots", "dots-hide-open", "dots-gap", "dots-offset-a", "dots-offset-b", "dots-halo", "dots-soft", "dots-edge", "count-9",
    ]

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
    /// An en space. In the system font at 9 pt it is 4.7 pt wide.
    static let gap = "\u{2002}"

    struct Mark: Equatable {
        /// The badge text UIKit draws. nil draws nothing.
        var text: String? = nil
        /// The accessibility value. It keeps the full number whatever the badge shows.
        var spoken: String? = nil
    }

    /// tab is 0 Home, 1 DMs, 2 Activity, 3 Files, 4 Data. selected is the open tab.
    /// inline is UIKit's side-by-side item layout, which iPhones use in landscape.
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
        return Mark(text: variant == "dots-gap" && inline ? gap + dot : dot, spoken: spoken)
    }

    /// "dot", a count, or nil for no mark.
    static func indicator(_ mark: Mark) -> String? {
        guard let text = mark.text else { return nil }
        return text.hasSuffix(dot) ? "dot" : text
    }

    /// The counts a study starts with. Dots must not depend on the count, so they start with 24 and 128.
    static func startingCounts(variant: String, unread: Bool) -> (messages: Int, activity: Int) {
        guard unread else { return (0, 0) }
        return variant == "count-9" ? (3, 5) : (24, 128)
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
    private let edge: String

    init(destination: Destination, unread: Bool, extended: Bool, edge: String) {
        self.destination = destination
        self.sections = StudyList.content(for: destination, unread: unread, extended: extended)
        self.edge = edge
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
        navigationItem.leftBarButtonItem = FoundationWorkspace.barItem()
        navigationItem.rightBarButtonItems = trailingItems()
        if destination != .home {
            tableView.tableHeaderView = titleHeader(destination.heading)
        }
        // dots-soft and dots-edge only. Soft fades the list out behind the bar. Hard cuts it off with a dividing line.
        if #available(iOS 26.0, *) {
            if edge == "soft" {
                tableView.bottomEdgeEffect.style = .soft
            } else if edge == "hard" {
                tableView.bottomEdgeEffect.style = .hard
            }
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

import UIKit

/// Foundation design · the iPhone workspace button and its menu (contract 1.12, section 4). Version 3, after the real
/// UIKit captures complete2 of version 2 fbc142d8 (intake/workspace-menu/complete2): the menu has no title. Version 2
/// gave it the workspace name, the member's name under Profile.
///
/// Standalone. It needs nothing from TabStudy.swift. In StudyList.viewDidLoad replace the one line that sets
/// navigationItem.leftBarButtonItem with
///
///     navigationItem.leftBarButtonItem = FoundationWorkspace.barItem()
///
/// and leave StudyList.workspaceMenu() unused, or return FoundationWorkspace.menu() from it.
///
/// Launch arguments choose what is shown, so one build captures every variant:
///
///     -WorkspaceMenu name      target. The account row is the command "Profile" with the member's name under it.
///     -WorkspaceMenu profile   version 1 target. "Profile" with the email under it.
///     -WorkspaceMenu person    alternative. The account row is the member's name with the email under it.
///     -WorkspaceMenu v9        the menu and button exactly as native-design/v9 has them, for comparison.
///     -WorkspaceTitle name     one-line menu title, the workspace name (version 2). Default is no title.
///     -WorkspaceTitle both     two-line menu title, name then address (version 1).
///     -WorkspaceTitle address  one-line menu title, address only.
///     -WorkspaceAvatar 24      avatar diameter in points at the default text size. Default 28.
///     -WorkspaceLong           a long workspace name, address, member name and email.
///
/// Written by the foundation designer without an iOS SDK on the design machine. It has not been compiled.
enum FoundationWorkspace {
    enum MenuVariant: String {
        case name
        case profile
        case person
        case v9
    }

    struct Sample {
        var workspace = "Northwind"
        var address = "northwind.example.test"
        var name = "Jinsu Choi"
        var email = "jinsu@example.test"
        var initials = "JC"

        static var long: Sample {
            Sample(
                workspace: "Northwind Trading Platform",
                address: "work.internal.northwind-trading.example.test",
                name: "Alexandria Montgomery-Fitzgerald",
                email: "alexandria.montgomery-fitzgerald@northwind-trading.example.test",
                initials: "AM"
            )
        }
    }

    private static func argument(after flag: String) -> String? {
        let args = ProcessInfo.processInfo.arguments
        guard let index = args.firstIndex(of: flag), index + 1 < args.count else { return nil }
        return args[index + 1]
    }

    static var variant: MenuVariant {
        MenuVariant(rawValue: argument(after: "-WorkspaceMenu") ?? "") ?? .name
    }

    static var sample: Sample {
        ProcessInfo.processInfo.arguments.contains("-WorkspaceLong") ? .long : Sample()
    }

    private static var titleMode: String {
        argument(after: "-WorkspaceTitle") ?? "none"
    }

    private static var avatarDiameter: CGFloat {
        CGFloat(Double(argument(after: "-WorkspaceAvatar") ?? "") ?? 28)
    }

    // MARK: Menu

    /// The workspace menu. The open closure receives "profile", "settings", "about" or "sign-out".
    static func menu(
        _ variant: MenuVariant = FoundationWorkspace.variant,
        sample: Sample = FoundationWorkspace.sample,
        open: @escaping (String) -> Void = { _ in }
    ) -> UIMenu {
        let account: UIAction
        switch variant {
        case .name:
            // m1 showed UIKit hyphenating inside an email at XXXL and AX5 ("jinsu@exam-ple.test"), a hyphen that is not part
            // of the address. A name breaks at its spaces and its own hyphens. The row stays the command Profile, the name
            // and the avatar say whose profile it is, and Settings shows the email.
            account = UIAction(title: "Profile", subtitle: sample.name, image: avatar(initials: sample.initials)) { _ in open("profile") }
        case .profile:
            // A row in a UIMenu is a command. A row that is only a person's name reads as "switch to this account",
            // and UIKit has no disclosure chevron for an action (a chevron means a submenu). So the row is named for
            // what it opens, the email says which account is signed in, and the avatar shows whose profile it is.
            account = UIAction(title: "Profile", subtitle: sample.email, image: avatar(initials: sample.initials)) { _ in open("profile") }
        case .person:
            account = UIAction(title: sample.name, subtitle: sample.email, image: avatar(initials: sample.initials)) { _ in open("profile") }
        case .v9:
            account = UIAction(title: sample.name, subtitle: sample.email, image: UIImage(systemName: "person.crop.circle")) { _ in open("profile") }
        }
        account.discoverabilityTitle = "Open your profile"

        let general = UIMenu(options: .displayInline, children: [
            UIAction(title: "Settings", image: UIImage(systemName: "gearshape")) { _ in open("settings") },
            UIAction(title: "About Work System", image: UIImage(systemName: "info.circle")) { _ in open("about") },
        ])
        let signOut = UIAction(
            title: "Sign out",
            image: UIImage(systemName: "rectangle.portrait.and.arrow.right"),
            attributes: .destructive
        ) { _ in open("sign-out") }

        // No title. The member has just tapped the button that shows the workspace name, and every row is about this one
        // workspace. complete2 showed what a title costs at the accessibility sizes: with a long workspace name
        // at AX5 it takes three lines, so Settings leaves the first view in portrait on both phones and the title and
        // Profile take two whole scrolls in landscape. Version 1 also showed the address hyphenated inside its words
        // ("northwind.exam-ple"). The address is in Settings and on the sign-in screens.
        let title: String
        switch (variant, titleMode) {
        case (.v9, _), (_, "address"): title = sample.address
        case (_, "both"): title = sample.workspace + "\n" + sample.address
        case (_, "name"): title = sample.workspace
        default: title = ""
        }
        return UIMenu(title: title, children: [account, general, signOut])
    }

    // MARK: Bar button

    /// The leading item of a root screen: the workspace name with a small chevron, opening the menu on a tap.
    static func barItem(
        _ variant: MenuVariant = FoundationWorkspace.variant,
        sample: Sample = FoundationWorkspace.sample,
        open: @escaping (String) -> Void = { _ in }
    ) -> UIBarButtonItem {
        let menu = menu(variant, sample: sample, open: open)
        if variant == .v9 {
            return UIBarButtonItem(title: sample.workspace, image: nil, primaryAction: nil, menu: menu)
        }

        var configuration = UIButton.Configuration.plain()
        configuration.title = sample.workspace
        configuration.titleLineBreakMode = .byTruncatingTail
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var outgoing = incoming
            // Bar text keeps UIKit's size at every Dynamic Type setting. The Large Content Viewer covers large text.
            outgoing.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
            return outgoing
        }
        configuration.image = UIImage(
            systemName: "chevron.down",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 11, weight: .bold)
        )
        configuration.imagePlacement = .trailing
        configuration.imagePadding = 4
        configuration.baseForegroundColor = .label
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 12, bottom: 0, trailing: 10)

        let button = UIButton(configuration: configuration)
        button.menu = menu
        button.showsMenuAsPrimaryAction = true
        button.accessibilityLabel = "Workspace, " + sample.workspace
        button.showsLargeContentViewer = true
        button.largeContentTitle = sample.workspace
        button.addInteraction(UILargeContentViewerInteraction())
        // A long name gives way to the trailing items. 200 leaves room for two of them on a 375 pt phone.
        button.widthAnchor.constraint(lessThanOrEqualToConstant: 200).isActive = true
        return UIBarButtonItem(customView: button)
    }

    // MARK: Avatar

    /// The member's avatar for the account row. The app passes the profile photo cropped to a circle. Without a photo
    /// it is the member's initials on a quiet disc, drawn for light and for dark. The size follows Dynamic Type.
    static func avatar(initials: String, photo: UIImage? = nil) -> UIImage {
        let side = UIFontMetrics(forTextStyle: .body).scaledValue(for: avatarDiameter).rounded()
        let size = CGSize(width: side, height: side)

        func draw(_ style: UIUserInterfaceStyle) -> UIImage {
            let traits = UITraitCollection(userInterfaceStyle: style)
            return UIGraphicsImageRenderer(size: size).image { _ in
                let circle = UIBezierPath(ovalIn: CGRect(origin: .zero, size: size))
                if let photo {
                    circle.addClip()
                    photo.draw(in: CGRect(origin: .zero, size: size))
                    return
                }
                UIColor.secondarySystemFill.resolvedColor(with: traits).setFill()
                circle.fill()
                let font = UIFont.systemFont(ofSize: side * 0.38, weight: .medium)
                let text = NSAttributedString(string: initials, attributes: [
                    .font: font,
                    .foregroundColor: UIColor.label.resolvedColor(with: traits),
                ])
                let box = text.size()
                text.draw(at: CGPoint(x: (side - box.width) / 2, y: (side - box.height) / 2))
            }
        }

        let asset = UIImageAsset()
        asset.register(draw(.light).withRenderingMode(.alwaysOriginal), with: UITraitCollection(userInterfaceStyle: .light))
        asset.register(draw(.dark).withRenderingMode(.alwaysOriginal), with: UITraitCollection(userInterfaceStyle: .dark))
        return asset.image(with: UITraitCollection.current)
    }
}
