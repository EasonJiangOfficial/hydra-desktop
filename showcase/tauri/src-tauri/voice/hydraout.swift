// Hydra's own voice on this Mac (W5 voice contract sections 5 and 6).
// - It plays here, through the same voice-processing audio engine as the barge-in mic (barge.swift), so echo
//   cancellation has Hydra's voice as its reference and takes it out of what the mic hears. When that mic isn't
//   running (unsupported route, no permission, asleep), an output-only engine plays it.
// - Voice processing can lower other apps' audio on macOS. For a named or generic interruption it uses .min
//   (Ducking). Hydra never mutes the system output (nomute.swift).
// - The orb's spectrum: 24 bands of 0...1 (Spectrum), Hydra's voice while it speaks and the mic while a take listens,
//   sent at most 30 times a second (BandPacer).
import Accelerate
import AVFoundation
import Foundation

/// 24 log-spaced bands from 80 Hz to 8 kHz (or just under half the rate), each the loudest bin in it, in dBFS mapped
/// from -70 dB (0) to -10 dB (1). A 1024-sample Hann window over the newest samples.
enum Spectrum {
    static let count = 24, size = 1024, floorDb: Float = -70, topDb: Float = -10
    private static let log2n = vDSP_Length(10)
    private static let setup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2))!
    private static let window: [Float] = {
        var w = [Float](repeating: 0, count: size)
        vDSP_hann_window(&w, vDSP_Length(size), Int32(vDSP_HANN_DENORM))
        return w
    }()

    static func bands(_ x: UnsafePointer<Float>, count n: Int, rate: Double) -> [Float] {
        var buf = [Float](repeating: 0, count: size)
        let m = min(n, size)
        for i in 0 ..< m { buf[size - m + i] = x[n - m + i] }
        vDSP_vmul(buf, 1, window, 1, &buf, 1, vDSP_Length(size))
        let half = size / 2
        var re = [Float](repeating: 0, count: half), im = [Float](repeating: 0, count: half), power = [Float](repeating: 0, count: half)
        re.withUnsafeMutableBufferPointer { rp in
            im.withUnsafeMutableBufferPointer { ip in
                var sc = DSPSplitComplex(realp: rp.baseAddress!, imagp: ip.baseAddress!)
                buf.withUnsafeBufferPointer { bp in
                    bp.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: half) { vDSP_ctoz($0, 2, &sc, 1, vDSP_Length(half)) }
                }
                vDSP_fft_zrip(setup, &sc, 1, log2n, FFTDirection(FFT_FORWARD))
                sc.imagp[0] = 0 // the packed Nyquist term
                vDSP_zvmags(&sc, 1, &power, 1, vDSP_Length(half))
            }
        }
        // A sine of amplitude A peaks at (A * size / 2)^2 here (Hann sums to size / 2, zrip doubles).
        let full = Float(size / 2) * Float(size / 2)
        let lo = 80.0, hi = min(8000.0, rate / 2 * 0.95)
        var out = [Float](repeating: 0, count: count)
        for k in 0 ..< count {
            let f0 = lo * pow(hi / lo, Double(k) / Double(count)), f1 = lo * pow(hi / lo, Double(k + 1) / Double(count))
            let b0 = max(1, Int(f0 / rate * Double(size))), b1 = min(half, max(b0 + 1, Int((f1 / rate * Double(size)).rounded(.up))))
            var peak: Float = 0
            for b in b0 ..< b1 { peak = max(peak, power[b]) }
            let db = 10 * log10(peak / full + 1e-20)
            out[k] = min(1, max(0, (db - floorDb) / (topDb - floorDb)))
        }
        return out
    }
    static func bands(_ x: [Float], rate: Double) -> [Float] { x.withUnsafeBufferPointer { bands($0.baseAddress!, count: x.count, rate: rate) } }
}

/// At most 30 sends a second.
struct BandPacer {
    private var last = -1.0
    static let gap = 1.0 / 30
    mutating func ready(_ now: Double) -> Bool { if now - last >= Self.gap - 1e-6 { last = now; return true }; return false }
}

/// Voice processing ducks other audio the least the SDK allows (it can't be off on macOS); Hydra's own voice is in that
/// engine (W5 contract 6).
enum Ducking {
    @available(macOS 14, *)
    static var configuration: AVAudioVoiceProcessingOtherAudioDuckingConfiguration { .init(enableAdvancedDucking: false, duckingLevel: .min) }
}

enum Resample {
    /// 16-bit little-endian mono PCM as samples in -1...1.
    static func int16(_ d: Data) -> [Float] {
        let n = d.count / 2
        var out = [Float](repeating: 0, count: n)
        d.withUnsafeBytes { raw in
            for i in 0 ..< n { out[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: 2 * i, as: Int16.self))) / 32768 }
        }
        return out
    }
    /// Linear interpolation to another rate (22.05 kHz Mac voice to the player's 44.1 kHz).
    static func linear(_ x: [Float], from: Double, to: Double) -> [Float] {
        guard from != to, from > 0, to > 0, x.count > 1 else { return x }
        let n = Int((Double(x.count) * to / from).rounded())
        var out = [Float](repeating: 0, count: n)
        for i in 0 ..< n {
            let t = Double(i) * from / to, j = Int(t), f = Float(t - Double(j))
            out[i] = j + 1 < x.count ? x[j] * (1 - f) + x[j + 1] * f : x[x.count - 1]
        }
        return out
    }
}

/// Marks in what plays (an ask's question, W5): each is due once every buffer scheduled before it has played, never on
/// a guess from how long it should take. reset() when the queue is dropped (a stop, a new reply): those never play.
struct PlayMarks {
    private(set) var scheduled = 0, played = 0
    private var marks: [(String, Int)] = []
    mutating func reset() { scheduled = 0; played = 0; marks = [] }
    mutating func schedule() { scheduled += 1 }
    /// A mark after what is scheduled now: returned at once when all of that has already played, else kept.
    mutating func add(_ m: String) -> String? {
        if played >= scheduled { return m }
        marks.append((m, scheduled))
        return nil
    }
    /// One buffer played: the marks now due, in order.
    mutating func playedOne() -> [String] {
        played += 1
        let due = marks.filter { $0.1 <= played }.map { $0.0 }
        marks.removeAll { $0.1 <= played }
        return due
    }
}

/// Output frames that could say the wake name. The player cursor follows rendered frames, so PCM queued far ahead
/// cannot suppress interruption to the audio playing now. Keep a short acoustic tail after risky PCM drains.
struct PlaybackEcho {
    static let tail = 0.65
    static let lookAhead = 0.05
    private var risks: [Range<Int64>] = []
    private var end: Int64 = 0
    private var tailUntil = -Double.infinity

    mutating func append(frames: Int64, risk: Bool) -> Int64 {
        let start = end
        end += frames
        if risk { risks.append(start ..< end) }
        return end
    }

    mutating func played(through frame: Int64, risk: Bool, now: Double) {
        risks.removeAll { $0.upperBound <= frame }
        if risk { tailUntil = max(tailUntil, now + Self.tail) }
    }

    func blocks(at frame: Int64?, now: Double, rate: Double, outputLatency: Double = 0) -> Bool {
        if now < tailUntil { return true }
        guard let frame else { return !risks.isEmpty }
        let lag = Int64((Self.tail + max(0, outputLatency)) * rate)
        let lead = Int64(Self.lookAhead * rate)
        return risks.contains { $0.lowerBound <= frame + lead && $0.upperBound > frame - lag }
    }

    /// A restart resets the player's sample clock. Keep any risk from the frame that could have been sounding.
    mutating func reset(wasRisky: Bool, now: Double) {
        if wasRisky { tailUntil = max(tailUntil, now + Self.tail) }
        risks.removeAll()
        end = 0
    }
}

/// The player. attach(engine) puts it in the barge-in mic's engine before that starts; otherwise play() makes an
/// output-only engine of its own. Main thread only.
final class HydraOut {
    static let rate = 44100.0
    private let format = AVAudioFormat(standardFormatWithSampleRate: HydraOut.rate, channels: 1)!
    private var player: AVAudioPlayerNode?
    private var host: AVAudioEngine?
    private var own: AVAudioEngine?
    private var current: String?
    private var cutID: String?
    var replyID: String? { current }
    var audible: Bool { busy && !paused && volume > 0 }
    var outputLatency: Double { host?.outputNode.presentationLatency ?? 0 }
    func accepts(_ id: String) -> Bool { id != cutID }
    private var generation = 0
    private(set) var pending = 0
    private(set) var paused = false
    var volume: Float = 1 { didSet { player?.volume = volume } }
    /// Audio is queued or sounding.
    var busy: Bool { pending > 0 }
    /// Playing on its own output-only engine (moving it into the mic's engine now would cut it off).
    var onOwnEngine: Bool { host != nil && host === own }
    var onBands: ([Float]) -> Void = { _ in }
    var onFail: (String) -> Void = { _ in }
    /// A mark of the reply playing now has played: (reply id, mark).
    var onPlayed: (String, String) -> Void = { _, _ in }
    private var marks = PlayMarks()
    private var echo = PlaybackEcho()

    func nameEchoBlocked(now: Double) -> Bool {
        let frame: AVAudioFramePosition? = player?.lastRenderTime.flatMap { time in
            // AVAudioEngine can publish an invalid timestamp before the first rendered buffer.
            guard time.isSampleTimeValid || time.isHostTimeValid,
                  let played = player?.playerTime(forNodeTime: time), played.isSampleTimeValid else { return nil }
            return played.sampleTime
        }
        return echo.blocks(at: frame, now: now, rate: HydraOut.rate, outputLatency: outputLatency)
    }

    private func resetEcho(now: Double) {
        let risky = nameEchoBlocked(now: now)
        echo.reset(wasRisky: risky, now: now)
    }

    func attach(_ eng: AVAudioEngine) {
        detach()
        let p = AVAudioPlayerNode()
        eng.attach(p)
        eng.connect(p, to: eng.mainMixerNode, format: format)
        p.volume = volume
        var pacer = BandPacer()
        let rate = eng.mainMixerNode.outputFormat(forBus: 0).sampleRate
        eng.mainMixerNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
            guard let ch = buffer.floatChannelData?[0], buffer.frameLength > 0, pacer.ready(uptime()) else { return }
            let b = Spectrum.bands(ch, count: Int(buffer.frameLength), rate: rate)
            DispatchQueue.main.async { if self?.busy == true { self?.onBands(b) } }
        }
        player = p; host = eng
    }

    /// Out of its engine (that engine is stopping): what was queued is dropped.
    func detach() {
        guard let eng = host else { return }
        generation += 1
        resetEcho(now: uptime())
        player?.stop()
        eng.mainMixerNode.removeTap(onBus: 0)
        if let p = player { eng.detach(p) }
        player = nil; host = nil
        let was = pending > 0
        pending = 0; current = nil; marks.reset()
        if eng === own { eng.stop(); own = nil }
        if was { onBands([Float](repeating: 0, count: Spectrum.count)) }
    }

    /// One chunk of a reply (id): a new id drops the last reply's audio first.
    func play(id: String, pcm: Data, rate: Double, nameEcho: Bool) {
        guard accepts(id) else { return }
        if id != current { stop(); current = id }
        if player == nil && !startOwn() { onFail("no output"); return }
        guard let p = player else { return }
        var f = Resample.int16(pcm)
        if rate != HydraOut.rate { f = Resample.linear(f, from: rate, to: HydraOut.rate) }
        guard !f.isEmpty, let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(f.count)) else { return }
        buf.frameLength = AVAudioFrameCount(f.count)
        f.withUnsafeBufferPointer { src in buf.floatChannelData![0].update(from: src.baseAddress!, count: f.count) }
        if pending == 0, p.isPlaying {
            // After an underrun the node clock can include silence that was never scheduled as PCM.
            // Start a new timeline before queuing the next buffer.
            p.stop()
            echo.reset(wasRisky: false, now: uptime())
        }
        pending += 1; marks.schedule()
        let through = echo.append(frames: Int64(f.count), risk: nameEcho)
        let gen = generation
        // Called once the buffer has really been played out (not just handed to the output), so a mark after it is
        // reported when it was heard.
        p.scheduleBuffer(buf, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.generation == gen else { return }
                self.pending = max(0, self.pending - 1)
                self.echo.played(through: through, risk: nameEcho, now: uptime())
                for m in self.marks.playedOne() { self.onPlayed(id, m) }
                if self.pending == 0 { self.idle() }
            }
        }
        if !paused && !hushed && !p.isPlaying { p.play() }
    }

    /// A mark after this reply's chunks so far (an ask's question): reported (onPlayed) once they have all played. A
    /// reply that was stopped or replaced never reports it.
    func mark(id: String, mark: String) {
        guard id == current else { return }
        if let m = marks.add(mark) { onPlayed(id, m) }
    }

    func cutCurrent() {
        if let current { cutID = current }
        stop()
    }

    func stop() {
        hushed = false
        guard pending > 0 || current != nil else { return }
        generation += 1
        resetEcho(now: uptime())
        player?.stop()
        pending = 0; current = nil; marks.reset()
        onBands([Float](repeating: 0, count: Spectrum.count))
        idle()
    }

    private(set) var hushed = false
    func hush(_ on: Bool) {
        guard hushed != on else { return }
        hushed = on
        guard let p = player, !paused else { return }
        if on { p.pause() } else if pending > 0 { p.play() }
    }

    func pause(_ on: Bool) {
        paused = on
        hushed = false
        guard let p = player else { return }
        if on { p.pause() } else if pending > 0 { p.play() }
    }

    private func startOwn() -> Bool {
        let eng = AVAudioEngine()
        own = eng
        attach(eng)
        do { eng.prepare(); try eng.start(); log("Hydra's voice: output only (no echo reference)"); return true }
        catch { log("Hydra's voice couldn't start: \(error)"); detach(); own = nil; return false }
    }

    /// Nothing left to play: the output-only engine goes after a moment (the next sentence usually comes first).
    private func idle() {
        onBands([Float](repeating: 0, count: Spectrum.count))
        guard own != nil else { return }
        let gen = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self, self.generation == gen, self.pending == 0, self.onOwnEngine else { return }
            self.detach()
        }
    }
}

// ---------- --test-bands and --test-ducking ----------
enum OutTest {
    static func check(_ name: String, _ ok: Bool, _ bad: inout Int) { print("\(ok ? "ok" : "FAIL") \(name)"); if !ok { bad += 1 } }
    static func sine(_ hz: Double, amp: Float, rate: Double, n: Int = 2048) -> [Float] { (0 ..< n).map { amp * Float(sin(2 * .pi * hz * Double($0) / rate)) } }

    static func namedCut(_ bad: inout Int) {
        let engine = AVAudioEngine(), player = HydraOut()
        var played: [String] = []
        player.onPlayed = { _, mark in played.append(mark) }
        let format = AVAudioFormat(standardFormatWithSampleRate: HydraOut.rate, channels: 1)!
        defer { player.detach(); engine.stop() }
        do {
            try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 1024)
            player.attach(engine)
            try engine.start()
        } catch {
            check("offline playback graph starts: \(error)", false, &bad)
            return
        }
        func rendersSound() -> Bool? {
            guard let rendered = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 512),
                  (try? engine.renderOffline(512, to: rendered)) == .success,
                  let samples = rendered.floatChannelData?[0] else { return nil }
            return UnsafeBufferPointer(start: samples, count: Int(rendered.frameLength)).contains { abs($0) > 0.005 }
        }
        let pcm = sine(220, amp: 0.05, rate: HydraOut.rate).map { Int16($0 * 32767).littleEndian }.withUnsafeBytes { Data($0) }
        player.play(id: "reply", pcm: pcm, rate: HydraOut.rate, nameEcho: false)
        player.play(id: "reply", pcm: pcm, rate: HydraOut.rate, nameEcho: false)
        player.mark(id: "reply", mark: "queued-approval")
        check("both buffers reach the native playback queue", player.pending == 2 && player.audible, &bad)

        var gate = BargeGate()
        let now = uptime()
        check("a cold clock permits known-safe PCM without throwing", !player.nameEchoBlocked(now: now), &bad)
        check("the current native audio buffer is sounding", rendersSound() == true, &bad)
        _ = gate.onset(now: now)
        let heard = gate.heard("Hydra.", now: now, generic: false, nameEcho: player.nameEchoBlocked(now: now), confirmed: true, standaloneName: true)
        check("an isolated name over safe native PCM qualifies for a cut", heard == .named, &bad)
        if heard == .named { player.cutCurrent() }
        player.play(id: "reply", pcm: pcm, rate: HydraOut.rate, nameEcho: false)
        player.mark(id: "reply", mark: "late-approval")
        check("the cut drops every queued buffer and rejects late chunks with that ID", player.pending == 0 && !player.audible && player.replyID == nil, &bad)
        check("the player renders silence immediately after the cut", rendersSound() == false, &bad)
        check("the cut drops queued and late marks for the interrupted approval", played.isEmpty, &bad)
        check("another reading of the same name cannot open a second take", gate.heard("Hydra.", now: now, generic: false, confirmed: true, standaloneName: true) == .none, &bad)

        player.play(id: "next", pcm: pcm, rate: HydraOut.rate, nameEcho: true)
        _ = gate.onset(now: now)
        check("the next reply cannot hear itself as the wake name",
              gate.heard("Hydra.", now: now, generic: false, nameEcho: player.nameEchoBlocked(now: now), confirmed: true, standaloneName: true) == .none && player.pending == 1, &bad)
    }

    static func bands() -> Int32 {
        var bad = 0
        for rate in [44100.0, 48000.0, 16000.0] {
            let r = Int(rate)
            let quiet = Spectrum.bands([Float](repeating: 0, count: 2048), rate: rate)
            check("\(r) Hz: 24 bands", quiet.count == 24, &bad)
            check("\(r) Hz: silence is all 0", quiet.allSatisfy { $0 < 0.01 }, &bad)
            let k = Spectrum.bands(sine(1000, amp: 0.5, rate: rate), rate: rate)
            let top = k.indices.max { k[$0] < k[$1] }!
            check("\(r) Hz: every band is 0...1", k.allSatisfy { $0 >= 0 && $0 <= 1 }, &bad)
            check("\(r) Hz: a 1 kHz tone peaks in its own band (\(top)) at \(String(format: "%.2f", k[top]))", k[top] > 0.8 && abs(Double(top) - expected(1000, rate: rate)) <= 1, &bad)
            check("\(r) Hz: far bands stay low (\(String(format: "%.2f", k[0])), \(String(format: "%.2f", k[23])))", k[0] < 0.3 && k[23] < 0.3, &bad)
            let low = Spectrum.bands(sine(200, amp: 0.5, rate: rate), rate: rate)
            let lowTop = low.indices.max { low[$0] < low[$1] }!
            check("\(r) Hz: a 200 Hz tone peaks lower (\(lowTop) < \(top))", lowTop < top, &bad)
            let soft = Spectrum.bands(sine(1000, amp: 0.005, rate: rate), rate: rate)
            check("\(r) Hz: a quieter tone is lower (\(String(format: "%.2f", soft[top])) < \(String(format: "%.2f", k[top])))", soft[top] < k[top] - 0.3 && soft[top] > 0, &bad)
            let both = zip(sine(200, amp: 0.3, rate: rate), sine(3000, amp: 0.3, rate: rate)).map { $0 + $1 }
            let b = Spectrum.bands(both, rate: rate)
            check("\(r) Hz: two tones make two spikes", b[lowTop] > 0.7 && b[Int(expected(3000, rate: rate))] > 0.7 && b[Int(expected(1000, rate: rate))] < 0.5, &bad)
        }
        var p = BandPacer()
        let sent = stride(from: 0.0, to: 1.0, by: 0.005).filter { p.ready($0) }.count
        check("at most 30 sends a second (\(sent))", sent <= 30 && sent >= 28, &bad)
        let up = Resample.linear([0, 1, 0, -1], from: 22050, to: 44100)
        check("22.05 kHz doubles to 44.1 kHz (\(up.count))", up.count == 8 && abs(up[1] - 0.5) < 1e-6, &bad)
        // An ask's mark is due only once every buffer before it has played; one with nothing left to play, at once.
        var m = PlayMarks()
        check("a mark with nothing queued is due at once", m.add("q0") == "q0", &bad)
        m.schedule(); m.schedule()
        check("a mark after two buffers waits", m.add("q1") == nil, &bad)
        m.schedule()
        check("not due after the first buffer", m.playedOne().isEmpty, &bad)
        check("due once the second has played", m.playedOne() == ["q1"], &bad)
        check("never again", m.playedOne().isEmpty, &bad)
        m.schedule(); _ = m.add("q2"); m.reset()
        check("a stopped reply's mark is dropped", m.playedOne().isEmpty && m.add("q3") == "q3", &bad)
        // All buffers are queued before the introduction sounds. Use the same sample clock as HydraOut.
        var timeline = PlaybackEcho()
        _ = timeline.append(frames: 10_000, risk: false)
        let spokenNameEnd = timeline.append(frames: 1_000, risk: true)
        _ = timeline.append(frames: 20_000, risk: false)
        let canInterrupt: (Int64, Double) -> Bool = { frame, now in
            var gate = BargeGate()
            _ = gate.onset(now: now - 0.1)
            return gate.heard("Hydra, open Finder", now: now, generic: false,
                              nameEcho: timeline.blocks(at: frame, now: now, rate: 1000)) == .named
        }
        check("a queued mention does not block the long introduction", canInterrupt(5_000, 5), &bad)
        check("Hydra cannot wake itself in the sounding name buffer", !canInterrupt(10_400, 10.4), &bad)
        timeline.played(through: spokenNameEnd, risk: true, now: 11)
        check("the acoustic tail rejects a delayed pickup of the name", !canInterrupt(11_500, 11.5), &bad)
        check("the owner can interrupt the unrelated conclusion", canInterrupt(13_000, 13), &bad)
        let pcm = Data([0x00, 0x80, 0xff, 0x7f, 0x00, 0x00])
        let s = Resample.int16(pcm)
        check("16-bit PCM reads as -1...1", s.count == 3 && s[0] == -1 && abs(s[1] - 32767 / 32768) < 1e-6 && s[2] == 0, &bad)
        namedCut(&bad)
        return bad == 0 ? 0 : 1
    }
    /// The band a frequency falls in.
    static func expected(_ hz: Double, rate: Double) -> Double {
        let lo = 80.0, hi = min(8000.0, rate / 2 * 0.95)
        return floor(log(hz / lo) / log(hi / lo) * Double(Spectrum.count))
    }

    static func ducking() -> Int32 {
        var bad = 0
        if #available(macOS 14, *) {
            let c = Ducking.configuration
            check("voice processing doesn't use advanced ducking", c.enableAdvancedDucking.boolValue == false, &bad)
            check("voice processing ducks other audio the least it can", c.duckingLevel == .min, &bad)
        } else { print("ok ducking: before macOS 14 voice processing isn't used") }
        // Without a named or generic interruption route the output uses no voice processing.
        check("interrupting by talking is off by default", Voice.bargeDefault == false, &bad)
        check("without an interrupt route, a reply does not open the mic with voice processing",
              Voice.echoAtPlay(macOS14: true, busy: false, bargeWanted: false, bargeBroken: false, asleep: false, phase: "idle", test: false,
                               echoNow: false, micAllowed: true, echoFails: 0, echoAllowed: true) != nil, &bad)
        check("without an interrupt route, an output-only reply does not change the mic",
              !Voice.echoWanted(barge: false, speaking: true, spokeAgo: 0, take: false, echoNow: false, ownEngineBusy: false), &bad)
        check("native speech can open the echo reference with permission",
              Voice.echoAtPlay(macOS14: true, busy: false, bargeWanted: true, bargeBroken: false, asleep: false, phase: "idle", test: false,
                               echoNow: false, micAllowed: true, echoFails: 0, echoAllowed: true) == nil, &bad)
        check("denied permission and sleeping both leave playback output-only",
              [false, true].allSatisfy { asleep in
                  Voice.echoAtPlay(macOS14: true, busy: false, bargeWanted: true, bargeBroken: false, asleep: asleep, phase: "idle", test: false,
                                   echoNow: false, micAllowed: asleep, echoFails: 0, echoAllowed: true) != nil
              }, &bad)
        return bad == 0 ? 0 : 1
    }
}
