import UIKit
import WebKit

/// UIKit owns the bars and menu presentations. Only command names and opaque IDs cross the bridge.
@MainActor
final class WorkspaceChrome: UITabBarController, UITabBarControllerDelegate,
                             UIContextMenuInteractionDelegate {
    // Match --m-canvas when the transparent web view moves or has yet to paint.
    static let canvas = UIColor { traits in
        let level: CGFloat = traits.userInterfaceStyle == .dark ? 10.0 / 255.0 : 1
        return UIColor(red: level, green: level, blue: level, alpha: 1)
    }

    private struct Region: Decodable {
        let token: String
        let x, y, w, h: CGFloat
        let exclude: [[CGFloat]]
        let trigger: Bool?
        let excerpt: [CGFloat]?

        var previewFrame: CGRect? {
            guard let excerpt else { return rect }
            guard excerpt.count == 2, excerpt[1] > 0 else { return nil }
            return rect.intersection(CGRect(x: x, y: excerpt[0], width: w, height: excerpt[1]))
        }
        var rect: CGRect { CGRect(x: x, y: y, width: w, height: h) }
        func contains(_ point: CGPoint) -> Bool {
            guard trigger != true, rect.contains(point) else { return false }
            return !exclude.contains { rect in
                rect.count == 4 && CGRect(x: rect[0], y: rect[1], width: rect[2], height: rect[3]).contains(point)
            }
        }
    }

    private struct Entry: Decodable {
        let rowSize: String?
        let title: String
        let subtitle: String?
        let image: String?
        let selected: Bool?
        let destructive: Bool?
        let disabled: Bool?
        let children: [[Entry]]?
        let key: String?
    }

    private struct Button: Decodable {
        let menuTitle: String?
        let count: Int?
        let aliases: [String]?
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
        let aliases: [String]?
        let actions: [Button]?
        let action: Button?
        let menu: [[Entry]]?
    }

    private static let destinations = [
        ("home", "Home", "house"), ("dm", "DMs", "bubble.left.and.bubble.right"),
        ("notes", "Activity", "bell"), ("files", "Files", "folder"), ("data", "Data", "cylinder.split.1x2")
    ]

    private struct Mark: Decodable, Equatable {
        let shown: Bool
        let spoken: String?
    }

    private var marks: [String: Mark] = [:]
    private var browser: WKWebView!
    private var send: (([String: Any]) -> Void)?
    private var areas: [Region] = []
    private var menuAnchor: UIButton?
    private var presentedToken: String?
    private var legacyButtons: [String: UIButton] = [:]
    private var hold: UIContextMenuInteraction?
    private var source: Region?
    private var overlay = false
    private var atRoot = false
    private var keyboardLimit: NSLayoutConstraint?
    private var listLimit: NSLayoutConstraint?
    private weak var workspaceLimit: NSLayoutConstraint?
    private var keyboardFrame: CGRect?
    private var previousKeyboard: CGFloat = 0
    private var constraints: [NSLayoutConstraint] = []
    private var active = false
    private var underlyingBar: Bar?
    private var previousInsets = UIEdgeInsets.zero
    private var page: UIViewController? {
        (selectedViewController as? UINavigationController)?.topViewController
    }

    // Draw from the system symbols on this device. Retain the rear
    // bubble's outline and fill only the front bubble on selection.
    // A template asset keeps UIKit's tint and size-class handling. Changing
    // selectedImage after the tab bar has laid out can truncate its labels.
    private func selectedMessagesIcon() -> UIImage? {
        let symbol = "bubble.left.and.bubble.right"
        let asset = UIImageAsset()
        for (vertical, points) in [(UIUserInterfaceSizeClass.regular, CGFloat(22.7)), (.compact, 16.9)] {
            for legibility in [UILegibilityWeight.regular, .bold] {
                let size = UIImage.SymbolConfiguration(pointSize: points,
                    weight: legibility == .bold ? .regular : .light)
                let front = size.applying(UIImage.SymbolConfiguration(paletteColors: [.black, .clear]))
                guard let rings = UIImage(systemName: symbol, withConfiguration: size),
                      let face = UIImage(systemName: symbol + ".fill", withConfiguration: front) else {
                    return UIImage(systemName: symbol + ".fill")
                }
                let ringBounds = CGRect(origin: .zero, size: rings.size).inset(by: rings.alignmentRectInsets)
                let faceBounds = CGRect(origin: .zero, size: face.size).inset(by: face.alignmentRectInsets)
                let baseline = rings.size.height - rings.baselineOffsetFromBottom
                let origin = CGPoint(x: ringBounds.midX - faceBounds.midX,
                                     y: baseline - (face.size.height - face.baselineOffsetFromBottom))
                let image = UIGraphicsImageRenderer(size: rings.size).image { _ in
                    rings.withTintColor(.black, renderingMode: .alwaysOriginal).draw(at: .zero)
                    face.withRenderingMode(.alwaysOriginal).draw(at: origin)
                }
                let traits = UITraitCollection(traitsFrom: [
                    UITraitCollection(verticalSizeClass: vertical),
                    UITraitCollection(legibilityWeight: legibility)
                ])
                asset.register(image.withRenderingMode(.alwaysTemplate), with: traits)
            }
        }
        return asset.image(with: traitCollection)
    }

    func mount(in parent: UIViewController, browser: WKWebView, send: @escaping ([String: Any]) -> Void) {
        self.browser = browser
        self.send = send
        delegate = self
        viewControllers = Self.destinations.map { key, name, symbol in
            let child = WorkspacePage()
            child.layoutChanged = { [weak self, weak child] in
                guard let self, self.page === child else { return }
                self.reportInsets()
            }
            child.view.backgroundColor = Self.canvas
            let navigation = UINavigationController(rootViewController: child)
            navigation.setNavigationBarHidden(true, animated: false)
            let light = UIImage.SymbolConfiguration(weight: .light)
            let selected = key == "dm" ? self.selectedMessagesIcon()
                : UIImage(systemName: symbol + ".fill", withConfiguration: light)
            navigation.tabBarItem = UITabBarItem(title: name,
                image: UIImage(systemName: symbol, withConfiguration: light), selectedImage: selected)
            if key == "dm" { navigation.tabBarItem.accessibilityUserInputLabels = [name, "Direct messages"] }
            navigation.tabBarItem.accessibilityIdentifier = "mobile.tab." + key
            return navigation
        }
        parent.addChild(self)
        view.frame = parent.view.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.tintColor = .label
        configureTabs()
        if #available(iOS 26.0, *) { tabBarMinimizeBehavior = .never }
        parent.view.addSubview(view)
        didMove(toParent: parent)
        showTabs(false)
        installBrowser()
        let hold = UIContextMenuInteraction(delegate: self)
        browser.addInteraction(hold)
        self.hold = hold
        let center = NotificationCenter.default
        for event in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification,
                      UIResponder.keyboardWillHideNotification] {
            center.addObserver(self, selector: #selector(keyboardChanged(_:)), name: event, object: nil)
        }
        center.addObserver(self, selector: #selector(refreshAppearance),
                           name: UIAccessibility.reduceTransparencyStatusDidChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(refreshAppearance),
                           name: UIAccessibility.boldTextStatusDidChangeNotification, object: nil)
    }

    @objc private func refreshAppearance() {
        updateMarks(force: true)
    }

    private func configureTabs() {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        for inline in [appearance.inlineLayoutAppearance, appearance.compactInlineLayoutAppearance] {
            for state in [inline.normal, inline.selected, inline.focused, inline.disabled] {
                state.badgeBackgroundColor = .clear
                state.badgeTextAttributes = [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 6.9)]
                state.badgePositionAdjustment = UIOffset(horizontal: 1.9, vertical: 5.6)
            }
        }
        let layout = appearance.stackedLayoutAppearance
        layout.normal.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .regular)]
        layout.selected.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .medium)]
        for state in [layout.normal, layout.selected, layout.focused, layout.disabled] {
            state.badgeBackgroundColor = .clear
            state.badgeTextAttributes = [.foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: 9)]
        }
        tabBar.standardAppearance = appearance
        tabBar.scrollEdgeAppearance = appearance
        updateMarks(force: true)
    }

    private func updateMarks(_ next: [String: Mark]? = nil, force: Bool = false) {
        let previous = marks
        if let next { marks = next }
        let stacked = traitCollection.verticalSizeClass != .compact && traitCollection.horizontalSizeClass != .regular
        for (index, destination) in Self.destinations.prefix(3).enumerated() {
            let key = destination.0
            guard force || previous[key] != marks[key], let controllers = viewControllers,
                  controllers.indices.contains(index), let item = controllers[index].tabBarItem else { continue }
            let shown = marks[key]?.shown == true
            let attributes: [NSAttributedString.Key: Any] = [
                .foregroundColor: UIColor.label,
                .font: UIFont.systemFont(ofSize: stacked ? 9 : 6.9)
            ]
            item.badgeColor = .clear
            item.setBadgeTextAttributes(attributes, for: .normal)
            item.setBadgeTextAttributes(attributes, for: .selected)
            item.badgeValue = shown ? "●" : nil
            item.accessibilityValue = shown ? marks[key]?.spoken : nil
        }
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        guard isViewLoaded, browser != nil else { return }
        let traits = traitCollection
        if traits.verticalSizeClass != previous?.verticalSizeClass ||
            traits.horizontalSizeClass != previous?.horizontalSizeClass ||
            traits.userInterfaceStyle != previous?.userInterfaceStyle ||
            traits.preferredContentSizeCategory != previous?.preferredContentSizeCategory ||
            traits.accessibilityContrast != previous?.accessibilityContrast ||
            traits.legibilityWeight != previous?.legibilityWeight {
            configureTabs()
        }
    }

    private func installBrowser() {
        guard let page, let browser, browser.superview !== page.view else { return }
        NSLayoutConstraint.deactivate(constraints)
        browser.removeFromSuperview()
        browser.translatesAutoresizingMaskIntoConstraints = false
        page.view.addSubview(browser)
        // Keep one viewport. The keyboard guide follows interactive dismissal. A reported
        // end frame can include a taller WebKit accessory before the guide has moved.
        let guide = page.view.keyboardLayoutGuide
        if #available(iOS 17.0, *) { guide.usesBottomSafeArea = false }
        let limit = browser.bottomAnchor.constraint(lessThanOrEqualTo: page.view.bottomAnchor,
                                                   constant: -keyboardOverlap(in: page.view))
        keyboardLimit = limit
        // Root lists stop at the floating bar. Leave the native canvas behind its
        // glass, rather than painting an opaque WebKit rectangle under the bar.
        // Keep the previous root's usable viewport while the new navigation
        // controller resolves its first safe area. A transient full-height
        // WebView would clamp a short list's last scroll position to zero.
        let previousEdge = atRoot && !overlay ? (listLimit?.constant ?? 0) : 0
        let edge = browser.bottomAnchor.constraint(lessThanOrEqualTo: page.view.bottomAnchor,
                                                   constant: previousEdge)
        listLimit = edge
        let bottom = browser.bottomAnchor.constraint(equalTo: page.view.bottomAnchor)
        bottom.priority = .defaultHigh
        constraints = [
            browser.topAnchor.constraint(equalTo: page.view.topAnchor),
            browser.leadingAnchor.constraint(equalTo: page.view.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: page.view.trailingAnchor),
            browser.bottomAnchor.constraint(lessThanOrEqualTo: guide.topAnchor),
            limit, edge, bottom
        ]
        NSLayoutConstraint.activate(constraints)
        page.view.setNeedsLayout()
    }

    private func keyboardOverlap(in surface: UIView) -> CGFloat {
        guard let frame = keyboardFrame, let window = surface.window else { return 0 }
        let local = surface.convert(frame, from: window.screen.coordinateSpace)
        guard local.maxY >= surface.bounds.maxY else { return 0 }
        return max(0, surface.bounds.intersection(local).height)
    }

    @objc private func keyboardChanged(_ notification: Notification) {
        guard let surface = page?.view, let window = surface.window else { return }
        if let screen = notification.object as? UIScreen, screen !== window.screen { return }
        keyboardFrame = notification.name == UIResponder.keyboardWillHideNotification ? nil :
            (notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
        let overlap = keyboardOverlap(in: surface)
        keyboardLimit?.constant = -overlap
        // Commit the smaller WebKit viewport before the keyboard starts covering it.
        // The guide alone continues to constrain the view on the way back down.
        if overlap > previousKeyboard {
            UIView.performWithoutAnimation { surface.layoutIfNeeded() }
        }
        reportInsets()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        reportInsets()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        keyboardFrame = nil
        keyboardLimit?.constant = 0
        clearMenus()
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            self?.reportInsets(force: true)
        }
    }

    func reportInsets(force: Bool = false) {
        guard let surface = page?.viewIfLoaded, let browser, browser.superview === surface,
              browser.window != nil, !browser.bounds.isEmpty else { return }
        let safe = surface.safeAreaLayoutGuide.layoutFrame
        if let limit = workspaceLimit, let bar = underlyingBar, bar.root == true {
            let width = workspaceButtonWidth(bar, available: safe.width)
            if limit.constant != width { limit.constant = width }
        }
        let showsList = atRoot && !overlay && !tabBar.isHidden && tabBar.window != nil
        let barY = showsList ? tabBar.convert(tabBar.bounds, to: surface).minY : surface.bounds.maxY
        let end = showsList && barY > 0 ? min(safe.maxY, barY) : surface.bounds.maxY
        let offset = min(0, end - surface.bounds.maxY)
        if listLimit?.constant != offset { listLimit?.constant = offset }

        var bottom = surface.bounds.maxY
        if !showsList, let window = surface.window {
            // On older releases hiding the tab bar can leave its safe inset on the child.
            bottom = window.convert(window.safeAreaLayoutGuide.layoutFrame, to: surface).maxY
        }
        let frame = browser.frame
        let insets = UIEdgeInsets(top: max(0, safe.minY - frame.minY),
                                  left: max(0, safe.minX - frame.minX),
                                  bottom: max(0, frame.maxY - bottom),
                                  right: max(0, frame.maxX - safe.maxX))
        var keyboard = keyboardOverlap(in: surface)
        if #available(iOS 17.0, *) {
            let guide = surface.keyboardLayoutGuide.layoutFrame
            if !guide.isEmpty { keyboard = max(keyboard, surface.bounds.maxY - guide.minY) }
        }
        guard force || insets != previousInsets || keyboard != previousKeyboard else { return }
        previousInsets = insets
        previousKeyboard = keyboard
        send?(["event": "insets", "top": insets.top, "bottom": insets.bottom,
               "left": insets.left, "right": insets.right, "keyboard": keyboard])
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
        updateMarks([:])
        clearMenus()
        overlay = false
        atRoot = false
        underlyingBar = nil
        showTabs(false)
        for navigation in viewControllers?.compactMap({ $0 as? UINavigationController }) ?? [] {
            navigation.setNavigationBarHidden(true, animated: false)
            navigation.topViewController?.navigationItem.leftBarButtonItem = nil
            navigation.topViewController?.navigationItem.rightBarButtonItems = nil
            navigation.topViewController?.navigationItem.titleView = nil
            navigation.topViewController?.navigationItem.title = nil
            navigation.tabBarItem.badgeValue = nil
        }
        tabBar.isUserInteractionEnabled = true
        tabBar.accessibilityElementsHidden = false
        reportInsets(force: true)
    }

    func update(_ operation: String, arguments args: [String: Any]) throws {
        switch operation {
        case "hideBars": reset()
        case "tabs":
            guard let key = args["tab"] as? String,
                  let index = Self.destinations.firstIndex(where: { $0.0 == key }),
                  let root = args["root"] as? Bool else { throw MobileError.invalidResponse }
            let wasCovered = overlay
            let moved = selectedIndex != index
            let relayout = !active || moved || atRoot != root
            active = true
            atRoot = root
            overlay = args["overlay"] as? Bool ?? false
            if moved || wasCovered != overlay { clearMenus() }
            if selectedIndex != index { selectedIndex = index }
            tabBar.isUserInteractionEnabled = !overlay
            tabBar.accessibilityElementsHidden = overlay
            if let raw = args["marks"] {
                let data = try JSONSerialization.data(withJSONObject: raw)
                updateMarks(try JSONDecoder().decode([String: Mark].self, from: data))
            } else {
                let counts = args["badges"] as? [String: Int] ?? [:]
                updateMarks(counts.mapValues { Mark(shown: $0 != 0, spoken: $0 > 0 ? String($0) : nil) })
            }
            guard relayout || wasCovered != overlay else { return }
            showTabs(root && !overlay)
            installBrowser()
            if overlay {
                page?.navigationController?.setNavigationBarHidden(true, animated: false)
            } else if let bar = underlyingBar {
                apply(bar)
            }
            let navigation = page?.navigationController?.navigationBar
            navigation?.isUserInteractionEnabled = !overlay
            navigation?.accessibilityElementsHidden = overlay
            view.layoutIfNeeded()
            reportInsets(force: true)
        case "bar":
            let bar = try decodeBar(args)
            underlyingBar = bar
            if !overlay { apply(bar) }
        case "hitAreas":
            guard active, (args["overlay"] as? Bool ?? false) == overlay else { return }
            let raw = try JSONSerialization.data(withJSONObject: args["areas"] ?? [])
            areas = try JSONDecoder().decode([Region].self, from: raw)
            if #unavailable(iOS 17.4) { syncLegacyButtons() }
        case "presentMenu":
            guard active, (args["overlay"] as? Bool ?? false) == overlay, let x = args["x"] as? Double, let y = args["y"] as? Double else {
                throw MobileError.invalidResponse
            }
            let bar = try decodeBar(args)
            guard let groups = bar.menu else { throw MobileError.invalidResponse }
            presentedToken = bar.token
            let rect = CGRect(x: x, y: y, width: args["w"] as? Double ?? 1, height: args["h"] as? Double ?? 1)
            menuAnchor?.removeFromSuperview()
            let button = makeAnchor(rect, forActivation: true)
            button.menu = menu(groups, token: bar.token, title: bar.title)
            menuAnchor = button
            if #available(iOS 17.4, *) {
                button.performPrimaryAction()
            } else {
                // Hardware and assistive clicks arrive through the DOM on older systems.
                // Ordinary touches land directly on the corresponding legacy button.
                if !button.accessibilityActivate() { button.sendActions(for: .primaryActionTriggered) }
            }
        default: throw MobileError.invalidResponse
        }
    }

    private func decodeBar(_ args: [String: Any]) throws -> Bar {
        guard let string = args["bar"] as? String else { throw MobileError.invalidResponse }
        return try JSONDecoder().decode(Bar.self, from: Data(string.utf8))
    }

    private func available(_ token: String) -> Bool {
        active && (!overlay || presentedToken == token || legacyButtons[token] != nil)
    }

    private func fire(_ token: String, _ key: String?) {
        guard available(token), let key else { return }
        send?(["event": "control", "token": token, "key": key])
    }

    private func menu(_ sections: [[Entry]], token: String, title: String = "") -> UIMenu {
        let sections = sections.compactMap { entries -> UIMenu? in
            let children: [UIMenuElement] = entries.compactMap { entry -> UIMenuElement? in
                let image = entry.image.flatMap { UIImage(systemName: $0) }
                if let nested = entry.children {
                    let submenu = UIMenu(title: entry.title, image: image, children: menu(nested, token: token).children)
                    submenu.subtitle = entry.subtitle
                    return submenu
                }
                guard entry.key != nil || entry.disabled == true else { return nil }
                var attributes: UIMenuElement.Attributes = []
                if entry.disabled == true || (entry.image == "camera" && !UIImagePickerController.isSourceTypeAvailable(.camera)) {
                    attributes.insert(.disabled)
                }
                if entry.destructive == true { attributes.insert(.destructive) }
                let action = UIAction(title: entry.title, image: image, attributes: attributes,
                                      state: entry.selected == true ? .on : .off) { [weak self] _ in
                    self?.fire(token, entry.key)
                }
                action.subtitle = entry.subtitle
                return action
            }
            if children.isEmpty { return nil }
            let group = UIMenu(options: .displayInline, children: children)
            // Size a whole row together. Dynamic Type can still choose a taller layout.
            if let size = entries.first?.rowSize, entries.allSatisfy({ $0.rowSize == size }) {
                switch size {
                case "small": group.preferredElementSize = .small
                case "medium": group.preferredElementSize = .medium
                default: break
                }
            } else if entries.allSatisfy({ $0.title.count == 1 && $0.image == nil }) {
                group.preferredElementSize = .small
            }
            return group
        }
        return UIMenu(title: title, children: sections)
    }

    private func workspaceButtonWidth(_ bar: Bar, available: CGFloat) -> CGFloat {
        // Keep a gap between the glass groups, even when the name truncates.
        let actions = bar.actions?.count ?? (bar.action == nil ? 0 : 1)
        return max(44, available - 48 - 44 * CGFloat(actions))
    }

    private func workspaceButton(_ bar: Bar, groups: [[Entry]]) -> UIBarButtonItem {
        var style = UIButton.Configuration.plain()
        style.title = bar.title
        style.titleLineBreakMode = .byTruncatingTail
        style.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { input in
            var output = input
            output.font = UIFont.preferredFont(forTextStyle: .headline)
            return output
        }
        style.baseForegroundColor = .label
        style.image = UIImage(systemName: "chevron.down",
                              withConfiguration: UIImage.SymbolConfiguration(pointSize: 11, weight: .semibold))?
            .withTintColor(.secondaryLabel, renderingMode: .alwaysOriginal)
        style.imagePlacement = .trailing
        style.imagePadding = 6
        style.contentInsets = .init(top: 0, leading: 14, bottom: 0, trailing: 14)
        let button = UIButton(configuration: style)
        button.titleLabel?.numberOfLines = 1
        button.titleLabel?.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        button.imageView?.setContentCompressionResistancePriority(.required, for: .horizontal)
        button.menu = menu(groups, token: bar.token)
        button.showsMenuAsPrimaryAction = true
        button.accessibilityLabel = "Workspace, " + bar.title
        button.accessibilityIdentifier = "mobile.workspace"
        button.accessibilityUserInputLabels = [bar.title, "Workspace"] + (bar.aliases ?? [])
        let available = view.safeAreaLayoutGuide.layoutFrame.width
        let limit = button.widthAnchor.constraint(lessThanOrEqualToConstant: workspaceButtonWidth(bar, available: available))
        workspaceLimit = limit
        NSLayoutConstraint.activate([limit, button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)])
        let item = UIBarButtonItem(customView: button)
        if #available(iOS 26.0, *) { item.hidesSharedBackground = false }
        return item
    }

    private func apply(_ bar: Bar) {
        guard let page else { return }
        let token = bar.token
        let item = page.navigationItem
        page.navigationController?.setNavigationBarHidden(false, animated: false)
        item.title = bar.root == true ? nil : bar.title
        item.titleView = nil
        item.leftBarButtonItem = nil
        workspaceLimit = nil
        if let groups = bar.menu, bar.root == true {
            item.leftBarButtonItem = workspaceButton(bar, groups: groups)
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
            let action = bar.tap.map { key in
                UIAction { [weak self] _ in self?.fire(token, key) }
            }
            let title = ConversationTitle(title: bar.title, subtitle: bar.subtitle, action: action)
            title.accessibilityUserInputLabels = [bar.title] + (bar.aliases ?? [])
            item.titleView = title
        }
        let controls = bar.actions ?? bar.action.map { [$0] } ?? []
        item.rightBarButtonItems = controls.enumerated().reversed().map { index, spec in
            let icon = spec.image.flatMap { UIImage(systemName: $0) }
            let button: UIBarButtonItem
            if let groups = spec.menu {
                let choices = menu(groups, token: token, title: spec.menuTitle ?? "")
                if let icon {
                    button = UIBarButtonItem(image: icon, menu: choices)
                } else {
                    button = UIBarButtonItem(title: spec.title, menu: choices)
                }
            } else {
                let action = UIAction(title: spec.title, image: icon) { [weak self] _ in self?.fire(token, spec.key) }
                if let count = spec.count, count > 0, let icon {
                    // A document's comment total is metadata, separate from unread badges.
                    let control = UIButton(type: .system)
                    var configuration = UIButton.Configuration.plain()
                    configuration.image = icon
                    configuration.imagePadding = 4
                    configuration.title = String(count)
                    configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
                        var styled = attributes
                        styled.font = .preferredFont(forTextStyle: .subheadline)
                        return styled
                    }
                    configuration.contentInsets = .init(top: 0, leading: 4, bottom: 0, trailing: 4)
                    control.configuration = configuration
                    control.addAction(action, for: .touchUpInside)
                    control.isEnabled = spec.disabled != true
                    control.accessibilityLabel = spec.title
                    control.accessibilityIdentifier = "mobile.action.\(index)"
                    control.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
                    control.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
                    button = UIBarButtonItem(customView: control)
                } else if let icon {
                    button = UIBarButtonItem(image: icon, primaryAction: action)
                } else {
                    button = UIBarButtonItem(title: spec.title, primaryAction: action)
                }
            }
            button.accessibilityIdentifier = index == controls.count - 1 ? "mobile.action" : "mobile.action.\(index)"
            button.accessibilityLabel = spec.title
            button.accessibilityUserInputLabels = [spec.title] + (spec.aliases ?? [])
            button.isEnabled = spec.disabled != true
            return button
        }
        view.setNeedsLayout()
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        guard active, !overlay, selectedViewController === viewController,
              Self.destinations.indices.contains(selectedIndex) else { return }
        if browser.superview !== page?.view { clearMenus() }
        installBrowser()
        if let bar = underlyingBar { apply(bar) }
        reportInsets(force: true)
        send?(["event": "select", "key": Self.destinations[selectedIndex].0])
    }

    private func clearMenus() {
        areas.removeAll()
        source = nil
        hold?.dismissMenu()
        menuAnchor?.contextMenuInteraction?.dismissMenu()
        menuAnchor?.removeFromSuperview()
        menuAnchor = nil
        presentedToken = nil
        for button in legacyButtons.values { button.removeFromSuperview() }
        legacyButtons.removeAll()
    }

    private func makeAnchor(_ rect: CGRect, forActivation: Bool = false) -> UIButton {
        // Keep VoiceOver and keyboard activation on the original accessible DOM button.
        let button: UIButton
        if forActivation {
            button = WorkspaceMenuAnchor(frame: .zero)
        } else {
            button = UIButton(type: .custom)
        }
        button.isAccessibilityElement = false
        button.showsMenuAsPrimaryAction = true
        button.frame = rect.intersection(browser.bounds)
        browser.addSubview(button)
        return button
    }

    // Before performPrimaryAction(), the physical touch needs to land on the menu button.
    private func syncLegacyButtons() {
        var current: [String: UIButton] = [:]
        for region in areas where region.trigger == true {
            let button = legacyButtons.removeValue(forKey: region.token) ?? makeAnchor(region.rect)
            button.frame = region.rect.intersection(browser.bounds)
            button.menu = deferredMenu(region.token)
            current[region.token] = button
        }
        for button in legacyButtons.values { button.removeFromSuperview() }
        legacyButtons = current
    }

    private func deferredMenu(_ token: String) -> UIMenu {
        let response = UIDeferredMenuElement.uncached { [weak self] complete in
            guard let self, self.available(token),
                  let browser = self.browser, LocalAssets.allows(browser.url) else { complete([]); return }
            browser.callAsyncJavaScript("return window.workSystemContext?.(token)", arguments: ["token": token],
                                        in: nil, in: .page) { [weak self] result in
                guard let self, self.available(token), case .success(let value) = result,
                      let json = value as? String, let bar = try? self.decodeBar(["bar": json]),
                      bar.token == token, let groups = bar.menu else {
                    complete([])
                    return
                }
                complete(self.menu(groups, token: token).children)
            }
        }
        return UIMenu(children: [response])
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard active, !overlay, let area = areas.first(where: { $0.contains(location) }) else { return nil }
        source = area
        let preview: UIContextMenuContentPreviewProvider? = area.excerpt == nil ? nil : { [weak self] in
            self?.messagePreview(for: area.token)
        }
        return UIContextMenuConfiguration(identifier: area.token as NSString, previewProvider: preview) { [weak self] _ in
            self?.deferredMenu(area.token)
        }
    }

    // Keep the native menu independent of the height and position of the
    // original message. Only snapshot the on-screen author and excerpt.
    private func messagePreview(for token: String) -> UIViewController? {
        guard active, !overlay, let current = areas.first(where: { $0.trigger != true && $0.token == token }),
              let frame = current.previewFrame else { return nil }
        let visible = frame.intersection(browser.bounds)
        guard !visible.isEmpty,
              let content = browser.resizableSnapshotView(from: visible, afterScreenUpdates: false, withCapInsets: .zero)
        else { return nil }
        let controller = UIViewController()
        controller.preferredContentSize = CGSize(width: visible.width, height: visible.height + 8)
        controller.view.frame = CGRect(origin: .zero, size: controller.preferredContentSize)
        controller.view.backgroundColor = Self.canvas
        content.frame = CGRect(origin: .zero, size: visible.size)
        content.autoresizingMask = [.flexibleWidth]
        controller.view.addSubview(content)
        return controller
    }

    private func preview(_ configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
        guard let token = configuration.identifier as? String,
              let region = areas.first(where: { $0.trigger != true && $0.token == token }) ?? source,
              region.token == token, let frame = region.previewFrame else { return nil }
        let rect = frame.intersection(browser.bounds)
        guard !rect.isEmpty else { return nil }
        // Snapshot only the visible portion of this row. Never use the web view as the preview.
        let slice = browser.resizableSnapshotView(from: rect, afterScreenUpdates: false, withCapInsets: .zero)
            ?? UIView(frame: CGRect(origin: .zero, size: rect.size))
        let target = UIPreviewTarget(container: browser, center: CGPoint(x: rect.midX, y: rect.midY))
        return UITargetedPreview(view: slice, parameters: UIPreviewParameters(), target: target)
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration)
        -> UITargetedPreview? { preview(configuration) }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration)
        -> UITargetedPreview? { preview(configuration) }
}
