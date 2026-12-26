import UIKit

/// Root tab bar study for the Work System iPhone app. Design code only.
/// UIKit draws the bar, its Liquid Glass, the selection and every badge in every variant.
/// Study v8 answers review t2 T2-01. v7 dot-small passed in all 156 frames, and its single-digit counts and Home dot
/// stayed clear of the selection lens on every phone. Wider badges did not. "24" is about 21 pt wide and "99+" about
/// 28 pt (29 pt with Bold Text), against 15 pt for one digit, so the open tab's lens edge crossed them, and on the
/// iPhone SE and 13 mini the next tab's lens did too.
/// - count-9 keeps dot-small unchanged for counts 1 to 9. From 10 the tab shows the same 7 pt dot as Home, and the
///   accessibility value keeps the number. Every visible mark is then one digit or the dot, the two widths t2 cleared.
/// - count-9-plus-busy and open-clear-busy are the two other fixes t2 suggested, run beside count-9 for comparison.
/// - dot-small and dot-small-busy are v7's code, unchanged, so their frames can be compared byte for byte.
/// - Shared with v7: no bar appearance, badges styled on the items only, item title fonts, filled symbol on the
///   selected tab, bubbles for DMs, the split cylinder for Data, and Home's mark only while another tab is selected.
final class TabStudy: UITabBarController {
    /// dot-small          v7 unchanged. Home dot, DMs 3 and Activity 5 as ink discs with 10 pt Semibold numerals.
    /// dot-small-busy     v7 unchanged. dot-small with 24 on DMs and 99+ on Activity (128 unread).
    /// count-9            Proposed. dot-small for counts 1 to 9. A count of 10 or more shows Home's dot instead.
    /// count-9-busy       count-9 with 24 on DMs and 128 on Activity, so both show the dot.
    /// count-9-plus-busy  Comparison. Counts of 10 or more show 9+.
    /// open-clear-busy    Comparison. dot-small-busy, and the open tab hides its own count the way Home hides its dot.
    static let variants: [String] = ["dot-small", "dot-small-busy", "count-9", "count-9-busy", "count-9-plus-busy", "open-clear-busy"]

    /// Named unread sets for setCounts(named:). Each is (channels, messages, activity).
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
    ]

    private let variant: String
    private var channels: Bool
    private var messages: Int
    private var activity: Int

    private var busy: Bool { variant.hasSuffix("-busy") }

    init(variant: String, section: Int, unread: Bool) {
        self.variant = Self.variants.contains(variant) ? variant : "count-9"
        let busy = self.variant.hasSuffix("-busy")
        channels = unread
        messages = unread ? (busy ? 24 : 3) : 0
        activity = unread ? (busy ? 128 : 5) : 0
        super.init(nibName: nil, bundle: nil)
        viewControllers = Destination.allCases.map { destination in
            let navigation = UINavigationController(rootViewController: StudyList(destination: destination, unread: unread))
            navigation.tabBarItem = item(for: destination)
            return navigation
        }
        selectedIndex = min(max(section, 0), Destination.allCases.count - 1)
        applyBadges()
    }

    required init?(coder: NSCoder) {
        fatalError("TabStudy is created in code")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // The product tint is monochrome in every variant.
        view.tintColor = .label
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        applyBadges()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        applyBadges()
    }

    // Home's mark depends on which tab is selected, so every way the selection changes refreshes the badges.
    override var selectedIndex: Int {
        didSet { applyBadges() }
    }

    override var selectedViewController: UIViewController? {
        didSet { applyBadges() }
    }

    // A tap may change the selection without the public setters, so the bar's own callback refreshes the badges too.
    override func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        super.tabBar(tabBar, didSelect: item)
        applyBadges()
    }

    /// Changes the unread state after the bar is on screen, the way the app updates it from the server.
    /// true restores the variant's own counts (3 and 5, or 24 and 128 in the busy variants), false clears everything.
    func setUnread(_ unread: Bool) {
        channels = unread
        messages = unread ? (busy ? 24 : 3) : 0
        activity = unread ? (busy ? 128 : 5) : 0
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

    /// Scrolls the selected list down so the bar sits over scrolled content (scroll edge, and minimising where UIKit does it).
    func showScrolledContent() {
        guard let navigation = selectedViewController as? UINavigationController,
              let list = navigation.topViewController as? UITableViewController else { return }
        let table = list.tableView!
        let bottom = max(0, table.contentSize.height - table.bounds.height + table.adjustedContentInset.bottom)
        table.setContentOffset(CGPoint(x: 0, y: min(bottom, 480)), animated: true)
    }

    /// The badge each tab item carries right now, in tab order. nil means no badge.
    var badgeValues: [String?] {
        (tabBar.items ?? []).map { $0.badgeValue }
    }

    /// What each tab shows, in tab order: a count, "dot" for the small dot, or nil.
    var indicators: [String?] {
        Destination.allCases.map { destination -> String? in
            guard let mark = badge(for: destination), let text = mark.text else { return nil }
            return text == Self.dot ? "dot" : text
        }
    }

    /// The spoken value each tab item carries right now, in tab order. nil means none.
    var spokenValues: [String?] {
        (tabBar.items ?? []).map { $0.accessibilityValue }
    }

    /// The counts behind the marks: channels (1 or 0), messages, activity.
    var unreadCounts: [Int] {
        [channels ? 1 : 0, messages, activity]
    }

    private static let dot = "\u{25CF}"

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

    private func applyBadges() {
        for (index, controller) in (viewControllers ?? []).enumerated() {
            guard let destination = Destination(rawValue: index) else { continue }
            style(controller.tabBarItem, for: destination)
        }
        // The bar's own items, in case UIKit holds copies of the controllers' items.
        for (index, item) in (tabBar.items ?? []).enumerated() {
            guard let destination = Destination(rawValue: index) else { continue }
            style(item, for: destination)
        }
    }

    /// Badges are styled on each item and nowhere else. The dot is label ink on a clear badge, a count is an ink disc.
    private func style(_ item: UITabBarItem, for destination: Destination) {
        let mark = badge(for: destination)
        item.badgeValue = mark?.text
        // iOS 26 may not announce badges by itself, so the spoken value is explicit. It stays when the mark is hidden.
        item.accessibilityValue = mark?.spoken
        var attributes: [NSAttributedString.Key: Any]
        if destination == .home || mark?.text == Self.dot {
            item.badgeColor = .clear
            attributes = [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 9)]
        } else {
            item.badgeColor = .label
            attributes = [.foregroundColor: UIColor.systemBackground, .font: UIFont.systemFont(ofSize: 10, weight: .semibold)]
        }
        item.setBadgeTextAttributes(attributes, for: .normal)
        item.setBadgeTextAttributes(attributes, for: .selected)
    }

    /// Home's signal is channel unread. Mentions are counted once, on Activity. DMs count unread messages.
    /// text nil with a spoken value means the mark is hidden but VoiceOver still hears the count.
    private func badge(for destination: Destination) -> (text: String?, spoken: String)? {
        switch destination {
        case .home:
            guard channels else { return nil }
            // Home's mark shows only while another tab is selected, because the open Home list shows the unread channels.
            if selectedIndex == Destination.home.rawValue { return nil }
            return (Self.dot, "Unread channels")
        case .messages:
            return count(messages, for: destination, one: "unread message", many: "unread messages", v7: "unread messages")
        case .activity:
            return count(activity, for: destination, one: "unread notification", many: "unread notifications", v7: "unread")
        default:
            return nil
        }
    }

    private func count(_ value: Int, for destination: Destination, one: String, many: String, v7: String) -> (text: String?, spoken: String)? {
        guard value > 0 else { return nil }
        let capped = value > 99 ? "99+" : String(value)
        switch variant {
        case "dot-small", "dot-small-busy":
            // v7's strings, unchanged.
            return (capped, value > 99 ? "More than 99 " + v7 : "\(value) " + v7)
        case "open-clear-busy":
            let open = selectedIndex == destination.rawValue
            return (open ? nil : capped, spoken(value, one: one, many: many))
        case "count-9-plus-busy":
            return (value > 9 ? "9+" : String(value), spoken(value, one: one, many: many))
        default:
            return (value > 9 ? Self.dot : String(value), spoken(value, one: one, many: many))
        }
    }

    private func spoken(_ value: Int, one: String, many: String) -> String {
        if value > 99 { return "More than 99 " + many }
        return value == 1 ? "1 " + one : "\(value) " + many
    }
}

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

    init(destination: Destination, unread: Bool) {
        self.destination = destination
        self.sections = StudyList.content(for: destination, unread: unread)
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

    private static func content(for destination: Destination, unread: Bool) -> [Section] {
        switch destination {
        case .home:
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
                    Row(title: "Payments", symbol: "chevron.down", bold: true),
                    Row(title: "Issues", symbol: "checklist", indent: true),
                    Row(title: "incidents", symbol: "number", detail: unread ? "2" : nil, bold: unread, indent: true),
                    Row(title: "reconciliation-and-settlement-reports", symbol: "number", indent: true),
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
            return [Section(header: nil, rows: [
                Row(title: "Anna Park mentioned you in Dashboard › # discussion", symbol: "at", subtitle: "Kicking off the mobile pass on the client dashboard.", bold: unread),
                Row(title: "Mina Kim replied to your thread", symbol: "arrowshape.turn.up.left", subtitle: "The table can stay above the fold if the labels wrap.", bold: unread),
                Row(title: "@scout replied in a thread you follow", symbol: "cpu", subtitle: "I compared the two table layouts.", bold: unread),
                Row(title: "Anna Park assigned DSH-001 to you", symbol: "checklist", subtitle: "Redesign the client dashboard"),
                Row(title: "James and 2 others reacted to your thread", symbol: "face.smiling", subtitle: "Spacing tokens for mobile are merged."),
                Row(title: "Emma Wilson shared your thread to # design", symbol: "square.and.arrow.up", subtitle: "Dark mode screenshots are ready for review."),
            ])]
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

