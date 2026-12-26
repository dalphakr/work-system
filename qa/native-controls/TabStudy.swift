import UIKit

/// Root tab bar study for the Work System iPhone app. Design code only.
/// UIKit draws the bar, its Liquid Glass, the selection and every badge in every variant.
/// Study v6 (follows v5 and the independent review t1)
/// - v5: a tab item's own appearance restyles every badge in the bar while that tab is selected, and item badge
///   settings lose to the bar appearance. So every variant here styles badges only through the one bar appearance.
/// - t1 T01: the selected tab was marked only by the glass lens and a Medium title, which Bold Text and busy content
///   erase. The filled variants give the selected tab the filled form of its symbol (house.fill and so on).
/// - t1 T02 and T03: Home's empty badge is an 18 pt disc, as large as a count. The small variants set a 10 pt badge
///   font on the bar appearance to see whether UIKit shrinks every badge disc, the empty one included.
/// - t1 T04 and T05: 99+ ran under the selection lens. The busy variants compare 99+ with a 9+ cap.
/// - t1 T06 and T10: DMs takes two speech bubbles and Data the split cylinder in the filled variants. The outline
///   variant keeps the paper plane and the single cylinder for a same-build comparison.
/// - t1 T09: in the filled variants Home's mark shows only while another tab is selected, because the open Home list
///   already shows which channels are unread.
final class TabStudy: UITabBarController {
    /// outline              v5 labels-light rebuilt as the baseline: one outline symbol in both states, empty badge on Home.
    /// filled               Filled symbol on the selected tab, bubbles for DMs, split cylinder for Data, default badges,
    ///                      Home's empty badge only while another tab is selected.
    /// filled-small         filled with a 10 pt Semibold badge font on the bar appearance.
    /// filled-small-busy    filled-small with 99+ on DMs and Activity.
    /// filled-small-capped  filled-small with busy counts capped at 9+.
    static let variants: [String] = ["outline", "filled", "filled-small", "filled-small-busy", "filled-small-capped"]

    private let variant: String
    private var unread: Bool

    private var filled: Bool { variant != "outline" }
    private var smallBadges: Bool { variant.hasPrefix("filled-small") }

    init(variant: String, section: Int, unread: Bool) {
        self.variant = Self.variants.contains(variant) ? variant : "filled-small"
        self.unread = unread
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
        let appearance = barAppearance()
        tabBar.standardAppearance = appearance
        tabBar.scrollEdgeAppearance = appearance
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
    func setUnread(_ unread: Bool) {
        self.unread = unread
        applyBadges()
    }

    /// Scrolls the selected list down so the bar sits over scrolled content (scroll edge, and minimising where UIKit does it).
    func showScrolledContent() {
        guard let navigation = selectedViewController as? UINavigationController,
              let list = navigation.topViewController as? UITableViewController else { return }
        let table = list.tableView!
        let bottom = max(0, table.contentSize.height - table.bounds.height + table.adjustedContentInset.bottom)
        table.setContentOffset(CGPoint(x: 0, y: min(bottom, 480)), animated: true)
    }

    /// The badge each tab item carries right now, in tab order. nil means no badge, "" means UIKit's empty badge.
    var badgeValues: [String?] {
        (tabBar.items ?? []).map { $0.badgeValue }
    }

    /// What each tab shows, in tab order: a count, "badge" for UIKit's empty badge, or nil.
    var indicators: [String?] {
        Destination.allCases.map { destination -> String? in
            guard let value = badge(for: destination) else { return nil }
            return value.text.isEmpty ? "badge" : value.text
        }
    }

    private func item(for destination: Destination) -> UITabBarItem {
        let weight = UIImage.SymbolConfiguration(weight: .light)
        let image = UIImage(systemName: destination.symbol(filled: false, variant: variant), withConfiguration: weight)
        let selected = UIImage(systemName: destination.symbol(filled: filled, variant: variant), withConfiguration: weight)
        // The accessible name is the title, so voice control finds the word on screen. DMs also answers to its full name.
        let item = UITabBarItem(title: destination.title, image: image, selectedImage: selected)
        if destination == .messages {
            item.accessibilityUserInputLabels = ["DMs", "Direct messages"]
        }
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

    private func style(_ item: UITabBarItem, for destination: Destination) {
        let value = badge(for: destination)
        item.badgeValue = value?.text
        // iOS 26 may not announce badges by itself, so the spoken value is explicit.
        item.accessibilityValue = value?.spoken
        item.badgeColor = .label
        item.setBadgeTextAttributes([.foregroundColor: UIColor.systemBackground], for: .normal)
        item.setBadgeTextAttributes([.foregroundColor: UIColor.systemBackground], for: .selected)
    }

    /// Titles 10 Regular and 10 Medium when selected, ink badges. The small variants also set a 10 pt Semibold badge font.
    private func barAppearance() -> UITabBarAppearance {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        let layouts = [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance, appearance.compactInlineLayoutAppearance]
        for layout in layouts {
            layout.normal.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .regular)]
            layout.selected.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .medium)]
            for state in [layout.normal, layout.selected] {
                state.badgeBackgroundColor = .label
                if smallBadges {
                    state.badgeTextAttributes = [.foregroundColor: UIColor.systemBackground, .font: UIFont.systemFont(ofSize: 10, weight: .semibold)]
                } else {
                    state.badgeTextAttributes = [.foregroundColor: UIColor.systemBackground]
                }
            }
        }
        return appearance
    }

    /// Home's signal is channel unread, an empty badge. Mentions are counted once, on Activity. DMs count unread messages.
    private func badge(for destination: Destination) -> (text: String, spoken: String)? {
        guard unread else { return nil }
        switch destination {
        case .home:
            // The filled variants hide Home's mark while Home is open, because its list shows the unread channels.
            if filled && selectedIndex == Destination.home.rawValue { return nil }
            return ("", "Unread channels")
        case .messages:
            switch variant {
            case "filled-small-busy": return ("99+", "More than 99 unread messages")
            case "filled-small-capped": return ("9+", "More than 9 unread messages")
            default: return ("3", "3 unread messages")
            }
        case .activity:
            switch variant {
            case "filled-small-busy": return ("99+", "More than 99 unread")
            case "filled-small-capped": return ("9+", "More than 9 unread")
            default: return ("5", "5 unread")
            }
        default:
            return nil
        }
    }
}

private enum Destination: Int, CaseIterable {
    case home, messages, activity, files, data

    var title: String { ["Home", "DMs", "Activity", "Files", "Data"][rawValue] }
    var heading: String { ["Home", "Direct messages", "Activity", "Files", "Data"][rawValue] }

    func symbol(filled: Bool, variant: String) -> String {
        let outline = variant == "outline"
        let base = [
            "house",
            outline ? "paperplane" : "bubble.left.and.bubble.right",
            "bell",
            "folder",
            outline ? "cylinder" : "cylinder.split.1x2",
        ][rawValue]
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

