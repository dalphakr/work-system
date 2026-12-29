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
    private(set) var browser: WKWebView?
    private(set) var port: UInt16 = 0
    private var listener: PadLoopback?
    private var opening: Task<Void, Never>?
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
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) {
            (self: PadController, _: UITraitCollection) in
            self.updateAppearance()
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if browser == nil && opening == nil { begin() }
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
        let observeWorkspace = #"""
        (()=>{
          const events=[];
          const tag=t=>typeof t==="string"&&/^[A-Za-z_0-9.-]{1,48}$/.test(t)?t:"unknown";
          const say=window.recordPadStep=(op,signal)=>{
            events.push(Math.round(performance.now())+" "+tag(op)+" "+tag(signal));
            if(events.length>75) events.shift();
          };
          const send=window.fetch;
          window.fetch=async function(input,init){
            let op;
            try{
              const p=new URL(typeof input==="string"?input:input.url,location.href).pathname;
              if (p.startsWith("/api/commands/plugin.")) op=p.slice(14);
              if (p==="/__ipad/checkout"||p==="/__ipad/disk") {
                const body=JSON.parse(init.body);
                if (["readFile","readRange","writeFile","rename"].includes(body.op)) op=body.op;
              }
            }catch{}
            try{
              const r=await send.apply(this,arguments);
              if(op) say(op,String(r.status));
              if(!r.ok && !op) say("http",String(r.status));
              return r;
            }catch(e){say(op||"fetch",e?.name);throw e}
          };
          window.addEventListener("error", e=>say("error",e.error?.name||e.target?.tagName),true);
          window.addEventListener("securitypolicyviolation",e=>say("policy",e.effectiveDirective));
          window.addEventListener("unhandledrejection",e=>say("unhandled",e.reason?.name));
          const traits=()=>say("mediaScheme",matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");
          traits();
          matchMedia("(prefers-color-scheme: dark)").addEventListener("change",traits);
          let previous;
          setInterval(()=>{
            const surface=[document.documentElement.classList.contains("dark")?"dark":"light","frames"+document.querySelectorAll("iframe").length,document.querySelector("[data-slot=plugin-view]")?.dataset.state||"no-plugin","error"+Number(document.body?.innerText.includes("load this file.")), "content"+Number(!!document.querySelector("[data-slot=file-skeleton]"))].join(".");
            if(surface!==previous){say("surface",surface);previous=surface}
            if(events.length){
              const steps=events.splice(0,events.length);
              window.webkit.messageHandlers.tablet.postMessage({action:"testSteps",steps}).catch(()=>{});
            }
          },700);
        })()
        """#
        scripts.addUserScript(WKUserScript(source:observeWorkspace,injectionTime:.atDocumentStart,forMainFrameOnly:true))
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
        view.layoutIfNeeded()
        // WKWebView can omit Strict cookies on the initial navigation, before
        // the web process has a top-level site. Authenticate that GET explicitly.
        var launch = URLRequest(url:url)
        launch.setValue(nonce,forHTTPHeaderField:"X-Work-System-Launch")
        launchRequest = launch
        recoveryNeeded = false
        web.load(launch)
    }

    func allows(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port == Int(port)
            && url.user == nil && url.password == nil && port != 0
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
        if browser === webView { signalAddress() }
    }

    private func interrupted(_ web: WKWebView, code: Int) {
        guard browser === web else { return }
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
            browser.load(launchRequest)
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
        active = false
        Task { await session?.pauseEvents(notify:true) }
    }

    func resume() {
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
        launchRequest = nil
        recoveryNeeded = false
        port = 0
        opening?.cancel()
        listener?.stop()
        listener = nil
        let current = session
        Task { await current?.stop() }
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
        case "testSteps":
            let keys = (values["steps"] as? [String] ?? []).filter { line in
                line.utf8.count < 128 && line.range(of:#"^\d+ [a-zA-Z0-9_.-]+ [a-zA-Z0-9_.-]+$"#,options:.regularExpression) != nil
            }
            let output = URL.cachesDirectory.appendingPathComponent("QATabletStates.txt")
            let mode = darkAppearance ? "dark" : "light"
            let earlier = (try? String(contentsOf:output, encoding:.utf8)) ?? ""
            try (String(earlier.suffix(24000)) + keys.map { mode + " " + $0 + "\n" }.joined()).write(to:output,atomically:true,encoding:.utf8)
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
