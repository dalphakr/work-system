import UIKit

/// Root tab bar study for the Work System iPhone app. Design code only.
/// UIKit draws the bar, its Liquid Glass and the selection in every variant.
/// Study v2: Home keeps an unread signal (a dot while channels or followed threads are unread),
/// DMs and Activity keep counts, and the badge lookup no longer shadows its own name.
final class TabStudy: UITabBarController {
    /// current       Today's bar for comparison: long titles, filled symbol when selected, red badges (Home count, Messages count, Notifications dot).
    /// labels        Short titles, one outline symbol in both states, secondary ink when unselected, ink badges (Home dot, DMs and Activity counts).
    /// labels-light  Labels with light symbols and regular-weight titles set through UITabBarAppearance.
    /// icons         No visible titles, the same outline symbols, spoken names for VoiceOver, ink badges.
    /// icons-red     Icons with the system red badge, to judge badge emphasis.
    static let variants: [String] = ["current", "labels", "labels-light", "icons", "icons-red"]

    private let variant: String
    private let unread: Bool

    init(variant: String, section: Int, unread: Bool) {
        self.variant = Self.variants.contains(variant) ? variant : "labels"
        self.unread = unread
        super.init(nibName: nil, bundle: nil)
        viewControllers = Destination.allCases.map { destination in
            let navigation = UINavigationController(rootViewController: StudyList(destination: destination, unread: unread))
            navigation.tabBarItem = item(for: destination)
            return navigation
        }
        selectedIndex = min(max(section, 0), Destination.allCases.count - 1)
    }

    required init?(coder: NSCoder) {
        fatalError("TabStudy is created in code")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // The product tint is monochrome in every variant.
        view.tintColor = .label
        if variant != "current" {
            tabBar.unselectedItemTintColor = .secondaryLabel
        }
        if variant == "labels-light" {
            applyQuietTitles()
        }
        applyBadges()
    }

    private func item(for destination: Destination) -> UITabBarItem {
        if variant == "current" {
            return UITabBarItem(
                title: destination.longTitle,
                image: UIImage(systemName: destination.symbol),
                selectedImage: UIImage(systemName: destination.symbol + ".fill")
            )
        }
        // One outline symbol for both states. Selection is the system lens and full ink.
        let weight: UIImage.SymbolWeight = variant == "labels-light" ? .light : .regular
        let symbol = UIImage(systemName: destination.symbol, withConfiguration: UIImage.SymbolConfiguration(weight: weight))
        let showsTitle = variant.hasPrefix("labels")
        let item = UITabBarItem(title: showsTitle ? destination.shortTitle : nil, image: symbol, selectedImage: symbol)
        item.accessibilityLabel = destination.spokenName
        return item
    }

    private func applyQuietTitles() {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        let layouts = [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance, appearance.compactInlineLayoutAppearance]
        for layout in layouts {
            layout.normal.iconColor = .secondaryLabel
            layout.normal.titleTextAttributes = [.foregroundColor: UIColor.secondaryLabel, .font: UIFont.systemFont(ofSize: 10, weight: .regular)]
            layout.selected.iconColor = .label
            layout.selected.titleTextAttributes = [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 10, weight: .medium)]
        }
        tabBar.standardAppearance = appearance
        tabBar.scrollEdgeAppearance = appearance
    }

    private func applyBadges() {
        let inkBadges = variant != "current" && variant != "icons-red"
        for (index, destination) in Destination.allCases.enumerated() {
            guard let item = viewControllers?[index].tabBarItem else { continue }
            let value = unread ? self.badge(for: destination) : nil
            item.badgeValue = value?.text
            // iOS 26 may not announce badges by itself, so the spoken value is explicit.
            item.accessibilityValue = value?.spoken
            if inkBadges {
                item.badgeColor = .label
                item.setBadgeTextAttributes([.foregroundColor: UIColor.systemBackground], for: .normal)
            }
        }
    }

    /// Today Home carries a count of mentions and unread threads, Messages a count, Notifications a dot.
    /// The proposals keep Home's unread signal as a dot (channel unread and mentions alike) and count mentions once, on Activity.
    /// An empty badgeValue is UIKit's dot. Check its size in the screenshots.
    private func badge(for destination: Destination) -> (text: String, spoken: String)? {
        switch (variant == "current", destination) {
        case (true, .home): return ("12", "12 unread")
        case (false, .home): return ("", "Unread channels")
        case (_, .messages): return ("3", "3 unread messages")
        case (true, .activity): return ("", "Unread notifications")
        case (false, .activity): return ("5", "5 unread")
        default: return nil
        }
    }
}

private enum Destination: Int, CaseIterable {
    case home, messages, activity, files, data

    var longTitle: String { ["Home", "Messages", "Notifications", "Files", "Data"][rawValue] }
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
