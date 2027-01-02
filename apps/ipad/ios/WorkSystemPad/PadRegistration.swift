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

/// Safari's "Open Work System" hands off an absolute workspace address. This
/// unwraps exactly one address and never navigates the web view or grants trust.
/// The client still checks registration, connection consent and the destination.
struct WorkspaceAddress {
    private var pending: String?

    mutating func receive(_ link: URL) {
        guard let envelope = URLComponents(url: link, resolvingAgainstBaseURL: false),
              envelope.scheme?.lowercased() == "worksystem", envelope.host?.lowercased() == "open",
              envelope.user == nil, envelope.password == nil, envelope.port == nil,
              envelope.path.isEmpty || envelope.path == "/", envelope.fragment == nil,
              let items = envelope.queryItems, items.count == 1, items[0].name == "url",
              let address = items[0].value, !address.contains("\\"),
              address.rangeOfCharacter(from: .controlCharacters) == nil,
              let destination = URLComponents(string: address),
              let scheme = destination.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = destination.host, !host.isEmpty, destination.user == nil, destination.password == nil,
              destination.port.map({ (1...65535).contains($0) }) ?? true,
              !destination.path.hasPrefix("//"), destination.url != nil else { return }
        // Retain only the last explicit tap during startup. A link can contain
        // an invitation, so it must never enter logs or persistent preferences.
        pending = address
    }

    var hasAddress: Bool { pending != nil }

    mutating func take() -> String? {
        defer { pending = nil }
        return pending
    }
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
    var origin: String
    let deviceKey: String
    var cookie: String
    var account: PadAccount?
    var expires: Date?
    var serverIdentity: Data?
    var previousOrigins: [String]?
    var storageOrigin: String?
    var localScope: String { storageOrigin ?? origin }

    var signedIn: Bool {
        account != nil && !cookie.isEmpty && (expires.map { $0 > Date() } ?? true)
    }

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

    // SecItemCopyMatching can block on the system service, especially
    // around unlock and scene changes. Keep it off the UI executor.
    static func read() async throws -> Self {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result { try load() })
            }
        }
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
        // The account switcher's keyboard shortcuts use insertion order.
        // Refreshing me.get or renewing a cookie must not reorder workspaces.
        var updated = entry
        if let a = entry.account, let index = saved.firstIndex(where: {
            $0.id != entry.id && $0.origin == entry.origin &&
            $0.account?.memberId == a.memberId && $0.account?.workspaceId == a.workspaceId
        }) {
            let existing = saved[index]
            if existing.serverIdentity == nil || existing.serverIdentity == updated.serverIdentity {
                updated.storageOrigin = existing.storageOrigin
                updated.previousOrigins = existing.previousOrigins
            }
            saved.removeAll { $0.id == entry.id }
            if let slot = saved.firstIndex(where: { $0.id == existing.id }) { saved[slot] = updated }
        } else if let slot = saved.firstIndex(where: { $0.id == entry.id }) {
            saved[slot] = updated
        } else {
            saved.append(updated)
        }
        selected = entry.id
    }
}
