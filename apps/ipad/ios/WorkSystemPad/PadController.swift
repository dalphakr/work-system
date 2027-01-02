// Navigation completion, the first React mount, and scene activation arrive
// independently. A check belongs to exactly one visible document.
struct PadDocument {
    enum Phase: Equatable { case loading, mounted, failed(Int), terminated }
    enum Action: Equatable { case none, watchLoad, probe, restore, offerRetry(Int) }
    private(set) var revision = 0
    private(set) var active = false
    private var phase = Phase.loading
    private var hasDocument = false
    private(set) var startupFailure: String?
    private var reconnect = false
    private var restored = false
    private var dismissed: Int?

    mutating func visit(_ next: Phase) {
        revision += 1
        phase = next
        if next == .mounted { hasDocument = true }
        if next == .loading || next == .terminated { reconnect = false }
    }

    mutating func resign(background: Bool) {
        revision += 1
        active = false
        if background { reconnect = true }
    }

    mutating func activate() { active = true }

    // Until commit a failed visit can still leave an editable document
    // underneath. After commit, only a new mount can make it live.
    mutating func commit() {
        if phase == .loading { hasDocument = false }
    }

    var action: Action {
        guard active else { return .none }
        switch phase {
        case .loading: return .watchLoad
        case .mounted: return .probe
        case .failed(let code): return .offerRetry(code)
        case .terminated: return .restore
        }
    }

    mutating func reset() {
        hasDocument = false
        restored = false
        startupFailure = nil
        visit(.loading)
    }

    mutating func terminated(error: Int) {
        hasDocument = false
        visit(restored ? .failed(error) : .terminated)
    }

    mutating func failedToStart(_ message: String) {
        startupFailure = message
        visit(.failed(0))
    }

    enum Failure { case startup, visit, unresponsive }

    var failure: Failure {
        guard case .failed = phase else { return .unresponsive }
        return hasDocument ? .visit : .startup
    }

    mutating func failed(code: Int, cancelled: Bool) {
        if !cancelled { visit(.failed(code)) }
    }

    mutating func claimRestore(_ request: Int) -> Bool {
        guard request == revision, action == .restore else { return false }
        restored = true
        visit(.loading)
        return true
    }

    mutating func check() -> Int {
        revision += 1
        return revision
    }

    func canReopen(_ request: Int, recording: Bool) -> Bool {
        active && revision == request && dismissed != request && !recording && action != .restore
    }

    mutating func keepWaiting(_ request: Int) {
        guard request == revision else { return }
        dismissed = request
        if failure == .visit { phase = .mounted }
    }

    mutating func takeResume() -> Bool {
        guard active, reconnect else { return false }
        reconnect = false
        return true
    }

    // Only sockets suspended during an actual background visit need to
    // resubscribe. Avoid another focus notification if WebKit supplied it.
    static let resume = """
        if (!document.hasFocus()) window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("work-system:ipad-resumed"));
        """

    // The previous document may be visible after a failed navigation even
    // though the local session has already switched to another account.
    static let surface = """
        (() => {
          const root = document.getElementById("root");
          if (root?.hasAttribute("data-ipad-retired")) return "retired";
          const entry = root?.querySelector(":scope > .ipad-access:not([hidden]), :scope > .ipad-workspace:not([hidden])");
          if (!entry?.firstElementChild) return "empty";
          return entry.querySelector("[data-ipad-opening]") ? "opening" : "ready";
        })()
        """
}

#if os(iOS)
import UIKit
import SafariServices
import WebKit

@MainActor private final class PadReceiver: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: PadController?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let controller = owner, let view = message.webView, view === controller.browser,
              message.frameInfo.isMainFrame, controller.allows(message.frameInfo.request.url),
              message.frameInfo.securityOrigin.host == "127.0.0.1",
              message.frameInfo.securityOrigin.port == Int(controller.port),
              let values = message.body as? PadObject, let action = values["action"] as? String else {
            replyHandler(nil, "This document cannot use the device.")
            return
        }
        Task {
            do { replyHandler(try await controller.action(action, values:values), nil) }
            catch { replyHandler(nil, "The iPad could not complete this request.") }
        }
    }
}

@MainActor final class PadController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private(set) var session: PadSession?
    private let room = RoomTranscription(device: AppleRoomDevice())
    private(set) var browser: WKWebView?
    private(set) var port: UInt16 = 0
    private var listener: PadLoopback?
    private var connectionRepair: Task<Void, Never>?
    private var launchCookie: HTTPCookie?
    private var opening: Task<Void, Never>?
    private var openingStatus: UIView?
    private var active = true
    private var launchRequest: URLRequest?
    private var document = PadDocument()
    private var checkTask: Task<Void, Never>?
    private var recordingDrain: Task<Void, Never>?
    private weak var recoveryAlert: UIAlertController?
    private var navigation: WKNavigation?
    private var addresses = WorkspaceAddress()
    let actions = TabletActions()
    private weak var approvalBrowser: SFSafariViewController?
    private var approvalID: String?

    // Only the focused sign-in or workspace field can request traversal.
    // The per-focus token drops delayed commands after WebKit moved focus.
    private var accessTurn: String?
    private var accessShortcuts: [UIKeyCommand] = []

    private func releaseAccessKeys() {
        for command in accessShortcuts { removeKeyCommand(command) }
        accessShortcuts.removeAll()
        accessTurn = nil
    }

    private func accessKeys(_ values: PadObject) throws {
        if let ended = values["ended"] as? String {
            if ended == accessTurn { releaseAccessKeys() }
            return
        }
        guard let turn = values["turn"] as? String, UUID(uuidString: turn) != nil else {
            throw PadFailure.badRequest
        }
        releaseAccessKeys()
        guard !UIAccessibility.isVoiceOverRunning, !UIAccessibility.isSwitchControlRunning else { return }
        accessTurn = turn
        for direction in ["forward", "backward"] where values[direction] as? Bool == true {
            let key = UIKeyCommand(title: "", action: #selector(moveAccessFocus(_:)), input: "\t",
                                   modifierFlags: direction == "backward" ? [.shift] : [], propertyList: turn)
            key.wantsPriorityOverSystemBehavior = true
            addKeyCommand(key)
            accessShortcuts.append(key)
        }
    }

    @objc private func moveAccessFocus(_ command: UIKeyCommand) {
        guard let turn = accessTurn, command.propertyList as? String == turn,
              let browser, allows(browser.url), presentedViewController == nil else { return }
        browser.callAsyncJavaScript("""
            window.dispatchEvent(new CustomEvent("work-system:ipad-access-tab", {detail:{turn, backward}}))
            """, arguments: ["turn": turn, "backward": command.modifierFlags.contains(.shift)],
            in: nil, in: .page, completionHandler: nil)
    }

    private var appRail: UIVisualEffectView?
    private var railBounds = CGRect.zero

    private func removeRail() {
        appRail?.removeFromSuperview()
        appRail = nil
    }

    @objc private func materialChanged() {
        if UIAccessibility.isReduceTransparencyEnabled { removeRail() }
        guard let browser, allows(browser.url) else { return }
        browser.evaluateJavaScript("window.dispatchEvent(new Event('work-system:ipad-material')); void 0",
                                   completionHandler: nil)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if let browser, let appRail { layoutRail(appRail, in: browser) }
    }

    private func layoutRail(_ plate: UIVisualEffectView, in browser: WKWebView) {
        // UIKit can briefly lay out an empty viewport during multitasking.
        // Never hand a null/infinite intersection to CALayer.
        let visible = railBounds.intersection(browser.bounds)
        plate.isHidden = visible.isEmpty
        guard !plate.isHidden else { return }
        plate.frame = browser.convert(visible, to: view)
    }

    private func setRail(_ values: PadObject) -> String {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *), !UIAccessibility.isReduceTransparencyEnabled, let browser,
           let x = values["x"] as? Double, let y = values["y"] as? Double,
           let width = values["width"] as? Double, let height = values["height"] as? Double,
           (0...60).contains(x), (0...128).contains(y), (40...64).contains(width),
           height.isFinite, height > 0, height <= browser.bounds.height + 1 {
            railBounds = CGRect(x: x, y: y, width: width, height: height)
            // The default glass capsule follows the rail width as the window resizes.
            let plate = appRail ?? UIVisualEffectView(effect: UIGlassEffect())
            if appRail == nil {
                plate.isUserInteractionEnabled = false
                plate.accessibilityElementsHidden = true
                view.insertSubview(plate, belowSubview: browser)
                appRail = plate
            }
            layoutRail(plate, in: browser)
            return "glass"
        }
        #endif
        removeRail()
        return "opaque"
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        NotificationCenter.default.addObserver(self, selector: #selector(materialChanged),
            name: UIAccessibility.reduceTransparencyStatusDidChangeNotification, object: nil)
        updateAppearance()
        showOpening()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) {
            (self: PadController, _: UITraitCollection) in
            self.updateAppearance()
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if browser == nil && opening == nil { begin() }
    }

    // Match TabletEntry's opening row through its first paint. Leave the
    // web view live and interactive throughout startup.
    private func showOpening() {
        guard openingStatus == nil else { return }
        let surface = UIView(frame:view.bounds)
        surface.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        surface.isUserInteractionEnabled = false
        surface.backgroundColor = Self.chrome
        let muted = UIColor { traits in
            UIColor(white:(traits.userInterfaceStyle == .dark ? 163 : 115) / 255.0, alpha:1)
        }
        let title = UILabel()
        title.font = .systemFont(ofSize:14)
        title.textColor = muted
        title.text = "Opening workspace…"
        let image = UIGraphicsImageRenderer(size:CGSize(width:16,height:16)).image { _ in
            let arc = UIBezierPath(arcCenter:CGPoint(x:8,y:8), radius:6,
                                   startAngle:0, endAngle:1.6 * .pi, clockwise:true)
            arc.lineWidth = 4.0 / 3
            arc.lineCapStyle = .round
            arc.stroke()
        }
        let spinner = UIImageView(image:image.withRenderingMode(.alwaysTemplate))
        spinner.tintColor = muted
        let row = UIStackView(arrangedSubviews:[spinner, title])
        row.alignment = .center
        row.spacing = 8
        row.translatesAutoresizingMaskIntoConstraints = false
        surface.addSubview(row)
        view.addSubview(surface)
        NSLayoutConstraint.activate([
            row.centerXAnchor.constraint(equalTo:view.safeAreaLayoutGuide.centerXAnchor),
            row.centerYAnchor.constraint(equalTo:view.safeAreaLayoutGuide.centerYAnchor, constant:4)
        ])
        if !UIAccessibility.isReduceMotionEnabled {
            let turn = CABasicAnimation(keyPath:"transform.rotation.z")
            turn.toValue = 2 * Double.pi
            turn.duration = 1
            turn.repeatCount = .infinity
            spinner.layer.add(turn, forKey:"spin")
        }
        openingStatus = surface
    }

    private func endOpening() {
        openingStatus?.removeFromSuperview()
        openingStatus = nil
    }

    private func begin() {
        opening?.cancel()
        document.reset()
        showOpening()
        opening = Task { [weak self] in
            do { try await self?.prepare() }
            catch {
                guard let self, !Task.isCancelled else { return }
                self.endOpening()
                self.listener?.stop()
                self.listener = nil
                self.document.failedToStart((error as? PadFailure)?.description ??
                    "Check your iPad storage and try again.")
                self.checkSurface()
            }
        }
        checkSurface()
    }

    private func prepare() async throws {
        let storage = try FileManager.default.url(for:.applicationSupportDirectory, in:.userDomainMask,
                                                  appropriateFor:nil, create:true)
        guard let assets = Bundle.main.resourceURL?.appendingPathComponent("dist", isDirectory:true),
              FileManager.default.fileExists(atPath:assets.appendingPathComponent("index.html").path)
        else { throw PadFailure.invalidReply }
        let vault = try await PadVault.read()
        try Task.checkCancellation()
        checkSurface()
        let current = PadSession(root:storage, state:vault, persist:{ try $0.store() })
        let nonce = try deviceSecret()
        // Keep the origin stable. IndexedDB holds device drafts, panel state and
        // the local data journal. Never silently switch stores after a bind error.
        let preferred = UInt16(exactly: UserDefaults.standard.integer(forKey:"workspacePort")) ?? 0
        let server = try PadLoopback(port:preferred, nonce:nonce) { request in
            await current.respond(request, assets:assets)
        }
        listener = server
        let bound = try await server.start()
        try Task.checkCancellation()
        checkSurface()
        port = bound
        await current.start(bound)
        try Task.checkCancellation()
        session = current
        UserDefaults.standard.set(Int(bound), forKey:"workspacePort")
        guard let url = URL(string:"http://127.0.0.1:\(bound)/"),
              let cookie = HTTPCookie(properties:[
                .domain:"127.0.0.1", .name:PadLoopback.cookieName, .value:nonce,
                .path:"/", .discard:"TRUE", .originURL:url,
                HTTPCookiePropertyKey("HttpOnly"):"TRUE", .sameSitePolicy:"Strict"
              ]), cookie.isHTTPOnly else { throw PadFailure.invalidReply }

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let scripts = config.userContentController
        await current.observeRecordingSession { [weak self, weak current] in
            guard let self, let current, self.session === current else { return }
            self.room.closeSession()
        }
        room.install(in: scripts)
        let receiver = PadReceiver()
        receiver.owner = self
        scripts.addScriptMessageHandler(receiver, contentWorld:.page, name:"tablet")
        scripts.addUserScript(WKUserScript(source: NoticeScript.install, injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true))
        // Host-only cookies are not port-specific. A local frame must never
        // contact a different HTTP service on this iPad.
        let rules = #"""
        [{"trigger":{"url-filter":"^https?://127\\.0\\.0\\.1[:/]"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^http://127\\.0\\.0\\.1:\#(bound)/"},"action":{"type":"ignore-previous-rules"}}]
        """#
        let compiled = try await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier:"workspace-\(bound)", encodedContentRuleList:rules)
        try Task.checkCancellation()
        guard let compiled else { throw PadFailure.invalidReply }
        scripts.add(compiled)
        let store = config.websiteDataStore.httpCookieStore
        launchCookie = cookie
        await store.setCookie(cookie)
        try Task.checkCancellation()
        let web = WKWebView(frame:.zero, configuration:config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.scrollView.keyboardDismissMode = .interactive
        web.allowsBackForwardNavigationGestures = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.underPageBackgroundColor = .clear
        web.translatesAutoresizingMaskIntoConstraints = false
        browser?.removeFromSuperview()
        browser = web
        room.attach(web, trusted: { [weak self] url in
            guard let url else { return false }
            return self?.allows(url) == true && PadSession.clientPath(url.path)
        }, session: { [weak current] in await current?.recordingOwner() })
        view.insertSubview(web, at:0)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo:safe.topAnchor),
            web.leadingAnchor.constraint(equalTo:safe.leadingAnchor),
            web.trailingAnchor.constraint(equalTo:safe.trailingAnchor),
            web.bottomAnchor.constraint(equalTo:view.keyboardLayoutGuide.topAnchor)
        ])
        view.layoutIfNeeded()
        // WKWebView can omit Strict cookies on the initial navigation, before
        // the web process has a top-level site. Authenticate that GET explicitly.
        var launch = URLRequest(url:url)
        launch.setValue(nonce,forHTTPHeaderField:"X-Work-System-Launch")
        launchRequest = launch
        loadWorkspace(web, request:launch)
    }

    private func loadWorkspace(_ web: WKWebView, request: URLRequest) {
        showOpening()
        navigation = web.load(request)
        document.visit(navigation == nil ? .failed(NSURLErrorCannotLoadFromNetwork) : .loading)
        checkSurface()
    }

    func allows(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port == Int(port)
            && url.user == nil && url.password == nil && port != 0
    }

    // Native capture owns microphone permission. Web content, including
    // embedded readers, cannot acquire a separate media stream.
    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        .deny
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard browser === webView else { return }
        self.navigation = navigation
        document.visit(.loading)
        checkSurface()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard browser === webView, self.navigation === navigation else { return }
        document.commit()
        removeRail()
        releaseAccessKeys()
        room.reset()
        checkSurface()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == true, allows(url), PadSession.clientPath(url.path) {
            decisionHandler(.allow)
        } else if action.targetFrame?.isMainFrame == false &&
                    (allows(url) || ["about","blob","data","https"].contains(url.scheme)) {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if action.sourceFrame.isMainFrame && (action.navigationType == .linkActivated || action.targetFrame == nil) {
                actions.openExternal(url)
            }
        }
    }

    func receive(_ url: URL) {
        addresses.receive(url)
        signalAddress()
    }

    func signalAddress() {
        guard active, addresses.hasAddress, let browser, allows(browser.url), !browser.isLoading else { return }
        browser.evaluateJavaScript("window.dispatchEvent(new Event('work-system:ipad-open-address')); void 0",
                                   completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard browser === webView, self.navigation === navigation else { return }
        // This callback can precede the lazy entry module. It is not proof of a mount.
        signalAddress()
        TabletNotices.shared.documentReady(self)
    }

    private func failed(_ web: WKWebView, navigation: WKNavigation?, error: Error) {
        guard browser === web, self.navigation === navigation else { return }
        // Cancellation can leave the previous document fully interactive.
        // Keep its surface check and let a replacement navigation supersede it.
        let cancelled = (error as? URLError)?.code == .cancelled
        document.failed(code: (error as NSError).code, cancelled: cancelled)
        if cancelled { return }
        checkSurface()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(webView, navigation:navigation, error:error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(webView, navigation:navigation, error:error)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let reply = response.response as? HTTPURLResponse, reply.statusCode != 200 {
            decisionHandler(.cancel)
            guard webView === browser else { return }
            document.visit(.failed(reply.statusCode))
            checkSurface()
        } else { decisionHandler(.allow) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === browser else { return }
        navigation = nil
        removeRail()
        releaseAccessKeys()
        document.terminated(error: WKError.Code.webContentProcessTerminated.rawValue)
        cancelCheck()
        if let writes = room.retireDocument() {
            recordingDrain = Task { [weak self] in
                await writes.value
                self?.recordingDrain = nil
            }
        }
        TabletNotices.shared.detach(self)
        showOpening()
        checkSurface()
    }

    // A terminated web process can retain its last URL. Start only our original
    // authenticated document. Never attach the launch credential to a page URL.
    private func restoreDocument(_ browser: WKWebView, revision: Int) {
        guard let launchRequest, allows(launchRequest.url), launchRequest.url?.path == "/" else {
            document.failedToStart("The local workspace connection is unavailable.")
            checkSurface()
            return
        }
        Task { [weak self, weak browser] in
            guard let self, let browser, self.browser === browser, self.document.revision == revision else { return }
            self.repairTransport()
            await self.connectionRepair?.value
            await self.recordingDrain?.value
            guard self.browser === browser, self.document.revision == revision else { return }
            await self.session?.pauseEvents(notify:false)
            guard self.browser === browser, self.document.claimRestore(revision) else { return }
            self.loadWorkspace(browser, request:launchRequest)
        }
    }

    private var darkAppearance: Bool { traitCollection.userInterfaceStyle == .dark }

    // Match the web shell's --sidebar in both appearances. UIKit paints
    // the status bar and home indicator insets outside the web viewport.
    private static let chrome = UIColor { traits in
        UIColor(white: (traits.userInterfaceStyle == .dark ? 10 : 250) / 255.0, alpha: 1)
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        darkAppearance ? .lightContent : .darkContent
    }

    // UIKit owns the scene's appearance, including after a cold launch. Keep
    // the safe area and web content in sync even if WebKit misses a change.
    private func updateAppearance() {
        view.backgroundColor = Self.chrome
        setNeedsStatusBarAppearanceUpdate()
        guard let browser, allows(browser.url) else { return }
        browser.evaluateJavaScript("window.dispatchEvent(new Event('work-system:ipad-appearance')); void 0",
                                   completionHandler: nil)
    }

    func pause() {
        document.resign(background: true)
        cancelCheck()
        room.background()
        active = false
        Task { await session?.pauseEvents(notify:true) }
    }

    func resume() {
        active = true
        repairTransport()
    }

    // Keep the WebKit document, session actor, pending edits and event cursor.
    // WK's network process and our listener may have been retired independently.
    private func repairTransport() {
        guard active, connectionRepair == nil, let previous = listener,
              let browser, port != 0, let cookie = launchCookie else { return }
        let origin = port
        connectionRepair = Task { [weak self, weak browser] in
            guard let self, let browser, self.browser === browser else { return }
            defer { if self.browser === browser { self.connectionRepair = nil } }
            if previous.stopped {
                do {
                    let replacement = try previous.replacement(on: origin)
                    let bound = try await replacement.start()
                    guard !Task.isCancelled, self.listener === previous, self.browser === browser,
                          bound == origin else { replacement.stop(); return }
                    self.listener = replacement
                } catch { return }
            }
            guard !Task.isCancelled, self.browser === browser else { return }
            await browser.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
        }
    }

    func resignActive() {
        document.resign(background: false)
        cancelCheck()
    }

    func becameActive() {
        document.activate()
        checkSurface()
        signalAddress()
    }

    private func cancelCheck() {
        checkTask?.cancel()
        checkTask = nil
        recoveryAlert?.dismiss(animated: false)
        recoveryAlert = nil
    }

    func checkSurface() {
        cancelCheck()
        let revision = document.check()
        switch document.action {
        case .none: return
        case .offerRetry:
            if document.failure == .visit, let browser {
                probe(browser, revision: revision)
            } else { offerRecovery(revision) }
        case .restore:
            guard let browser else {
                document.failedToStart("The local workspace connection is unavailable.")
                checkSurface()
                return
            }
            restoreDocument(browser, revision: revision)
        case .probe:
            guard let browser else { offerRecovery(revision); return }
            probe(browser, revision: revision)
        case .watchLoad:
            // Arm at launch, even if WebKit never commits or reports a URL.
            // Progress, entryReady and a new navigation supersede this check.
            let progress = browser?.estimatedProgress ?? 0
            checkTask = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(12)) } catch { return }
                guard let self, self.document.revision == revision else { return }
                guard let browser = self.browser else { self.offerRecovery(revision); return }
                if browser.isLoading && browser.estimatedProgress > progress { self.checkSurface() }
                else { self.probe(browser, revision: revision) }
            }
        }
    }

    private func probe(_ web: WKWebView, revision: Int, allowOpening: Bool = true) {
        guard allows(web.url) else { offerRecovery(revision); return }
        // Use a separate native task: WebKit may never invoke the callback.
        // A late success still dismisses the warning. Time alone never
        // authorizes navigation, socket teardown or a recording reset.
        checkTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(8)) } catch { return }
            self?.offerRecovery(revision)
        }
        let resume = document.takeResume() ? PadDocument.resume : ""
        web.callAsyncJavaScript("""
            \(resume)
            const mounted = () => \(PadDocument.surface);
            if (mounted() === "empty") {
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            }
            return mounted();
            """, arguments: [:], in: nil, in: .page) { [weak self, weak web] result in
            guard let self, let web, self.browser === web,
                  self.document.revision == revision else { return }
            guard case .success(let value) = result else {
                self.offerRecovery(revision)
                return
            }
            switch value as? String {
            case "retired":
                self.document.failedToStart("Try opening the workspace again.")
                self.showOpening()
                self.checkSurface()
                return
            case "opening" where allowOpening:
                // Allow the local list and the session read to time out and
                // present their own retry. entryReady ends this watch early.
                self.checkTask?.cancel()
                self.checkTask = Task { [weak self, weak web] in
                    do { try await Task.sleep(for: .seconds(36)) } catch { return }
                    guard let self, let web, self.document.revision == revision else { return }
                    self.probe(web, revision: revision, allowOpening: false)
                }
                return
            case "ready" where self.document.failure != .visit: break
            default:
                self.offerRecovery(revision)
                return
            }
            self.cancelCheck()
            self.document.visit(.mounted)
            self.endOpening()
        }
    }

    private var protectingRecording: Bool {
        recordingDrain != nil || room.preventsDocumentReplacement
    }

    private func offerRecovery(_ revision: Int) {
        guard document.canReopen(revision, recording: false), recoveryAlert == nil else { return }
        checkTask?.cancel()
        guard presentedViewController == nil, !protectingRecording else {
            // No deadline authorizes a discard. If a sheet or recording was
            // in progress, check the actual surface again once it is safe.
            checkTask = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                guard let self, self.document.revision == revision else { return }
                if self.presentedViewController != nil || self.protectingRecording {
                    self.offerRecovery(revision)
                } else { self.checkSurface() }
            }
            return
        }
        let startup = document.failure == .startup
        let title: String
        switch document.failure {
        case .startup: title = "Couldn’t open Work System"
        case .visit: title = "Couldn’t open workspace"
        case .unresponsive: title = "Workspace isn’t responding"
        }
        let message = startup ? document.startupFailure ?? "Try opening the workspace again." :
            "Reopening the workspace may discard unsaved changes."
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        if !startup {
            let label = document.failure == .visit ? "Cancel" : "Keep waiting"
            let wait = UIAlertAction(title: label, style: .cancel) { [weak self] _ in
                guard let self, self.document.revision == revision else { return }
                self.document.keepWaiting(revision)
                self.recoveryAlert = nil
                self.checkTask = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(15)) } catch { return }
                    guard let self, self.document.revision == revision else { return }
                    self.checkSurface()
                }
            }
            alert.addAction(wait)
            alert.preferredAction = wait
        }
        alert.addAction(UIAlertAction(title: startup ? "Try again" : "Reopen",
                                      style: startup ? .default : .destructive) { [weak self, weak alert] _ in
            guard let self, let alert, self.recoveryAlert === alert,
                  self.document.revision == revision else { return }
            self.recoveryAlert = nil
            Task { [weak self] in
                guard let self else { return }
                // A write can start between showing the alert and the tap.
                // Do not destroy its transport or replay an ambiguous command.
                let busy = await self.session?.hasPendingRequests ?? false
                guard self.document.revision == revision else { return }
                guard !busy, self.document.canReopen(revision, recording: self.protectingRecording)
                else { self.checkSurface(); return }
                self.disconnect()
                self.begin()
            }
        })
        recoveryAlert = alert
        present(alert, animated: true)
    }

    func disconnect() {
        removeRail()
        releaseAccessKeys()
        connectionRepair?.cancel()
        connectionRepair = nil
        launchCookie = nil
        room.reset()
        TabletNotices.shared.detach(self)
        endOpening()
        launchRequest = nil
        document.visit(.loading)
        cancelCheck()
        navigation = nil
        port = 0
        opening?.cancel()
        listener?.stop()
        listener = nil
        let current = session
        Task { await current?.stop() }
        browser?.configuration.userContentController.removeScriptMessageHandler(forName:"roomCapture")
        browser?.configuration.userContentController.removeScriptMessageHandler(forName:"tablet", contentWorld:.page)
        browser?.removeFromSuperview()
        browser = nil
        session = nil
    }

    func action(_ name: String, values: PadObject) async throws -> Any {
        guard let current = session else { throw PadFailure.expired }
        if name.hasPrefix("notices.") {
            return try await TabletNotices.shared.perform(name,values:values,session:current,owner:self)
        }
        switch name {
        case "appRail": return setRail(values)
        case "restoreTransport":
            repairTransport()
            await connectionRepair?.value
            return listener?.stopped == false
        case "accessKeys":
            try accessKeys(values)
            return true
        case "takeAddress":
            if let address = addresses.take() { return address }
            return NSNull()
        case "subscribe":
            guard active, let id = values["id"] as? String, let path = values["path"] as? String,
                  let from = values["after"] as? Int else { throw PadFailure.badRequest }
            try await current.subscribe(id:id, path:path, after:from, fromLatest:values["latest"] as? Bool == true) {
                [weak self] item in await self?.emit(item)
            }
            return true
        case "unsubscribe":
            if let id = values["id"] as? String { await current.unsubscribe(id) }
            return true
        case "github":
            guard let id = values["id"] as? String, UUID(uuidString:id) != nil,
                  presentedViewController == nil else { throw PadFailure.badRequest }
            let url = try await current.takeApproval(values)
            let surface = SFSafariViewController(url:url)
            surface.delegate = self
            approvalBrowser = surface
            approvalID = id
            present(surface,animated:true)
            return true
        case "githubClosed":
            if let id = values["id"] as? String, approvalID == id {
                approvalID = nil
                approvalBrowser?.dismiss(animated:true)
                approvalBrowser = nil
            }
            return true
        case "folder":
            let version = await current.epoch
            guard let target = try await actions.folder(from:self) else { return NSNull() }
            return try await current.rememberSelection(target, epoch:version)
        case "reveal":
            guard let id = values["projectId"] as? String else { throw PadFailure.badRequest }
            let url = try await current.revealLocation(project:id,path:values["path"] as? String)
            _ = try await actions.folder(from:self,start:url)
            return true
        case "entryReady":
            guard navigation != nil else { throw PadFailure.expired }
            document.visit(.mounted)
            checkSurface()
            endOpening()
            return true
        case "appearance":
            return darkAppearance ? "dark" : "light"
        default: return try await actions.perform(name, values:values, from:self)
        }
    }

    private func emit(_ item: PadEvent) async {
        guard let browser, allows(browser.url) else { return }
        let payload: PadObject = ["id":item.id, "type":item.type, "text":item.text, "code":item.code]
        _ = try? await browser.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('work-system:ipad-event',{detail:frame}))",
            arguments:["frame":payload], in:nil, contentWorld:.page)
    }
}

extension PadController: SFSafariViewControllerDelegate {
    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
        guard controller === approvalBrowser, let id = approvalID else { return }
        approvalID = nil
        approvalBrowser = nil
        guard let browser, allows(browser.url) else { return }
        // The original callback is on the workspace server. Let the existing
        // callback check finish before cancelling a dismissed browser.
        Task {
            _ = try? await browser.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('work-system:ipad-github-close',{detail:attempt}))",
                arguments:["attempt":id],in:nil,contentWorld:.page)
        }
    }
}

private extension PadSession {
    func recordingOwner() -> RoomOwner? {
        guard !authTransition, let row = active, row.signedIn, let account = row.account else { return nil }
        return RoomOwner(registration: row.id.uuidString + "/" + row.localScope,
                         workspaceId: account.workspaceId, memberId: account.memberId)
    }
}
#endif
