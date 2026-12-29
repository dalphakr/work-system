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
    private var vault: PadVault
    private let persist: (PadVault) throws -> Void
    private(set) var epoch = 0
    private(set) var wire = padTransport()
    let cache: PadCache
    let journal: DataJournal
    let repositories: PadRepositories
    let exchangeGit: GitTransport.Exchange
    var sockets = [String: PadSocket]()
    var tickets = [String: PadMedia]()
    var localOrigin = ""
    var active: PadRegistration? { vault.active }
    private var authTransition = false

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
        epoch += 1
        wire.invalidateAndCancel()
        wire = padTransport()
        repositories.clear()
        tickets.removeAll()
        pauseEvents(notify: true)
    }

    private func update(_ value: PadVault, reset: Bool) throws {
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
        current.cookie = ""
        current.expires = nil
        var changed = vault
        changed.save(current)
        try update(changed, reset: true)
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
                    "workspaceName": a.workspaceName, "signedIn": !r.cookie.isEmpty]
        }
        return .value(["origin": active?.origin ?? "", "active": active?.id.uuidString ?? "", "registrations": list])
    }

    func choose(_ input: PadObject) async throws -> PadResponse {
        guard !authTransition else { return .failure("busy", "Finish signing in first.", 409) }
        authTransition = true
        defer { authTransition = false }
        var changed = vault
        if let id = input["id"] as? String, let key = UUID(uuidString: id),
           changed.saved.contains(where: { $0.id == key }) {
            if input["remove"] as? Bool == true {
                changed.saved.removeAll { $0.id == key }
                if changed.selected == key { changed.selected = nil }
            } else { changed.selected = key }
        } else if let address = input["address"] as? String {
            let origin = try PadRegistration.checkedOrigin(address, trustedLAN: input["trustedLAN"] as? Bool == true)
            let id = epoch
            let next = PadRegistration(id: UUID(), origin: origin, deviceKey: try deviceSecret(), cookie: "")
            let ping = try await send(next, name: "server.getInfo", body: Data("{}".utf8), anonymous: true)
            guard id == epoch, ping.ok, (try? padObject(ping.data)["setupRequired"] as? Bool) != nil else {
                throw PadFailure.notWorkspace
            }
            // Only an explicit selection can resume an existing signed-in account.
            changed.saved.removeAll { $0.account == nil && $0.cookie.isEmpty }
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
              anonymous: Bool = false, headers: [String: String] = [:]) async throws -> PadHTTP {
        guard name.range(of: #"^[a-zA-Z][a-zA-Z0-9_.]{0,159}$"#, options: .regularExpression) != nil,
              let url = URL(string: current.origin + "/api/commands/" + name) else { throw PadFailure.badRequest }
        var request = URLRequest(url: url)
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
        let version = epoch
        let (bytes, result) = try await wire.data(for: request)
        try Task.checkCancellation()
        guard epoch == version else { throw PadFailure.expired }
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
        }
    }

    func command(_ incoming: PadRequest, name: String) async throws -> PadResponse {
        guard let current = active, !name.hasPrefix("local."), !Self.runtimeOnly.contains(name),
              !name.hasPrefix("plugin.install"), !name.hasPrefix("plugin.add"),
              !name.hasPrefix("plugin.upload") else { throw PadFailure.denied }
        let transition = Self.login.contains(name) || name == "auth.signOut"
        if transition {
            guard !authTransition else { return .failure("busy", "Another sign-in is in progress.", 409) }
            authTransition = true
        }
        defer { if transition { authTransition = false } }
        let before = epoch
        let result: PadHTTP
        do {
            result = try await send(current, name: name, body: incoming.body,
                                    anonymous: Self.login.contains(name), headers: incoming.headers)
        } catch let error as URLError where before == epoch && !transition && !Task.isCancelled {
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
        if result.ok && name == "plugin.mediaUrl" {
            let media = try padObject(result.data)
            guard let address = media["url"] as? String, let path = URL(string: address)?.path,
                  path.range(of: #"^/api/plugin-media/[0-9a-f-]{36}$"#, options: .regularExpression) != nil,
                  address == current.origin + path, let expiry = media["expiresAt"] as? String else { throw PadFailure.invalidReply }
            guard let view = try padObject(incoming.body)["viewId"] as? String else { throw PadFailure.invalidReply }
            let locator = try ticket(PadMedia(view: view, source: .remote(path)))
            return .json(["url": locator, "expiresAt": expiry])
        }
        let type = result.headers.mimeType == "application/x-ndjson" ? "application/x-ndjson" : "application/json"
        return PadResponse(status: result.status, headers: ["content-type": type], body: result.data)
    }
}
