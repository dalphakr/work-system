import CryptoKit
import Foundation

private func pushUUID(_ value: String, binding: Bool = false) -> Bool {
    guard value.utf8.count == 36, let id = UUID(uuidString: value),
          id.uuidString.lowercased() == value, id.uuid.8 >> 6 == 2 else { return false }
    let version = id.uuid.6 >> 4
    return binding ? version == 4 : (1...8).contains(version)
}

struct PushAccount: Codable, Equatable {
    let origin: String
    let workspaceId: String
    let memberId: String

    // Only a successful authenticated me.get establishes an account. The bridge
    // can confirm that identity, but can never supply one of its own.
    init?(origin: String, session: Any) {
        guard let fields = session as? [String: Any],
              let workspace = fields["workspace"] as? [String: Any],
              let member = fields["member"] as? [String: Any],
              let workspaceId = workspace["id"] as? String, pushUUID(workspaceId),
              let memberId = member["id"] as? String, (1...256).contains(memberId.utf16.count),
              pushBool(member["active"]) == true else { return nil }
        self.origin = origin
        self.workspaceId = workspaceId
        self.memberId = memberId
    }

    func matches(_ fields: [String: Any]) -> Bool {
        fields["origin"] as? String == origin &&
            fields["workspaceId"] as? String == workspaceId &&
            fields["memberId"] as? String == memberId
    }
}

func pushBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
}

// Stored with the session in the device-only keychain item. The APNs token
// lives only in memory and is requested from the OS again on every launch.
struct PushRecord: Codable, Equatable {
    let account: PushAccount
    var previews: Bool
    var sound: Bool
    var binding: String?
    var environment = PushEndpoint.environment
    var pending: [String] = []
    var acknowledged: [String] = []

    var valid: Bool {
        environment == PushEndpoint.environment && (binding.map { pushUUID($0, binding: true) } ?? true) &&
            pending.count <= 32 && acknowledged.count <= 32 &&
            pending.allSatisfy(PushTap.validID) && acknowledged.allSatisfy(PushTap.validID)
    }
}

struct PushTap: Equatable, Sendable {
    let binding: String
    let id: String

    init?(_ payload: [AnyHashable: Any]) {
        guard let binding = payload["wsBinding"] as? String, pushUUID(binding, binding: true),
              let id = payload["wsNoticeId"] as? String, pushUUID(id) else { return nil }
        self.binding = binding
        self.id = id
    }

    static func validID(_ id: String) -> Bool { pushUUID(id) }
}

// Keep notification content and its untyped userInfo on the delegate's
// executor. Only validated routing data and presentation flags cross actors.
struct ForegroundPush: Sendable {
    let tap: PushTap
    let sound: Bool
    let redacted: Bool
    private let viewHash: String

    init?(payload: [AnyHashable: Any], title: String, subtitle: String, body: String,
          hasAttachments: Bool, sound: Bool) {
        guard let tap = PushTap(payload), let hash = payload["wsView"] as? String,
              hash.utf8.count == 64,
              hash.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        self.tap = tap
        viewHash = hash
        self.sound = sound
        // A preview sent just before an opt-out may still be in flight.
        // willPresent cannot replace the text of an existing APNs alert.
        redacted = (title.isEmpty || title == "Work System") && subtitle.isEmpty &&
            body == "You have a new notification." && !hasAttachments
    }

    func matches(_ view: String) -> Bool {
        guard !view.isEmpty else { return false }
        let digest = SHA256.hash(data: Data((tap.id + "\n" + view).utf8))
        return digest.map { String(format: "%02x", $0) }.joined() == viewHash
    }
}

// Freeze the origin and Cookie before the first suspension. Even best-effort
// cleanup after logout must use the original session's transport and headers.
struct PushEndpoint {
    #if DEBUG
    static let environment = "sandbox"
    #else
    static let environment = "production"
    #endif

    let transport: URLSession
    let base: URLRequest
    enum Failure: Error { case revoked, unsupported, retry }

    private var destination: [String: String] {
        ["platform": "iphone", "environment": Self.environment]
    }

    private func recipient(_ record: PushRecord) throws -> [String: String] {
        guard record.account.origin == base.value(forHTTPHeaderField: "Origin"),
              let binding = record.binding, pushUUID(binding, binding: true) else { throw Failure.revoked }
        return ["binding": binding, "workspaceId": record.account.workspaceId, "memberId": record.account.memberId]
    }

    private func post(_ name: String, _ body: [String: Any], field: String) async throws -> Bool {
        try Task.checkCancellation()
        guard let url = base.url?.appendingPathComponent("push." + name),
              base.value(forHTTPHeaderField: "Cookie")?.isEmpty == false else { throw Failure.revoked }
        var request = base
        request.url = url
        request.httpMethod = "POST"
        request.timeoutInterval = 10
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await transport.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.url == url else { throw Failure.retry }
        switch http.statusCode {
        case 401, 403, 409: throw Failure.revoked
        case 503:
            if data.count <= 65_536,
               let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let error = body["error"] as? [String: Any], error["code"] as? String == "push_unavailable" {
                throw Failure.unsupported
            }
            throw Failure.retry
        case 400, 404, 405, 501: throw Failure.unsupported
        case 200: break
        default: throw Failure.retry
        }
        guard data.count <= 65_536,
              let fields = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let answer = pushBool(fields[field]) else {
            throw name == "status" ? Failure.unsupported : Failure.retry
        }
        return answer
    }

    func available() async throws -> Bool {
        try await post("status", destination, field: "available")
    }

    func register(_ record: PushRecord, token: Data) async throws {
        guard record.valid, (8...512).contains(token.count) else { throw Failure.retry }
        var body: [String: Any] = try recipient(record)
        body.merge(destination) { _, value in value }
        body["token"] = token.map { String(format: "%02x", $0) }.joined()
        let local = TimeZone.current.identifier
        // A fixed-offset system zone may have a Foundation-only identifier.
        // Quiet hours are disabled on phones, so use UTC in that case.
        let zone = TimeZone.knownTimeZoneIdentifiers.contains(local) ? local : "Etc/UTC"
        body["preferences"] = [
            "previews": record.previews, "sound": record.sound, "pauseUntil": 0,
            "quietHours": false, "quietStart": "22:00", "quietEnd": "08:00", "timeZone": zone
        ] as [String: Any]
        guard try await post("register", body, field: "registered") else { throw Failure.retry }
    }

    func unregister(_ record: PushRecord, after write: Task<Void, Error>? = nil) {
        guard let body = try? recipient(record) else { return }
        Task {
            // A register already sent to the server must settle before the
            // delete. Neither operation holds up logout or the new session.
            _ = await write?.result
            _ = try? await post("unregister", body, field: "removed")
        }
    }
}
