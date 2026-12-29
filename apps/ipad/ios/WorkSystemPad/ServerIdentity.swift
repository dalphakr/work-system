import CryptoKit
import Foundation

// The workspace signs a fresh challenge for the exact address. Neither
// discovery nor proof can carry a session, device ID or redirect.
enum ServerIdentity {
    private static let spki = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
    private static let path = "/.well-known/work-system/identity"

    private static func decode(_ value: String) -> Data? {
        let text = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let bytes = Data(base64Encoded: text + String(repeating: "=", count: (4 - text.utf8.count % 4) % 4)),
              encode(bytes) == value else { return nil }
        return bytes
    }

    private static func encode(_ bytes: Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private static func request(_ text: String, over wire: URLSession) async throws -> PadObject {
        guard let url = URL(string: text) else { throw PadFailure.badAddress }
        var query = URLRequest(url: url, timeoutInterval: 5)
        query.httpShouldHandleCookies = false
        query.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await wire.data(for: query)
        guard response.url == url, (response as? HTTPURLResponse)?.statusCode == 200,
              data.count <= 16_384 else { throw PadFailure.invalidReply }
        return try padObject(data)
    }

    static func discover(_ origin: String, over wire: URLSession) async throws -> Data {
        let json = try await request(origin + path, over: wire)
        guard (json["algorithm"] as? String)?.lowercased() == "ed25519",
              let encoded = json["publicKey"] as? String, let key = decode(encoded),
              key.count == spki.count + 32, key.starts(with: spki),
              json["fingerprint"] == nil || json["fingerprint"] as? String == digest(key) else {
            throw PadFailure.invalidReply
        }
        return key
    }

    static func verify(_ origin: String, key: Data, over wire: URLSession) async throws {
        guard key.count == spki.count + 32, key.starts(with: spki) else { throw PadFailure.invalidReply }
        let nonce = encode(Data(SHA256.hash(data: Data(try deviceSecret().utf8))))
        let json = try await request(origin + path + "/proof?nonce=" + nonce, over: wire)
        guard json["origin"] as? String == origin, json["nonce"] as? String == nonce,
              json["algorithm"] == nil || (json["algorithm"] as? String)?.lowercased() == "ed25519",
              json["publicKey"] == nil || json["publicKey"] as? String == encode(key),
              json["fingerprint"] == nil || json["fingerprint"] as? String == digest(key),
              let bytes = (json["signature"] as? String).flatMap(decode) else { throw PadFailure.denied }
        let message = Data("work-system/address/v1\n\(origin)\n\(nonce)".utf8)
        let verifier = try Curve25519.Signing.PublicKey(rawRepresentation: key.dropFirst(spki.count))
        guard verifier.isValidSignature(bytes, for: message) else { throw PadFailure.denied }
    }
}

extension PadSession {
    // Discovery starts only at the selected, trusted address. Support
    // pre-identity servers as ordinary workspaces, never as move targets.
    func pinIdentity(id: UUID, origin: String) async {
        do {
            let key = try await ServerIdentity.discover(origin, over: wire)
            try await ServerIdentity.verify(origin, key: key, over: wire)
            var next = vault
            guard let index = next.saved.firstIndex(where: {
                $0.id == id && $0.origin == origin && $0.serverIdentity == nil
            }) else { return }
            next.saved[index].serverIdentity = key
            try update(next, reset: false)
        } catch {
            // A later connection can collect a missing identity.
        }
    }

    func changeAddress(_ input: PadObject) async throws -> PadResponse {
        guard !authTransition, let value = input["address"] as? String else { throw PadFailure.badRequest }
        let row = try registration(input)
        let origin = try PadRegistration.checkedOrigin(value, trustedLAN: input["trustedLAN"] as? Bool == true)
        let verifyOnly = input["verifyOnly"] as? Bool == true
        func failure(_ code: String, _ message: String) -> PadResponse {
            .value(["ok": false, "code": code, "reason": message] as PadObject)
        }
        guard let owner = row.account else { throw PadFailure.denied }
        guard let key = row.serverIdentity else {
            return failure("missing_identity","Reconnect to the saved server before changing its address.")
        }
        if origin == row.origin { return failure("same_origin","This address is already in use.") }
        if !verifyOnly && vault.saved.contains(where: {
            $0.origin == origin && $0.account?.workspaceId == owner.workspaceId && $0.account?.memberId == owner.memberId
        }) {
            return failure("already_registered","This account is already saved at the new address.")
        }
        let version = epoch
        do { try await ServerIdentity.verify(origin, key: key, over: wire) }
        catch is URLError { return failure("unreachable","Couldn't reach the new server address.") }
        catch { return failure("identity_mismatch","The new address didn't prove it belongs to this workspace.") }
        guard epoch == version, let index = vault.saved.firstIndex(where: { $0.id == row.id }) else {
            throw PadFailure.expired
        }
        if verifyOnly {
            var next = vault
            let old = next.saved[index].previousOrigins ?? []
            let origins = Array(([origin] + old.filter { $0 != origin }).prefix(12))
            next.saved[index].previousOrigins = origins
            try update(next, reset: false)
            return .value(["verified":true, "origins":origins] as PadObject)
        }
        var moved = vault.saved[index]
        moved.origin = origin
        moved.storageOrigin = row.localScope
        moved.previousOrigins = Array(([row.origin] + (row.previousOrigins ?? []).filter { $0 != origin }).prefix(12))
        // Never move a session onto an unencrypted connection.
        if origin.hasPrefix("http://") || !moved.signedIn {
            moved.cookie = ""
            moved.expires = nil
        } else if moved.cookie.hasPrefix("ws-") {
            moved.cookie = "__Secure-" + moved.cookie
        }
        let info = try await send(moved, name:"server.getInfo", body:Data("{}".utf8), anonymous:true)
        guard info.ok, let server = try? padObject(info.data),
              server["setupRequired"] as? Bool == false,
              (server["workspace"] as? PadObject)?["id"] as? String == owner.workspaceId else {
            return failure("workspace_mismatch","This server does not host the saved workspace.")
        }
        if moved.signedIn {
            let session = try await send(moved, name:"me.get", body:Data("{}".utf8))
            if session.status == 401 {
                moved.cookie = ""
                moved.expires = nil
            } else {
                guard session.ok, let account = try? padObject(session.data),
                      (account["workspace"] as? PadObject)?["id"] as? String == owner.workspaceId,
                      (account["member"] as? PadObject)?["id"] as? String == owner.memberId else {
                    return failure("workspace_mismatch","The new address returned a different account.")
                }
            }
        }
        guard epoch == version, !authTransition,
              let final = vault.saved.firstIndex(where: { $0.id == row.id && $0.origin == row.origin && $0.cookie == row.cookie })
        else { throw PadFailure.expired }
        var next = vault
        next.saved[final] = moved
        try update(next, reset: active?.id == moved.id)
        cache.purge(row)
        cache.record(moved, command: "server.getInfo", input: Data("{}".utf8), result: info)
        return .value(["ok":true,"origin":origin,"sessionValid":moved.signedIn] as PadObject)
    }
}
