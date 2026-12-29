import Foundation

/// A native Git smart-HTTP client. A repository URL, header or redirect from
/// a checkout can never decide where the member's token is delivered.
enum GitTransport {
    typealias Exchange = (Input, String, PadObject, URLSession) async throws -> PadResponse
    struct Input: Decodable {
        let lease: String
        let service: String
        let method: String
        let data: Data?
    }

    static func request(_ input: Input, repository: String, credentials: PadObject) throws -> URLRequest {
        guard credentials["repository"] as? String == repository,
              credentials["username"] as? String == "x-access-token",
              let secret = credentials["password"] as? String, !secret.isEmpty,
              repository.range(of: #"^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9_.-]{1,100}$"#, options: .regularExpression) != nil,
              let name = repository.split(separator: "/").last, name != ".", name != "..",
              ["git-upload-pack","git-receive-pack"].contains(input.service),
              ["GET","POST"].contains(input.method)
        else { throw PadFailure.denied }
        let root = "https://github.com/" + repository + ".git/"
        let advertise = input.method == "GET"
        let part = advertise ? "info/refs?service=" + input.service : input.service
        let mime = "application/x-" + input.service
        guard let url = URL(string: root + part) else { throw PadFailure.badAddress }
        var request = URLRequest(url: url)
        request.httpMethod = input.method
        request.setValue("Basic " + Data(("x-access-token:" + secret).utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
        request.setValue("git/2.44.0 (Work System for iPad)", forHTTPHeaderField: "User-Agent")
        request.setValue(mime + (advertise ? "-advertisement" : "-result"), forHTTPHeaderField: "Accept")
        if !advertise {
            guard let bytes = input.data, !bytes.isEmpty else { throw PadFailure.badRequest }
            request.httpBody = bytes
            request.setValue(mime + "-request", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    static func exchange(_ input: Input, repository: String, credentials: PadObject, wire: URLSession) async throws -> PadResponse {
        let outgoing = try request(input, repository: repository, credentials: credentials)
        let (url, response) = try await wire.download(for: outgoing)
        defer { try? FileManager.default.removeItem(at: url) }
        guard let http = response as? HTTPURLResponse, http.url == outgoing.url else { throw PadFailure.invalidReply }
        guard http.statusCode == 200,
              let mime = http.mimeType,
              mime == outgoing.value(forHTTPHeaderField: "Accept") else {
            return .failure("git_remote", "GitHub declined the Git request. Check access and try again.",
                            http.statusCode >= 400 ? http.statusCode : 502)
        }
        let data = try Data(contentsOf: url, options: .alwaysMapped)
        return PadResponse(status: 200, headers: ["content-type": mime], body: data)
    }
}
