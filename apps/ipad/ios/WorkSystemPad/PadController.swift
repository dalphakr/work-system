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
    private var opening: Task<Void, Never>?
    private var openingStatus: UIView?
    private var active = true
    private var launchRequest: URLRequest?
    private var recoveryNeeded = false
    private var addresses = WorkspaceAddress()
    let actions = TabletActions()
    private weak var approvalBrowser: SFSafariViewController?
    private var approvalID: String?

    override func viewDidLoad() {
        super.viewDidLoad()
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
        surface.backgroundColor = UIColor { traits in
            UIColor(white:(traits.userInterfaceStyle == .dark ? 10 : 250) / 255.0, alpha:1)
        }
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
        showOpening()
        opening = Task { [weak self] in
            do { try await self?.prepare() }
            catch {
                guard let self, !Task.isCancelled else { return }
                self.endOpening()
                self.listener?.stop()
                self.listener = nil
                let alert = UIAlertController(title:"Couldn't open Work System",
                    message:(error as? PadFailure)?.description ?? "Check your iPad storage and try again.",
                    preferredStyle:.alert)
                alert.addAction(UIAlertAction(title:"Try again", style:.default) { [weak self] _ in self?.begin() })
                self.present(alert, animated:true)
            }
        }
    }

    private func prepare() async throws {
        let storage = try FileManager.default.url(for:.applicationSupportDirectory, in:.userDomainMask,
                                                  appropriateFor:nil, create:true)
        guard let assets = Bundle.main.resourceURL?.appendingPathComponent("dist", isDirectory:true),
              FileManager.default.fileExists(atPath:assets.appendingPathComponent("index.html").path)
        else { throw PadFailure.invalidReply }
        let current = try PadSession(root:storage, state:PadVault.load(), persist:{ try $0.store() })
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
        port = bound
        await current.start(bound)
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
        guard let compiled else { throw PadFailure.invalidReply }
        scripts.add(compiled)
        let store = config.websiteDataStore.httpCookieStore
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
        recoveryNeeded = false
        loadWorkspace(web, request:launch)
    }

    private func loadWorkspace(_ web: WKWebView, request: URLRequest) {
        showOpening()
        if web.load(request) == nil {
            interrupted(web, code:NSURLErrorCannotLoadFromNetwork)
        }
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
        if browser === webView { room.reset() }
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
        browser.evaluateJavaScript("window.dispatchEvent(new Event('work-system:ipad-open-address')); void 0")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if browser === webView {
            signalAddress()
            TabletNotices.shared.documentReady(self)
        }
    }

    private func interrupted(_ web: WKWebView, code: Int) {
        guard browser === web else { return }
        endOpening()
        guard active else { recoveryNeeded = true; return }
        guard presentedViewController == nil else { return }
        let alert = UIAlertController(title:"Couldn’t open Work System",
            message:"The workspace couldn’t start. Your files are still on this iPad. (\(code))",preferredStyle:.alert)
        alert.addAction(UIAlertAction(title:"Try again",style:.default) { [weak self] _ in
            self?.disconnect()
            self?.begin()
        })
        present(alert,animated:true)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as? URLError)?.code != .cancelled { interrupted(webView, code:(error as NSError).code) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as? URLError)?.code != .cancelled { interrupted(webView, code:(error as NSError).code) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let reply = response.response as? HTTPURLResponse, reply.statusCode != 200 {
            decisionHandler(.cancel)
            interrupted(webView, code:reply.statusCode)
        } else { decisionHandler(.allow) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === browser else { return }
        room.reset()
        TabletNotices.shared.detach(self)
        showOpening()
        recoveryNeeded = true
        restoreDocument()
    }

    // A terminated web process can retain its last URL. Start only our original
    // authenticated document. Never attach the launch credential to a page URL.
    private func restoreDocument() {
        guard recoveryNeeded, active, let browser, let launchRequest,
              allows(launchRequest.url), launchRequest.url?.path == "/" else { return }
        recoveryNeeded = false
        Task { [weak self, weak browser] in
            guard let self, let browser, self.browser === browser else { return }
            await self.session?.pauseEvents(notify:false)
            guard self.browser === browser else { return }
            guard self.active else { self.recoveryNeeded = true; return }
            self.loadWorkspace(browser, request:launchRequest)
        }
    }

    private var darkAppearance: Bool { traitCollection.userInterfaceStyle == .dark }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        darkAppearance ? .lightContent : .darkContent
    }

    // UIKit owns the scene's appearance, including after a cold launch. Keep
    // the safe area and web content in sync even if WebKit misses a change.
    private func updateAppearance() {
        view.backgroundColor = darkAppearance ? UIColor(white:0.09, alpha:1) : .white
        setNeedsStatusBarAppearanceUpdate()
        guard let browser, allows(browser.url) else { return }
        browser.evaluateJavaScript("window.dispatchEvent(new Event('work-system:ipad-appearance')); void 0")
    }

    func pause() {
        room.background()
        active = false
        Task { await session?.pauseEvents(notify:true) }
    }

    func resume() {
        room.foreground()
        active = true
        guard let browser else { return }
        if recoveryNeeded || (browser.url == nil && !browser.isLoading) {
            recoveryNeeded = true
            restoreDocument()
            return
        }
        guard !browser.isLoading, allows(browser.url) else { return }
        browser.evaluateJavaScript("""
            (() => {
                if (!document.getElementById("root")) return false;
                window.dispatchEvent(new Event("focus"));
                window.dispatchEvent(new Event("work-system:ipad-resumed"));
                return true;
            })()
            """) { [weak self, weak browser] result, error in
            guard let self, let browser, self.browser === browser, !browser.isLoading,
                  error != nil || result as? Bool != true else { return }
            self.recoveryNeeded = true
            self.restoreDocument()
        }
    }

    func disconnect() {
        room.reset()
        TabletNotices.shared.detach(self)
        endOpening()
        launchRequest = nil
        recoveryNeeded = false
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
