import AVFAudio
import Foundation

@main
struct RoomAudioTests {
    static func main() {
        for rate in [16_000, 44_100, 48_000] {
            for channels in [1, 2] { conversion(rate, AVAudioChannelCount(channels)) }
        }
        let mono = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)!
        let zero = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: 1600)!
        zero.frameLength = 1600
        zero.floatChannelData![0].update(repeating: 0, count: 1600)
        let muted = RoomAudio(format: mono)!
        for _ in 0..<32 { muted.append(zero) }
        precondition(muted.take().problem?.contains("silent") == true)
        let changed = RoomAudio(format: AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!)!
        changed.append(zero)
        precondition(changed.take().problem != nil)
        print("Room audio conversion, partial flush, mute and route checks passed.")
    }

    static func conversion(_ rate: Int, _ channels: AVAudioChannelCount) {
        let format = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: channels)!
        let pcm = RoomAudio(format: format)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)!
        var input = 0
        var chunks = [Data]()
        while input < rate * 5 / 4 {
            let count = min(1024, rate * 5 / 4 - input)
            buffer.frameLength = AVAudioFrameCount(count)
            for channel in 0..<Int(channels) {
                for index in 0..<count {
                    let angle = 2 * Double.pi * 400 * Double(index + input) / Double(rate)
                    buffer.floatChannelData![channel][index] = Float(0.5 * sin(angle))
                }
            }
            pcm.append(buffer)
            chunks += pcm.take().chunks
            input += count
        }
        let end = pcm.take(finish: true)
        precondition(end.problem == nil)
        chunks += end.chunks
        let sizes = chunks.map(\.count)
        precondition(sizes == [16000, 16000, 8000], "Unexpected packet sizes at \(rate) Hz: \(sizes)")
        let values = chunks[0].withUnsafeBytes { bytes in
            stride(from: 0, to: bytes.count, by: 2).map {
                Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: $0, as: Int16.self))
            }
        }
        precondition(values.max()! > 15000 && values.min()! < -15000)
        let crossings = zip(values, values.dropFirst()).filter { $0 <= 8000 && $1 > 8000 }.count
        precondition((198...201).contains(crossings), "At \(rate) Hz and \(channels) channels, expected 200 cycles, got \(crossings)")
        pcm.append(buffer)
        precondition(pcm.take(finish: true).chunks.isEmpty)
    }
}
