import Foundation

// Keep speech input and output inside the workspace WebKit bridge. Never
// include a framework's diagnostic text (which may contain content) in errors.
@objc(WSLocalSpeech)
final class WorkspaceSpeech: NSObject {
    @objc(prepare:reply:)
    static func prepare(_ language: String, reply: @escaping (Bool) -> Void) {
        Task { @MainActor in
            let available = try? await WorkSystemSpeech.prepare(language)
            reply(available ?? false)
        }
    }

    @objc(recognize:pcm:final:reply:)
    static func recognize(_ language: String, pcm: String, final: Bool,
                          reply: @escaping ([[String: Any]]?) -> Void) {
        Task { @MainActor in
            let results = try? await WorkSystemSpeech.recognize(language, pcm: pcm, final: final)
            reply(results)
        }
    }
}
