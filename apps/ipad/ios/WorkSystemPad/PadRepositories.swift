import Foundation

struct PadLease: Sendable {
    let key: String
    let project: String
    let account: PadAccount
    let repository: String
    let branch: String
    let scope: String
    let origin: String
    let writable: Bool
    let created = Date()

    var identity: PadObject {
        ["workspaceId": account.workspaceId, "memberId": account.memberId,
         "origin": origin, "projectId": project, "repository": repository, "defaultBranch": branch]
    }
}

/// Owned by PadSession. The UI only receives a short-lived capability for one
/// registration and project. The authenticated native transport chooses its root.
final class PadRepositories {
    let disk: RepositoryDisk
    var leases = [String: PadLease]()
    private var author = [String: [String: String]]()

    init(root: URL) { disk = RepositoryDisk(root: root) }

    func clear() {
        leases.removeAll()
        author.removeAll()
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

    func attach(row: PadRegistration, data: PadObject, proof: PadObject) throws -> PadResponse {
        guard let account = row.account, account.workspaceId == proof["workspaceId"] as? String,
              account.memberId == proof["memberId"] as? String,
              let project = data["id"] as? String, project == proof["id"] as? String,
              let repo = data["repository"] as? String, repo == proof["repository"] as? String,
              let branch = data["defaultBranch"] as? String else { throw PadFailure.denied }
        let scope = digest(try padJSON([row.origin, account.workspaceId, account.memberId, project, repo.lowercased()]))
        let now = Date()
        leases = leases.filter { now.timeIntervalSince($0.value.created) < 1800 }
        let writable = Self.writable(data)
        let item: PadLease
        if let live = leases.values.first(where: {
            $0.scope == scope && $0.writable == writable && $0.branch == branch && now.timeIntervalSince($0.created) < 900
        }) {
            item = live
        } else {
            item = PadLease(key: try deviceSecret(), project: project, account: account, repository: repo,
                            branch: branch, scope: scope, origin: row.origin, writable: writable)
            leases[item.key] = item
        }
        let label = account.memberName.trimmingCharacters(in: .whitespacesAndNewlines)
        return .value(["identity": item.identity, "lease": item.key, "writable": writable,
            "author": author[scope] ?? ["name": label.isEmpty ? account.email : label,
                                        "email": account.email]] as PadObject)
    }

    func resolve(_ token: String?, _ current: PadRegistration) throws -> PadLease {
        guard let key = token, let item = leases[key], let account = current.account,
              item.account.workspaceId == account.workspaceId, item.account.memberId == account.memberId,
              item.origin == current.origin, Date().timeIntervalSince(item.created) < 1800 else { throw PadFailure.denied }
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
        return try repositories.attach(row: row, data: data, proof: padObject(access.body))
    }

    func disk(_ bytes: Data) async throws -> PadResponse {
        struct Request: Decodable { let lease: String; let op: String; let path: String }
        let input = try JSONDecoder().decode(Request.self, from: bytes)
        let lease = try repositories.resolve(input.lease, authenticated())
        guard lease.writable || ["readFile", "readRange", "stat", "lstat", "readdir"].contains(input.op)
        else { return .failure("EROFS", "You can only read this project.", 403) }
        let version = epoch
        let result = try await repositories.disk.call(scope: lease.scope, body: bytes)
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
            if [401,403,404].contains(result.status) { repositories.revoke(lease.project) }
            return PadResponse(status: result.status, headers: ["content-type":"application/json"], body: result.data)
        }
        guard version == epoch, repositories.leases[lease.key] != nil else { throw PadFailure.expired }
        let credential = try padObject(result.data)
        repositories.remember(credential, for: lease)
        let reply = try await GitTransport.exchange(input, repository: lease.repository, credentials: credential, wire: wire)
        guard version == epoch, repositories.leases[lease.key] != nil else { throw PadFailure.expired }
        return reply
    }
}
