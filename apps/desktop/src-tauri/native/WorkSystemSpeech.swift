import AVFoundation
import Foundation
import Speech

/// Local recognition of a finite clip. This code never opens a microphone,
/// downloads assets, writes an audio file or creates a server-backed request.
public enum WorkSystemSpeech {
    private enum Failure: Error { case invalidClip, unavailable, interrupted }

    private static let maxBytes = 25 * 16_000 * 2

    private static func locale(_ language: String) -> Locale? {
        guard language.utf8.count <= 48,
              language.range(of: "^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,8})*$",
                             options: .regularExpression) != nil else { return nil }
        return Locale(identifier: language)
    }

    public static func prepare(_ language: String) async throws -> Bool {
        guard let locale = locale(language) else { return false }
        if #available(iOS 26, macOS 26, *) {
            #if compiler(>=6.2)
            guard let (transcriber, format) = await installed(locale, final: true) else { return false }
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            do {
                try await analyzer.prepareToAnalyze(in: format)
                await analyzer.cancelAndFinishNow()
                return true
            } catch {
                await analyzer.cancelAndFinishNow()
                return false
            }
            #else
            return false
            #endif
        }
        guard let recognizer = localRecognizer(locale) else { return false }
        var status = SFSpeechRecognizer.authorizationStatus()
        if status == .notDetermined {
            status = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
        }
        return status == .authorized && recognizer.isAvailable && recognizer.supportsOnDeviceRecognition
    }

    public static func recognize(_ language: String, pcm: String, final: Bool) async throws -> [[String: Any]] {
        guard let locale = locale(language), pcm.utf8.count <= ((maxBytes + 2) / 3) * 4,
              let bytes = Data(base64Encoded: pcm), bytes.count <= maxBytes,
              bytes.count % 2 == 0 else { throw Failure.invalidClip }
        guard !bytes.isEmpty, bytes.contains(where: { $0 != 0 }) else { return [] }
        try Task.checkCancellation()
        let spans: [Span]
        if #available(iOS 26, macOS 26, *) {
            #if compiler(>=6.2)
            guard let (transcriber, format) = await installed(locale, final: final) else {
                throw Failure.unavailable
            }
            spans = try await analyze(transcriber, buffer: buffer(bytes, format: format))
            #else
            throw Failure.unavailable
            #endif
        } else {
            guard SFSpeechRecognizer.authorizationStatus() == .authorized,
                  let recognizer = localRecognizer(locale), recognizer.isAvailable,
                  let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000,
                                             channels: 1, interleaved: false) else { throw Failure.unavailable }
            spans = try await legacy(recognizer, buffer: buffer(bytes, format: format))
        }
        let duration = (bytes.count + 31) / 32
        return spans.sorted { $0.start < $1.start }.compactMap { $0.detail(duration: duration) }
    }

    private struct Span: Sendable {
        var start: Double
        var end: Double
        var text: String
        var uncertain = false

        func detail(duration: Int) -> [String: Any]? {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, start.isFinite, end.isFinite else { return nil }
            let from = Int(min(Double(duration), max(0, start * 1000)).rounded())
            let to = Int(min(Double(duration), max(0, end * 1000)).rounded())
            guard to > from else { return nil }
            var result: [String: Any] = ["startMs": from, "endMs": to, "text": trimmed]
            if uncertain { result["uncertain"] = true }
            return result
        }
    }

    // A single Apple result may span several speakers. Preserve the original
    // text and word timing, splitting at sentence boundaries and long gaps.
    private static func append(_ word: String, start: Double, end: Double, confidence: Double?,
                               to spans: inout [Span]) {
        let uncertain = confidence.map { $0 < 0.8 } ?? false
        if let last = spans.last, start - last.end < 0.4, end - last.start <= 12,
           last.text.trimmingCharacters(in: .whitespacesAndNewlines).last.map({ !".!?。！？".contains($0) }) ?? true {
            let i = spans.count - 1
            spans[i].text += word
            spans[i].end = max(end, last.end)
            if uncertain { spans[i].uncertain = true }
        } else {
            spans.append(Span(start: start, end: end, text: word, uncertain: uncertain))
        }
    }

    private static func buffer(_ bytes: Data, format: AVAudioFormat) throws -> AVAudioPCMBuffer {
        let frames = AVAudioFrameCount(bytes.count / 2)
        guard let result = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
              let samples = result.int16ChannelData else { throw Failure.invalidClip }
        result.frameLength = frames
        _ = bytes.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples[0], count: bytes.count))
        return result
    }

    #if compiler(>=6.2)
    @available(iOS 26, macOS 26, *)
    private static func installed(_ locale: Locale, final: Bool) async -> (SpeechTranscriber, AVAudioFormat)? {
        guard SpeechTranscriber.isAvailable,
              let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale),
              await SpeechTranscriber.installedLocales.contains(supported) else { return nil }
        let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [],
            reportingOptions: final ? [] : [.fastResults],
            attributeOptions: [.audioTimeRange, .transcriptionConfidence])
        guard let format = await transcriber.availableCompatibleAudioFormats.first(where: {
            $0.channelCount == 1 && $0.sampleRate == 16_000 && $0.commonFormat == .pcmFormatInt16
        }) else { return nil }
        return (transcriber, format)
    }

    @available(iOS 26, macOS 26, *)
    private static func analyze(_ transcriber: SpeechTranscriber, buffer: AVAudioPCMBuffer) async throws -> [Span] {
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let inputs = AsyncStream<AnalyzerInput> { continuation in
            continuation.yield(AnalyzerInput(buffer: buffer, bufferStartTime: .zero))
            continuation.finish()
        }
        let reader = Task {
            var spans: [Span] = []
            for try await result in transcriber.results where result.isFinal {
                let text = result.text
                for run in text.runs {
                    let range = run.audioTimeRange ?? result.range
                    append(String(text[run.range].characters), start: range.start.seconds,
                           end: range.end.seconds, confidence: run.transcriptionConfidence, to: &spans)
                }
            }
            return spans
        }
        do {
            try await analyzer.start(inputSequence: inputs)
            try await analyzer.finalizeAndFinishThroughEndOfInput()
            return try await reader.value
        } catch {
            reader.cancel()
            await analyzer.cancelAndFinishNow()
            throw Failure.interrupted
        }
    }
    #endif

    private static func localRecognizer(_ locale: Locale) -> SFSpeechRecognizer? {
        guard let recognizer = SFSpeechRecognizer(locale: locale),
              recognizer.supportsOnDeviceRecognition else { return nil }
        return recognizer
    }

    private static func legacy(_ recognizer: SFSpeechRecognizer, buffer: AVAudioPCMBuffer) async throws -> [Span] {
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.addsPunctuation = true
        guard recognizer.supportsOnDeviceRecognition && request.requiresOnDeviceRecognition else {
            throw Failure.unavailable
        }
        let results = AsyncThrowingStream<[Span], Error> { continuation in
            let task = recognizer.recognitionTask(with: request) { result, error in
                if let result, result.isFinal {
                    var spans: [Span] = []
                    let transcription = result.bestTranscription
                    let formatted = transcription.formattedString as NSString
                    var index = 0
                    for part in transcription.segments {
                        let next = NSMaxRange(part.substringRange)
                        guard next > index, next <= formatted.length else { continue }
                        append(formatted.substring(with: NSRange(location: index, length: next - index)),
                               start: part.timestamp, end: part.timestamp + part.duration,
                               confidence: Double(part.confidence), to: &spans)
                        index = next
                    }
                    if index < formatted.length, !spans.isEmpty {
                        spans[spans.count - 1].text += formatted.substring(from: index)
                    }
                    continuation.yield(spans)
                    continuation.finish()
                } else if error != nil {
                    continuation.finish(throwing: Failure.interrupted)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
            request.append(buffer)
            request.endAudio()
        }
        for try await spans in results { return spans }
        throw Failure.interrupted
    }
}
