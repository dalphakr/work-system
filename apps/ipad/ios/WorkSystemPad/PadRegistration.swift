import CryptoKit
import Foundation
import Security

enum PadFailure: Error {
    case badAddress, badRequest, denied, expired, connection, notWorkspace, invalidReply, locked

    var description: String {
        switch self {
        case .badAddress: return "Enter the HTTPS address of your workspace."
        case .badRequest: return "Check the request and try again."
        case .denied: return "You don't have access to this item."
        case .expired: return "Your session has ended. Sign in again."
        case .connection: return "Couldn't reach the workspace."
        case .notWorkspace: return "This address didn't return a Work System workspace."
        case .invalidReply: return "Couldn't read the response."
        case .locked: return "Unlock this iPad to open the workspace."
        }
    }
}

func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

func deviceSecret() throws -> String {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw PadFailure.locked }
    return bytes.map { String(format: "%02x", $0) }.joined()
}

struct PadAccount: Codable, Sendable {
    var workspaceId: String
    var memberId: String
    var workspaceName: String
    var memberName: String
    var email: String
}

struct PadRegistration: Codable, Sendable {
    let id: UUID
    let origin: String
    let deviceKey: String
    var cookie: String
    var account: PadAccount?
    var expires: Date?

    var deviceId: String { digest(Data(deviceKey.utf8)) }

    static func checkedOrigin(_ value: String, trustedLAN: Bool) throws -> String {
        guard let u = URLComponents(string: value),
              let scheme = u.scheme, let host = u.host?.lowercased(), !host.isEmpty,
              u.user == nil, u.password == nil, u.query == nil, u.fragment == nil, u.path.isEmpty,
              u.port.map({ (1...65535).contains($0) }) ?? true,
              let url = u.url, url.absoluteString == value,
              let name = url.host, !name.contains("%"), !name.contains("\\"),
              value == scheme + "://" + name + (u.port.map { ":" + String($0) } ?? ""),
              scheme == "https" || (trustedLAN && scheme == "http" && isLAN(host))
        else { throw PadFailure.badAddress }
        return value
    }

    private static func isLAN(_ host: String) -> Bool {
        if host == "localhost" || host.hasSuffix(".local") || host == "[::1]" || host == "::1" { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        if parts.count == 4 {
            let bytes = parts.compactMap { UInt8($0) }
            guard bytes.count == 4, bytes.map({ String($0) }).joined(separator: ".") == host else { return false }
            return [10, 127].contains(bytes[0]) || (bytes[0] == 172 && (16...31).contains(bytes[1]))
                || (bytes[0] == 192 && bytes[1] == 168) || (bytes[0] == 169 && bytes[1] == 254)
        }
        var address = in6_addr()
        let literal = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard inet_pton(AF_INET6, literal, &address) == 1 else { return false }
        return withUnsafeBytes(of: address) { raw in
            raw[0] & 0xfe == 0xfc || (raw[0] == 0xfe && raw[1] & 0xc0 == 0x80)
        }
    }
}

struct PadVault: Codable {
    var saved = [PadRegistration]()
    var selected: UUID?
    var active: PadRegistration? { saved.first { $0.id == selected } }

    // A reinstall must never silently sign into a previous installation.
    private static var query: [String:Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "app.work-system.ipad") + ".registrations",
         kSecAttrAccount as String: "workspaces"]
    }

    static func load() throws -> Self {
        guard UserDefaults.standard.bool(forKey: "hasWorkspaces") else { return Self() }
        var q = query
        q[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return Self() }
        guard status == errSecSuccess, let data = item as? Data else { throw PadFailure.locked }
        let value = try JSONDecoder().decode(Self.self, from: data)
        for row in value.saved {
            _ = try PadRegistration.checkedOrigin(row.origin, trustedLAN: true)
        }
        return value
    }

    func store() throws {
        let fields: [String:Any] = [
            kSecValueData as String: try JSONEncoder().encode(self),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var result = SecItemUpdate(Self.query as CFDictionary, fields as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(Self.query.merging(fields) { _, b in b } as CFDictionary, nil)
        }
        guard result == errSecSuccess else { throw PadFailure.locked }
        UserDefaults.standard.set(true, forKey:"hasWorkspaces")
    }

    mutating func save(_ entry: PadRegistration) {
        saved.removeAll { current in
            if current.id == entry.id { return true }
            guard let a = current.account, let b = entry.account else { return false }
            return current.origin == entry.origin && a.workspaceId == b.workspaceId && a.memberId == b.memberId
        }
        saved.insert(entry, at: 0)
        selected = entry.id
    }
}
