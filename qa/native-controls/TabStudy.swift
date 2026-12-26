import UIKit

/// Root tab bar study for the Work System iPhone app. Design code only.
/// UIKit draws the bar, its Liquid Glass, the selection and the count badges in every variant.
/// Study v4 (follows v3, which settled titles, weights, symbols and ink count badges)
/// - v3 showed that an empty badgeValue is an 18 pt solid disc, the same size as a count. Channel unread ranks
///   below DM and Activity counts, so the dot variants draw a 7 pt dot into Home's symbol instead and leave
///   Home's badgeValue empty. Counts stay system badges.
/// - Home's image is composed in both states, so the item does not move when the dot comes and goes.
/// - The composed image follows Bold Text through a trait registration. Large Content Viewer gets the plain symbol.
final class TabStudy: UITabBarController {
    /// labels-light  v3 proposal as captured: Home uses UIKit's empty badge. Kept for a same-build comparison.
    /// dot           Proposal. Home's dot is 7 pt, 2 pt right of the house and level with the chimney top, on a canvas 4 pt larger on every side.
    /// dot-tight     Fallback if the larger canvas moves the item: 6 pt dot inside the symbol's own canvas.
    static let variants: [String] = ["labels-light", "dot", "dot-tight"]

    private let variant: String
    private var unread: Bool

    init(variant: String, section: Int, unread: Bool) {
        self.variant = Self.variants.contains(variant) ? variant : "dot"
        self.unread = unread
        super.init(nibName: nil, bundle: nil)
        viewControllers = Destination.allCases.map { destination in
            let navigation = UINavigationController(rootViewController: StudyList(destination: destination, unread: unread))
            navigation.tabBarItem = item(for: destination)
            return navigation
        }
        selectedIndex = min(max(section, 0), Destination.allCases.count - 1)
        applyBadges()
        // Bold Text changes the symbol weight. The composed Home image is redrawn to match.
        registerForTraitChanges([UITraitLegibilityWeight.self]) { (controller: TabStudy, _: UITraitCollection) in
            controller.applyBadges()
        }
    }

    required init?(coder: NSCoder) {
        fatalError("TabStudy is created in code")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // The product tint is monochrome in every variant.
        view.tintColor = .label
        applyQuietTitles()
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

    /// The badge each tab item carries right now, in tab order. nil means no badge, "" means UIKit's empty badge.
    var badgeValues: [String?] {
        (tabBar.items ?? []).map { $0.badgeValue }
    }

    /// What each tab shows, in tab order: a count, "badge" for UIKit's empty badge, "dot" for the dot drawn into Home's image, or nil.
    var indicators: [String?] {
        Destination.allCases.map { destination -> String? in
            guard unread, let value = badge(for: destination) else { return nil }
            if destination == .home {
                return drawsHomeDot ? "dot" : "badge"
            }
            return value.text
        }
    }

    private var drawsHomeDot: Bool {
        variant != "labels-light"
    }

    private func item(for destination: Destination) -> UITabBarItem {
        // One light outline symbol for both states. Selection is the system lens and the title weight.
        let symbol = UIImage(systemName: destination.symbol, withConfiguration: UIImage.SymbolConfiguration(weight: .light))
        let item = UITabBarItem(title: destination.shortTitle, image: symbol, selectedImage: symbol)
        item.accessibilityLabel = destination.spokenName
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
        // iOS 26 may not announce badges or images by itself, so the spoken value is explicit.
        item.accessibilityValue = value?.spoken
        if destination == .home && drawsHomeDot {
            let image = homeImage(dot: value != nil)
            item.image = image
            item.selectedImage = image
            item.largeContentSizeImage = UIImage(systemName: destination.symbol)
            item.badgeValue = nil
            return
        }
        item.badgeValue = value?.text
        item.badgeColor = .label
        item.setBadgeTextAttributes([.foregroundColor: UIColor.systemBackground], for: .normal)
        item.setBadgeTextAttributes([.foregroundColor: UIColor.systemBackground], for: .selected)
    }

    /// Home's symbol with the channel unread dot drawn into it, as one template image, so the dot takes the item's ink
    /// in both states and both themes. The clear ring keeps the dot apart from the chimney.
    private func homeImage(dot: Bool) -> UIImage {
        let bold = traitCollection.legibilityWeight == .bold
        // 23 pt reproduces the size UIKit gave the light outline symbols in study v3 (house ink 25 x 23 pt).
        let configuration = UIImage.SymbolConfiguration(pointSize: 23, weight: bold ? .regular : .light)
        guard let symbol = UIImage(systemName: Destination.home.symbol, withConfiguration: configuration) else {
            return UIImage()
        }
        let tight = variant == "dot-tight"
        let pad: CGFloat = tight ? 0 : 4
        let diameter: CGFloat = tight ? 6 : 7
        let ring: CGFloat = 1.5
        // The house's ink ends about 3 pt inside the symbol canvas on the right and 2.7 pt below its top.
        let center = tight
            ? CGPoint(x: symbol.size.width - 3, y: 3)
            : CGPoint(x: pad + symbol.size.width - 1, y: pad + 3.7)
        let canvas = CGSize(width: symbol.size.width + pad * 2, height: symbol.size.height + pad * 2)
        let drawn = UIGraphicsImageRenderer(size: canvas).image { context in
            symbol.withTintColor(.black, renderingMode: .alwaysOriginal).draw(at: CGPoint(x: pad, y: pad))
            guard dot else { return }
            let outer = diameter / 2 + ring
            context.cgContext.setBlendMode(.clear)
            context.cgContext.fillEllipse(in: CGRect(x: center.x - outer, y: center.y - outer, width: outer * 2, height: outer * 2))
            context.cgContext.setBlendMode(.normal)
            context.cgContext.setFillColor(UIColor.black.cgColor)
            context.cgContext.fillEllipse(in: CGRect(x: center.x - diameter / 2, y: center.y - diameter / 2, width: diameter, height: diameter))
        }
        // Layout keeps using the symbol's own frame and baseline, so the larger canvas does not shift the item.
        let symbolInsets = symbol.alignmentRectInsets
        let insets = UIEdgeInsets(
            top: symbolInsets.top + pad,
            left: symbolInsets.left + pad,
            bottom: symbolInsets.bottom + pad,
            right: symbolInsets.right + pad
        )
        var composed = drawn.withAlignmentRectInsets(insets)
        if let baseline = symbol.baselineOffsetFromBottom {
            composed = composed.withBaselineOffset(fromBottom: baseline + pad)
        }
        return composed.withRenderingMode(.alwaysTemplate)
    }

    private func applyQuietTitles() {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        let layouts = [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance, appearance.compactInlineLayoutAppearance]
        for layout in layouts {
            layout.normal.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .regular)]
            layout.selected.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .medium)]
            for state in [layout.normal, layout.selected] {
                state.badgeBackgroundColor = .label
                state.badgeTextAttributes = [.foregroundColor: UIColor.systemBackground]
            }
        }
        tabBar.standardAppearance = appearance
        tabBar.scrollEdgeAppearance = appearance
    }

    /// Home's unread signal is channel unread (a dot). Mentions are counted once, on Activity. DMs count unread conversations.
    private func badge(for destination: Destination) -> (text: String, spoken: String)? {
        switch destination {
        case .home: return ("", "Unread channels")
        case .messages: return ("3", "3 unread messages")
        case .activity: return ("5", "5 unread")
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

