import AVFoundation
import Foundation

/// The open take's sound as 16 kHz 16-bit mono, a tenth of a second at a time, for a live voice model. Off unless Hydra asks for it, and
/// it gives nothing outside a take: wake listening never leaves this helper.
final class LiveMic {
    static let bytes = 3200
    private let queue = DispatchQueue(label: "hydra.livemic")
    private let out = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var on = false, take: String?, converter: AVAudioConverter?, held = Data()
    var send: ([String: Any]) -> Void = { emit($0) }

    func enable(_ yes: Bool) { queue.async { self.on = yes; if !yes { self.take = nil; self.held.removeAll() } } }
    func begin(_ id: String, preroll: [AVAudioPCMBuffer]) {
        queue.async {
            self.held.removeAll(); self.converter = nil
            self.take = self.on ? id : nil
            for b in preroll { self.add(b) }
        }
    }
    func end() { queue.async { self.flush(all: true); self.take = nil; self.held.removeAll() } }
    func append(_ buffer: AVAudioPCMBuffer) { queue.async { self.add(buffer) } }
    func drain() { queue.sync {} }

    private func add(_ buffer: AVAudioPCMBuffer) {
        guard take != nil, buffer.frameLength > 0 else { return }
        if converter?.inputFormat != buffer.format { converter = AVAudioConverter(from: buffer.format, to: out); converter?.channelMap = [0] }
        guard let converter, let to = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * 16000 / buffer.format.sampleRate) + 32) else { return }
        var given = false
        converter.convert(to: to, error: nil) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true; status.pointee = .haveData; return buffer
        }
        if let p = to.int16ChannelData?[0], to.frameLength > 0 { held.append(Data(bytes: p, count: Int(to.frameLength) * 2)) }
        flush(all: false)
    }
    private func flush(all: Bool) {
        guard let take else { return }
        while held.count >= Self.bytes || (all && !held.isEmpty) {
            let part = held.prefix(Self.bytes)
            send(["type": "mic", "take": take, "pcm": part.base64EncodedString()])
            held = Data(held.dropFirst(part.count))
        }
    }

    static func test(_ check: (String, Bool) -> Void) {
        let mic = LiveMic(); var got: [[String: Any]] = []
        mic.send = { got.append($0) }
        let from = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1)!
        func buffer(_ frames: AVAudioFrameCount) -> AVAudioPCMBuffer { let b = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: frames)!; b.frameLength = frames; for i in 0 ..< Int(frames) { b.floatChannelData![0][i] = 0.5 }; return b }
        mic.begin("a", preroll: []); mic.append(buffer(48000)); mic.end(); mic.drain()
        check("live mic: nothing leaves while it is off", got.isEmpty)
        mic.enable(true); mic.append(buffer(48000)); mic.drain()
        check("live mic: nothing leaves outside a take", got.isEmpty)
        mic.begin("b", preroll: [buffer(4800)]); for _ in 0 ..< 10 { mic.append(buffer(4800)) }; mic.end(); mic.drain()
        let size = got.compactMap { Data(base64Encoded: $0["pcm"] as? String ?? "")?.count }.reduce(0, +)
        check("live mic: a second and its lead-in arrive as 16 kHz 16-bit (\(size) bytes)", abs(size - 35200) < 400 && got.allSatisfy { $0["take"] as? String == "b" })
        let n = got.count; mic.append(buffer(48000)); mic.drain()
        check("live mic: it ends with the take", got.count == n)
    }
}
