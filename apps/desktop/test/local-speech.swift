// No prompts or microphone use. With no arguments this checks clip limits and
// silence only. The optional CLI input is a pre-approved 16 kHz mono WAV.
import AVFoundation
import Foundation

@main
struct LocalSpeechTest {
    static func main() async throws {
        for invalid in ["not base64", "YQ==", Data(count: 800_002).base64EncodedString()] {
            do {
                _ = try await WorkSystemSpeech.recognize("en-US", pcm: invalid, final: true)
                fatalError("Invalid input was accepted")
            } catch {}
        }
        for size in [0, 32_000, 800_000] {
            let data = Data(count: size).base64EncodedString()
            let result = try await WorkSystemSpeech.recognize("en-US", pcm: data, final: true)
            precondition(result.isEmpty)
        }

        guard CommandLine.arguments.count == 3, #available(macOS 26, *) else { return }
        let language = CommandLine.arguments[1]
        let url = URL(fileURLWithPath: CommandLine.arguments[2])
        let available = try await WorkSystemSpeech.prepare(language)
        guard available else {
            print("No installed speech model for \(language).")
            return
        }
        let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatInt16, interleaved: false)
        precondition(file.processingFormat.sampleRate == 16_000 && file.processingFormat.channelCount == 1)
        precondition((1...400_000).contains(file.length))
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: buffer)
        let pcm = Data(bytes: buffer.int16ChannelData![0], count: Int(buffer.frameLength) * 2)
        for final in [false, true] {
            let rows = try await WorkSystemSpeech.recognize(language, pcm: pcm.base64EncodedString(), final: final)
            var previous = -1
            for row in rows {
                let start = row["startMs"] as! Int
                let end = row["endMs"] as! Int
                precondition(start >= previous && start >= 0 && end > start && end <= (pcm.count + 31) / 32)
                precondition(!(row["text"] as! String).isEmpty)
                previous = start
            }
            let uncertain = rows.filter { $0["uncertain"] as? Bool == true }.count
            print("Final \(final), \(rows.count) timed phrases, \(uncertain) uncertain.")
        }
    }
}
