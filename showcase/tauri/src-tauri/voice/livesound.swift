import AVFoundation
import Carbon
import Foundation

/// The microphone as 16 kHz 16-bit mono, a tenth of a second at a time, for Google's live voice. The sidecar turns it on when Hydra wakes with
/// Google picked, and off when it sleeps. Nothing from before it was turned on is ever given, and it pauses by itself while macOS says a
/// password field has the keyboard, or while Hydra's own voice would come back in with no echo cancellation.
final class LiveSound {
    static let bytes = 3200
    private let queue = DispatchQueue(label: "hydra.livesound"), lock = NSLock()
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var on = false, turn = 0, mute = false, held = false, converter: AVAudioConverter?, rest = Data()
    var secure: () -> Bool = { IsSecureEventInputEnabled() }
    var send: ([String: Any]) -> Void = { emit($0) }

    func enable(_ yes: Bool) {
        lock.lock(); let changed = on != yes; on = yes; if changed { turn += 1 }; lock.unlock()
        if changed { queue.async { self.rest.removeAll(); self.converter = nil; if !yes { self.hold(false) } } }
    }
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); let open = on, now = turn, mute = self.mute; lock.unlock()
        guard open, buffer.frameLength > 0 else { return }
        queue.async { self.add(buffer, now, mute) }
    }
    /// Hydra's voice plays where this microphone can't take it out again.
    func ownVoice(_ yes: Bool) { lock.lock(); mute = yes; lock.unlock() }
    func drain() { queue.sync {} }

    private func hold(_ yes: Bool) { if held != yes { held = yes; send(["type": "live_sound_held", "on": yes]) } }
    private func add(_ buffer: AVAudioPCMBuffer, _ from: Int, _ mute: Bool) {
        lock.lock(); let current = on && turn == from; lock.unlock()
        guard current else { return }
        hold(secure())
        if held || mute { rest.removeAll(); return }
        if converter?.inputFormat != buffer.format { converter = AVAudioConverter(from: buffer.format, to: format); converter?.channelMap = [0] }
        guard let converter, let to = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * 16000 / buffer.format.sampleRate) + 32) else { return }
        var given = false
        converter.convert(to: to, error: nil) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true; status.pointee = .haveData; return buffer
        }
        if let p = to.int16ChannelData?[0], to.frameLength > 0 { rest.append(Data(bytes: p, count: Int(to.frameLength) * 2)) }
        while rest.count >= Self.bytes {
            send(["type": "live_sound", "pcm": rest.prefix(Self.bytes).base64EncodedString()])
            rest = Data(rest.dropFirst(Self.bytes))
        }
    }

    static func test(_ check: (String, Bool) -> Void) {
        let mic = LiveSound(); var got: [[String: Any]] = [], locked = false
        mic.send = { got.append($0) }; mic.secure = { locked };
        let from = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1)!
        func say(_ tenths: Int) {
            for _ in 0 ..< tenths { let b = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: 4800)!; b.frameLength = 4800; for i in 0 ..< 4800 { b.floatChannelData![0][i] = 0.5 }; mic.append(b) }
            mic.drain()
        }
        func sound() -> Int { let n = got.filter { $0["type"] as? String == "live_sound" }.count; got.removeAll(); return n }
        say(20); check("live sound: asleep, not one frame leaves", got.isEmpty)
        mic.enable(true); mic.drain(); check("live sound: what was said before it woke is not given", got.isEmpty)
        say(20); let n = sound(); check("live sound: two seconds arrive as tenths of a second (\(n))", (18 ... 20).contains(n))
        locked = true; say(5); check("live sound: a password field pauses it, and says so once", got.count == 1 && got[0]["on"] as? Bool == true); got.removeAll()
        locked = false; say(5); check("live sound: it goes on after, and says so", got.first?["on"] as? Bool == false && sound() >= 4)
        mic.ownVoice(true); say(5); check("live sound: Hydra's own voice with no echo cancellation is not given", got.isEmpty); mic.ownVoice(false)
        mic.enable(false); say(20); check("live sound: asleep again, not one frame leaves", got.isEmpty)
    }
}
