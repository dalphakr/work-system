import CryptoKit
import Foundation

/// One isolated transport per selected workspace. Never follow a server redirect
/// with a workspace cookie, a device proof, or a Git credential.
final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

func padTransport() -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.timeoutIntervalForRequest = 75
    config.httpMaximumConnectionsPerHost = 12
    return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
}

typealias PadObject = [String: Any]

func padJSON(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .sortedKeys])
}

func padObject(_ bytes: Data) throws -> PadObject {
    guard let value = try JSONSerialization.jsonObject(with: bytes) as? PadObject else { throw PadFailure.invalidReply }
    return value
}

extension PadResponse {
    static func json(_ value: Any, status: Int = 200) -> PadResponse {
        guard let bytes = try? padJSON(value) else { return PadResponse(status: 500) }
        return PadResponse(status: status, headers: ["content-type": "application/json"], body: bytes)
    }
    static func value(_ value: Any) -> PadResponse { .json(["value": value]) }
    static func failure(_ code: String, _ message: String, _ status: Int = 400) -> PadResponse {
        .json(["error": ["code": code, "message": message]], status: status)
    }
}

struct PadHTTP {
    let status: Int
    let data: Data
    let headers: HTTPURLResponse
    var ok: Bool { (200..<300).contains(status) }
}

actor PadSession {
    private(set) var vault: PadVault
    private let persist: (PadVault) throws -> Void
    private(set) var epoch = 0
    private var recordingSessionEnded: (@MainActor @Sendable () -> Void)?

    func observeRecordingSession(_ ended: @escaping @MainActor @Sendable () -> Void) {
        recordingSessionEnded = ended
    }

    private(set) var wire = padTransport()
    let cache: PadCache
    let journal: DataJournal
    let repositories: PadRepositories
    let exchangeGit: GitTransport.Exchange
    var approvals = [String:PadApproval]()
    private var handoffs = [String: (sealed: Data, expiry: Date)]()
    var sockets = [String: PadSocket]()
    var tickets = [String: PadMedia]()
    var localOrigin = ""
    var active: PadRegistration? { vault.active }
    private(set) var authTransition = false
    private var inactiveNotices = [UUID: Int]()
    private var checkingIdentities = Set<UUID>()
    private var activeRequests = 0
    var hasPendingRequests: Bool { activeRequests > 0 || !waitingRequests.isEmpty }
    private var waitingRequests: [CheckedContinuation<Bool, Never>] = []

    /// Only authenticated requests reach the session. Give brief bursts a
    /// bounded FIFO behind the 16 active handlers without replaying a command
    /// or carrying waiting work across a change of account.
    func beginRequest() async throws {
        try Task.checkCancellation()
        guard activeRequests >= 16 else { activeRequests += 1; return }
        guard waitingRequests.count < 48 else { throw PadFailure.connection }
        let version = epoch
        let admitted = await withCheckedContinuation { waitingRequests.append($0) }
        guard admitted else { throw CancellationError() }
        guard !Task.isCancelled, version == epoch else {
            endRequest()
            throw CancellationError()
        }
    }

    func endRequest() {
        if waitingRequests.isEmpty { activeRequests -= 1 }
        else { waitingRequests.removeFirst().resume(returning: true) }
    }

    init(root: URL, state: PadVault, exchangeGit: @escaping GitTransport.Exchange = GitTransport.exchange,
         persist: @escaping (PadVault) throws -> Void) {
        self.exchangeGit = exchangeGit
        self.vault = state
        self.persist = persist
        journal = DataJournal(root:root.appendingPathComponent("Changes",isDirectory:true))
        cache = PadCache(root: root.appendingPathComponent("ReadCache"))
        repositories = PadRepositories(root: root.appendingPathComponent("Repositories"))
    }

    func start(_ port: UInt16) { localOrigin = "http://127.0.0.1:\(port)" }

    func stop() {
        if let ended = recordingSessionEnded { Task { @MainActor in ended() } }
        epoch += 1
        let waiting = waitingRequests
        waitingRequests.removeAll()
        for request in waiting { request.resume(returning:false) }
        wire.invalidateAndCancel()
        wire = padTransport()
        repositories.clear()
        tickets.removeAll()
        approvals.removeAll()
        handoffs.removeAll()
        pauseEvents(notify: true)
    }

    func update(_ value: PadVault, reset: Bool) throws {
        #if os(iOS)
        // Capture the outgoing credentials before a switch invalidates the wire.
        // The web view can disappear without ever calling notices.stop.
        let previous = active
        defer {
            if let previous, let old = previous.noticeFingerprint, old != active?.noticeFingerprint {
                let next = active
                Task { @MainActor in
                    TabletNotices.shared.changed(from: previous, to: next, client: self)
                }
            }
        }
        #endif
        if reset { stop() }
        do {
            try persist(value)
            vault = value
        } catch {
            vault = PadVault()
            stop()
            throw error
        }
    }

    private func clearSession() throws {
        guard var current = active, !current.cookie.isEmpty else { return }
        cache.purge(current)
        current.cookie = ""
        current.expires = nil
        var changed = vault
        changed.save(current)
        try update(changed, reset: true)
    }

    func authenticationEnded(_ row: PadRegistration) {
        guard active?.id == row.id, active?.cookie == row.cookie, active?.origin == row.origin else { return }
        try? clearSession()
    }

    func authenticated() throws -> PadRegistration {
        if let expires = active?.expires, expires <= Date() { try clearSession() }
        guard let current = active, !current.cookie.isEmpty, current.account != nil else { throw PadFailure.expired }
        return current
    }

    func registrations() -> PadResponse {
        let list: [PadObject] = vault.saved.compactMap { r in
            guard let a = r.account else { return nil }
            return ["id": r.id.uuidString, "origin": r.origin, "memberId": a.memberId,
                    "workspaceId": a.workspaceId, "memberName": a.memberName, "memberEmail": a.email,
                    "workspaceName": a.workspaceName, "signedIn": r.signedIn,
                    "notifications": r.signedIn ? inactiveNotices[r.id] ?? 0 : 0,
                    "hasServerIdentity": r.serverIdentity != nil,
                    "verifiedOrigins": r.previousOrigins ?? []]
        }
        return .value(["origin": active?.origin ?? "", "active": active?.id.uuidString ?? "", "registrations": list])
    }

    func registration(_ input: PadObject) throws -> PadRegistration {
        guard let id = input["id"] as? String, let uuid = UUID(uuidString: id),
              let row = vault.saved.first(where: { $0.id == uuid }),
              let owner = row.account, row.origin == input["origin"] as? String,
              owner.memberId == input["memberId"] as? String,
              owner.workspaceId == input["workspaceId"] as? String else { throw PadFailure.denied }
        return row
    }

    func localWork(_ input: PadObject, removing: Bool) throws -> PadResponse {
        guard !authTransition else { return .failure("busy", "Finish signing in first.", 409) }
        let row = try registration(input)
        let saved = try journal.readWork(for: row)
        let counts: PadObject = ["dataChanges": saved.count, "agentThreads": 0,
                                 "version": saved.version as Any? ?? NSNull()]
        if !removing { return .value(counts) }
        guard let expected = input["expected"] as? PadObject,
              expected["dataChanges"] as? Int == saved.count, expected["agentThreads"] as? Int == 0,
              (saved.version == nil && expected["version"] is NSNull) ||
                (saved.version != nil && expected["version"] as? String == saved.version)
        else { return .value(["removed":false, "counts": counts] as PadObject) }
        var changed = vault
        changed.saved.removeAll { $0.id == row.id }
        let selected = changed.selected == row.id
        if selected { changed.selected = nil }
        try journal.removeRegistration(row, version:saved.version) {
            try update(changed, reset: selected)
        }
        inactiveNotices.removeValue(forKey: row.id)
        cache.purge(row)
        return .value(["removed": true])
    }

    func unreadRegistrations() async -> PadResponse {
        let version = epoch
        let saved = vault.saved.filter { $0.signedIn && $0.id != vault.selected }
        await withTaskGroup(of: (UUID, Int?, Bool).self) { group in
            for row in saved {
                group.addTask {
                    do {
                        let response = try await self.send(row, name:"unread.getSummary", body:Data("{}".utf8), timeout: 8)
                        let count = response.ok ? (try? padObject(response.data))?["notifications"] as? Int : nil
                        return (row.id, count, response.status == 401)
                    } catch { return (row.id, nil, false) }
                }
            }
            for await (id, total, expired) in group {
                guard epoch == version, !authTransition,
                      let index = vault.saved.firstIndex(where: { $0.id == id }),
                      vault.saved[index].cookie == saved.first(where: { $0.id == id })?.cookie else { continue }
                if expired {
                    var next = vault
                    cache.purge(next.saved[index])
                    next.saved[index].cookie = ""
                    next.saved[index].expires = nil
                    inactiveNotices.removeValue(forKey: id)
                    try? update(next, reset:false)
                } else if let count = total, count >= 0 { inactiveNotices[id] = count }
            }
        }
        return registrations()
    }

    func choose(_ input: PadObject) async throws -> PadResponse {
        guard !authTransition else { return .failure("busy", "Finish signing in first.", 409) }
        authTransition = true
        defer { authTransition = false }
        var changed = vault
        if let id = input["id"] as? String, let key = UUID(uuidString: id),
           changed.saved.contains(where: { $0.id == key }) {
            // Destructive actions go through the count-checked transaction.
            guard input["remove"] == nil else { throw PadFailure.denied }
            changed.selected = key
        } else if let address = input["address"] as? String {
            let origin = try PadRegistration.checkedOrigin(address, trustedLAN: input["trustedLAN"] as? Bool == true)
            let id = epoch
            let next = PadRegistration(id: UUID(), origin: origin, deviceKey: try deviceSecret(), cookie: "")
            let ping = try await send(next, name: "server.getInfo", body: Data("{}".utf8), anonymous: true)
            guard id == epoch, ping.ok, (try? padObject(ping.data)["setupRequired"] as? Bool) != nil else {
                throw PadFailure.notWorkspace
            }
            // Only an explicit selection can resume an existing signed-in account.
            for row in changed.saved where row.account == nil && row.cookie.isEmpty { cache.purge(row) }
            changed.saved.removeAll { $0.account == nil && $0.cookie.isEmpty }
            cache.record(next, command:"server.getInfo", input:Data("{}".utf8), result:ping)
            changed.save(next)
        } else if input["add"] as? Bool == true {
            changed.selected = nil
        } else { throw PadFailure.badRequest }
        try update(changed, reset: true)
        return registrations()
    }

    private static let login = Set(["auth.signIn", "invitation.accept", "setup.createOwner"])
    static let runtimeOnly = Set(["github.getGitCredential"])
    private static let readCommands = Set(["agentRun.list", "agentRun.get", "agentRun.listQueued", "aiThread.getPromptSettings"])

    func send(_ current: PadRegistration, name: String, body: Data, runtime: Bool = false,
              anonymous: Bool = false, headers: [String: String] = [:], timeout: TimeInterval = 75) async throws -> PadHTTP {
        let version = epoch
        let reply = try await Self.exchange(current, name: name, body: body, runtime: runtime,
                                            anonymous: anonymous, headers: headers, timeout: timeout, over: wire)
        guard epoch == version else { throw PadFailure.expired }
        return reply
    }

    static func exchange(_ current: PadRegistration, name: String, body: Data, runtime: Bool = false,
                         anonymous: Bool = false, headers: [String: String] = [:], timeout: TimeInterval,
                         over wire: URLSession) async throws -> PadHTTP {
        guard name.range(of: #"^[a-zA-Z][a-zA-Z0-9_.]{0,159}$"#, options: .regularExpression) != nil,
              let url = URL(string: current.origin + "/api/commands/" + name) else { throw PadFailure.badRequest }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !runtime { request.setValue(current.origin, forHTTPHeaderField: "Origin") }
        if !current.cookie.isEmpty && !anonymous { request.setValue(current.cookie, forHTTPHeaderField: "Cookie") }
        if PadSession.login.contains(name) {
            request.setValue(current.deviceId, forHTTPHeaderField: "X-Work-System-Registration-Device")
        }
        if Self.readCommands.contains(name), headers["x-work-system-run-harness"] == "work-system" {
            request.setValue("work-system", forHTTPHeaderField: "X-Work-System-Run-Harness")
        }
        request.setValue(headers["accept"] ?? "application/json", forHTTPHeaderField: "Accept")
        let (bytes, result) = try await wire.data(for: request)
        try Task.checkCancellation()
        guard let http = result as? HTTPURLResponse, http.url == url,
              !(300...399).contains(http.statusCode) else { throw PadFailure.invalidReply }
        return PadHTTP(status: http.statusCode, data: bytes, headers: http)
    }

    private func record(_ http: PadHTTP, name: String, input: Data, registration: PadRegistration) throws {
        if (http.ok && name == "auth.signOut") || http.status == 401 {
            try clearSession()
            return
        }
        guard http.ok, let url = http.headers.url else { return }
        var current = registration
        if let line = http.headers.value(forHTTPHeaderField: "Set-Cookie") {
            for item in HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": line], for: url)
                where item.name.range(of: #"^(?:__Secure-)?ws-[a-f0-9]{10}\.session_token$"#, options:.regularExpression) != nil {
                guard (!item.isSecure && !item.name.hasPrefix("__Secure-")) || url.scheme == "https" else {
                    throw PadFailure.invalidReply
                }
                if item.expiresDate.map({$0 <= Date()}) == true || item.value.isEmpty {
                    try clearSession()
                    return
                }
                current.cookie = item.name + "=" + item.value
                current.expires = item.expiresDate
            }
        }
        let signingIn = Self.login.contains(name)
        if signingIn {
            guard !current.cookie.isEmpty else { throw PadFailure.invalidReply }
            current.account = nil
        }
        if name == "me.get" && !current.cookie.isEmpty {
            let object = try padObject(http.data)
            guard let member = object["member"] as? PadObject, let workspace = object["workspace"] as? PadObject,
                  let mid = member["id"] as? String, let wid = workspace["id"] as? String else { throw PadFailure.invalidReply }
            if member["active"] as? Bool == false {
                try clearSession()
                throw PadFailure.expired
            }
            if let prior = current.account, prior.memberId != mid || prior.workspaceId != wid {
                try clearSession()
                throw PadFailure.expired
            }
            current.account = PadAccount(workspaceId: wid, memberId: mid,
                workspaceName: workspace["name"] as? String ?? current.origin,
                memberName: member["name"] as? String ?? "", email: member["email"] as? String ?? "")
        }
        if signingIn || current.cookie != registration.cookie || name == "me.get" {
            var changed = vault
            changed.save(current)
            try update(changed, reset: signingIn)
            if name == "me.get", current.signedIn, current.serverIdentity == nil,
               checkingIdentities.insert(current.id).inserted {
                let row = current
                Task {
                    await pinIdentity(id:row.id, origin:row.origin)
                    checkingIdentities.remove(row.id)
                }
            }
        }
    }

    func command(_ incoming: PadRequest, name: String) async throws -> PadResponse {
        guard let current = active, !name.hasPrefix("local."), !name.hasPrefix("push."),
              !Self.runtimeOnly.contains(name),
              !name.hasPrefix("plugin.install"), !name.hasPrefix("plugin.add"),
              !name.hasPrefix("plugin.upload") else { throw PadFailure.denied }
        let transition = Self.login.contains(name) || name == "auth.signOut"
        if transition {
            guard !authTransition else { return .failure("busy", "Another sign-in is in progress.", 409) }
            authTransition = true
            if let ended = recordingSessionEnded { Task { @MainActor in ended() } }
        }
        defer { if transition { authTransition = false } }
        let before = epoch
        let result: PadHTTP
        do {
            // Give the existing, session-bound offline cache a chance to
            // answer before the web client's startup read deadline.
            let opening = name == "server.getInfo" || name == "me.get"
            result = try await send(current, name: name, body: incoming.body,
                                    anonymous: Self.login.contains(name), headers: incoming.headers,
                                    timeout: opening ? 15 : 75)
        } catch let error as URLError where before == epoch && !transition && !Task.isCancelled {
            #if os(iOS)
            if name == "notification.get", let token = current.noticeSession {
                await TabletNotices.shared.observed(command: name, input: incoming.body,
                                                    status: 0, data: Data(), session: token)
            }
            #endif
            if let cached = try cache.read(current, command: name, input: incoming.body, on: error) { return cached }
            throw error
        }
        // Concurrent queries must never write an old registration over a new one.
        guard before == epoch, let latest = active, latest.id == current.id else { throw PadFailure.expired }
        try record(result, name: name, input: incoming.body, registration: latest)
        if !transition, let row = active {
            cache.record(row, command: name, input: incoming.body, result: result)
            repositories.observe(name: name, request: incoming.body, result: result, registration: row)
        }
        if result.ok && ["projects.github.beginApp","projects.github.authorize","projects.github.beginInstallation"].contains(name) {
            try rememberApproval(command:name, result:padObject(result.data))
        }
        if result.ok && name == "plugin.mediaUrl" {
            let media = try padObject(result.data)
            guard let address = media["url"] as? String, let path = URL(string: address)?.path,
                  path.range(of: #"^/api/plugin-media/[0-9a-f-]{36}$"#, options: .regularExpression) != nil,
                  address == current.origin + path, let expiry = media["expiresAt"] as? String else { throw PadFailure.invalidReply }
            guard let view = try padObject(incoming.body)["viewId"] as? String else { throw PadFailure.invalidReply }
            let locator = try ticket(PadMedia(view: view, source: .remote(path)))
            var response: PadObject = ["url": locator, "expiresAt": expiry]
            if let size = media["byteSize"] as? Int, size >= 0 { response["byteSize"] = size }
            return .json(response)
        }
        #if os(iOS)
        if name.hasPrefix("notification."), let token = active?.noticeSession {
            await TabletNotices.shared.observed(command: name, input: incoming.body,
                                                status: result.status, data: result.data, session: token)
            guard before == epoch, active?.noticeSession == token else { throw PadFailure.expired }
        }
        #endif
        let type = result.headers.mimeType == "application/x-ndjson" ? "application/x-ndjson" : "application/json"
        return PadResponse(status: result.status, headers: ["content-type": type], body: result.data)
    }
}

/// The renderer can consume an approval the workspace just returned, but cannot
/// substitute its own manifest, callback, or authorization destination.
struct PadApproval {
    let url: URL
    let step: String
    let manifest: String?
    let expiry = Date().addingTimeInterval(120)
}

extension PadSession {
    func rememberApproval(command:String, result:PadObject) throws {
        if result["installationId"] != nil { return }
        guard let address = result["url"] as? String, let components = URLComponents(string:address),
              let url = components.url, url.scheme == "https", url.host == "github.com", url.port == nil,
              url.user == nil, url.password == nil, url.fragment == nil,
              url.absoluteString == address, components.path == components.percentEncodedPath else { throw PadFailure.denied }
        let items = components.queryItems ?? []
        func field(_ key:String) -> String? {
            let values = items.filter { $0.name == key }
            guard values.count == 1, let text = values.first?.value, !text.isEmpty else { return nil }
            return text
        }
        guard field("state") != nil else { throw PadFailure.denied }
        let step:String
        let manifest = result["manifest"] as? String
        switch command {
        case "projects.github.beginApp":
            guard let manifest, manifest.utf8.count <= 64 * 1024,
                  (try? padObject(Data(manifest.utf8))) != nil,
                  components.path.range(of:#"^(/organizations/[a-zA-Z0-9-]+)?/settings/apps/new$"#,options:.regularExpression) != nil
            else { throw PadFailure.denied }
            step = "create-app"
        case "projects.github.beginInstallation":
            guard components.path.range(of:#"^/apps/[A-Za-z0-9_-]+/installations/new$"#,options:.regularExpression) != nil
            else { throw PadFailure.denied }
            step = "install"
        case "projects.github.authorize":
            guard components.path == "/login/oauth/authorize",
                  field("client_id") != nil,field("redirect_uri") != nil,
                  field("code_challenge") != nil,field("code_challenge_method") == "S256" else { throw PadFailure.denied }
            step = "member"
        default: throw PadFailure.denied
        }
        approvals[step] = PadApproval(url:url,step:step,manifest:manifest)
    }

    func takeApproval(_ values: PadObject) throws -> URL {
        _ = try authenticated()
        guard let address = values["address"] as? String, let step = values["step"] as? String,
              let item = approvals.removeValue(forKey:step), item.expiry > Date(),
              item.url.absoluteString == address else { throw PadFailure.denied }
        guard step == "create-app" else { return item.url }
        // The system browser accepts a URL, while app registration needs a
        // form POST. Give Safari a sealed, one-use page. Only the digest of
        // the ciphertext travels in the loopback request. The key stays in
        // the fragment and is removed before any external navigation.
        guard let manifest = item.manifest,
              var link = URLComponents(string: localOrigin), link.host == "127.0.0.1",
              link.port != nil, link.scheme == "http" else { throw PadFailure.invalidReply }
        let payload = try padJSON(["action":item.url.absoluteString,"manifest":manifest])
        let key = SymmetricKey(size: .bits256)
        guard let sealed = try AES.GCM.seal(payload, using:key).combined else { throw PadFailure.invalidReply }
        let locator = digest(sealed)
        link.path = "/__ipad/setup/" + locator
        link.fragment = key.withUnsafeBytes { Data($0).base64EncodedString() }
        guard let url = link.url else { throw PadFailure.invalidReply }
        handoffs = [locator: (sealed, item.expiry)]
        return url
    }

    func creationForm(locator: String) throws -> PadResponse {
        _ = try authenticated()
        guard let page = handoffs.removeValue(forKey:locator), page.expiry > Date() else { throw PadFailure.denied }
        let content = page.sealed.base64EncodedString()
        let once = try deviceSecret()
        let form = """
        <!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
        <title>Continue to GitHub</title>
        <form method="post"><input name="manifest" type="hidden"></form>
        <script nonce="\(once)">
        (async () => {
          const fragment = location.hash.slice(1);
          history.replaceState(null, "", location.pathname);
          const bytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
          const key = await crypto.subtle.importKey("raw", bytes(decodeURIComponent(fragment)), "AES-GCM", false, ["decrypt"]);
          const sealed = bytes("\(content)");
          const data = await crypto.subtle.decrypt({name:"AES-GCM", iv:sealed.slice(0,12)}, key, sealed.slice(12));
          const {action, manifest} = JSON.parse(new TextDecoder().decode(data));
          const form = document.forms[0];
          form.action = action;
          form.elements.manifest.value = manifest;
          form.submit();
        })().catch(() => {
          document.body.textContent = "Return to Work System and restart GitHub setup.";
        });
        </script>
        """
        let policy = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action https://github.com; script-src 'nonce-\(once)'"
        return PadResponse(status:200,headers:["content-type":"text/html; charset=utf-8",
            "content-security-policy":policy,"referrer-policy":"no-referrer"],body:Data(form.utf8))
    }
}
