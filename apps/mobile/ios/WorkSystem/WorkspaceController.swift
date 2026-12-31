import UIKit
import WebKit

private final class ScriptReceiver: NSObject, WKScriptMessageHandler {
    weak var owner: WorkspaceController?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, LocalAssets.allows(message.frameInfo.request.url),
              let text = message.body as? String,
              let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
        owner?.receive(object, from: message.webView)
    }
}

final class WorkspaceController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate {
    private let session = WorkspaceSession.shared
    private let room = RoomTranscription(device: AppleRoomDevice())
    private let chrome = WorkspaceChrome()
    private var pending: [String: Task<Void, Never>] = [:]
    private var browser: WKWebView!
    private var exportURL: URL?
    private var picker: WorkspacePicker?
    private var imports = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    private var foreground = true
    private enum Decision: String {
        case signOut, resetContext, readAll, channelAction

        var cancellation: String {
            switch self {
            case .signOut: return "cancelSignOut"
            case .resetContext: return "cancelContextReset"
            case .readAll: return "cancelReadAll"
            case .channelAction: return "cancelChannelAction"
            }
        }
    }
    private var confirmation: (token: String, decision: Decision, alert: UIAlertController)?

    override func viewDidLoad() {
        super.viewDidLoad()
        let configuration = WKWebViewConfiguration()
        #if DEBUG && targetEnvironment(simulator)
        // The simulator's cold launch is separate from UI testing. Keep diagnostics
        // limited to boot stages, with no workspace address or input content.
        configuration.userContentController.addUserScript(WKUserScript(source: """
          window.__mobileBoot = [];
          window.addEventListener('error', e => {
            window.__mobileBoot.push(e.error?.name || e.target?.tagName || "script");
          }, true);
          window.addEventListener("securitypolicyviolation", e => window.__mobileBoot.push(e.effectiveDirective));
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #endif
        configuration.setURLSchemeHandler(LocalAssets(), forURLScheme: LocalAssets.scheme)
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        let receiver = ScriptReceiver()
        receiver.owner = self
        configuration.userContentController.add(receiver, name: "workSystemMobile")
        room.install(in: configuration.userContentController)
        browser = WKWebView(frame: .zero, configuration: configuration)
        room.attach(browser, trusted: {
            LocalAssets.allows($0) && $0?.path == LocalAssets.page.path
        }, session: { [weak self] in
            guard let account = self?.session.recordingAccount else { return nil }
            return RoomOwner(registration: account.origin, workspaceId: account.workspaceId, memberId: account.memberId)
        })
        session.recordingSessionEnded = { [weak self] in self?.room.closeSession() }
        browser.isOpaque = false
        browser.backgroundColor = .clear
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.scrollView.bounces = false
        browser.scrollView.delegate = self
        browser.navigationDelegate = self
        browser.uiDelegate = self
        view.backgroundColor = WorkspaceChrome.canvas
        chrome.mount(in: self, browser: browser) { [weak self] message in self?.send(message) }
        session.emit = { [weak self] in self?.send($0) }
        browser.load(URLRequest(url: LocalAssets.page))
    }

    // The keyboard guide has already moved the bottom of the web view.
    // When a restored multiline editor takes focus, WebKit can also pan its
    // outer scroller by the keyboard height, leaving the page offscreen.
    // The document is viewport-sized. Lists, editors and readers each scroll
    // inside it. Preserve native zoom and its panning.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard scrollView === browser.scrollView,
              !scrollView.isZooming, !scrollView.isZoomBouncing,
              abs(scrollView.zoomScale - 1) < 0.001,
              abs(scrollView.contentOffset.y) > 0.5 else { return }
        scrollView.setContentOffset(CGPoint(x: scrollView.contentOffset.x, y: 0), animated: false)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        room.reset()
        cancelConfirmation()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        chrome.reportInsets(force: true)
        #if DEBUG && targetEnvironment(simulator)
        DispatchQueue.main.asyncAfter(deadline: .now()+2) { [weak self] in
            guard let self else { return }
            print("Mobile launch browser=\(self.browser.frame) window=\(self.view.window != nil)")
            self.browser.evaluateJavaScript("""
            JSON.stringify([document.readyState, document.querySelector('#root')?.childElementCount,
              typeof window.workSystemReceive, document.querySelectorAll('input').length, window.__mobileBoot])
            """) { value, _ in
                print("Mobile page \(value as? String ?? "unknown")")
            }
        }
        #endif
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        chrome.reportInsets(force: true)
    }

    @available(iOS 18.4, *)
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
        guard picker == nil, frame.isMainFrame, LocalAssets.allows(frame.request.url),
              webView === browser, LocalAssets.allows(webView.url) else {
            completionHandler(nil)
            return
        }
        let panel = WorkspacePicker(directory: imports) { [weak self] urls in
            self?.picker = nil
            completionHandler(urls)
            self?.chrome.reportInsets(force: true)
        }
        picker = panel
        webView.callAsyncJavaScript("return window.workSystemPicker?.()", arguments: [:],
                                    in: nil, in: .page) { [weak self, weak panel] result in
            guard let self, let panel, self.picker === panel else { return }
            guard case .success(let value) = result, let source = value as? String,
                  LocalAssets.allows(webView.url) else {
                panel.cancel()
                return
            }
            panel.show(source, multiple: parameters.allowsMultipleSelection, from: self)
        }
    }

    // Native capture owns microphone permission. Web content, including
    // embedded readers, cannot acquire a separate media stream.
    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        .deny
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame?.isMainFrame == true, LocalAssets.allows(action.request.url),
           action.request.url?.path == LocalAssets.page.path {
            decisionHandler(.allow)
            return
        }
        if action.navigationType == .linkActivated, let url = action.request.url, safeExternal(url) {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    private func safeExternal(_ url: URL) -> Bool {
        (url.scheme == "https" || url.scheme == "http") && url.host != nil && url.user == nil && url.password == nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        disconnect()
        browser.load(URLRequest(url: LocalAssets.page))
    }

    func pause() {
        room.background()
        foreground = false
        if confirmation?.decision == .resetContext || confirmation?.decision == .channelAction {
            cancelConfirmation()
        }
        session.stop()
        send(["event":"pause"])
    }

    func resume() {
        room.foreground()
        foreground = true
        chrome.reportInsets(force: true)
        send(["event":"resume"])
    }

    private func discardImports() {
        picker?.cancel()
        let expired = imports
        imports = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        DispatchQueue.global(qos: .utility).async { try? FileManager.default.removeItem(at: expired) }
    }

    func disconnect() {
        room.reset()
        cancelConfirmation()
        discardImports()
        chrome.reset()
        for task in pending.values { task.cancel() }
        pending.removeAll()
        session.disconnect()
        discardExport()
    }

    private func send(_ object: [String: Any], mediaPart: Bool = false) {
        guard let browser, LocalAssets.allows(browser.url) else { return }
        if mediaPart {
            // File chunks carry only the request ID, offset and base64 bytes.
            // Avoid building a second large JSON string on the main actor.
            browser.callAsyncJavaScript("window.workSystemReceive?.(JSON.stringify(message))",
                                        arguments: ["message":object], in: nil, in: .page, completionHandler: nil)
            return
        }
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let text = String(data: data, encoding: .utf8) else { return }
        browser.callAsyncJavaScript("window.workSystemReceive?.(message)", arguments: ["message":text],
                                    in: nil, in: .page, completionHandler: nil)
    }

    // The alert is owned by UIKit, leaving the selected tab, navigation
    // controls and the browser's layout constraints in place underneath.
    private func confirm(token: String, decision: Decision, title: String, message: String,
                         action: String, destructive: Bool = true) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        let cancel = UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in
            self?.answerConfirmation(token: token, accepted: false)
        }
        alert.addAction(cancel)
        alert.addAction(UIAlertAction(title: action, style: destructive ? .destructive : .default) { [weak self] _ in
            self?.answerConfirmation(token: token, accepted: true)
        })
        if destructive { alert.preferredAction = cancel }
        confirmation = (token, decision, alert)

        // The workspace menu can still be finishing its dismissal animation.
        if let current = presentedViewController, current.isBeingDismissed,
           let transition = current.transitionCoordinator,
           transition.animate(alongsideTransition: nil, completion: { [weak self] _ in
               self?.presentConfirmation(token: token)
           }) { return }
        presentConfirmation(token: token)
    }

    private func presentConfirmation(token: String) {
        guard let prompt = confirmation, prompt.token == token else { return }
        guard foreground, browser.window != nil, LocalAssets.allows(browser.url),
              presentedViewController == nil, !browser.isLoading else {
            cancelConfirmation()
            return
        }
        // UIKit owns an alert’s presentation delegate. Its actions resolve
        // user decisions. cancelConfirmation handles host-driven dismissal.
        present(prompt.alert, animated: true)
    }

    private func answerConfirmation(token: String, accepted: Bool) {
        guard let prompt = confirmation, prompt.token == token else { return }
        confirmation = nil
        let approved = accepted && foreground && browser.window != nil &&
            LocalAssets.allows(browser.url) && !browser.isLoading
        let key = approved ? prompt.decision.rawValue : prompt.decision.cancellation
        send(["event": "control", "token": token, "key": key])
    }

    private func cancelConfirmation() {
        guard let prompt = confirmation else { return }
        answerConfirmation(token: prompt.token, accepted: false)
        prompt.alert.dismiss(animated: false)
    }

    fileprivate func receive(_ args: [String: Any], from webView: WKWebView?) {
        guard webView === browser, let id = args["id"] as? String, let op = args["op"] as? String else { return }
        if op == "confirmSignOut" {
            guard let token = args["token"] as? String, UUID(uuidString: token) != nil,
                  let workspace = args["workspace"] as? String, !workspace.isEmpty,
                  foreground, confirmation == nil, picker == nil,
                  LocalAssets.allows(browser.url), browser.url?.path == LocalAssets.page.path else {
                send(["id": id, "error": "Couldn’t show the sign-out confirmation."])
                return
            }
            // Only acknowledge the request here. The one-shot control event
            // carries the user's decision, even after a long wait.
            send(["id": id, "value": true])
            confirm(token: token, decision: .signOut, title: "Sign out of \(workspace)?",
                    message: "You’ll need the workspace address and your password to sign in on this phone again.",
                    action: "Sign out")
            return
        }
        if op == "confirmReadAll" {
            guard let token = args["token"] as? String, UUID(uuidString: token) != nil,
                  foreground, confirmation == nil, picker == nil,
                  LocalAssets.allows(browser.url), browser.url?.path == LocalAssets.page.path else {
                send(["id": id, "error": "Couldn’t show the read confirmation."])
                return
            }
            send(["id": id, "value": true])
            confirm(token: token, decision: .readAll, title: "Mark everything as read?",
                    message: "This clears unread activity and unread conversations on all your devices.",
                    action: "Mark all as read", destructive: false)
            return
        }
        if op == "confirmChannelAction" {
            guard let token = args["token"] as? String, UUID(uuidString: token) != nil,
                  let mode = args["mode"] as? String,
                  let name = args["name"] as? String, !name.isEmpty,
                  let archived = args["archived"] as? Bool,
                  foreground, confirmation == nil, picker == nil,
                  LocalAssets.allows(browser.url), browser.url?.path == LocalAssets.page.path else {
                send(["id": id, "error": "Couldn’t show the channel confirmation."])
                return
            }
            let title: String
            let action: String
            let message: String
            switch mode {
            case "archive" where !archived:
                title = "Archive # \(name)?"
                action = "Archive"
                message = "Members can still read it. Nobody can post or reply until it’s unarchived."
            case "unarchive" where archived:
                title = "Unarchive # \(name)?"
                action = "Unarchive"
                message = "Members can post in it again."
            case "leave":
                title = "Leave # \(name)?"
                action = "Leave channel"
                message = archived
                    ? "You won’t be in it when it’s unarchived. You can join again then."
                    : "You’ll stop getting its messages. You can join again from Browse channels."
            default:
                send(["id": id, "error": "The channel changed. Open it again."])
                return
            }
            send(["id": id, "value": true])
            confirm(token: token, decision: .channelAction, title: title, message: message,
                    action: action, destructive: mode != "unarchive")
            return
        }
        if op == "confirmContextReset" {
            // Keep workspace text and source identifiers out of the system alert.
            let sections = ["preceding": ("Earlier", "its sources"), "body": ("Body", "the original post"),
                            "following": ("Replies", "the replies")]
            guard let token = args["token"] as? String, UUID(uuidString: token) != nil,
                  let part = args["part"] as? String, let (name, source) = sections[part],
                  let own = args["own"] as? Bool, foreground, confirmation == nil, picker == nil,
                  LocalAssets.allows(browser.url), browser.url?.path == LocalAssets.page.path else {
                send(["id": id, "error": "Couldn’t show the reset confirmation."])
                return
            }
            let edits = own ? "Your edits" : "The edits"
            send(["id": id, "value": true])
            confirm(token: token, decision: .resetContext, title: "Reset the \(name) summary?",
                    message: "\(edits) will be discarded. The summary will be rebuilt from \(source).",
                    action: "Reset")
            return
        }
        let dismissal: [String: Decision] = ["dismissSignOut": .signOut, "dismissContextReset": .resetContext,
                                             "dismissReadAll": .readAll, "dismissChannelAction": .channelAction]
        if let decision = dismissal[op] {
            if let token = args["token"] as? String, let prompt = confirmation,
               prompt.decision == decision, prompt.token == token { cancelConfirmation() }
            send(["id": id, "value": true])
            return
        }
        if ["bind", "clear", "restore", "hideBars"].contains(op) { cancelConfirmation() }
        if op == "clear" { discardImports() }
        if op == "restore" { chrome.reportInsets(force: true) }
        if op == "cancel" {
            pending.removeValue(forKey:id)?.cancel()
            return
        }
        if op == "appearance", let kind = args["reader"] as? String {
            chrome.setReaderSurface(kind)
            send(["id": id, "value": true])
            return
        }
        if ["tabs", "bar", "hideBars", "hitAreas", "presentMenu"].contains(op) {
            do {
                try chrome.update(op, arguments: args)
                send(["id": id, "value": true])
            } catch {
                send(["id": id, "error": "The menu could not be displayed."])
            }
            return
        }
        pending[id] = Task { [weak self] in
            guard let self else { return }
            defer { self.pending.removeValue(forKey: id) }
            do {
                let result: Any
                switch op {
                case "appearance":
                    let dark = args["dark"] as? Bool ?? false
                    self.overrideUserInterfaceStyle = args["system"] as? Bool == true ? .unspecified :
                        (dark ? .dark : .light)
                    result = true
                case "copy":
                    guard let text = args["text"] as? String else { throw MobileError.unavailable }
                    UIPasteboard.general.string = text
                    result = true
                case "external":
                    guard let text = args["url"] as? String, let url = URL(string:text),
                          safeExternal(url), await UIApplication.shared.open(url) else { throw MobileError.unavailable }
                    result = true
                case "share":
                    guard let text = args["text"] as? String else { throw MobileError.unavailable }
                    try share(text, id: id)
                    return
                case "exportPart":
                    try stage(args)
                    result = true
                case "abortExport":
                    discardExport()
                    result = true
                case "export":
                    guard let url = exportURL,
                          let size = args["size"] as? Int,
                          try url.resourceValues(forKeys:[.fileSizeKey]).fileSize == size,
                          let name = args["name"] as? String,
                          name == (name as NSString).lastPathComponent, !name.isEmpty,
                          name != ".", name != ".." else { throw MobileError.unavailable }
                    let target = url.deletingLastPathComponent().appendingPathComponent(name)
                    if target != url { try FileManager.default.moveItem(at: url, to: target) }
                    exportURL = target
                    try share(target, id:id, remove:target.deletingLastPathComponent())
                    exportURL = nil
                    return
                default:
                    if op == "stream" && !foreground { throw MobileError.unavailable }
                    result = try await session.perform(op, args: args)
                }
                if !Task.isCancelled {
                    send(["id":id,"value":result], mediaPart: op == "mediaRead")
                }
            } catch {
                if !Task.isCancelled {
                    let message = op.hasPrefix("export") ? "Couldn't save this file." :
                        "Couldn't reach this workspace. Check your connection and try again."
                    send(["id":id,"error":message])
                }
            }
        }
    }

    private func discardExport() {
        if let url = exportURL {
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
            exportURL = nil
        }
    }

    private func stage(_ args: [String: Any]) throws {
        guard let encoded = args["data"] as? String, let chunk = Data(base64Encoded: encoded),
              let offset = args["offset"] as? UInt64 else { throw MobileError.unavailable }
        if offset == 0 {
            discardExport()
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at:dir, withIntermediateDirectories:true)
            exportURL = dir.appendingPathComponent("staging")
            try chunk.write(to: exportURL!, options: .completeFileProtection)
        } else {
            guard let url = exportURL else { throw MobileError.unavailable }
            let handle = try FileHandle(forWritingTo: url)
            defer { try? handle.close() }
            guard try handle.seekToEnd() == offset else { throw MobileError.invalidResponse }
            try handle.write(contentsOf: chunk)
        }
    }

    private func share(_ item: Any, id: String, remove: URL? = nil) throws {
        guard presentedViewController == nil else { throw MobileError.unavailable }
        let sheet = UIActivityViewController(activityItems: [item], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x:view.bounds.midX,y:view.bounds.midY,width:1,height:1)
        sheet.completionWithItemsHandler = { [weak self] _, completed, _, _ in
            if let remove { try? FileManager.default.removeItem(at: remove) }
            self?.send(["id":id,"value":completed])
        }
        present(sheet,animated:true)
    }
}
