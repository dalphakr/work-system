import UIKit
import WebKit

/// UIKit owns the bars and menu presentations. Only command names and opaque IDs cross the bridge.
@MainActor
final class WorkspaceChrome: UITabBarController, UITabBarControllerDelegate,
                             UIContextMenuInteractionDelegate, @preconcurrency UIEditMenuInteractionDelegate {
    private struct Region: Decodable {
        let token: String
        let x, y, w, h: CGFloat
        let exclude: [[CGFloat]]
        func contains(_ point: CGPoint) -> Bool {
            guard CGRect(x: x, y: y, width: w, height: h).contains(point) else { return false }
            return !exclude.contains { rect in
                rect.count == 4 && CGRect(x: rect[0], y: rect[1], width: rect[2], height: rect[3]).contains(point)
            }
        }
    }

    private struct Entry: Decodable {
        let title: String
        let image: String?
        let selected: Bool?
        let destructive: Bool?
        let disabled: Bool?
        let children: [[Entry]]?
        let key: String?
    }

    private struct Button: Decodable {
        let title: String
        let image: String?
        let key: String?
        let menu: [[Entry]]?
        let disabled: Bool?
    }

    private struct Bar: Decodable {
        let token: String
        let title: String
        let subtitle: String?
        let root: Bool?
        let back: String?
        let tap: String?
        let action: Button?
        let menu: [[Entry]]?
    }

    private static let destinations = [
        ("home", "Home", "house"), ("dm", "Messages", "paperplane"),
        ("notes", "Notifications", "bell"), ("files", "Files", "folder"), ("data", "Data", "cylinder")
    ]

    private var browser: WKWebView!
    private var send: (([String: Any]) -> Void)?
    private var areas: [Region] = []
    private var tapMenu: Bar?
    private var editMenu: UIEditMenuInteraction!
    private var constraints: [NSLayoutConstraint] = []
    private var active = false
    private var underlyingBar: Bar?
    private var previousInsets = UIEdgeInsets.zero
    private var page: UIViewController? {
        (selectedViewController as? UINavigationController)?.topViewController
    }

    func mount(in parent: UIViewController, browser: WKWebView, send: @escaping ([String: Any]) -> Void) {
        self.browser = browser
        self.send = send
        delegate = self
        viewControllers = Self.destinations.map { key, name, symbol in
            let child = UIViewController()
            child.view.backgroundColor = .systemBackground
            let navigation = UINavigationController(rootViewController: child)
            navigation.setNavigationBarHidden(true, animated: false)
            navigation.tabBarItem = UITabBarItem(title: name, image: UIImage(systemName: symbol),
                                                selectedImage: UIImage(systemName: symbol + ".fill"))
            navigation.tabBarItem.accessibilityIdentifier = "mobile.tab." + key
            return navigation
        }
        parent.addChild(self)
        view.frame = parent.view.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.tintColor = .label
        parent.view.addSubview(view)
        didMove(toParent: parent)
        showTabs(false)
        installBrowser()
        let hold = UIContextMenuInteraction(delegate: self)
        browser.addInteraction(hold)
        editMenu = UIEditMenuInteraction(delegate: self)
        browser.addInteraction(editMenu)
    }

    private func installBrowser() {
        guard let page, let browser, browser.superview !== page.view else { return }
        NSLayoutConstraint.deactivate(constraints)
        browser.removeFromSuperview()
        browser.translatesAutoresizingMaskIntoConstraints = false
        page.view.addSubview(browser)
        // Let the OS material sample the content below the bars. The chat surface receives
        // the actual safe insets so no button or message gets hidden behind a system bar.
        constraints = [
            browser.topAnchor.constraint(equalTo: page.view.topAnchor),
            browser.leadingAnchor.constraint(equalTo: page.view.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: page.view.trailingAnchor),
            browser.bottomAnchor.constraint(equalTo: page.view.keyboardLayoutGuide.topAnchor)
        ]
        NSLayoutConstraint.activate(constraints)
        reportInsets(force: true)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        reportInsets()
    }

    private func reportInsets(force: Bool = false) {
        guard active, let page, let browser, page.isViewLoaded else { return }
        var insets = page.view.safeAreaInsets
        // The keyboard guide already ends at the safe bottom edge while the keyboard is away.
        insets.bottom = max(0, browser.frame.maxY - (page.view.bounds.height - insets.bottom))
        guard force || insets != previousInsets else { return }
        previousInsets = insets
        send?(["event": "insets", "top": insets.top, "bottom": insets.bottom])
    }

    private func showTabs(_ show: Bool) {
        if #available(iOS 18.0, *) {
            if isTabBarHidden == show { setTabBarHidden(!show, animated: false) }
        } else {
            tabBar.isHidden = !show
        }
    }

    func reset() {
        active = false
        areas = []
        tapMenu = nil
        underlyingBar = nil
        editMenu?.dismissMenu()
        showTabs(false)
        for navigation in viewControllers?.compactMap({ $0 as? UINavigationController }) ?? [] {
            navigation.setNavigationBarHidden(true, animated: false)
            navigation.topViewController?.navigationItem.leftBarButtonItem = nil
            navigation.topViewController?.navigationItem.rightBarButtonItem = nil
            navigation.topViewController?.navigationItem.titleView = nil
            navigation.topViewController?.navigationItem.title = nil
            navigation.tabBarItem.badgeValue = nil
        }
        tabBar.isUserInteractionEnabled = true
    }

    func update(_ operation: String, arguments args: [String: Any]) throws {
        switch operation {
        case "hideBars": reset()
        case "tabs":
            guard let key = args["tab"] as? String,
                  let index = Self.destinations.firstIndex(where: { $0.0 == key }),
                  let root = args["root"] as? Bool else { throw MobileError.invalidResponse }
            active = true
            let overlay = args["overlay"] as? Bool ?? false
            if selectedIndex != index { selectedIndex = index }
            tabBar.isUserInteractionEnabled = !overlay
            tabBar.accessibilityElementsHidden = overlay
            let counts = args["badges"] as? [String: Int] ?? [:]
            for (offset, item) in Self.destinations.enumerated() {
                let count = counts[item.0] ?? 0
                viewControllers?[offset].tabBarItem.badgeValue =
                    count == 0 ? nil : count < 0 ? "" : (count > 99 ? "99+" : String(count))
            }
            showTabs(root)
            installBrowser()
            if let bar = underlyingBar { apply(bar) }
            let navigation = page?.navigationController?.navigationBar
            navigation?.isUserInteractionEnabled = !overlay
            navigation?.accessibilityElementsHidden = overlay
            view.layoutIfNeeded()
            reportInsets(force: true)
        case "bar":
            let bar = try decodeBar(args)
            underlyingBar = bar
            apply(bar)
        case "hitAreas":
            let raw = try JSONSerialization.data(withJSONObject: args["areas"] ?? [])
            areas = try JSONDecoder().decode([Region].self, from: raw)
        case "presentMenu":
            guard let x = args["x"] as? Double, let y = args["y"] as? Double else { throw MobileError.invalidResponse }
            let bar = try decodeBar(args)
            tapMenu = bar
            editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: bar.token as NSString,
                                                                 sourcePoint: CGPoint(x: x, y: y)))
        default: throw MobileError.invalidResponse
        }
    }

    private func decodeBar(_ args: [String: Any]) throws -> Bar {
        guard let string = args["bar"] as? String else { throw MobileError.invalidResponse }
        return try JSONDecoder().decode(Bar.self, from: Data(string.utf8))
    }

    private func fire(_ token: String, _ key: String?) {
        guard active, let key else { return }
        send?(["event": "control", "token": token, "key": key])
    }

    private func menu(_ sections: [[Entry]], token: String, title: String = "") -> UIMenu {
        let sections = sections.compactMap { entries -> UIMenu? in
            let children: [UIMenuElement] = entries.compactMap { entry -> UIMenuElement? in
                let image = entry.image.flatMap { UIImage(systemName: $0) }
                if let nested = entry.children {
                    return UIMenu(title: entry.title, image: image, children: menu(nested, token: token).children)
                }
                guard entry.key != nil || entry.disabled == true else { return nil }
                var attributes: UIMenuElement.Attributes = []
                if entry.disabled == true { attributes.insert(.disabled) }
                if entry.destructive == true { attributes.insert(.destructive) }
                return UIAction(title: entry.title, image: image, attributes: attributes,
                                state: entry.selected == true ? .on : .off) { [weak self] _ in
                    self?.fire(token, entry.key)
                }
            }
            if children.isEmpty { return nil }
            let group = UIMenu(options: .displayInline, children: children)
            if entries.allSatisfy({ $0.title.count == 1 && $0.image == nil }) {
                group.preferredElementSize = .small
            }
            return group
        }
        return UIMenu(title: title, children: sections)
    }

    private func apply(_ bar: Bar) {
        guard let page else { return }
        let token = bar.token
        let item = page.navigationItem
        page.navigationController?.setNavigationBarHidden(false, animated: false)
        item.title = bar.root == true ? nil : bar.title
        item.titleView = nil
        if let groups = bar.menu, bar.root == true {
            let workspace = UIBarButtonItem(title: bar.title, menu: menu(groups, token: token))
            workspace.accessibilityLabel = "Workspace, " + bar.title
            workspace.accessibilityIdentifier = "mobile.workspace"
            item.leftBarButtonItem = workspace
        } else if let back = bar.back {
            let action = UIAction(title: "Back", image: UIImage(systemName: "chevron.backward")) { [weak self] _ in
                self?.fire(token, back)
            }
            let button = UIBarButtonItem(image: action.image, primaryAction: action)
            button.accessibilityLabel = "Back"
            button.accessibilityIdentifier = "mobile.back"
            item.leftBarButtonItem = button
        }
        if bar.root != true && (bar.subtitle != nil || bar.tap != nil) {
            var config = UIButton.Configuration.plain()
            config.title = bar.title
            config.subtitle = bar.subtitle
            config.titleAlignment = .center
            config.titleLineBreakMode = .byTruncatingTail
            config.subtitleLineBreakMode = .byTruncatingTail
            config.contentInsets = .zero
            config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { original in
                var attributes = original
                attributes.font = .preferredFont(forTextStyle: .headline)
                return attributes
            }
            config.subtitleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { original in
                var attributes = original
                attributes.font = .preferredFont(forTextStyle: .caption1)
                attributes.foregroundColor = .secondaryLabel
                return attributes
            }
            let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in
                self?.fire(token, bar.tap)
            })
            button.isUserInteractionEnabled = bar.tap != nil
            button.accessibilityLabel = [bar.title,bar.subtitle].compactMap { $0 }.joined(separator: ", ")
            button.accessibilityTraits = bar.tap == nil ? .header : .button
            item.titleView = button
        }
        item.rightBarButtonItem = nil
        if let spec = bar.action {
            let icon = UIImage(systemName: spec.image ?? "ellipsis")
            let button: UIBarButtonItem
            if let groups = spec.menu {
                button = UIBarButtonItem(image: icon, menu: menu(groups, token: token))
            } else {
                let action = UIAction(title: spec.title, image: icon) { [weak self] _ in self?.fire(token, spec.key) }
                button = UIBarButtonItem(image: icon, primaryAction: action)
            }
            button.accessibilityIdentifier = "mobile.action"
            button.accessibilityLabel = spec.title
            button.isEnabled = spec.disabled != true
            item.rightBarButtonItem = button
        }
        view.setNeedsLayout()
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        guard active, Self.destinations.indices.contains(selectedIndex) else { return }
        installBrowser()
        send?(["event": "select", "key": Self.destinations[selectedIndex].0])
    }

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
                             suggestedActions: [UIMenuElement]) -> UIMenu? {
        guard let bar = tapMenu, let groups = bar.menu else { return nil }
        return menu(groups, token: bar.token, title: bar.title)
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard active, let area = areas.first(where: { $0.contains(location) }) else { return nil }
        let token = area.token
        return UIContextMenuConfiguration(identifier: token as NSString, previewProvider: nil) { [weak self] _ in
            let response = UIDeferredMenuElement.uncached { [weak self] complete in
                guard let self, let browser = self.browser, LocalAssets.allows(browser.url) else { complete([]); return }
                browser.callAsyncJavaScript("return window.workSystemContext?.(token)", arguments: ["token": token],
                                            in: nil, in: .page) { [weak self] result in
                    guard let self, case .success(let value) = result, let json = value as? String,
                          let bar = try? self.decodeBar(["bar": json]), bar.token == token, let groups = bar.menu else {
                        complete([])
                        return
                    }
                    complete(self.menu(groups, token: token).children)
                }
            }
            return UIMenu(children: [response])
        }
    }
}
