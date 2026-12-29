import UIKit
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
    private(set) var browser: WKWebView?
    private(set) var port: UInt16 = 0
    private var listener: PadLoopback?
    private var opening: Task<Void, Never>?
    private var active = true
    let actions = TabletActions()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        begin()
    }

    private func begin() {
        opening?.cancel()
        opening = Task { [weak self] in
            do { try await self?.prepare() }
            catch {
                guard let self, !Task.isCancelled else { return }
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
        let receiver = PadReceiver()
        receiver.owner = self
        scripts.addScriptMessageHandler(receiver, contentWorld:.page, name:"tablet")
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
        view.addSubview(web)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo:safe.topAnchor),
            web.leadingAnchor.constraint(equalTo:safe.leadingAnchor),
            web.trailingAnchor.constraint(equalTo:safe.trailingAnchor),
            web.bottomAnchor.constraint(equalTo:view.keyboardLayoutGuide.topAnchor)
        ])
        web.load(URLRequest(url:url))
    }

    func allows(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port == Int(port)
            && url.user == nil && url.password == nil && port != 0
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == true, allows(url), url.path == "/" {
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

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard active, webView === browser else { return }
        Task {
            await session?.pauseEvents(notify:false)
            webView.reload()
        }
    }

    func pause() {
        active = false
        Task { await session?.pauseEvents(notify:true) }
    }

    func resume() {
        active = true
        guard let browser else { return }
        if browser.url == nil, !browser.isLoading { browser.reload() }
        else {
            browser.evaluateJavaScript("window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('focus'))")
        }
    }

    func disconnect() {
        opening?.cancel()
        listener?.stop()
        listener = nil
        let current = session
        Task { await current?.stop() }
        browser?.configuration.userContentController.removeScriptMessageHandler(forName:"tablet", contentWorld:.page)
        browser = nil
        session = nil
    }

    func action(_ name: String, values: PadObject) async throws -> Any {
        guard let current = session else { throw PadFailure.expired }
        switch name {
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
        case "appearance":
            if let dark = values["dark"] as? Bool {
                overrideUserInterfaceStyle = dark ? .dark : .light
                view.backgroundColor = dark ? .black : .systemBackground
            }
            return true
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
