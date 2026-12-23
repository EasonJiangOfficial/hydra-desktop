import AVFoundation
import Carbon
import Foundation

/// The microphone as 16 kHz 16-bit mono, a tenth of a second at a time, for Google's live voice. The sidecar turns it on when Hydra wakes with
/// Google picked, and off when it sleeps. It pauses by itself while macOS says a password field has the keyboard, or while Hydra's own voice
/// would come back in with no echo cancellation.
///
/// "Hey Hydra, close it" is over before anybody knows that it was for Hydra. So while Google is the picked voice the last few seconds stay in
/// memory, and once Hydra wakes only what came since the wake phrase is given. Nothing from before it ever is.
final class LiveSound {
    static let bytes = 3200, keep = 8.0
    private let queue = DispatchQueue(label: "hydra.livesound"), lock = NSLock()
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var on = false, armed = false, mute = false
    // On the queue only.
    private var live = false, held = false, converter: AVAudioConverter?, rest = Data()
    private var kept: [(start: Double, audio: AVAudioPCMBuffer)] = [], since: Double?, waiting = false
    var secure: () -> Bool = { IsSecureEventInputEnabled() }
    var send: ([String: Any]) -> Void = { emit($0) }

    /// keeping: Google may be asked next, so the last seconds are worth remembering.
    func enable(_ yes: Bool, keeping: Bool = false) {
        lock.lock(); on = yes; armed = keeping; lock.unlock()
        queue.async {
            if !keeping && !yes { self.forget() }
            guard self.live != yes else { return }
            self.live = yes; self.rest.removeAll(); self.converter = nil
            if yes { self.give() } else { self.forget(); self.hold(false) }
        }
    }
    func append(_ buffer: AVAudioPCMBuffer, start: Double = uptime()) {
        lock.lock(); let open = on || armed, mute = self.mute; lock.unlock()
        guard open, buffer.frameLength > 0 else { return }
        queue.async { self.add(buffer, start, mute) }
    }
    /// Hydra woke: what came since `from` is for it. words: some came after the phrase. Without any, "Hey Hydra" alone is no request yet.
    func woke(from: Double, words: Bool) {
        queue.async { guard !self.live else { return }; self.since = from; self.waiting = !words }
    }
    /// The phrase was followed by words, or (from) by a silence: then only what comes after that silence is a request.
    func goesOn(from: Double? = nil) {
        queue.async { guard self.waiting else { return }; self.waiting = false; self.since = from ?? self.since; if self.live { self.give() } }
    }
    func over() { queue.async { self.forget() } }
    /// Hydra's voice plays where this microphone can't take it out again.
    func ownVoice(_ yes: Bool) { lock.lock(); mute = yes; lock.unlock() }
    func drain() { queue.sync {} }

    private func hold(_ yes: Bool) { if held != yes { held = yes; send(["type": "live_sound_held", "on": yes]) } }
    private func forget() { kept.removeAll(); since = nil; waiting = false }
    private func give() {
        guard !waiting else { return }
        let from = since ?? .infinity, all = kept
        forget()
        for sound in all where sound.start >= from { pass(sound.audio) }
    }
    private func add(_ buffer: AVAudioPCMBuffer, _ start: Double, _ mute: Bool) {
        let locked = secure()
        if live { hold(locked) }
        if locked || mute { rest.removeAll(); kept.removeAll(); return }
        if live && !waiting { return pass(buffer) }
        kept.append((start, buffer))
        while let first = kept.first, first.start < start - Self.keep { kept.removeFirst() }
    }
    private func pass(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); let open = on; lock.unlock()
        guard open else { return }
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

        // "Hey Hydra, close it": the clock runs in tenths, and each tenth is as loud as its number, so what arrives says when it was said.
        var clock = 100.0
        func talk(_ tenths: Int) {
            for _ in 0 ..< tenths {
                let b = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: 4800)!; b.frameLength = 4800
                for i in 0 ..< 4800 { b.floatChannelData![0][i] = Float(clock - 100) / 100 }
                mic.append(b, start: clock); clock += 0.1
            }
            mic.drain()
        }
        func first() -> Double? {
            guard let line = got.first(where: { $0["type"] as? String == "live_sound" })?["pcm"] as? String, let d = Data(base64Encoded: line) else { return nil }
            return Double(d.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 3000, as: Int16.self) }) / 32767 * 100
        }
        func fresh() { mic.enable(false); mic.drain(); got.removeAll(); clock = 100; mic.enable(false, keeping: true) }
        fresh(); talk(30); check("live sound: remembered, not sent", got.isEmpty)
        mic.woke(from: 102, words: true); talk(2); mic.enable(true, keeping: true); talk(5)
        let began = first() ?? -1; check("live sound: one breath: all since the phrase arrives, nothing from before it (\(began), \(got.count))", began > 1.9 && began < 2.2 && (15 ... 17).contains(got.count))
        fresh(); talk(30); mic.enable(true, keeping: true); talk(5); check("live sound: woken with no phrase and no time, nothing old is given", (first() ?? -1) >= 2.9)
        fresh(); talk(20); mic.woke(from: 101.2, words: false); mic.enable(true, keeping: true); talk(5); check("live sound: the phrase alone is not given yet", got.isEmpty)
        mic.goesOn(); talk(1); check("live sound: words after it: from the phrase on", (first() ?? -1) < 1.4 && (first() ?? -1) > 1.1)
        fresh(); talk(20); mic.woke(from: 101.2, words: false); mic.enable(true, keeping: true); talk(20); mic.goesOn(from: 103.9); talk(5); check("live sound: a silence after the phrase: from there on", (first() ?? -1) > 3.8)
        fresh(); talk(20); locked = true; talk(3); locked = false; talk(3); mic.woke(from: 100.5, words: true); mic.enable(true, keeping: true); talk(2); check("live sound: a password field empties what was remembered", (first() ?? -1) > 2.2)
        fresh(); talk(20); mic.woke(from: 101, words: true); mic.over(); talk(5); mic.enable(true, keeping: true); talk(3); check("live sound: a take that ended leaves nothing for the next", (first() ?? -1) >= 2.4)
        fresh(); talk(120); mic.woke(from: 100, words: true); mic.enable(true, keeping: true); talk(1); check("live sound: a few seconds at most (\(got.count))", got.count <= 83)
        mic.enable(false); mic.drain(); got.removeAll(); clock = 100; talk(20); mic.woke(from: 100, words: true); mic.enable(true); talk(2); check("live sound: another voice picked: nothing is remembered", got.count <= 2)

        for (text, before, ends, yes) in [("Hey Hydra, close it", "", 2, true), ("Hydra close it", "", 1, true), ("That was fun. Hey Hydra, close it", "That was fun.", 5, true),
                                          ("Okay. Hey Hydra, close it", "", 3, false), ("That was fun. Hey Hydra, close it", "", 5, false), ("Secret. Hydra, close it", "", 2, false)] {
            check("live sound: the phrase \(yes ? "opens" : "does not open") that stretch: \(text) | \(before)", WakeWord.opens(text, after: before, phraseEnds: ends) == yes)
        }
        final class Deaf: Recognizer { func append(_: AVAudioPCMBuffer) {}; func end() {}; func cancel() {} }
        let feed = Feed(), tenth = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: 4800)!; tenth.frameLength = 4800
        let base = uptime(); feed.append(tenth, arrived: base - 0.2); feed.set(Deaf(), preroll: true); feed.append(tenth, arrived: base); feed.append(tenth, arrived: base + 0.6)
        let at = [0.05, 0.15, 0.25].map { (feed.when($0) ?? 0) - base }
        check("live sound: the recogniser's own second is found again, across a gap", zip(at, [-0.25, -0.05, 0.55]).allSatisfy { abs($0 - $1) < 0.01 })
    }
}
