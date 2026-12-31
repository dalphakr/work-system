import AVFAudio
import Foundation

/// One converter per uninterrupted input route. The caller keeps the delivered
/// sample count across pauses. No microphone is opened by this type.
final class RoomAudio: @unchecked Sendable {
    static let frames = 8_000
    static let rate = 16_000
    struct Batch {
        let chunks: [Data]
        let problem: String?
        let advanced: Bool
    }

    private let lock = NSLock()
    private let converter: AVAudioConverter
    private let output: AVAudioPCMBuffer
    private var stopped = false
    private var advanced = false
    private var problem: String?
    private var inputFrames: Int64 = 0
    private var outputFrames: Int64 = 0
    private var silent = 0
    private var pending = Data()
    private var chunks = [Data]()

    init?(format: AVAudioFormat) {
        guard format.sampleRate > 0, format.channelCount > 0,
              let mono = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(Self.rate),
                                       channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: format, to: mono),
              let output = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: 4096) else { return nil }
        converter.downmix = format.channelCount > 1
        self.converter = converter
        self.output = output
    }

    func append(_ input: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard !stopped, problem == nil, input.frameLength > 0 else { return }
        guard input.format == converter.inputFormat else {
            problem = "The microphone format changed. Check the input and resume."
            return
        }
        inputFrames += Int64(input.frameLength)
        advanced = true
        convert(input)
    }

    func take(finish: Bool = false) -> Batch {
        lock.lock()
        defer { lock.unlock() }
        if finish && !stopped {
            stopped = true
            if problem == nil { convert(nil) }
            if !pending.isEmpty {
                chunks.append(pending)
                pending = Data()
            }
        }
        defer {
            chunks.removeAll(keepingCapacity: true)
            advanced = false
        }
        return Batch(chunks: chunks, problem: problem, advanced: advanced)
    }

    // The converter can ask for input more than once and retain a fractional
    // frame between taps. Only the last drain signals end of stream.
    private func convert(_ input: AVAudioPCMBuffer?) {
        var supplied = false
        repeat {
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { _, state in
                guard let input else { state.pointee = .endOfStream; return nil }
                guard !supplied else { state.pointee = .noDataNow; return nil }
                supplied = true
                state.pointee = .haveData
                return input
            }
            guard status != .error, error == nil, let samples = output.int16ChannelData?[0] else {
                problem = "The microphone audio could not be converted."
                return
            }
            // Resampling can append filter padding on endOfStream. Do not
            // advance the meeting clock by that padding at every pause.
            let limit = Int64(Double(inputFrames) * Double(Self.rate) / converter.inputFormat.sampleRate)
            let count = min(Int(output.frameLength), Int(limit - outputFrames))
            outputFrames += Int64(count)
            if count > 0 {
                let source = UnsafeBufferPointer(start: samples, count: count)
                silent = source.contains(where: { $0 != 0 }) ? 0 : silent + count
                guard silent < Self.rate * 3 else {
                    problem = "The microphone is silent. Check mute and the selected input, then resume."
                    return
                }
                // All supported Apple devices are little endian.
                pending.append(UnsafeRawPointer(samples).assumingMemoryBound(to: UInt8.self), count: count * 2)
                while pending.count >= Self.frames * 2 {
                    guard chunks.count < 8 else {
                        problem = "The workspace stopped receiving audio. Return to the meeting and resume."
                        pending.removeAll()
                        return
                    }
                    chunks.append(pending.prefix(Self.frames * 2))
                    pending.removeFirst(Self.frames * 2)
                }
            }
            if status != .haveData || output.frameLength == 0 { return }
        } while true
    }
}
