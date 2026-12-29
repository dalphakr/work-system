import Foundation

struct PadLease: Sendable {
    let key: String
    let project: String
    let account: PadAccount
    let repository: String
    let branch: String
    let scope: String
    let origin: String
    let storageOrigin: String
    let writable: Bool
    let location: PadLocation?
    let mount: RepositoryMount?
    let linking: Bool
    let created = Date()

    var identity: PadObject {
        ["workspaceId": account.workspaceId, "memberId": account.memberId,
         "origin": origin, "storageOrigin": storageOrigin, "projectId": project, "repository": repository, "defaultBranch": branch]
    }
}

/// Owned by PadSession. The UI only receives a short-lived capability for one
/// registration and project. The authenticated native transport chooses its root.
final class PadRepositories {
    let disk: RepositoryDisk
    let folders: PadFolders
    var leases = [String: PadLease]()
    private var author = [String: [String: String]]()

    init(root: URL) {
        disk = RepositoryDisk(root: root)
        folders = PadFolders(root.deletingLastPathComponent().appendingPathComponent("WorkingCopies", isDirectory:true))
    }

    func clear() {
        leases.removeAll()
        author.removeAll()
        folders.reset()
    }

    func revoke(_ project: String) {
        leases = leases.filter { $0.value.project != project }
    }

    func observe(name: String, request: Data, result: PadHTTP, registration: PadRegistration) {
        guard let data = try? padObject(request), let project = data["projectId"] as? String else { return }
        if ["projects.get", "projects.files.verifyAccess"].contains(name), [401,403,404].contains(result.status) {
            revoke(project)
        }
        if name == "projects.get", result.ok, let projectInfo = try? padObject(result.data) {
            let canWrite = Self.writable(projectInfo)
            leases = leases.filter { _, item in
                item.project != project ||
                (item.repository == projectInfo["repository"] as? String && item.writable == canWrite)
            }
        }
    }

    static func writable(_ data: PadObject) -> Bool {
        (data["role"] as? String) != nil && data["archived"] as? Bool == false && data["access"] as? String == "granted"
    }

    func attach(row: PadRegistration, data: PadObject, proof: PadObject, folder: PadObject?) throws -> PadResponse {
        guard let account = row.account, account.workspaceId == proof["workspaceId"] as? String,
              account.memberId == proof["memberId"] as? String,
              let project = data["id"] as? String, project == proof["id"] as? String,
              let repo = data["repository"] as? String, repo == proof["repository"] as? String,
              let branch = data["defaultBranch"] as? String else { throw PadFailure.denied }
        let scope = digest(try padJSON([row.localScope, account.workspaceId, account.memberId, project, repo.lowercased()]))
        let now = Date()
        leases = leases.filter { now.timeIntervalSince($0.value.created) < 1800 }
        let writable = Self.writable(data)
        let item: PadLease
        if folder == nil, let live = leases.values.first(where: {
            !$0.linking &&
            $0.scope == scope && $0.origin == row.origin && $0.writable == writable && $0.branch == branch && now.timeIntervalSince($0.created) < 900
        }) {
            item = live
        } else {
            let saved = try folders.location(scope, repo:repo, folder:folder)
            let selected: RepositoryMount?
            do { selected = try saved?.mount(cloning:folder?["method"] as? String == "clone") }
            catch { return .failure("folder_missing", "Choose the project folder in Files again.",409) }
            item = PadLease(key: try deviceSecret(), project: project, account: account, repository: repo,
                            branch: branch, scope: scope, origin: row.origin, storageOrigin: row.localScope,
                            writable: writable,
                            location:saved, mount:selected, linking:folder != nil)
            leases[item.key] = item
        }
        let label = account.memberName.trimmingCharacters(in: .whitespacesAndNewlines)
        return .value(["identity": item.identity, "lease": item.key, "writable": writable,
            "folderPath": item.location?.label as Any? ?? NSNull(),
            "author": author[scope] ?? ["name": label.isEmpty ? account.email : label,
                                        "email": account.email]] as PadObject)
    }

    func resolve(_ token: String?, _ current: PadRegistration) throws -> PadLease {
        guard let key = token, let item = leases[key], let account = current.account,
              item.account.workspaceId == account.workspaceId, item.account.memberId == account.memberId,
              item.origin == current.origin, item.storageOrigin == current.localScope,
              Date().timeIntervalSince(item.created) < 1800 else { throw PadFailure.denied }
        return item
    }

    func remember(_ values: PadObject, for lease: PadLease) {
        if let verified = values["author"] as? [String: String],
           let email = verified["email"], !email.isEmpty, let name = verified["name"], !name.isEmpty {
            author[lease.scope] = ["name": name, "email": email]
        }
    }
}

extension PadSession {
    func repository(_ input: PadObject) async throws -> PadResponse {
        guard let project = input["projectId"] as? String, !project.isEmpty, project.utf8.count <= 160 else {
            throw PadFailure.badRequest
        }
        let row = try authenticated()
        let version = epoch
        let payload = try padJSON(["projectId": project])
        let probe = PadRequest(method: "POST", target: "", headers: [:], body: payload)
        let detail = try await command(probe, name: "projects.get")
        guard detail.status == 200 else { return detail }
        let access = try await command(probe, name: "projects.files.verifyAccess")
        guard access.status == 200 else { return access }
        guard version == epoch else { throw PadFailure.expired }
        let data = try padObject(detail.body)
        guard project == data["id"] as? String else { throw PadFailure.denied }
        return try repositories.attach(row: row, data: data, proof: padObject(access.body), folder:input["folder"] as? PadObject)
    }

    func disk(_ bytes: Data) async throws -> PadResponse {
        struct Request: Decodable { let lease: String; let op: String; let path: String }
        let input = try JSONDecoder().decode(Request.self, from: bytes)
        let lease = try repositories.resolve(input.lease, authenticated())
        guard lease.writable || ["readFile", "readRange", "stat", "lstat", "readdir"].contains(input.op)
        else { return .failure("EROFS", "You can only read this project.", 403) }
        let version = epoch
        if input.op == "rename", input.path == "/repo", lease.mount != nil,
           try padObject(bytes)["to"] as? String == "/disconnected" {
            // Disconnecting never moves or erases anything in Files.
            try repositories.folders.store(nil, scope:lease.scope)
            repositories.revoke(lease.project)
            return .value(NSNull())
        }
        guard !lease.linking || lease.mount?.creating == true ||
              ["readFile","readRange","stat","lstat","readdir"].contains(input.op)
        else { return .failure("EROFS", "Check the existing folder before writing.",403) }
        let result = try await repositories.disk.call(scope: lease.scope, body: bytes, mount:lease.mount)
        guard version == epoch, repositories.leases[lease.key] != nil else { throw PadFailure.expired }
        return PadResponse(status: 200, headers: ["content-type":"application/json"], body: result)
    }

    func git(_ bytes: Data) async throws -> PadResponse {
        let input = try JSONDecoder().decode(GitTransport.Input.self, from: bytes)
        let current = try authenticated()
        let lease = try repositories.resolve(input.lease, current)
        guard lease.writable || input.service == "git-upload-pack" else { throw PadFailure.denied }
        let version = epoch
        let fields: PadObject = ["projectId": lease.project, "author": input.method == "GET",
                                 "deviceId": current.deviceId, "deviceKey": current.deviceKey]
        let result = try await send(current, name: "github.getGitCredential", body: padJSON(fields), runtime: true)
        guard result.ok else {
            if [401,403,404].contains(result.status) {
                repositories.revoke(lease.project)
                cache.revokeProject(current, id: lease.project)
            }
            return PadResponse(status: result.status, headers: ["content-type":"application/json"], body: result.data)
        }
        guard version == epoch, repositories.leases[lease.key] != nil else { throw PadFailure.expired }
        let credential = try padObject(result.data)
        repositories.remember(credential, for: lease)
        let reply = try await exchangeGit(input, lease.repository, credential, wire)
        guard version == epoch, repositories.leases[lease.key] != nil else { throw PadFailure.expired }
        return reply
    }
}

/// Bookmarks are native capabilities. The app page can only submit the opaque
/// grant from the picker or the app's own Documents directory for a new clone.
struct PadLocation: Codable, Sendable {
    let bookmark: Data?
    let child: String?
    let label: String

    static func documents() throws -> URL {
        try FileManager.default.url(for:.documentDirectory, in:.userDomainMask, appropriateFor:nil, create:true)
    }

    static func picked(_ url: URL) throws -> Self {
        guard url.isFileURL, url.path != "/" else { throw PadFailure.denied }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard !url.pathComponents.contains(where:{ $0.lowercased() == ".git" }),
              try url.resourceValues(forKeys:[.isDirectoryKey]).isDirectory == true else { throw PadFailure.denied }
        let data = try url.bookmarkData(options:.minimalBookmark, includingResourceValuesForKeys:nil, relativeTo:nil)
        return Self(bookmark:data, child:nil, label:url.lastPathComponent)
    }

    func mount(cloning: Bool) throws -> RepositoryMount {
        guard let bookmark else {
            guard child != nil else { throw PadFailure.denied }
            return RepositoryMount(root:try Self.documents(), child:child, creating:cloning)
        }
        var stale = false
        let folder = try URL(resolvingBookmarkData:bookmark, options:.withoutUI, relativeTo:nil, bookmarkDataIsStale:&stale)
        guard !stale, folder.isFileURL, folder.path != "/" else { throw PadFailure.denied }
        let scoped = folder.startAccessingSecurityScopedResource()
        return RepositoryMount(root:folder, child:child, creating:cloning, scoped:scoped)
    }
}

final class PadFolders {
    private let root: URL
    private var grants = [String:(PadLocation,Date)]()
    private let local = "ipad-documents"

    init(_ root: URL) { self.root = root }
    func reset() { grants.removeAll() }

    func grant(_ url: URL) throws -> PadObject {
        let token = try deviceSecret()
        let location = try PadLocation.picked(url)
        let now = Date()
        grants = grants.filter { $0.value.1 > now }
        grants[token] = (location,now.addingTimeInterval(1800))
        return ["grantId":token, "path":location.label]
    }

    func choice(_ token:String) throws -> PadLocation {
        if token == local { return PadLocation(bookmark:nil, child:nil, label:"On My iPad / Work System") }
        guard let (location, expires) = grants[token], expires > Date() else { throw PadFailure.denied }
        return location
    }

    func location(_ scope: String, repo: String, folder: PadObject?) throws -> PadLocation? {
        if let folder {
            guard let token = folder["grantId"] as? String,
                  let method = folder["method"] as? String,
                  ["existing", "clone"].contains(method) else { throw PadFailure.badRequest }
            let parent = try choice(token)
            if method == "existing" {
                guard token != local else { throw PadFailure.denied }
                return parent
            }
            guard let child = repo.split(separator:"/").last.map(String.init),
                  child.range(of:#"^[a-zA-Z0-9_.-]{1,100}$"#, options:.regularExpression) != nil,
                  !["..",".",".git"].contains(child.lowercased()) else { throw PadFailure.badRequest }
            return PadLocation(bookmark:parent.bookmark, child:child, label:parent.label + " / " + child)
        }
        do {
            let data = try Data(contentsOf:root.appendingPathComponent(scope))
            return try JSONDecoder().decode(PadLocation.self, from:data)
        } catch CocoaError.fileReadNoSuchFile { return nil }
    }

    func store(_ item: PadLocation?, scope: String) throws {
        let url = root.appendingPathComponent(scope)
        if let item {
            let fileManager = FileManager.default
            try fileManager.createDirectory(at:root,withIntermediateDirectories:true)
            var directory = root
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try directory.setResourceValues(flags)
            try JSONEncoder().encode(item).write(to:url, options:[.atomic,.completeFileProtection])
        } else { try FileManager.default.removeItem(at:url) }
    }
}

extension PadSession {
    func rememberSelection(_ folder:URL, epoch selected:Int) throws -> PadObject {
        guard epoch == selected else { throw PadFailure.expired }
        _ = try authenticated()
        return try repositories.folders.grant(folder)
    }

    func linkFolder(_ params: PadObject) throws -> PadResponse {
        let current = try authenticated()
        if let id = params["grantId"] as? String {
            return .value(["path":try repositories.folders.choice(id).label])
        }
        let lease = try repositories.resolve(params["lease"] as? String, current)
        guard lease.linking, let location = lease.location else { throw PadFailure.badRequest }
        try repositories.folders.store(location, scope:lease.scope)
        repositories.revoke(lease.project)
        return .value(["connected":true,"path":location.label] as PadObject)
    }

    func revealLocation(project: String, path: String?) async throws -> URL {
        let result = try await repository(["projectId":project])
        let record = try padObject(result.body)["value"] as? PadObject
        let lease = try repositories.resolve(record?["lease"] as? String, authenticated())
        guard let mount = lease.mount else { throw PadFailure.denied }
        var url = mount.root
        if let name = mount.child { url.appendPathComponent(name, isDirectory:true) }
        if let path, !path.isEmpty {
            let probe = try await repositories.disk.call(scope:lease.scope, body:
                padJSON(["op":"lstat","path":"/repo/" + path]), mount:mount)
            guard let info = try padObject(probe)["value"] as? PadObject,
                  !path.split(separator:"/").contains(".git") else { throw PadFailure.denied }
            guard let kind = info["type"] as? String else { throw PadFailure.denied }
            url.appendPathComponent(path)
            if kind == "file" { url.deleteLastPathComponent() }
        }
        return url
    }
}
