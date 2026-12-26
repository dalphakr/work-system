import UIKit

/// Root tab bar study for the Work System iPhone app. Design code only.
/// UIKit draws the bar, its Liquid Glass, the selection and every badge in every variant.
/// Study v5 (follows v4)
/// - v4 drew Home's dot into a bitmap image. Any non-symbol image on one item changed the whole bar's layout:
///   Home's title rose, the other titles dropped about 2 pt and "Activity" truncated to "Acti…" even with nothing
///   unread. Home keeps its SF Symbol in every variant here.
/// - The dot is UIKit's own badge with a clear background and a 9 pt U+25CF as its value, which draws a 7 pt ink dot.
///   UIKit's empty badge (v3) was an 18 pt solid disc, as heavy as a count, while channel unread ranks below counts.
final class TabStudy: UITabBarController {
    /// labels-light    v3 proposal as captured. Home uses UIKit's empty badge (18 pt disc). Baseline for layout and truncation.
    /// badge-dot       Proposal. Home's badge through its own UITabBarAppearance: clear background, 9 pt dot glyph in label ink,
    ///                 moved 5.5 pt left and 1.5 pt up so it sits just right of the house instead of where counts sit.
    /// badge-dot-item  The same dot set only through the item's badgeColor and badge text attributes, under the bar appearance's
    ///                 ink badge background. Shows which one UIKit honours, with the dot at the count position.
    /// badge-dot-busy  badge-dot with 99+ on DMs and Activity, to check badge width and title truncation.
    static let variants: [String] = ["labels-light", "badge-dot", "badge-dot-item", "badge-dot-busy"]

    private let variant: String
    private var unread: Bool

    init(variant: String, section: Int, unread: Bool) {
        self.variant = Self.variants.contains(variant) ? variant : "badge-dot"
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
        let appearance = barAppearance(homeDot: false)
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

    /// Changes the unread state after the bar is on screen, the way the app updates it from the server.
    func setUnread(_ unread: Bool) {
        self.unread = unread
        applyBadges()
    }

    /// The badge each tab item carries right now, in tab order. nil means no badge, "" means UIKit's empty badge,
    /// "\u{25CF}" means the dot.
    var badgeValues: [String?] {
        (tabBar.items ?? []).map { $0.badgeValue }
    }

    /// What each tab shows, in tab order: a count, "badge" for UIKit's empty badge, "dot" for the dot badge, or nil.
    var indicators: [String?] {
        Destination.allCases.map { destination -> String? in
            guard unread, let value = badge(for: destination) else { return nil }
            if destination == .home {
                return value.text.isEmpty ? "badge" : "dot"
            }
            return value.text
        }
    }

    private func item(for destination: Destination) -> UITabBarItem {
        // One light outline symbol for both states. Selection is the system lens and the title weight.
        let symbol = UIImage(systemName: destination.symbol, withConfiguration: UIImage.SymbolConfiguration(weight: .light))
        let item = UITabBarItem(title: destination.shortTitle, image: symbol, selectedImage: symbol)
        item.accessibilityLabel = destination.spokenName
        if destination == .home && variant != "labels-light" && variant != "badge-dot-item" {
            // Home's own appearance carries the same titles as the bar and the dot badge style.
            let appearance = barAppearance(homeDot: true)
            item.standardAppearance = appearance
            item.scrollEdgeAppearance = appearance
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
        let value = unread ? badge(for: destination) : nil
        item.badgeValue = value?.text
        // iOS 26 may not announce badges by itself, and the dot glyph must not be read out, so the spoken value is explicit.
        item.accessibilityValue = value?.spoken
        if destination == .home && variant == "badge-dot-item" {
            item.badgeColor = .clear
            for state in [UIControl.State.normal, .selected] {
                item.setBadgeTextAttributes([.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 9)], for: state)
            }
            return
        }
        if destination == .home && variant != "labels-light" {
            // The dot's color, size and place come from Home's appearance.
            return
        }
        item.badgeColor = .label
        item.setBadgeTextAttributes([.foregroundColor: UIColor.systemBackground], for: .normal)
        item.setBadgeTextAttributes([.foregroundColor: UIColor.systemBackground], for: .selected)
    }

    /// Titles 10 Regular and 10 Medium when selected, ink count badges. With homeDot the badge is the dot instead:
    /// no background, a 9 pt U+25CF in label ink (a 7 pt dot), moved from the count position to just right of the house.
    private func barAppearance(homeDot: Bool) -> UITabBarAppearance {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        let layouts = [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance, appearance.compactInlineLayoutAppearance]
        for layout in layouts {
            layout.normal.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .regular)]
            layout.selected.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .medium)]
            for state in [layout.normal, layout.selected] {
                if homeDot {
                    state.badgeBackgroundColor = .clear
                    state.badgeTextAttributes = [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 9)]
                    state.badgePositionAdjustment = UIOffset(horizontal: -5.5, vertical: -1.5)
                } else {
                    state.badgeBackgroundColor = .label
                    state.badgeTextAttributes = [.foregroundColor: UIColor.systemBackground]
                }
            }
        }
        return appearance
    }

    /// Home's unread signal is channel unread (a dot). Mentions are counted once, on Activity. DMs count unread conversations.
    private func badge(for destination: Destination) -> (text: String, spoken: String)? {
        let busy = variant == "badge-dot-busy"
        switch destination {
        case .home: return (variant == "labels-light" ? "" : "\u{25CF}", "Unread channels")
        case .messages: return busy ? ("99+", "More than 99 unread messages") : ("3", "3 unread messages")
        case .activity: return busy ? ("99+", "More than 99 unread") : ("5", "5 unread")
        default: return nil
        }
    }
}

private enum Destination: Int, CaseIterable {
    case home, messages, activity, files, data

    var shortTitle: String { ["Home", "DMs", "Activity", "Files", "Data"][rawValue] }
    var spokenName: String { ["Home", "Direct messages", "Activity", "Files", "Data"][rawValue] }
    var symbol: String { ["house", "paperplane", "bell", "folder", "cylinder"][rawValue] }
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
            tableView.tableHeaderView = titleHeader(destination.spokenName)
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

