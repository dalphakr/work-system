// ConversationMenuStudy.swift
// Work System mobile, conversation menu study v1 (design-v2/native-design/menus/v1).
//
// A standalone UIKit study of the system Liquid Glass menus for conversations on iOS 26. The conversation content is a
// WKWebView page drawn from the conversation designer's example data (design-v2/fixtures/data.json and
// design-v2/conversations/src/data.js), the way the app's conversation pages are web content. UIKit owns the chrome
// around it: the navigation bar, the message context menu with a targeted preview, the bar's ellipsis menu, the composer's
// attach menu and the Issue chip menus (conversation spec sections 3.3, 3.4, 3.6 and 4).
// UIKit and WebKit only. No app code, no network, no secrets. Geist, Geist Mono and the cover image are embedded below.
//
// Entry: ConversationMenuStudy.makeRoot() returns the root UINavigationController (HOST.md).
// Launch arguments, read from the UserDefaults argument domain ("-MenuScreen thread"):
//   -MenuScreen channel | thread | issue              opens that screen on launch (default: the index list)
//   -MenuTheme light | dark | system                  forces the interface style of the study's window (default system)
//   -MenuIssue checks | files | data | draft | none   the pull request linked to DSH-001 (default checks)
//   -MenuTypingPress blur | keep                      a long press while typing closes the keyboard first, or keeps it (default blur)
//   -MenuFocus <message id>                           scrolls that message to 30% from the top after load
//   -MenuAccessory hidden | system                    hides WebKit's input accessory bar through StudyWebView, or keeps it (default hidden)
//   -MenuDebug 1                                      adds the element "study.regions" whose value lists the reported rectangles
// Text size uses the standard argument -UIPreferredContentSizeCategoryName (for example UICTContentSizeCategoryAccessibilityXXXL),
// so no device setting changes. Every API used here is public UIKit or WebKit.

import UIKit
import WebKit

// MARK: - Entry point

@MainActor
public enum ConversationMenuStudy {
    /// The study's root view controller. Set it as the window's rootViewController.
    public static func makeRoot() -> UINavigationController {
        let options = StudyOptions.fromLaunchArguments()
        let model = StudyModel(pullCase: options.pullCase)
        let index = StudyIndexViewController(model: model, options: options)
        let navigation = UINavigationController(rootViewController: index)
        navigation.overrideUserInterfaceStyle = options.interfaceStyle
        navigation.setViewControllers(index.stack(opening: options.screen), animated: false)
        return navigation
    }

    /// Menus and alerts draw in the window, so -MenuTheme sets the window's style as well as the navigation controller's.
    static func applyTheme(_ style: UIUserInterfaceStyle, to window: UIWindow?) {
        guard style != .unspecified, let window, window.overrideUserInterfaceStyle != style else { return }
        window.overrideUserInterfaceStyle = style
    }
}

// MARK: - Options

enum StudyScreen: String {
    case index, channel, thread, issue
}

/// The pull request linked to DSH-001, which decides the Status menu's second lines (spec 3.6, ST-07 on mobile).
enum PullCase: String {
    case checks // open, checks running: Completed is disabled
    case files // open, files, checks passed: Completed merges it
    case data // open, Structured Data: Completed applies its data changes
    case draft // draft: Need review marks it ready, Completed is disabled
    case none // no pull request: every status applies
}

struct StudyOptions {
    var screen: StudyScreen
    var interfaceStyle: UIUserInterfaceStyle
    var pullCase: PullCase
    var closesKeyboardOnPress: Bool
    var focusMessage: String?
    var showsSystemAccessory: Bool
    var debug: Bool

    static func fromLaunchArguments() -> StudyOptions {
        let defaults = UserDefaults.standard
        let style: UIUserInterfaceStyle
        switch defaults.string(forKey: "MenuTheme") {
        case "light": style = .light
        case "dark": style = .dark
        default: style = .unspecified
        }
        return StudyOptions(
            screen: StudyScreen(rawValue: defaults.string(forKey: "MenuScreen") ?? "") ?? .index,
            interfaceStyle: style,
            pullCase: PullCase(rawValue: defaults.string(forKey: "MenuIssue") ?? "") ?? .checks,
            closesKeyboardOnPress: defaults.string(forKey: "MenuTypingPress") != "keep",
            focusMessage: defaults.string(forKey: "MenuFocus"),
            showsSystemAccessory: defaults.string(forKey: "MenuAccessory") == "system",
            debug: defaults.bool(forKey: "MenuDebug")
        )
    }
}

// MARK: - Model

@MainActor
final class StudyPost {
    let id: String
    let isMine: Bool
    let hasText: Bool
    let fileName: String?
    let parentID: String?
    let hasIssue: Bool
    let canCreateIssue: Bool
    var replyCount: Int
    var isSaved: Bool
    var isCompleted = false
    var isFollowing: Bool
    var isDeleted = false
    var myReactions: Set<String>

    init(_ id: String, mine: Bool = false, text: Bool = true, file: String? = nil, parent: String? = nil, issue: Bool = false,
         canCreateIssue: Bool = true, replies: Int = 0, saved: Bool = false, following: Bool = false, reactions: Set<String> = []) {
        self.id = id
        self.isMine = mine
        self.hasText = text
        self.fileName = file
        self.parentID = parent
        self.hasIssue = issue
        self.canCreateIssue = canCreateIssue
        self.replyCount = replies
        self.isSaved = saved
        self.isFollowing = following
        self.myReactions = reactions
    }
}

struct StatusRow {
    var subtitle: String?
    var isDisabled = false
    var needsDesktop = false
}

@MainActor
final class StudyIssue {
    static let statuses = ["Backlog", "To-do", "In progress", "Need review", "Completed", "Closed"]
    static let priorities = ["No priority", "High", "Medium", "Low"]
    static let members = ["Jinsu Choi", "Anna Park", "Mina Kim"]

    let id = "DSH-001"
    let pullCase: PullCase
    var title = "Redesign the client dashboard"
    var status: String
    var priority = "High"
    var assignee: String? = "Jinsu Choi"
    var due = "Dec 29"

    init(pullCase: PullCase) {
        self.pullCase = pullCase
        status = pullCase == .draft ? "In progress" : "Need review"
    }

    /// The second line and availability of a status in the Status menu (spec 3.6). Provisional until the issue subset is sealed.
    func row(for newStatus: String) -> StatusRow {
        let pull = "pull request #14"
        switch (pullCase, newStatus) {
        case (.none, _):
            return StatusRow()
        case (.draft, "Need review"):
            return StatusRow(subtitle: "Desktop only · Marks \(pull) ready", needsDesktop: true)
        case (.draft, "Completed"):
            return StatusRow(subtitle: "Pull request is still a draft", isDisabled: true)
        case (.checks, "Completed"):
            return StatusRow(subtitle: "Checks are running", isDisabled: true)
        case (.files, "Completed"):
            return StatusRow(subtitle: "Desktop only · Merges \(pull)", needsDesktop: true)
        case (.data, "Completed"):
            return StatusRow(subtitle: "Desktop only · Applies data changes to Warehouse", needsDesktop: true)
        case (_, "Closed"):
            return StatusRow(subtitle: "Desktop only · Closes \(pull)", needsDesktop: true)
        default:
            return StatusRow()
        }
    }

    /// The alert for a status that would change the pull request (spec 3.6, "A status that needs desktop").
    func desktopAlert(for newStatus: String) -> (title: String, message: String) {
        let finish = "To finish, open this thread in Work System on a computer."
        switch newStatus {
        case "Completed" where pullCase == .data:
            return ("Complete \(id) on desktop",
                    "Completing this issue also applies the data changes in pull request #14 to Warehouse. The mobile app can't apply data changes. \(finish)")
        case "Completed":
            return ("Complete \(id) on desktop",
                    "Completing this issue also squashes and merges pull request #14 into main. The mobile app can't change pull requests. \(finish)")
        case "Closed":
            return ("Close \(id) on desktop",
                    "Closing this issue also closes pull request #14. The mobile app can't change pull requests. \(finish)")
        default:
            return ("Move \(id) to Need review on desktop",
                    "Moving this issue to Need review also marks draft pull request #14 as ready for review. The mobile app can't change pull requests. \(finish)")
        }
    }
}

@MainActor
final class StudyModel {
    let issue: StudyIssue
    var draftStatus = "To-do"
    var draftPriority = "No priority"
    let posts: [String: StudyPost]

    init(pullCase: PullCase) {
        issue = StudyIssue(pullCase: pullCase)
        let list = [
            StudyPost("long", reactions: ["👀"]),
            StudyPost("t1", issue: true, canCreateIssue: false, replies: 3, saved: true, following: true, reactions: ["👍"]),
            StudyPost("t2", mine: true, following: true),
            StudyPost("t3"),
            StudyPost("r1", parent: "t1", replies: 1, following: true),
            StudyPost("t4", replies: 1, following: true),
            StudyPost("t5"),
            StudyPost("t6", file: "Campaign.pdf"),
            StudyPost("r2", mine: true, parent: "t1", following: true),
            StudyPost("r3", parent: "t1"),
        ]
        posts = Dictionary(uniqueKeysWithValues: list.map { ($0.id, $0) })
    }
}

// MARK: - Index

@MainActor
final class StudyIndexViewController: UITableViewController {
    private let model: StudyModel
    private let options: StudyOptions
    private let rows: [(screen: StudyScreen, title: String, detail: String)] = [
        (.channel, "# discussion", "Message menus and the attach menu"),
        (.thread, "DSH-001", "Bar menu, Issue chips and replies"),
        (.issue, "# discussion with an Issue draft", "The composer's Status and Priority menus"),
    ]

    init(model: StudyModel, options: StudyOptions) {
        self.model = model
        self.options = options
        super.init(style: .insetGrouped)
        title = "Northwind"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        ConversationMenuStudy.applyTheme(options.interfaceStyle, to: view.window)
    }

    /// The navigation stack that opens a screen, so its back button leads where the app's would.
    func stack(opening screen: StudyScreen) -> [UIViewController] {
        switch screen {
        case .index: return [self]
        case .channel: return [self, makeScreen(.channel)]
        case .thread: return [self, makeScreen(.channel), makeScreen(.thread)]
        case .issue: return [self, makeScreen(.issue)]
        }
    }

    private func makeScreen(_ screen: StudyScreen) -> ConversationViewController {
        ConversationViewController(screen: screen, model: model, options: options)
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let row = rows[indexPath.row]
        let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
        var content = UIListContentConfiguration.subtitleCell()
        content.text = row.title
        content.secondaryText = row.detail
        cell.contentConfiguration = content
        cell.accessoryType = .disclosureIndicator
        cell.accessibilityIdentifier = "study.index.\(row.screen.rawValue)"
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        navigationController?.pushViewController(makeScreen(rows[indexPath.row].screen), animated: true)
    }
}

// MARK: - Menu button

/// A transparent button laid over a web control (attach tool, Issue chips). The web copy underneath is aria-hidden, so
/// VoiceOver meets this button once. Its menu can attach above the composer card instead of at the control.
@MainActor
final class MenuButton: UIButton {
    /// Distance from the button's top edge to the point where its menu attaches. nil keeps UIKit's placement.
    var attachmentOffset: CGFloat?
    var onHighlight: ((Bool) -> Void)?

    override var isHighlighted: Bool {
        didSet {
            if oldValue != isHighlighted { onHighlight?(isHighlighted) }
        }
    }

    override func menuAttachmentPoint(for configuration: UIContextMenuConfiguration) -> CGPoint {
        guard let offset = attachmentOffset else { return super.menuAttachmentPoint(for: configuration) }
        return CGPoint(x: bounds.midX, y: offset)
    }
}

/// Keeps the web view's script handler from retaining the view controller.
@MainActor
final class ScriptMessageProxy: NSObject, WKScriptMessageHandler {
    weak var target: ConversationViewController?

    init(target: ConversationViewController) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.receive(message.body)
    }
}

// MARK: - Conversation screen

@MainActor
final class ConversationViewController: UIViewController, UIContextMenuInteractionDelegate {
    private let screen: StudyScreen
    private let model: StudyModel
    private let options: StudyOptions
    private var webView: WKWebView!
    /// Message rows in page coordinates, as the web page last reported them.
    private var messageRects: [String: CGRect] = [:]
    /// The composer card in web view coordinates.
    private var composerCard: CGRect = .zero
    private var viewportHeight: CGFloat = 0
    private var isTyping = false
    private var overlays: [String: MenuButton] = [:]
    private var overlayConstraints: [String: [NSLayoutConstraint]] = [:]
    private var liftedMessage: String?
    private var liftedPreview: UIView?
    private var offsetObservation: NSKeyValueObservation?
    private let regions = UIView()

    init(screen: StudyScreen, model: StudyModel, options: StudyOptions) {
        self.screen = screen
        self.model = model
        self.options = options
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        configureNavigationItem()

        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(ScriptMessageProxy(target: self), name: "study")
        configuration.dataDetectorTypes = []
        let web = StudyWebView(frame: .zero, configuration: configuration)
        web.showsSystemAccessory = options.showsSystemAccessory
        web.translatesAutoresizingMaskIntoConstraints = false
        web.isOpaque = false
        web.backgroundColor = .systemBackground
        web.scrollView.backgroundColor = .systemBackground
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        web.accessibilityIdentifier = "study.web"
        web.isInspectable = options.debug
        view.addSubview(web)
        // The page runs under the bar and to the bottom edge. The keyboard guide lifts its bottom inside the keyboard's own
        // animation (spec 2.6), and the page reads the remaining insets from env(safe-area-inset-*).
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        webView = web

        // The long press belongs to the web view itself. The page turns off text selection and the callout outside the
        // editor, so WebKit has no long press of its own on a message.
        web.addInteraction(UIContextMenuInteraction(delegate: self))

        offsetObservation = web.scrollView.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.updateRegions() }
        }
        if options.debug { installRegions() }
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (controller: ConversationViewController, _: UITraitCollection) in
            controller.run("setRootSize('\(StudyPage.rootFontSize(for: controller.traitCollection))')")
        }
        web.loadHTMLString(StudyPage.html(for: screen, model: model, rootSize: StudyPage.rootFontSize(for: traitCollection),
                                          focus: options.focusMessage), baseURL: nil)
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        ConversationMenuStudy.applyTheme(options.interfaceStyle, to: view.window)
    }

    private func configureNavigationItem() {
        navigationItem.largeTitleDisplayMode = .never
        if screen == .thread {
            navigationItem.title = model.issue.id
            navigationItem.subtitle = "Dashboard › # discussion"
            let more = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), menu: UIMenu(children: [
                UIDeferredMenuElement.uncached { [weak self] completion in
                    completion(self?.messageMenuElements(for: "t1") ?? [])
                },
            ]))
            more.accessibilityLabel = "More"
            more.accessibilityIdentifier = "menu.bar.more"
            navigationItem.rightBarButtonItem = more
        } else {
            // The channel's own ellipsis menu belongs to the foundation and stays out of this study.
            navigationItem.title = "# discussion"
            navigationItem.subtitle = "Dashboard"
        }
    }

    // MARK: Web page messages

    func receive(_ body: Any) {
        guard let message = body as? [String: Any], let kind = message["kind"] as? String else { return }
        switch kind {
        case "layout":
            applyLayout(message)
        case "react":
            if let id = message["id"] as? String, let emoji = message["emoji"] as? String, let post = model.posts[id] {
                if message["on"] as? Bool == true { post.myReactions.insert(emoji) } else { post.myReactions.remove(emoji) }
            }
        default:
            break
        }
    }

    private func applyLayout(_ message: [String: Any]) {
        viewportHeight = Self.number(message["viewport"])
        isTyping = message["typing"] as? Bool ?? false
        composerCard = Self.rect(message["card"])
        var rects: [String: CGRect] = [:]
        for entry in message["messages"] as? [[String: Any]] ?? [] {
            if let id = entry["id"] as? String { rects[id] = Self.rect(entry) }
        }
        messageRects = rects
        let inPage = (message["inPage"] as? [String: Any] ?? [:]).mapValues(Self.rect)
        let fixed = (message["fixed"] as? [String: Any] ?? [:]).mapValues(Self.rect)
        syncOverlays(inPage: inPage, fixed: fixed)
        updateRegions()
    }

    private static func number(_ value: Any?) -> CGFloat {
        CGFloat((value as? NSNumber)?.doubleValue ?? 0)
    }

    private static func rect(_ value: Any?) -> CGRect {
        let entry = value as? [String: Any] ?? [:]
        return CGRect(x: number(entry["x"]), y: number(entry["y"]), width: number(entry["w"]), height: number(entry["h"]))
    }

    func run(_ script: String) {
        webView?.evaluateJavaScript(script, completionHandler: nil)
    }

    private func toast(_ text: String) {
        run("toast(\(Self.jsString(text)))")
    }

    private static func jsString(_ text: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: text, options: [.fragmentsAllowed])) ?? Data()
        return String(data: data, encoding: .utf8) ?? "\"\""
    }

    // MARK: Overlay buttons over web controls

    /// In-page controls (the thread's Issue chips) scroll with the page, so their buttons live in the web view's scroll view.
    /// Fixed controls (the composer's tools and chips) are pinned to the web view's bottom edge, so they ride on the keyboard.
    private func syncOverlays(inPage: [String: CGRect], fixed: [String: CGRect]) {
        let wanted = Set(inPage.keys).union(fixed.keys)
        for (name, button) in overlays where !wanted.contains(name) {
            NSLayoutConstraint.deactivate(overlayConstraints[name] ?? [])
            overlayConstraints[name] = nil
            button.removeFromSuperview()
            overlays[name] = nil
        }
        for (name, frame) in inPage {
            let button = overlay(named: name, in: webView.scrollView)
            button.frame = frame
        }
        for (name, frame) in fixed {
            let button = overlay(named: name, in: view)
            NSLayoutConstraint.deactivate(overlayConstraints[name] ?? [])
            let constraints = [
                button.leadingAnchor.constraint(equalTo: webView.leadingAnchor, constant: frame.minX),
                button.bottomAnchor.constraint(equalTo: webView.bottomAnchor, constant: frame.maxY - viewportHeight),
                button.widthAnchor.constraint(equalToConstant: frame.width),
                button.heightAnchor.constraint(equalToConstant: frame.height),
            ]
            NSLayoutConstraint.activate(constraints)
            overlayConstraints[name] = constraints
            // Spec 3.3: the composer's menus attach 8 above the card, so they open upward over the conversation.
            button.attachmentOffset = composerCard.minY - frame.minY - 8
        }
    }

    private func overlay(named name: String, in container: UIView) -> MenuButton {
        if let existing = overlays[name] { return existing }
        let button = MenuButton(type: .custom)
        button.translatesAutoresizingMaskIntoConstraints = container !== webView.scrollView
        button.accessibilityIdentifier = name
        button.accessibilityLabel = Self.overlayLabels[name]
        button.showsMenuAsPrimaryAction = true
        button.menu = UIMenu(title: Self.overlayTitles[name] ?? "", children: [
            UIDeferredMenuElement.uncached { [weak self] completion in
                completion(self?.overlayMenuElements(name) ?? [])
            },
        ])
        button.onHighlight = { [weak self] on in
            self?.run("pressOverlay('\(name)', \(on))")
        }
        container.addSubview(button)
        overlays[name] = button
        updateOverlayValues()
        return button
    }

    private static let overlayLabels = [
        "compose.attach": "Attach",
        "compose.status": "Status",
        "compose.priority": "Priority",
        "thread.issue.status": "Status",
        "thread.issue.priority": "Priority",
        "thread.issue.assignee": "Assignee",
    ]

    private static let overlayTitles = [
        "compose.status": "Status",
        "compose.priority": "Priority",
        "thread.issue.status": "Status",
        "thread.issue.priority": "Priority",
        "thread.issue.assignee": "Assignee",
    ]

    private func updateOverlayValues() {
        overlays["compose.status"]?.accessibilityValue = model.draftStatus
        overlays["compose.priority"]?.accessibilityValue = model.draftPriority
        overlays["thread.issue.status"]?.accessibilityValue = model.issue.status
        overlays["thread.issue.priority"]?.accessibilityValue = model.issue.priority
        overlays["thread.issue.assignee"]?.accessibilityValue = model.issue.assignee ?? "No assignee"
    }

    private func overlayMenuElements(_ name: String) -> [UIMenuElement] {
        switch name {
        case "compose.attach": return attachMenuElements()
        case "compose.status": return statusActions(forDraft: true)
        case "compose.priority": return priorityActions(forDraft: true)
        case "thread.issue.status": return statusActions(forDraft: false)
        case "thread.issue.priority": return priorityActions(forDraft: false)
        case "thread.issue.assignee": return assigneeElements()
        default: return []
        }
    }

    // MARK: Long press on a message

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard let host = interaction.view else { return nil }
        let inWeb = host.convert(location, to: webView)
        if composerCard.contains(inWeb) || webView.hitTest(inWeb, with: nil) is MenuButton { return nil }
        let inPage = host.convert(location, to: webView.scrollView)
        guard let id = messageRects.first(where: { $0.value.contains(inPage) })?.key, model.posts[id] != nil else { return nil }
        return UIContextMenuConfiguration(identifier: id as NSString, previewProvider: nil) { [weak self] _ in
            UIMenu(children: self?.messageMenuElements(for: id) ?? [])
        }
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                                highlightPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
        guard let id = (configuration.identifier as? NSString) as String?, let preview = makePreview(for: id) else { return nil }
        liftedPreview = preview.view
        return preview
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                                dismissalPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
        // The source is hidden while the menu is open, so the dismissal reuses the snapshot taken at the lift.
        guard let id = (configuration.identifier as? NSString) as String?, let view = liftedPreview,
              let target = previewTarget(for: id, size: view.bounds.size) else { return nil }
        return UITargetedPreview(view: view, parameters: previewParameters(for: view.bounds), target: target)
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration,
                                animator: (any UIContextMenuInteractionAnimating)?) {
        guard let id = (configuration.identifier as? NSString) as String? else { return }
        liftedMessage = id
        // Spec section 4: the source is a rect inside the web view, which UIKit can't hide, so the page hides it.
        run("setLifted('\(id)', true)")
        if isTyping && options.closesKeyboardOnPress { run("blurComposer()") }
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
                                animator: (any UIContextMenuInteractionAnimating)?) {
        guard let id = liftedMessage else { return }
        liftedMessage = nil
        let restore = { [weak self] in
            self?.run("setLifted('\(id)', false)")
            self?.liftedPreview = nil
        }
        if let animator { animator.addCompletion(restore) } else { restore() }
    }

    /// A snapshot of the message row, inset 8 from the screen edges and rounded 12, capped at 42% of the screen height with a
    /// fade where it is cut (spec 3.4).
    private func makePreview(for id: String) -> UITargetedPreview? {
        guard let pageRect = messageRects[id] else { return nil }
        let row = webView.scrollView.convert(pageRect, to: webView)
        let inset: CGFloat = 8
        let screenHeight = view.window?.bounds.height ?? view.bounds.height
        let cap = (screenHeight * 0.42).rounded(.down)
        let source = CGRect(x: inset, y: row.minY, width: webView.bounds.width - inset * 2, height: min(row.height, cap))
        guard let snapshot = webView.resizableSnapshotView(from: source, afterScreenUpdates: false, withCapInsets: .zero) else { return nil }
        let container = UIView(frame: CGRect(origin: .zero, size: source.size))
        container.backgroundColor = .systemBackground
        snapshot.frame = container.bounds
        container.addSubview(snapshot)
        if row.height > cap {
            let fade = PreviewFade(frame: CGRect(x: 0, y: source.height - 56, width: source.width, height: 56))
            container.addSubview(fade)
        }
        guard let target = previewTarget(for: id, size: source.size) else { return nil }
        return UITargetedPreview(view: container, parameters: previewParameters(for: container.bounds), target: target)
    }

    private func previewTarget(for id: String, size: CGSize) -> UIPreviewTarget? {
        guard let pageRect = messageRects[id] else { return nil }
        let row = webView.scrollView.convert(pageRect, to: webView)
        return UIPreviewTarget(container: webView, center: CGPoint(x: webView.bounds.midX, y: row.minY + size.height / 2))
    }

    private func previewParameters(for bounds: CGRect) -> UIPreviewParameters {
        let parameters = UIPreviewParameters()
        parameters.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: 12)
        parameters.backgroundColor = .systemBackground
        return parameters
    }

    // MARK: Message menu (spec 3.4, buildMenu in conversations/src/menus.jsx)

    func messageMenuElements(for id: String) -> [UIMenuElement] {
        guard let post = model.posts[id] else { return [] }
        if post.isDeleted {
            return [inline([followAction(post)]), inline([copyLinkAction()])]
        }
        var elements: [UIMenuElement] = []
        let palette = ["👍", "❤️", "🎉"].map { reactionAction($0, post: post) } + [
            action("Add reaction", image: StudyGlyphs.addReaction(), id: "menu.add-reaction") { [weak self] in
                self?.toast("Add reaction sheet (not in this study)")
            },
        ]
        elements.append(UIMenu(options: .displayInline, preferredElementSize: .small, children: palette))

        let share = action("Share", symbol: "paperplane", id: "menu.share") { [weak self] in self?.toast("Share page (not in this study)") }
        share.accessibilityLabel = "Share to a channel or DM"
        let copy = post.hasText
            ? action("Copy text", symbol: "doc.on.doc", id: "menu.copy-text") { [weak self] in self?.toast("Copied") }
            : copyLinkAction()
        elements.append(UIMenu(options: .displayInline, preferredElementSize: .medium, children: [replyAction(post), share, copy]))

        var later: [UIMenuElement] = [
            action("Mark as unread", symbol: "envelope", id: "menu.unread") { [weak self] in self?.toast("Marked as unread") },
            followAction(post),
            action(post.isSaved ? "Remove from Later" : "Save for later", symbol: post.isSaved ? "bookmark.slash" : "bookmark",
                   id: "menu.save") { [weak self] in
                post.isSaved.toggle()
                post.isCompleted = false
                self?.run("setSaved('\(post.id)', \(post.isSaved))")
                self?.toast(post.isSaved ? "Saved for later" : "Removed from Later")
            },
        ]
        if post.isSaved {
            later.append(action(post.isCompleted ? "Move back to Later" : "Mark completed",
                                symbol: post.isCompleted ? "arrow.uturn.backward" : "checkmark.circle", id: "menu.complete") { [weak self] in
                post.isCompleted.toggle()
                self?.toast(post.isCompleted ? "Marked completed" : "Moved back to Later")
            })
        }
        elements.append(inline(later))

        var link: [UIMenuElement] = []
        if post.hasText { link.append(copyLinkAction()) }
        link.append(action("Send link…", subtitle: "To another app", symbol: "square.and.arrow.up", id: "menu.send-link") { [weak self] in
            self?.presentShareSheet(for: post)
        })
        if let file = post.fileName {
            link.append(action("Save to Files", symbol: "arrow.down.doc", id: "menu.save-file") { [weak self] in
                self?.toast("Saves \(file) (system)")
            })
        }
        elements.append(inline(link))

        var context: [UIMenuElement] = [
            action("View context", symbol: "text.book.closed", id: "menu.context") { [weak self] in self?.toast("Thread context (not in this study)") },
        ]
        if let parent = post.parentID, screen != .thread {
            context.append(action("Open parent thread", symbol: "arrow.turn.left.up", id: "menu.parent") { [weak self] in
                self?.openThread(from: parent)
            })
        }
        elements.append(inline(context))

        var make: [UIMenuElement] = []
        if post.isMine {
            make.append(action("Edit", symbol: "pencil", id: "menu.edit") { [weak self] in self?.toast("Editing (not in this study)") })
        }
        if post.hasIssue {
            make.append(issueSubmenu())
        } else if post.canCreateIssue {
            make.append(action("Create new issue", symbol: "checklist", id: "menu.create-issue") { [weak self] in self?.toast("Created DSH-004") })
        }
        if !make.isEmpty { elements.append(inline(make)) }

        if post.isMine {
            elements.append(inline([
                action("Delete", symbol: "trash", id: "menu.delete", attributes: .destructive) { [weak self] in
                    self?.confirmDelete(post)
                },
            ]))
        }
        return elements
    }

    private func reactionAction(_ emoji: String, post: StudyPost) -> UIAction {
        let names = ["👍": "thumbs up", "❤️": "red heart", "🎉": "party popper"]
        let on = post.myReactions.contains(emoji)
        return action("React with \(names[emoji] ?? emoji)", image: StudyGlyphs.emoji(emoji), id: "menu.react.\(names[emoji] ?? emoji)",
                      state: on ? .on : .off) { [weak self] in
            if on { post.myReactions.remove(emoji) } else { post.myReactions.insert(emoji) }
            self?.run("setReaction('\(post.id)', '\(emoji)', \(!on))")
        }
    }

    private func replyAction(_ post: StudyPost) -> UIAction {
        action("Reply", symbol: "bubble.left", id: "menu.reply") { [weak self] in
            guard let self else { return }
            if self.screen == .thread && (post.id == "t1" || post.parentID == "t1") {
                // Reply on the open thread's original focuses the composer. Whether WebKit raises the keyboard for a
                // programmatic focus is one of the study's questions.
                self.run("focusComposer()")
            } else {
                self.openThread(from: post.id)
            }
        }
    }

    private func followAction(_ post: StudyPost) -> UIAction {
        action(post.isFollowing ? "Unfollow thread" : "Follow thread", symbol: post.isFollowing ? "bell.slash" : "bell",
               id: "menu.follow") { [weak self] in
            post.isFollowing.toggle()
            self?.toast(post.isFollowing ? "Following thread" : "Unfollowed thread")
        }
    }

    private func copyLinkAction() -> UIAction {
        action("Copy link", symbol: "link", id: "menu.copy-link") { [weak self] in self?.toast("Link copied") }
    }

    private func openThread(from id: String) {
        guard id == "t1" || model.posts[id]?.parentID == "t1" else {
            toast("Opens the thread (not in this study)")
            return
        }
        navigationController?.pushViewController(ConversationViewController(screen: .thread, model: model, options: options), animated: true)
    }

    private func presentShareSheet(for post: StudyPost) {
        guard let url = URL(string: "https://northwind.example.test/dashboard/discussion/\(post.id)") else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        present(sheet, animated: true)
    }

    // MARK: Issue menus (spec 3.6, provisional)

    private func issueSubmenu() -> UIMenu {
        let issue = model.issue
        let values: [UIMenuElement] = [
            UIMenu(title: "Change status", subtitle: issue.status, image: StudyGlyphs.status(issue.status), children: statusActions(forDraft: false)),
            UIMenu(title: "Set priority", subtitle: issue.priority, image: StudyGlyphs.priority(issue.priority),
                   children: priorityActions(forDraft: false)),
            action("Set due date", subtitle: issue.due, symbol: "calendar", id: "issue.due") { [weak self] in
                self?.toast("Due date sheet (not in this study)")
            },
            UIMenu(title: "Assign to…", subtitle: issue.assignee ?? "No assignee", image: UIImage(systemName: "person.crop.circle"),
                   children: assigneeElements()),
        ]
        let edits: [UIMenuElement] = [
            action("Rename issue", symbol: "character.cursor.ibeam", id: "issue.rename") { [weak self] in self?.presentRename() },
            action("Regenerate title", symbol: "sparkles", id: "issue.regenerate") { [weak self] in self?.toast("Generating title…") },
            action("Copy issue ID", symbol: "doc.on.doc", id: "issue.copy-id") { [weak self] in self?.toast("Copied") },
        ]
        // Remove issue is offered to its author when no pull request is linked (IS-17). DSH-001 is Anna Park's thread, so the
        // reader never sees it here.
        return UIMenu(title: "Issue \(issue.id)", image: UIImage(systemName: "checklist"), children: [inline(values), inline(edits)])
    }

    private func statusActions(forDraft: Bool) -> [UIMenuElement] {
        StudyIssue.statuses.map { status in
            // A new issue has no pull request yet, so the composer's Status menu has no second lines.
            let row = forDraft ? StatusRow() : model.issue.row(for: status)
            let current = forDraft ? model.draftStatus : model.issue.status
            return action(status, subtitle: row.subtitle, image: StudyGlyphs.status(status), id: "status.\(status)",
                          attributes: row.isDisabled ? .disabled : [], state: status == current ? .on : .off) { [weak self] in
                self?.choose(status: status, row: row, forDraft: forDraft)
            }
        }
    }

    private func priorityActions(forDraft: Bool) -> [UIMenuElement] {
        StudyIssue.priorities.map { priority in
            let current = forDraft ? model.draftPriority : model.issue.priority
            return action(priority, image: StudyGlyphs.priority(priority), id: "priority.\(priority)",
                          state: priority == current ? .on : .off) { [weak self] in
                guard let self else { return }
                if forDraft { self.model.draftPriority = priority } else { self.model.issue.priority = priority }
                self.run("setChip('\(forDraft ? "compose.priority" : "thread.issue.priority")', \(Self.jsString(priority)), \(Self.jsString(StudyIcons.priorityKey(priority))))")
                self.updateOverlayValues()
            }
        }
    }

    private func assigneeElements() -> [UIMenuElement] {
        let issue = model.issue
        let nobody = action("No assignee", symbol: "person.crop.circle.badge.xmark", id: "assignee.none",
                            state: issue.assignee == nil ? .on : .off) { [weak self] in
            self?.model.issue.assignee = nil
            self?.run("setAssignee(null)")
            self?.updateOverlayValues()
        }
        let people = StudyIssue.members.map { name in
            action(name, subtitle: name == "Jinsu Choi" ? "You" : nil, symbol: "person.crop.circle", id: "assignee.\(name)",
                   state: issue.assignee == name ? .on : .off) { [weak self] in
                self?.model.issue.assignee = name
                self?.run("setAssignee(\(Self.jsString(name)))")
                self?.updateOverlayValues()
            }
        }
        return [inline([nobody]), inline(people)]
    }

    private func choose(status: String, row: StatusRow, forDraft: Bool) {
        if row.needsDesktop {
            presentDesktopAlert(for: status)
            return
        }
        if forDraft { model.draftStatus = status } else { model.issue.status = status }
        run("setChip('\(forDraft ? "compose.status" : "thread.issue.status")', \(Self.jsString(status)), \(Self.jsString(StudyIcons.statusKey(status))))")
        updateOverlayValues()
    }

    private func presentDesktopAlert(for status: String) {
        let content = model.issue.desktopAlert(for: status)
        let alert = UIAlertController(title: content.title, message: content.message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        let view = UIAlertAction(title: "View pull request", style: .default) { [weak self] _ in
            self?.toast("Pull request #14, read only (not in this study)")
        }
        alert.addAction(view)
        alert.preferredAction = view
        alert.view.accessibilityIdentifier = "issue.desktop.alert"
        present(alert, animated: true)
    }

    private func presentRename() {
        let alert = UIAlertController(title: "Rename issue", message: nil, preferredStyle: .alert)
        alert.addTextField { [model] field in
            field.text = model.issue.title
            field.clearButtonMode = .whileEditing
            field.accessibilityIdentifier = "issue.rename.field"
        }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        let save = UIAlertAction(title: "Save", style: .default) { [weak self, weak alert] _ in
            guard let self, let title = alert?.textFields?.first?.text, !title.isEmpty else { return }
            self.model.issue.title = title
            self.run("setIssueTitle(\(Self.jsString(title)))")
        }
        alert.addAction(save)
        alert.preferredAction = save
        present(alert, animated: true) { [weak alert] in
            alert?.textFields?.first?.selectAll(nil)
        }
    }

    // MARK: Attach menu (spec 3.3)

    private func attachMenuElements() -> [UIMenuElement] {
        [
            inline([
                action("Photo library", symbol: "photo.on.rectangle", id: "attach.photos") { [weak self] in self?.toast("Photo picker (not in this study)") },
                action("Take photo", symbol: "camera", id: "attach.camera") { [weak self] in self?.toast("Camera (not in this study)") },
                action("Choose files", symbol: "folder", id: "attach.files") { [weak self] in self?.toast("Files picker (not in this study)") },
            ]),
            inline([
                action("Link a project file", symbol: "doc.text", id: "attach.project") { [weak self] in
                    self?.toast("Link a project file sheet (not in this study)")
                },
            ]),
        ]
    }

    // MARK: Delete (spec 3.4)

    private func confirmDelete(_ post: StudyPost) {
        let message = post.replyCount > 0
            ? "This can't be undone. Replies will stay, and this thread will show as deleted."
            : "This can't be undone."
        let alert = UIAlertController(title: "Delete this thread?", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in
            self?.run("markDeleting('\(post.id)', false)")
        })
        alert.addAction(UIAlertAction(title: "Delete", style: .destructive) { [weak self] _ in
            post.isDeleted = true
            self?.run("deletePost('\(post.id)', \(post.replyCount > 0))")
            UIAccessibility.post(notification: .announcement, argument: "Thread deleted")
        })
        alert.view.accessibilityIdentifier = "menu.delete.alert"
        run("markDeleting('\(post.id)', true)")
        present(alert, animated: true) { [weak self, weak alert] in
            guard let self, let alert else { return }
            self.bringIntoClearBand(post.id, around: alert)
        }
    }

    /// Moves the message being deleted into the clear band above or below the centred alert (review PP-06).
    private func bringIntoClearBand(_ id: String, around alert: UIAlertController) {
        guard let window = view.window else { return }
        var box = alert.view.convert(alert.view.bounds, to: window)
        if box.height > window.bounds.height * 0.8 {
            // The alert's view spans the screen: assume a centred box of a typical two-line alert.
            box = CGRect(x: 0, y: window.bounds.midY - 90, width: window.bounds.width, height: 180)
        }
        let alertBox = window.convert(box, to: webView)
        let top = view.safeAreaInsets.top + 8
        let bottom = min(composerCard.minY, webView.bounds.height) - 8
        run("bringIntoBand('\(id)', \(top), \(alertBox.minY - 8), \(alertBox.maxY + 8), \(bottom))")
    }

    // MARK: Helpers

    private func inline(_ children: [UIMenuElement]) -> UIMenu {
        UIMenu(options: .displayInline, children: children)
    }

    private func action(_ title: String, subtitle: String? = nil, symbol: String? = nil, image: UIImage? = nil, id: String,
                        attributes: UIMenuElement.Attributes = [], state: UIMenuElement.State = .off,
                        handler: @escaping () -> Void) -> UIAction {
        UIAction(title: title, subtitle: subtitle, image: image ?? symbol.flatMap { UIImage(systemName: $0) },
                 identifier: UIAction.Identifier(id), attributes: attributes, state: state) { _ in handler() }
    }

    private func installRegions() {
        regions.isAccessibilityElement = true
        regions.accessibilityIdentifier = "study.regions"
        regions.accessibilityLabel = "Study regions"
        regions.alpha = 0.02
        regions.frame = CGRect(x: 0, y: 0, width: 2, height: 2)
        view.addSubview(regions)
    }

    /// With -MenuDebug 1: the visible message rows, the composer card, the overlay buttons and the keyboard (including any
    /// input accessory) in window points, as JSON.
    private func updateRegions() {
        guard options.debug, let webView else { return }
        func box(_ rect: CGRect) -> [Int] {
            [Int(rect.minX.rounded()), Int(rect.minY.rounded()), Int(rect.width.rounded()), Int(rect.height.rounded())]
        }
        let visible = webView.convert(webView.bounds, to: nil)
        var messages: [String: [Int]] = [:]
        for (id, rect) in messageRects {
            let inWindow = webView.scrollView.convert(rect, to: nil)
            if inWindow.intersects(visible) { messages[id] = box(inWindow) }
        }
        let keyboard = view.convert(view.keyboardLayoutGuide.layoutFrame, to: nil)
        let value: [String: Any] = [
            "messages": messages,
            "card": box(webView.convert(composerCard, to: nil)),
            "overlays": overlays.mapValues { box($0.convert($0.bounds, to: nil)) },
            "keyboard": box(keyboard),
            "accessory": options.showsSystemAccessory ? "system" : "hidden",
            "typing": isTyping,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) {
            regions.accessibilityValue = String(data: data, encoding: .utf8)
        }
    }
}

/// The conversation page's web view. Spec section 4 asks for no input accessory bar (previous, next and Done) above the
/// keyboard. The only change is a public UIResponder override on the app's own WKWebView subclass. Whether WebKit honours
/// it for the focused editor on iOS 26.5 is one of the study's questions, and -MenuAccessory system keeps WebKit's bar so
/// both cases can be captured and measured.
final class StudyWebView: WKWebView {
    var showsSystemAccessory = false

    override var inputAccessoryView: UIView? {
        showsSystemAccessory ? super.inputAccessoryView : nil
    }
}

/// The fade at the bottom of a capped preview, so the cut reads as more text below.
final class PreviewFade: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (fade: PreviewFade, _: UITraitCollection) in
            fade.updateColors()
        }
        updateColors()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private func updateColors() {
        guard let gradient = layer as? CAGradientLayer else { return }
        let background = UIColor.systemBackground.resolvedColor(with: traitCollection)
        gradient.colors = [background.withAlphaComponent(0).cgColor, background.cgColor]
    }
}

// MARK: - Glyphs

@MainActor
enum StudyGlyphs {
    static func status(_ status: String) -> UIImage? {
        let symbols = [
            "Backlog": "circle.dashed",
            "To-do": "circle",
            "In progress": "smallcircle.filled.circle",
            "Need review": "arrow.triangle.pull",
            "Completed": "checkmark.circle",
            "Closed": "xmark.circle",
        ]
        return UIImage(systemName: symbols[status] ?? "circle")
    }

    /// The product's priority glyphs: lucide signal-high, signal-medium and signal-low, and the five dots of signal-unknown
    /// for No priority (packages/ui issue-priority-icon). SF Symbols has no match, so they are drawn on lucide's 24 grid.
    static func priority(_ priority: String) -> UIImage {
        let size = CGSize(width: 22, height: 22)
        let image = UIGraphicsImageRenderer(size: size).image { context in
            context.cgContext.scaleBy(x: size.width / 24, y: size.height / 24)
            let path = UIBezierPath()
            func dot(_ x: CGFloat, _ y: CGFloat) {
                path.move(to: CGPoint(x: x, y: y))
                path.addLine(to: CGPoint(x: x + 0.01, y: y))
            }
            func bar(_ x: CGFloat, top: CGFloat) {
                path.move(to: CGPoint(x: x, y: 20))
                path.addLine(to: CGPoint(x: x, y: top))
            }
            if priority == "No priority" {
                for x in [2, 7, 12, 17, 22] as [CGFloat] { dot(x, 12) }
            } else {
                dot(2, 20)
                bar(7, top: 16)
                if priority != "Low" { bar(12, top: 12) }
                if priority == "High" { bar(17, top: 8) }
            }
            path.lineWidth = 2
            path.lineCapStyle = .round
            UIColor.black.setStroke()
            path.stroke()
        }
        return image.withRenderingMode(.alwaysTemplate)
    }

    static func emoji(_ emoji: String) -> UIImage {
        let size = CGSize(width: 30, height: 30)
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            let text = NSAttributedString(string: emoji, attributes: [.font: UIFont.systemFont(ofSize: 24)])
            let textSize = text.size()
            text.draw(at: CGPoint(x: (size.width - textSize.width) / 2, y: (size.height - textSize.height) / 2))
        }
        return image.withRenderingMode(.alwaysOriginal)
    }

    /// Add reaction: SF Symbols has no smile-plus, so face.smiling gets a plus badge cut into its lower right.
    static func addReaction() -> UIImage? {
        guard let face = UIImage(systemName: "face.smiling", withConfiguration: UIImage.SymbolConfiguration(pointSize: 19, weight: .regular)),
              let plus = UIImage(systemName: "plus.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 10, weight: .bold))
        else { return nil }
        let size = CGSize(width: face.size.width + 3, height: face.size.height + 3)
        let image = UIGraphicsImageRenderer(size: size).image { context in
            face.withTintColor(.black).draw(at: .zero)
            let badge = CGRect(x: size.width - plus.size.width, y: size.height - plus.size.height, width: plus.size.width, height: plus.size.height)
            context.cgContext.setBlendMode(.clear)
            UIBezierPath(ovalIn: badge.insetBy(dx: -1.5, dy: -1.5)).fill()
            context.cgContext.setBlendMode(.normal)
            plus.withTintColor(.black).draw(in: badge)
        }
        return image.withRenderingMode(.alwaysTemplate)
    }
}


// MARK: - Icons (lucide geometry, as the web app draws them)

enum StudyIcons {
    static let paths: [String: String] = [
        "circle": #"<circle cx="12" cy="12" r="10"/>"#,
        "circle-dashed": #"<path d="M10.1 2.182a10 10 0 0 1 3.8 0"/><path d="M13.9 21.818a10 10 0 0 1-3.8 0"/><path d="M17.609 3.721a10 10 0 0 1 2.69 2.7"/><path d="M2.182 13.9a10 10 0 0 1 0-3.8"/><path d="M20.279 17.609a10 10 0 0 1-2.7 2.69"/><path d="M21.818 10.1a10 10 0 0 1 0 3.8"/><path d="M3.721 6.391a10 10 0 0 1 2.7-2.69"/><path d="M6.391 20.279a10 10 0 0 1-2.69-2.7"/>"#,
        "circle-dot": #"<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/>"#,
        "git-pull-request": #"<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" x2="6" y1="9" y2="21"/>"#,
        "git-pull-request-draft": #"<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M18 6V5"/><path d="M18 11v-1"/><line x1="6" x2="6" y1="9" y2="21"/>"#,
        "circle-check": #"<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>"#,
        "circle-x": #"<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>"#,
        "signal-high": #"<path d="M2 20h.01"/><path d="M7 20v-4"/><path d="M12 20v-8"/><path d="M17 20V8"/>"#,
        "signal-medium": #"<path d="M2 20h.01"/><path d="M7 20v-4"/><path d="M12 20v-8"/>"#,
        "signal-low": #"<path d="M2 20h.01"/><path d="M7 20v-4"/>"#,
        "signal-unknown": #"<path d="M2 12h.01"/><path d="M7 12h.01"/><path d="M12 12h.01"/><path d="M17 12h.01"/><path d="M22 12h.01"/>"#,
        "calendar": #"<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>"#,
        "list-todo": #"<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>"#,
        "plus": #"<path d="M5 12h14"/><path d="M12 5v14"/>"#,
        "type": #"<path d="M12 4v16"/><path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2"/><path d="M9 20h6"/>"#,
        "at-sign": #"<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>"#,
        "arrow-up": #"<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>"#,
        "bookmark": #"<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>"#,
        "message-circle": #"<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>"#,
        "corner-up-right": #"<path d="m15 14 5-5-5-5"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/>"#,
        "send": #"<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>"#,
        "smile-plus": #"<path d="M22 11v1a10 10 0 1 1-9-10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/><path d="M16 5h6"/><path d="M19 2v6"/>"#,
        "file-text": #"<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>"#,
        "download": #"<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>"#,
        "bot": #"<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>"#,
        "check": #"<path d="M20 6 9 17l-5-5"/>"#,
        "trash-2": #"<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>"#,
    ]

    static func svg(_ name: String, size: Int = 16) -> String {
        #"<svg viewBox="0 0 24 24" width="\#(size)" height="\#(size)" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">\#(paths[name] ?? "")</svg>"#
    }

    /// The status glyph on a chip (data.js statusIcon). In progress on a draft pull request shows the draft glyph.
    static func statusKey(_ status: String, draftPull: Bool = false) -> String {
        switch status {
        case "Backlog": return "circle-dashed"
        case "To-do": return "circle"
        case "In progress": return draftPull ? "git-pull-request-draft" : "circle-dot"
        case "Need review": return "git-pull-request"
        case "Completed": return "circle-check"
        default: return "circle-x"
        }
    }

    static func priorityKey(_ priority: String) -> String {
        switch priority {
        case "High": return "signal-high"
        case "Medium": return "signal-medium"
        case "Low": return "signal-low"
        default: return "signal-unknown"
        }
    }

    /// The glyphs the page swaps on its chips, as a JavaScript object literal.
    static func scriptMap() -> String {
        let data = (try? JSONSerialization.data(withJSONObject: paths, options: [.sortedKeys])) ?? Data()
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}

// MARK: - Page

/// The conversation page. Content, sizes and colours follow the conversation spec and the foundation tokens
/// (design-v2/foundation/tokens.css): light and dark through prefers-color-scheme, type in rem so the root size carries
/// Dynamic Type, keylines 16 and 68, avatars 40, the composer card at the content gutter.
@MainActor
enum StudyPage {
    struct Reaction {
        var emoji: String
        var count: Int
        var mine: Bool
    }

    /// The root font size for the reader's text size: 16 px at the default size, scaled like UIKit's body style.
    static func rootFontSize(for traits: UITraitCollection) -> String {
        let body = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits).pointSize
        return String(format: "%.2fpx", body * 16 / 17)
    }

    static func html(for screen: StudyScreen, model: StudyModel, rootSize: String, focus: String?) -> String {
        let content: String
        let composerHTML: String
        switch screen {
        case .thread:
            content = threadContent(model)
            composerHTML = composer(placeholder: "Reply…", draft: "Notes for ", issueOn: false, model: model,
                                    alsoSend: "Also send to #\u{a0}discussion", sendLabel: "Send to thread and # discussion",
                                    issueDescription: "Creates a sub-issue of this thread")
        case .issue:
            content = channelContent()
            composerHTML = composer(placeholder: "Message Dashboard > # discussion", draft: "Empty regions show as zero on phones",
                                    issueOn: true, model: model, alsoSend: nil, sendLabel: nil, issueDescription: "Creates an issue in Dashboard")
        case .channel, .index:
            content = channelContent()
            composerHTML = composer(placeholder: "Message Dashboard > # discussion", draft: "", issueOn: false, model: model,
                                    alsoSend: nil, sendLabel: nil, issueDescription: "Creates an issue in Dashboard")
        }
        let opening = screen == .thread ? "top" : "end"
        let fonts = #"@font-face{font-family:"Geist Variable";font-style:normal;font-weight:100 900;src:url(data:font/woff2;base64,\#(StudyAssets.base64(StudyAssets.geist))) format("woff2")}@font-face{font-family:"Geist Mono Variable";font-style:normal;font-weight:100 900;src:url(data:font/woff2;base64,\#(StudyAssets.base64(StudyAssets.geistMono))) format("woff2")}.image{background-image:url(data:image/jpeg;base64,\#(StudyAssets.base64(StudyAssets.cover)))}"#
        let script = pageScript
            .replacingOccurrences(of: "__ICONS__", with: StudyIcons.scriptMap())
            .replacingOccurrences(of: "__ADD_CHIP__", with: jsonString(addReactionChip))
            .replacingOccurrences(of: "__SAVED_LINE__", with: jsonString(savedLine))
        return #"<!doctype html><html lang="en" style="font-size:\#(rootSize)"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover"><style>\#(fonts)\#(css)</style></head><body data-screen="\#(screen.rawValue)" data-open="\#(opening)" data-focus="\#(escape(focus ?? ""))">\#(content)\#(composerHTML)<div id="toast" class="toast" role="status" aria-live="polite"></div><script>\#(script)</script></body></html>"#
    }

    // MARK: Content

    private static func channelContent() -> String {
        let longBody = #"<p>Notes from Thursday’s dashboard review.</p><ul><li>KPI cards keep their order on phones. Revenue, orders, refunds, then active customers.</li><li>The revenue chart drops below the cards and keeps a 4:3 ratio.</li><li>Filters move into a sheet. The date range stays visible in the header.</li><li>The orders table keeps the first column pinned while you scroll.</li></ul><p>Open questions</p><ul><li>Do we show the comparison period on phones, or only on tap?</li><li>Empty regions. Hide the row or show a zero?</li><li>Export stays desktop only for now.</li></ul><blockquote>If the labels wrap, the table can stay above the fold.</blockquote><p>I’ll turn these into issues once we agree on the first two. The capture set for 320, 390 and 430 px is in <span class="link">Release notes.md</span> and the numbers behind the chart come from <b>Warehouse › sales › orders</b>.</p><p>Next review is Monday at 10. Bring the 320 px captures and the empty region mock.</p>"#
        let posts = [
            day("Friday, December 25"),
            article("long", name: "Mina Kim", initials: "MK", time: "4:12 PM", body: longBody, clamp: true,
                    below: reactions("long", [Reaction(emoji: "👀", count: 2, mine: true)])),
            day("Saturday, December 26"),
            article("t1", name: "Anna Park", initials: "AP", time: "9:41 AM", context: savedLine,
                    body: #"<p>Kicking off the mobile pass on the client dashboard. KPI cards collapse to two columns under 600 px and the revenue chart moves below them.</p><p><span class="mention">@Jinsu Choi</span> can you take the table view?</p>"#,
                    below: #"<div class="issue-item">\#(StudyIcons.svg("git-pull-request"))<span class="mono">DSH-001</span><span class="t issue-title">Redesign the client dashboard</span></div>"#
                        + reactions("t1", [Reaction(emoji: "👍", count: 3, mine: true), Reaction(emoji: "🎉", count: 1, mine: false)])
                        + repliesLine(["AP", "JC", "MK"], count: 3, unread: true, shares: 1)),
            article("t2", name: "Jinsu Choi", initials: "JC", time: "10:02 AM", edited: true,
                    body: "<p>Can you review the timeline before Friday?</p>"),
            article("t3", name: "Mina Kim", initials: "MK", time: "10:20 AM",
                    body: #"<p>First pass at the cover. Spacing tokens are updated and the dark mode captures are in <span class="link"># design-review</span>.</p>"#,
                    below: #"<div class="image" role="img" aria-label="Cover.png"></div>"# + reactions("t3", [Reaction(emoji: "🙌", count: 2, mine: false)])),
            article("r1", name: "Mina Kim", initials: "MK", time: "11:05 AM",
                    context: #"<div class="ctx">\#(StudyIcons.svg("message-circle", size: 14))<span>Replied to a thread: Kicking off the mobile pass on the client dashboard. KPI cards collapse to two columns under 600 px and the revenue chart moves below them.</span></div>"#,
                    body: "<p>The table can stay above the fold if the labels wrap.</p>",
                    below: reactions("r1", [Reaction(emoji: "👍", count: 1, mine: false)]) + repliesLine(["JC"], count: 1, unread: false, shares: 0)),
            #"<div class="newline" role="separator" aria-label="New messages">New</div>"#,
            article("t4", name: "Anna Park", initials: "AP", time: "1:15 PM",
                    body: #"<p><span class="mention">@Dot</span> summarize the open questions from Thursday’s review.</p>"#,
                    below: repliesLine(["bot"], count: 1, unread: false, shares: 0)),
            article("t5", name: "Anna Park", initials: "AP", time: "2:03 PM",
                    body: #"<p>Sharing from <span class="link"># general</span> so the June numbers are in one place.</p>"#,
                    below: #"<div class="shared"><div class="sh">\#(avatar("MK", size: 20))<b>Mina Kim</b><span># general · Dec 24</span></div><p>June revenue is up 12% over May. Seoul and Busan lead, and refunds are flat. The full table is in Warehouse › sales › orders, filtered to status Delivered.</p></div>"#),
            article("t6", name: "Mina Kim", initials: "MK", time: "2:40 PM",
                    body: #"<p>Campaign deck for Monday. Notes are in <span class="link">Release notes.md</span>.</p>"#,
                    below: #"<div class="filecard">\#(StudyIcons.svg("file-text", size: 24))<span class="meta"><b>Campaign.pdf</b><span class="size">2.4 MB</span></span><span class="dl" aria-label="Download">\#(StudyIcons.svg("download", size: 20))</span></div>"#
                        + repliesLine([], count: 0, unread: false, shares: 2)),
        ]
        return posts.joined()
    }

    private static func threadContent(_ model: StudyModel) -> String {
        let issue = model.issue
        let draftPull = issue.pullCase == .draft
        let panel = #"""
        <section class="panel" aria-label="Issue \#(issue.id)"><div class="pid">\#(StudyIcons.svg("list-todo"))<span class="mono">\#(issue.id)</span></div><p class="issue-title">\#(escape(issue.title))</p><div class="chips"><span class="chip" data-native="thread.issue.status" aria-hidden="true">\#(StudyIcons.svg(StudyIcons.statusKey(issue.status, draftPull: draftPull)))<span class="v">\#(issue.status)</span></span><span class="chip" data-native="thread.issue.priority" aria-hidden="true">\#(StudyIcons.svg(StudyIcons.priorityKey(issue.priority)))<span class="v">\#(issue.priority)</span></span><span class="chip assignee" data-native="thread.issue.assignee" aria-hidden="true">\#(avatar("JC", size: 20))<span class="v">\#(issue.assignee ?? "No assignee")</span></span><button class="chip" data-toast="Due date sheet (not in this study)">\#(StudyIcons.svg("calendar"))<span class="v">\#(issue.due)</span></button></div></section>
        """#
        let original = article("t1", name: "Anna Park", initials: "AP", time: "December 26 at 9:41 AM", extraClass: "original",
                               body: #"<p>Kicking off the mobile pass on the client dashboard. KPI cards collapse to two columns under 600 px and the revenue chart moves below them.</p><p><span class="mention">@Jinsu Choi</span> can you take the table view?</p>"#,
                               below: panel + reactions("t1", [Reaction(emoji: "👍", count: 3, mine: true), Reaction(emoji: "🎉", count: 1, mine: false)]))
        let tabs = #"<nav class="tabs" aria-label="Thread"><span class="tab on">Replies <b>3</b></span><span class="tab">Shares <b>1</b></span><span class="tab">Issues <b>1</b></span><span class="tab">Files <b>2</b></span></nav>"#
        let replies = [
            article("r1", name: "Mina Kim", initials: "MK", time: "11:05 AM",
                    context: #"<div class="ctx">\#(StudyIcons.svg("corner-up-right", size: 14))<span>Also sent to # discussion</span></div>"#,
                    body: "<p>The table can stay above the fold if the labels wrap.</p>",
                    below: reactions("r1", [Reaction(emoji: "👍", count: 1, mine: false)]) + repliesLine(["JC"], count: 1, unread: false, shares: 0)),
            article("r2", name: "Jinsu Choi", initials: "JC", time: "11:12 AM", body: "<p>I’ll check the numbers.</p>"),
            #"<div class="newline" role="separator" aria-label="New messages">New</div>"#,
            article("r3", name: "Anna Park", initials: "AP", time: "1:02 PM",
                    body: #"<p>Thanks both. <span class="mention">@Mina Kim</span> can you add the 320 px capture to DSH-001 before the review?</p>"#),
        ]
        return original + tabs + replies.joined()
    }

    private static func composer(placeholder: String, draft: String, issueOn: Bool, model: StudyModel, alsoSend: String?,
                                 sendLabel: String?, issueDescription: String) -> String {
        let attach = #"<span class="tool" data-fixed="compose.attach" aria-hidden="true">\#(StudyIcons.svg("plus", size: 20))</span>"#
        let fields = #"<div class="fields"><span class="chip" data-fixed="compose.status" aria-hidden="true">\#(StudyIcons.svg(StudyIcons.statusKey(model.draftStatus)))<span class="v">\#(model.draftStatus)</span></span><span class="chip" data-fixed="compose.priority" aria-hidden="true">\#(StudyIcons.svg(StudyIcons.priorityKey(model.draftPriority)))<span class="v">\#(model.draftPriority)</span></span><button class="chip ph" data-toast="Due date sheet (not in this study)">\#(StudyIcons.svg("calendar"))<span class="v">Due date</span></button></div>"#
        let also = alsoSend.map { label in
            #"<button class="also" role="checkbox" aria-checked="false" data-send-label="\#(escape(sendLabel ?? "Send"))" hidden><span class="box">\#(StudyIcons.svg("check", size: 14))</span><span>\#(label)</span></button>"#
        } ?? ""
        return #"""
        <div id="composer" class="composer" data-state="rest" data-issue="\#(issueOn ? "on" : "off")"><div class="card"><div class="line">\#(attach)<textarea id="editor" rows="1" placeholder="\#(escape(placeholder))" aria-label="Message" autocomplete="off">\#(escape(draft))</textarea></div>\#(fields)\#(also)<div class="tools">\#(attach)<button class="tool" aria-label="Formatting" data-toast="Formatting strip (not in this study)">\#(StudyIcons.svg("type", size: 20))</button><button class="tool" aria-label="Mention someone" data-toast="Mentions (not in this study)">\#(StudyIcons.svg("at-sign", size: 20))</button><button class="issue-toggle" aria-pressed="\#(issueOn)" aria-description="\#(issueDescription)">\#(StudyIcons.svg("list-todo"))<span>Issue</span></button><span class="grow"></span><button class="send" aria-label="Send"><span>\#(StudyIcons.svg("arrow-up", size: 18))</span></button></div></div></div>
        """#
    }

    // MARK: Pieces

    private static let savedLine = #"<div class="ctx saved">\#(StudyIcons.svg("bookmark", size: 14))<span>Saved for later</span></div>"#
    private static let addReactionChip = #"<button class="react add" aria-label="Add reaction" data-toast="Add reaction sheet (not in this study)">\#(StudyIcons.svg("smile-plus", size: 18))</button>"#

    private static func day(_ label: String) -> String {
        #"<div class="day" role="heading" aria-level="2"><span>\#(label)</span></div>"#
    }

    private static func avatar(_ initials: String, size: Int = 40) -> String {
        if initials == "bot" {
            return #"<span class="av s\#(size)" aria-hidden="true">\#(StudyIcons.svg("bot", size: size >= 40 ? 20 : 12))</span>"#
        }
        return #"<span class="av s\#(size)" aria-hidden="true">\#(initials)</span>"#
    }

    private static func article(_ id: String, name: String, initials: String, time: String, edited: Bool = false,
                                extraClass: String = "", context: String? = nil, body: String, clamp: Bool = false,
                                below: String = "") -> String {
        let more = clamp ? #"<button class="show-more">Show more</button>"# : ""
        let editedMark = edited ? #"<span class="time">(edited)</span>"# : ""
        return #"<article class="post \#(extraClass)" id="m-\#(id)" data-id="\#(id)" aria-label="\#(name), \#(time)">\#(context ?? "")<div class="row">\#(avatar(initials))<div class="main"><div class="head"><span class="name">\#(name)</span><span class="time">\#(time)</span>\#(editedMark)</div><div class="body\#(clamp ? " clamp" : "")">\#(body)</div>\#(more)\#(below)</div></div></article>"#
    }

    private static func reactions(_ id: String, _ list: [Reaction]) -> String {
        let chips = list.map { reaction in
            #"<button class="react\#(reaction.mine ? " on" : "")" data-id="\#(id)" data-e="\#(reaction.emoji)" data-n="\#(reaction.count)" aria-pressed="\#(reaction.mine)"><span class="e">\#(reaction.emoji)</span><span class="n">\#(reaction.count)</span></button>"#
        }
        return #"<div class="reacts">\#(chips.joined())\#(addReactionChip)</div>"#
    }

    private static func repliesLine(_ avatars: [String], count: Int, unread: Bool, shares: Int) -> String {
        let stack = avatars.isEmpty ? "" : #"<span class="stack">\#(avatars.map { avatar($0, size: 20) }.joined())</span>"#
        let replies = count > 0 ? #"<span class="count">\#(count == 1 ? "1 reply" : "\(count) replies")</span>"# : ""
        let dot = unread ? #"<span class="udot" aria-label="Unread"></span>"# : ""
        let shareCount = shares > 0 ? #"<span class="shares">\#(StudyIcons.svg("send"))\#(shares)</span>"# : ""
        return #"<div class="replies">\#(stack)\#(replies)\#(dot)\#(shareCount)</div>"#
    }

    private static func escape(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    private static func jsonString(_ text: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: text, options: [.fragmentsAllowed])) ?? Data()
        return String(data: data, encoding: .utf8) ?? "\"\""
    }


    // MARK: Style

    private static let css = #"""
    :root{color-scheme:light dark;--bg:#fff;--fg:#000;--ink-nav:#404040;--ink2:#737373;--fill:#f5f5f5;--line:rgb(0 0 0/5%);--line-strong:#e5e5e5;--control-line:#8a8a8a;--red:#dc2626;--primary:#171717;--on-primary:#fff;--press:#f5f5f5}
    @media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#fff;--ink-nav:#d4d4d4;--ink2:#a3a3a3;--fill:#1f1f1f;--line:rgb(255 255 255/8%);--line-strong:#333;--control-line:#6b6b6b;--red:#f87171;--primary:#e5e5e5;--on-primary:#0a0a0a;--press:#171717}}
    *{box-sizing:border-box}
    html{-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
    body{margin:0;background:var(--bg);color:var(--fg);font-family:"Geist Variable",-apple-system,system-ui,sans-serif;font-size:1rem;line-height:1.5rem;-webkit-user-select:none;-webkit-touch-callout:none;padding:env(safe-area-inset-top) 0 calc(var(--composer-h,42px) + env(safe-area-inset-bottom) + 24px);word-break:keep-all;overflow-wrap:break-word}
    button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0}
    svg{flex:none;display:block}
    b{font-weight:600}
    .day{display:flex;justify-content:center;padding:12px 0 4px}
    .day span{padding:2px 10px;border-radius:999px;background:var(--fill);color:var(--ink2);font-size:.75rem;line-height:1rem;font-weight:500}
    .post{padding:8px 16px;margin:2px 0;transition:background-color .25s,opacity .25s}
    .ctx{display:flex;align-items:center;gap:6px;min-height:24px;margin-left:52px;color:var(--ink2);font-size:.875rem;line-height:1.25rem;min-width:0}
    .ctx span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .row{display:flex;gap:12px;align-items:flex-start}
    .av{flex:none;width:40px;height:40px;border-radius:50%;background:var(--fill);display:flex;align-items:center;justify-content:center;font-weight:600;font-size:14px;line-height:1;color:var(--fg)}
    .av.s20{width:20px;height:20px;font-size:9px}
    .main{flex:1;min-width:0}
    .head{display:flex;align-items:baseline;flex-wrap:wrap;column-gap:6px}
    .name{font-weight:600;line-height:1.375rem}
    .time{color:var(--ink2);font-size:.75rem;line-height:1rem;font-weight:500}
    .body p{margin:0 0 8px}
    .body>:last-child{margin-bottom:0}
    .body ul{margin:0 0 8px;padding-left:1.25rem}
    .body blockquote{margin:0 0 8px;padding-left:12px;border-left:3px solid var(--line-strong);color:var(--ink2)}
    .mention{font-weight:500;border-radius:4px;padding:0 2px;background:color-mix(in srgb,var(--fg) 8%,transparent)}
    .link{font-weight:500;text-decoration:underline;text-decoration-color:var(--line-strong);text-underline-offset:3px}
    .clamp{max-height:400px;overflow:hidden;-webkit-mask-image:linear-gradient(#000 calc(100% - 72px),transparent)}
    .show-more{height:44px;font-size:.875rem;line-height:1.25rem;font-weight:500}
    .reacts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
    .react{height:32px;min-width:44px;padding:0 10px;border-radius:999px;border:1px solid var(--line-strong);display:inline-flex;align-items:center;justify-content:center;gap:4px;font-size:.875rem;line-height:1;font-weight:500}
    .react .e{font-size:16px}
    .react.on{background:color-mix(in srgb,var(--fg) 8%,transparent);border-color:color-mix(in srgb,var(--fg) 30%,transparent)}
    .react.add{color:var(--ink2)}
    .replies{display:flex;align-items:center;gap:8px;margin-top:8px;color:var(--ink2);font-size:.875rem;line-height:1.25rem;font-weight:500}
    .replies:empty{display:none}
    .replies .count{color:var(--fg)}
    .stack{display:flex;gap:2px}
    .udot{width:8px;height:8px;border-radius:50%;background:var(--primary)}
    .shares{display:inline-flex;align-items:center;gap:4px}
    .image{margin-top:8px;width:100%;max-width:320px;aspect-ratio:1200/749;border-radius:12px;background-color:var(--fill);background-position:center;background-size:cover;background-repeat:no-repeat}
    .filecard{margin-top:8px;display:flex;align-items:center;gap:12px;height:56px;max-width:320px;padding:0 4px 0 12px;border:1px solid var(--line-strong);border-radius:12px}
    .filecard .meta{flex:1;min-width:0;display:flex;flex-direction:column}
    .filecard .meta b{font-weight:500;font-size:.875rem;line-height:1.25rem}
    .filecard .size{color:var(--ink2);font-size:.75rem;line-height:1rem}
    .filecard .dl{width:44px;height:44px;display:flex;align-items:center;justify-content:center;color:var(--ink2)}
    .shared{margin-top:8px;border-left:3px solid var(--line-strong);padding:2px 0 2px 12px}
    .shared .sh{display:flex;align-items:center;gap:6px;font-size:.875rem;line-height:1.25rem}
    .shared .sh span{color:var(--ink2)}
    .shared p{margin:4px 0 0;font-size:.875rem;line-height:1.25rem}
    .issue-item{margin-top:8px;display:flex;align-items:center;gap:8px;min-height:44px;padding:0 12px;border:1px solid var(--line-strong);border-radius:12px;font-size:.875rem;line-height:1.25rem}
    .issue-item .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
    .mono{font-family:"Geist Mono Variable",ui-monospace,monospace;font-size:12px;line-height:16px;color:var(--ink2)}
    .newline{display:flex;align-items:center;gap:8px;margin:4px 16px;color:var(--primary);font-weight:600;font-size:.75rem;line-height:1rem}
    .newline::before{content:"";flex:1;height:1px;background:var(--line-strong)}
    .post.deleting{background:color-mix(in srgb,var(--red) 10%,transparent)}
    .post.leaving{opacity:.4}
    .post.deleted .body{color:var(--ink2)}
    .post.deleted .av{background:none;border:1.5px dashed var(--line-strong);color:var(--ink2)}
    .panel{margin-top:12px;border:1px solid var(--line-strong);border-radius:12px;padding:12px}
    .panel .pid{display:flex;align-items:center;gap:6px;color:var(--ink2)}
    .panel .issue-title{margin:6px 0 10px;font-weight:600;line-height:1.375rem}
    .chips{display:flex;flex-wrap:wrap;gap:8px}
    .chip{height:32px;padding:0 12px;border-radius:999px;border:1px solid var(--line-strong);display:inline-flex;align-items:center;gap:6px;font-size:.875rem;line-height:1.25rem;font-weight:500;white-space:nowrap;transition:background-color .15s}
    .chip.ph{color:var(--ink2)}
    .chip.pressed{background:color-mix(in srgb,var(--fg) 8%,transparent)}
    .tabs{position:sticky;top:env(safe-area-inset-top);z-index:2;display:flex;gap:20px;height:44px;padding:0 16px;margin-top:8px;background:var(--bg);border-bottom:1px solid var(--line);font-size:.875rem;line-height:1.25rem;font-weight:500}
    .tab{display:flex;align-items:center;gap:4px;color:var(--ink2);border-bottom:2px solid transparent}
    .tab.on{color:var(--fg);border-bottom-color:var(--fg)}
    .tab b{font-weight:500;color:var(--ink2)}
    .composer{position:fixed;left:16px;right:16px;bottom:calc(8px + env(safe-area-inset-bottom));z-index:5}
    .card{background:var(--fill);border-radius:22px;overflow:hidden}
    .line{display:flex;align-items:center}
    .composer[data-state=rest] .line{min-height:calc(1.375rem + 20px)}
    textarea{display:block;flex:1;width:100%;min-width:0;margin:0;border:0;outline:none;background:transparent;color:var(--fg);font:inherit;resize:none;-webkit-user-select:text;-webkit-appearance:none;border-radius:0}
    .composer[data-state=rest] textarea{padding:10px 16px 10px 0;line-height:1.375rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .composer[data-state=open] textarea{padding:11px 16px 4px;line-height:1.5rem}
    textarea::placeholder{color:color-mix(in srgb,var(--ink2) 94%,var(--fg));opacity:1}
    .composer[data-state=rest] .tools,.composer[data-state=rest] .fields,.composer[data-state=rest] .also,.composer[data-state=open] .line .tool,.composer[data-issue=off] .fields{display:none}
    .fields{display:flex;flex-wrap:wrap;gap:8px;padding:6px 16px 4px}
    .fields .chip{height:1.875rem}
    .also{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:0 16px;color:var(--ink-nav);font-size:.875rem;line-height:1.25rem;text-align:left}
    .also[hidden]{display:none}
    .also .box{flex:none;width:18px;height:18px;border-radius:5px;box-shadow:inset 0 0 0 1.5px var(--control-line);display:flex;align-items:center;justify-content:center;color:transparent}
    .also.on{color:var(--fg);font-weight:500}
    .also.on .box{background:var(--primary);box-shadow:none;color:var(--on-primary)}
    .tools{display:flex;align-items:center;min-height:46px;padding:0 4px}
    .tool{position:relative;flex:none;width:44px;height:44px;display:flex;align-items:center;justify-content:center;color:var(--ink2)}
    .tool::before{content:"";position:absolute;inset:2px;border-radius:50%;transition:background-color .15s}
    .tool.pressed::before,button.tool:active::before{background:color-mix(in srgb,var(--fg) 8%,transparent)}
    .tool svg{position:relative}
    .issue-toggle{height:2rem;padding:0 10px;margin:0 4px;border-radius:999px;display:inline-flex;align-items:center;gap:6px;color:var(--ink2);font-size:.875rem;line-height:1.25rem}
    .issue-toggle[aria-pressed=true]{background:color-mix(in srgb,var(--fg) 8%,transparent);color:var(--fg);font-weight:500}
    .grow{flex:1}
    .send{flex:none;width:44px;height:44px;display:flex;align-items:center;justify-content:center}
    .send span{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--ink2) 50%,transparent);color:var(--bg)}
    .send.ready span{background:var(--primary);color:var(--on-primary)}
    .toast{position:fixed;left:50%;bottom:calc(var(--composer-h,42px) + env(safe-area-inset-bottom) + 20px);transform:translate(-50%,8px);max-width:calc(100% - 48px);padding:10px 16px;border-radius:999px;background:var(--fg);color:var(--bg);font-size:.875rem;line-height:1.25rem;font-weight:500;text-align:center;opacity:0;transition:opacity .2s,transform .2s;pointer-events:none;z-index:9}
    .toast.in{opacity:1;transform:translate(-50%,0)}
    """#

    // MARK: Script

    /// Reports message rows (page coordinates), in-page and fixed controls and the composer card to UIKit, runs the composer,
    /// and offers the functions UIKit calls while a menu or alert is up.
    private static let pageScript = #"""
    (function () {
      const $ = (selector, root) => (root || document).querySelector(selector);
      const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));
      const send = (message) => { try { window.webkit.messageHandlers.study.postMessage(message); } catch (error) {} };
      const ICONS = __ICONS__;
      const ADD_CHIP = __ADD_CHIP__;
      const SAVED_LINE = __SAVED_LINE__;
      const composer = $('#composer');
      const editor = $('#editor');
      let issueOn = composer.dataset.issue === 'on';
      let alsoOn = false;
      let pending = false;
      let toastTimer = 0;

      const viewRect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
      const pageRect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }; };
      const shown = (el) => el.getClientRects().length > 0;
      const named = (name) => $$('[data-fixed="' + name + '"],[data-native="' + name + '"]');

      function report() {
        pending = false;
        const messages = $$('article.post').map((el) => Object.assign({ id: el.dataset.id }, pageRect(el)));
        const inPage = {};
        $$('[data-native]').forEach((el) => { if (shown(el)) inPage[el.dataset.native] = pageRect(el); });
        const fixed = {};
        $$('[data-fixed]').forEach((el) => { if (shown(el)) fixed[el.dataset.fixed] = viewRect(el); });
        send({ kind: 'layout', messages: messages, inPage: inPage, fixed: fixed, card: viewRect($('.card', composer)),
               viewport: window.innerHeight, typing: document.activeElement === editor });
      }
      function schedule() { if (!pending) { pending = true; requestAnimationFrame(report); } }

      // Rest is one capsule. Focus, text or Issue opens the card. The editor grows by whole lines to six, or on a short
      // visible area to 28% of the space between the bar and the keyboard (never under three), and never past the space the
      // rest of the card leaves (never under two). This is the conversation designer's rule (spec 3.3, app.css .c-editor).
      function refresh() {
        const hasText = editor.value.trim().length > 0;
        const open = document.activeElement === editor || hasText || issueOn;
        composer.dataset.state = open ? 'open' : 'rest';
        composer.dataset.issue = issueOn ? 'on' : 'off';
        const also = $('.also', composer);
        if (also) also.hidden = !(hasText && !issueOn);
        $('.send', composer).classList.toggle('ready', hasText);
        $('.issue-toggle', composer).setAttribute('aria-pressed', String(issueOn));
        editor.style.height = 'auto';
        const style = getComputedStyle(editor);
        const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        const line = parseFloat(style.lineHeight);
        let lines = 1;
        if (open) {
          const space = window.innerHeight - parseFloat(getComputedStyle(document.body).paddingTop);
          const rest = composer.offsetHeight - editor.offsetHeight;
          const cap = Math.min(Math.max(3 * line, Math.min(space * 0.28, 6 * line)), Math.max(2 * line, space - rest - padding));
          lines = Math.max(1, Math.floor(cap / line));
        }
        editor.style.height = Math.min(editor.scrollHeight, line * lines + padding) + 'px';
        document.documentElement.style.setProperty('--composer-h', composer.offsetHeight + 'px');
        schedule();
      }

      function applyReaction(id, emoji, on) {
        const post = document.getElementById('m-' + id);
        if (!post) return;
        let list = $('.reacts', post);
        if (!list && on) {
          list = document.createElement('div');
          list.className = 'reacts';
          list.innerHTML = ADD_CHIP;
          const main = $('.main', post);
          main.insertBefore(list, $('.replies', main));
        }
        if (!list) return;
        let chip = $$('.react[data-e]', list).find((el) => el.dataset.e === emoji);
        if (!chip && on) {
          chip = document.createElement('button');
          chip.className = 'react';
          chip.dataset.id = id;
          chip.dataset.e = emoji;
          chip.dataset.n = '0';
          chip.innerHTML = '<span class="e">' + emoji + '</span><span class="n"></span>';
          list.insertBefore(chip, $('.add', list));
        }
        if (!chip) return;
        const count = Number(chip.dataset.n) + (on ? 1 : -1);
        if (count <= 0) {
          chip.remove();
        } else {
          chip.dataset.n = String(count);
          $('.n', chip).textContent = String(count);
          chip.classList.toggle('on', on);
          chip.setAttribute('aria-pressed', String(on));
        }
        schedule();
      }

      editor.addEventListener('focus', refresh);
      editor.addEventListener('blur', refresh);
      editor.addEventListener('input', refresh);
      window.addEventListener('resize', refresh);
      new ResizeObserver(schedule).observe(document.body);
      // Controls in the composer keep the editor's focus, so the keyboard stays up.
      $$('button', composer).forEach((button) => button.addEventListener('mousedown', (event) => event.preventDefault()));

      document.addEventListener('click', (event) => {
        const target = event.target;
        const toastSource = target.closest('[data-toast]');
        if (toastSource) { window.toast(toastSource.dataset.toast); return; }
        const reaction = target.closest('.react[data-e]');
        if (reaction) {
          const on = reaction.getAttribute('aria-pressed') !== 'true';
          applyReaction(reaction.dataset.id, reaction.dataset.e, on);
          send({ kind: 'react', id: reaction.dataset.id, emoji: reaction.dataset.e, on: on });
          return;
        }
        if (target.closest('.issue-toggle')) { issueOn = !issueOn; refresh(); return; }
        const also = target.closest('.also');
        if (also) {
          alsoOn = !alsoOn;
          also.classList.toggle('on', alsoOn);
          also.setAttribute('aria-checked', String(alsoOn));
          $('.send', composer).setAttribute('aria-label', alsoOn ? also.dataset.sendLabel : 'Send');
          return;
        }
        if (target.closest('.send')) { if (editor.value.trim()) window.toast('Sending (not in this study)'); return; }
        const more = target.closest('.show-more');
        if (more) { $('.body', more.parentElement).classList.remove('clamp'); more.remove(); schedule(); }
      });

      // Called by UIKit.
      window.setLifted = (id, on) => { const el = document.getElementById('m-' + id); if (el) el.style.visibility = on ? 'hidden' : ''; };
      window.blurComposer = () => editor.blur();
      window.focusComposer = () => { editor.focus(); const end = editor.value.length; editor.setSelectionRange(end, end); };
      window.toast = (text) => {
        const toast = $('#toast');
        toast.textContent = text;
        toast.classList.add('in');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toast.classList.remove('in'), 2200);
      };
      window.setReaction = (id, emoji, on) => applyReaction(id, emoji, on);
      window.setSaved = (id, on) => {
        const post = document.getElementById('m-' + id);
        if (!post) return;
        const line = $('.ctx', post);
        if (on && !line) post.insertAdjacentHTML('afterbegin', SAVED_LINE);
        if (!on && line && line.classList.contains('saved')) line.remove();
        schedule();
      };
      window.markDeleting = (id, on) => { const el = document.getElementById('m-' + id); if (el) el.classList.toggle('deleting', on); };
      // Moves the message into the clear band next to the alert: above it when it fits, else below, else from the top.
      window.bringIntoBand = (id, aboveTop, aboveBottom, belowTop, belowBottom) => {
        const el = document.getElementById('m-' + id);
        if (!el) return;
        const rect = el.getBoundingClientRect();
        let top = aboveTop;
        if (rect.height <= aboveBottom - aboveTop) top = aboveBottom - rect.height;
        else if (rect.height <= belowBottom - belowTop) top = belowTop;
        window.scrollBy({ top: rect.top - top, behavior: 'smooth' });
      };
      window.deletePost = (id, keepReplies) => {
        const el = document.getElementById('m-' + id);
        if (!el) return;
        el.classList.remove('deleting');
        el.classList.add('leaving');
        setTimeout(() => {
          if (keepReplies) {
            el.classList.remove('leaving');
            el.classList.add('deleted');
            $('.body', el).textContent = 'This thread was deleted.';
            $('.av', el).innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONS['trash-2'] + '</svg>';
            $$('.reacts,.issue-item,.image,.filecard', el).forEach((part) => part.remove());
          } else {
            el.remove();
          }
          schedule();
        }, 600);
      };
      window.setChip = (name, label, icon) => {
        named(name).forEach((chip) => {
          $('.v', chip).textContent = label;
          const svg = $('svg', chip);
          if (svg && ICONS[icon]) svg.innerHTML = ICONS[icon];
          chip.classList.remove('ph');
        });
        schedule();
      };
      window.setAssignee = (name) => {
        named('thread.issue.assignee').forEach((chip) => {
          $('.v', chip).textContent = name || 'No assignee';
          $('.av', chip).textContent = name ? name.split(' ').map((part) => part[0]).join('') : '';
        });
        schedule();
      };
      window.setIssueTitle = (title) => { $$('.issue-title').forEach((el) => { el.textContent = title; }); schedule(); };
      window.pressOverlay = (name, on) => named(name).forEach((el) => el.classList.toggle('pressed', on));
      window.setRootSize = (size) => { document.documentElement.style.fontSize = size; refresh(); };

      // A channel opens at its newest message, a thread at its original (spec 3.1, 3.2). -MenuFocus overrides both.
      function opening() {
        refresh();
        const focus = document.body.dataset.focus;
        const target = focus && document.getElementById('m-' + focus);
        if (target) window.scrollTo(0, target.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.3);
        else if (document.body.dataset.open === 'end') window.scrollTo(0, document.documentElement.scrollHeight);
        schedule();
      }
      if (document.readyState === 'complete') opening(); else window.addEventListener('load', opening);
      if (document.fonts) document.fonts.ready.then(schedule);
    })();
    """#
}

// MARK: - Embedded assets (generated by work/assets.py, do not edit)

enum StudyAssets {
    /// Geist variable, latin, woff2 (foundation fonts, OFL), 29400 bytes, SHA-256 19f9c92546aa300c312235e3125af1b81394d8db9a4bc4a425cd5b641d2d54e1.
    static let geist = """
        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
        """

    /// Geist Mono variable, latin, woff2 (foundation fonts, OFL), 23128 bytes, SHA-256 684ad5b531f81d43c1e8c7038262d5db7cdc1f68006e04d6c7769efa8d33c8cc.
    static let geistMono = """
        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
        """

    /// the conversation designer's cover image, 600 x 374 JPEG, 33235 bytes, SHA-256 ce9cbf42a3966d2e27d3adc93bbaefa7197b91562a8a55d7c9300b169119f31e.
    static let cover = """
        /9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/
        2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAF2AlgDASIAAhEBAxEB/8QA
        HwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkK
        FhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG
        x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAEC
        AxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOE
        hYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD6QooFFMBa
        SiloASiiloAKKKKACiiloATFFLSUALRRRQAUUUCgApaSg0AFJS9qKACiiigBKKWkoAKKKWgAo70lRXVzDaQtNcyLHGMDc3c9gO5PsOaAJxRmvLfGnxn8O+Gp
        HhuLpFuF4MKqZpvxRSAv/Amz7V5vqH7S9qGP2TTtSkX1aSKLP4BG/nQB9NGjNfK//DTLf9Ae9/8AA5P/AI3Tf+GmJM/8gm8x/wBfyf8AxugD6qozXyv/AMNM
        tj/kD3uf+v5P/jdB/aZb/oEXv/gcn/xugD6opa+Vx+0yw/5hF4f+31P/AI3R/wANNN/0CLv/AMDU/wDjVAH1OaSvlr/hppv+gNdf+Bqf/GqP+Gm2/wCgNdf+
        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
        ASKBTwKKKAHCiiigBaM0UUgDNFFFMD//2Q==
        """

    /// The base64 text without the line breaks of the literal.
    static func base64(_ text: String) -> String {
        text.filter { !$0.isWhitespace }
    }
}
