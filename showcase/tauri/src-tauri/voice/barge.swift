// Hands-free triggers for Hydra (macOS), all on this Mac: nothing is recognised or sent until a take starts.
// - Awake: a double clap starts a take (like the talk keys), and so does the key phrase ("Hey Hydra").
// - Asleep: a double clap, a tap on the orb or the key phrase wakes it (W5 contract 4: "Yes, phrase wakes it"); the
//   phrase's take goes on at once.
// - While Hydra speaks: the owner talking over it (barge-in, once the recogniser has his words: BargeGate) or a clean
//   double clap stops the speech and starts a take.
//   The one mic (mic.swift) runs with macOS voice processing (echo cancellation) while interrupting is on, so Hydra's
//   own voice from the speakers is taken out, and a talk needs a sustained rise over the room for 200 ms, not one loud
//   frame. The talk detector is one more consumer of that mic, added while Hydra speaks.
import AVFoundation
import Foundation

enum Trigger {
    enum Event { case clap, phrase, voice }
    enum Act: Equatable { case wake, take, none }
    /// What a heard trigger does. clapTalk, phrase, barge: the panel's switches.
    static func decide(_ e: Event, asleep: Bool, speaking: Bool, clapTalk: Bool, phrase: Bool, barge: Bool) -> Act {
        if asleep { return e == .clap ? .wake : e == .phrase && phrase ? .take : .none }
        switch e {
        case .clap: return clapTalk || (speaking && barge) ? .take : .none
        case .phrase: return phrase ? .take : .none
        case .voice: return speaking && barge ? .take : .none
        }
    }
}

/// Someone starting to talk, from the mic's energy alone (no words), in 10 ms frames. The "bed" follows the loudest
/// recent sound: Hydra's own voice as it is left after echo cancellation, which starts before this listens (it runs
/// only while Hydra speaks) and is learned in the first half second. It rises at most 1 dB a frame and sinks 2 dB a
/// second, so the next sentence of Hydra's doesn't count as someone new. A talk: 15 of the last 25 frames at least 9 dB
/// over the bed (so not one loud frame, and a gap between syllables doesn't reset it). Fires once, then rests a second.
final class SpeechOnset {
    let rate: Double
    private let hop: Int
    private var frame: [Float] = []
    private var bed = -120.0 // dB
    private var recent: [Bool] = [], rest = 0, frames = 0
    static let rise = 9.0, window = 25, needed = 15, learnFrames = 50, floorDb = -60.0
    static let hushWindow = 9, hushNeeded = 7
    private let span: Int, enough: Int

    init(rate: Double, window: Int = SpeechOnset.window, needed: Int = SpeechOnset.needed) { span = window; enough = needed; self.rate = rate; hop = max(64, Int(rate / 100)); frame.reserveCapacity(hop) }

    /// Mono samples (-1...1). True at the moment a talk is confirmed.
    func feed(_ samples: UnsafePointer<Float>, count: Int) -> Bool {
        var fired = false
        for i in 0 ..< count {
            frame.append(samples[i])
            if frame.count == hop { if step() { fired = true }; frame.removeAll(keepingCapacity: true) }
        }
        return fired
    }
    func feed(_ samples: [Float]) -> Bool { samples.withUnsafeBufferPointer { feed($0.baseAddress!, count: $0.count) } }

    private func step() -> Bool {
        var e: Float = 0
        for x in frame { e += x * x }
        let db = max(-120, 10 * log10(Double(e) / Double(hop) + 1e-12))
        frames += 1
        if frames <= Self.learnFrames { bed = max(bed - 0.02, db); return false }
        let loud = db > max(bed + Self.rise, Self.floorDb)
        if !loud { bed = db > bed ? min(db, bed + 1) : bed - 0.02 }
        recent.append(loud)
        if recent.count > span { recent.removeFirst() }
        if rest > 0 { rest -= 1; return false }
        if recent.filter({ $0 }).count >= enough { recent.removeAll(); rest = 100; return true }
        return false
    }
}

/// The local recogniser can hear a named interruption over playback. The optional broader barge mode can
/// accept other words too. A click, cough or filler never qualifies as either.
struct BargeGate {
    enum Act: Equatable { case none, check, take, named, drop, sleep }
    enum Route {
        case duplex, outputOnly, overlay

        init?(echoCancellation: Bool, outputOnly: Bool) {
            if outputOnly { self = .outputOnly }
            else if echoCancellation { self = .duplex }
            else { return nil }
        }

        var separate: Bool { self != .duplex }

        func allowsGeneric(_ on: Bool) -> Bool { self == .duplex && on }

        func retainsRecognizer(call: Bool, interrupt: Bool, echoCancelled: Bool, echoRisk: Bool, hasWords: Bool) -> Bool {
            call && allowsGeneric(interrupt) && echoCancelled && !echoRisk && !hasWords
        }
    }
    static let window = 3.0, named = 0.35
    static let fillers: Set<String> = ["um", "uh", "uhh", "umm", "hmm", "hm", "mm", "mmm", "mhm", "ah", "oh", "er", "erm", "huh", "eh"]
    static let stopWords: Set<String> = ["stop", "wait", "pause", "cancel", "enough", "quiet", "hold", "shush", "nevermind"]
    private(set) var since: Double?
    private var pending: (at: Double, act: Act)?
    var checking: Bool { since != nil }
    static func realWords(_ text: String) -> [String] {
        Spoken.words(text).map(\.word).filter { w in w.contains(where: \.isLetter) && !fillers.contains(w) }
    }
    static func enough(_ text: String) -> Bool { realWords(text).count >= 1 }

    mutating func onset(now: Double) -> Act { guard since == nil else { return .none }; since = now; pending = nil; return .check }

    mutating func heard(_ text: String, now: Double, strict: Bool = false, generic: Bool = true, nameEcho: Bool = false, confirmed: Bool = false, standaloneName: Bool = false) -> Act {
        guard since != nil else { return .none }
        if standaloneName {
            // Even a punctuated provisional reading can change from "Hydra." to "Hydraulic."
            guard confirmed, !nameEcho, WakeWord.standaloneInterruption(text) else { pending = nil; return .none }
            end()
            return .named
        }
        let name = WakeWord.interruption(text)
        // Rejected named echo never falls through to the optional any-word trigger.
        if name != nil && nameEcho { pending = nil; return .none }
        if (generic || name != nil) && SleepWord.heard(in: text, strict: strict) { end(); return .sleep }
        if let name {
            // An unpunctuated final word can still grow ("Hydra" → "hydraulic"). The same recogniser keeps its audio.
            if !confirmed, name.rest.isEmpty, WakeWord.endsOpen(text) { return wait(.named, now: now) }
            end()
            return .named
        }
        guard generic, Self.enough(text) else { pending = nil; return .none }
        if !confirmed, WakeWord.endsOpen(text), WakeWord.match(text)?.isEmpty == true || WakeWord.interruptionGreeting(text) {
            return wait(.take, now: now)
        }
        end()
        return .take
    }

    private mutating func wait(_ act: Act, now: Double) -> Act {
        if pending?.act != act { pending = (now, act) }
        return .none
    }

    mutating func tick(now: Double, nameEcho: Bool = false) -> Act {
        if nameEcho, pending?.act == .named { pending = nil }
        if let pending {
            if now - pending.at >= Self.named { end(); return pending.act }
            if pending.act == .named { return .none }
        }
        guard let t = since, now - t >= Self.window else { return .none }
        end()
        return .drop
    }
    mutating func end() { since = nil; pending = nil }
    mutating func rearm(now: Double) { since = now; pending = nil }
}

extension BargeGate {
    static func testNamedPlayback(_ check: (String, Bool) -> Void) {
        let outputOnly = Route(echoCancellation: false, outputOnly: true)
        check("native output-only and tracked WebView playback permit only the guarded name", outputOnly == .outputOnly && outputOnly?.allowsGeneric(true) == false && !Route.overlay.allowsGeneric(true))
        check("unreferenced output never opens the check", Route(echoCancellation: false, outputOnly: false) == nil)
        check("duplex processing preserves optional broader talk-over", Route(echoCancellation: true, outputOnly: false)?.allowsGeneric(true) == true)

        var bare = BargeGate()
        _ = bare.onset(now: 0)
        _ = bare.heard("Hydra", now: 2.8, generic: false)
        check("a bare name crossing the three-second check boundary is allowed to settle", bare.tick(now: 3.02) == .none && bare.tick(now: 3.16) == .named)
        check("one name cuts one reply", bare.heard("Hydra.", now: 3.2, generic: false, standaloneName: true) == .none)

        _ = bare.onset(now: 5)
        check("the same name from risky or unknown playback never cuts it", bare.heard("Hydra.", now: 5.4, generic: false, nameEcho: true, confirmed: true, standaloneName: true) == .none)
        _ = bare.heard("Hydra", now: 5.7, generic: false)
        check("a risky buffer starting during recognition cancels the pending name", bare.tick(now: 6.1, nameEcho: true) == .none)
        for line in ["Yes.", "Hydraulic.", "Hydra's notes.", "This is Hydra.", "Hydra, yes.", "Hydra, sleep."] {
            check("uncancelled playback cannot pass through \"\(line)\"", bare.heard(line, now: 6.2, generic: false, confirmed: true, standaloneName: true) == .none)
        }
        check("an uncancelled partial name stays tentative regardless of ASR lag",
              bare.heard("Hydra", now: 6.25, generic: false, standaloneName: true) == .none && bare.tick(now: 6.7) == .none)
        check("provisional punctuation cannot confirm a name that becomes hydraulic",
              bare.heard("Hydra.", now: 6.71, generic: false, standaloneName: true) == .none &&
              bare.heard("Hydraulic.", now: 6.73, generic: false, confirmed: true, standaloneName: true) == .none)
        check("an explicit final bare reading cuts even without punctuation", bare.heard("Hydra", now: 6.75, generic: false, confirmed: true, standaloneName: true) == .named)
        _ = bare.onset(now: 6.8)
        let mixed = "Here's the summary. Hydra. Next item."
        check("a bare name with surrounding playback is still rejected when the playback says the name",
              bare.heard(mixed, now: 6.9, generic: false, nameEcho: true, confirmed: true, standaloneName: true) == .none)
        check("a bare name can be heard among completed sentences from known-safe playback",
              bare.heard(mixed, now: 7, generic: false, confirmed: true, standaloneName: true) == .named)
        _ = bare.onset(now: 7.05)
        check("Yo Hydra also qualifies as an isolated address",
              bare.heard("Yo Hydra.", now: 7.06, generic: false, confirmed: true, standaloneName: true) == .named)
        _ = bare.onset(now: 7.1)
        check("the same start can interrupt with a follow-up in duplex mode", bare.heard("Hydra, open Finder", now: 7.2, generic: false) == .named)
    }

    /// The decisions Voice makes while Hydra speaks, on samples alone, the recogniser stubbed by `heard` (what it would
    /// have written so far): for --bench-claps and --test-triggers. Talk detection runs only with echo cancellation
    /// (Voice.syncMic) and its onset only opens a check; the clap detector runs with Hydra's speaking rules. True once
    /// Hydra is interrupted.
    static func interrupter(rate: Double, sensitivity: Double, echo: Bool) -> (_ chunk: [Float], _ now: Double, _ heard: String) -> Bool {
        let talk = SpeechOnset(rate: rate), clap = ClapDetector(rate: rate, sensitivity: sensitivity)
        clap.guarded = !echo; clap.speaking = true
        if let t = ClapBench.trace { clap.onCandidate = { t(String(format: "%.2f ", clap.now) + $0) } }
        var gate = BargeGate()
        return { chunk, now, heard in
            if echo, talk.feed(chunk) { _ = gate.onset(now: now) }
            let h = gate.heard(heard, now: now)
            if h == .take || h == .named || h == .sleep { return true }
            let timed = gate.tick(now: now)
            if timed == .take || timed == .named { return true }
            return clap.feed(chunk)
        }
    }
}

// ---------- --test-triggers: the decisions, and the talk detector on made-up sound ----------
struct CallInput {
    private var lastEscape: Double?
    private var held = false
    private var count: UInt32?

    mutating func changed(_ value: UInt32) -> Bool {
        defer { count = value }
        return count.map { $0 != value } ?? false
    }

    // Freefall safety/killswitch.py uses two key downs within one second.
    mutating func stop(escape: Bool, at now: Double) -> Bool {
        defer { held = escape }
        guard escape && !held else { return false }
        if let last = lastEscape, (0...1).contains(now - last) {
            lastEscape = nil
            return true
        }
        lastEscape = now
        return false
    }
}

enum TriggerTest {
    static func run() -> Int32 {
        var bad = 0
        func check(_ name: String, _ ok: Bool) { print("\(ok ? "ok" : "FAIL") \(name)"); if !ok { bad += 1 } }
        for route in [BargeGate.Route.duplex, .overlay, .outputOnly] {
            let keep = route.retainsRecognizer
            check("only a duplex call keeps pending words as playback drains", keep(true,true,true,false,false) == (route == .duplex))
            check("no handoff outside the call or after interruption was disabled", !keep(false,true,true,false,false) && !keep(true,false,true,false,false))
            check("no echo, rejected words or device change crosses a handoff", !keep(true,true,false,false,false) && !keep(true,true,true,true,false) && !keep(true,true,true,false,true))
        }
        var input = CallInput()
        check("first sample ignores movement before the call", !input.changed(90))
        check("only new input pauses work", input.changed(91) && !input.changed(91))
        check("holding Escape does not stop", !input.stop(escape:true, at:0) && !input.stop(escape:true, at:0.2))
        check("late second Escape rearms", !input.stop(escape:false, at:0.3) && !input.stop(escape:true, at:1.5))
        check("double Escape stops at the inclusive boundary", !input.stop(escape:false, at:1.6) && input.stop(escape:true, at:2.5))
        check("the stop consumes the pair", !input.stop(escape:false, at:2.6) && !input.stop(escape:true, at:2.7))
        let d = { (e: Trigger.Event, asleep: Bool, speaking: Bool) in Trigger.decide(e, asleep: asleep, speaking: speaking, clapTalk: true, phrase: true, barge: true) }
        check("clap while awake starts a take", d(.clap, false, false) == .take)
        check("phrase while awake starts a take", d(.phrase, false, false) == .take)
        check("phrase while asleep wakes it and opens a take", d(.phrase, true, false) == .take)
        check("phrase off: the phrase while asleep does nothing", Trigger.decide(.phrase, asleep: true, speaking: false, clapTalk: true, phrase: false, barge: true) == .none)
        // W5 contract 4: the cursor visualizer only for a keyboard-shortcut take.
        check("the cursor shows a take from the talk keys", Voice.cursorShows(via: "keys"))
        for via in ["phrase", "clap", "tap", "barge", "listen", "pointer", "idle"] { check("the cursor never shows a \(via) take", !Voice.cursorShows(via: via)) }
        check("wake listening is held only while Hydra speaks (thinking: the phrase adds on)", Voice.wakeHeld(hold: true, speaking: true) && !Voice.wakeHeld(hold: true, speaking: false) && !Voice.wakeHeld(hold: false, speaking: true))
        check("clap while asleep wakes", d(.clap, true, false) == .wake)
        check("talking over Hydra starts a take (and the take stops the speech)", d(.voice, false, true) == .take)
        check("a clap while Hydra speaks starts a take", d(.clap, false, true) == .take)
        check("a talk-over take does not swallow a double clap", Voice.clapMayTake(phase: .handsFree, via: "barge") && Voice.clapMayTake(phase: .barge, via: "") && Voice.clapMayTake(phase: .idle, via: "") && Voice.clapMayTake(phase: .wake, via: ""))
        check("a one-word take still wakes", Voice.clapHandoff(asleep: true, speaking: false, clapTalk: false, barge: true, phase: .handsFree, via: "barge") == .wake)
        check("a clap while Hydra speaks interrupts, even with that one-word take open", Voice.clapHandoff(asleep: false, speaking: true, clapTalk: true, barge: true, phase: .handsFree, via: "barge") == .interrupt)
        check("a clap while Hydra speaks interrupts from idle", Voice.clapHandoff(asleep: false, speaking: true, clapTalk: false, barge: true, phase: .idle, via: "") == .interrupt)
        check("a clap while idle listens", Voice.clapHandoff(asleep: false, speaking: false, clapTalk: true, barge: true, phase: .idle, via: "") == .listen)
        check("the owner's own take is not replaced by the handoff", Voice.clapHandoff(asleep: false, speaking: false, clapTalk: true, barge: true, phase: .handsFree, via: "keys") == .drop)
        check("a take the owner opened is not replaced by a clap", !Voice.clapMayTake(phase: .handsFree, via: "keys") && !Voice.clapMayTake(phase: .handsFree, via: "phrase") && !Voice.clapMayTake(phase: .handsFree, via: "wake") && !Voice.clapMayTake(phase: .holding, via: "keys"))
        check("the chime hides the room only while it plays", Voice.chimeCovers(quietEmpty: true, via: "wake", now: 1.0, cueUntil: 1.2) && Voice.chimeCovers(quietEmpty: false, via: "clap", now: 1.0, cueUntil: 1.2) && !Voice.chimeCovers(quietEmpty: true, via: "wake", now: 1.3, cueUntil: 1.2) && !Voice.chimeCovers(quietEmpty: false, via: "listen", now: 1.0, cueUntil: 5))
        check("talking while Hydra is quiet does nothing (the key phrase is for that)", d(.voice, false, false) == .none)
        check("talking while asleep does nothing", d(.voice, true, true) == .none)
        check("clap-to-talk off: a clap while awake and quiet does nothing", Trigger.decide(.clap, asleep: false, speaking: false, clapTalk: false, phrase: true, barge: true) == .none)
        check("key phrase off: the phrase does nothing", Trigger.decide(.phrase, asleep: false, speaking: false, clapTalk: true, phrase: false, barge: true) == .none)
        check("interrupt off: talking over Hydra does nothing", Trigger.decide(.voice, asleep: false, speaking: true, clapTalk: true, phrase: true, barge: false) == .none)
        // The start order: the mic a stuck default can't open ('!dev') falls through to the next one, as a take does.
        var tried = [AudioDeviceID?]()
        let got = InputDevice.firstOpening(InputDevice.tries(picked: nil, current: 3, builtIn: 4)) { d -> AudioDeviceID? in tried.append(d); return d == nil ? nil : d }
        check("the mic tries the next one when the system's choice fails", got == 3 && tried == [nil, 3])
        check("a picked mic is the only one it tries", InputDevice.firstOpening(InputDevice.tries(picked: 7, current: 3, builtIn: 4)) { d -> AudioDeviceID? in d == 7 ? nil : d } == nil)
        // An ask's cancel closes only the take the ask opened; Esc, Stop and sleep close any take.
        check("an ask's cancel closes the ask's take", Voice.cancels(onlyAsk: true, askTake: true))
        check("an ask's cancel never closes the owner's take", !Voice.cancels(onlyAsk: true, askTake: false))
        check("a plain cancel closes any take", Voice.cancels(onlyAsk: false, askTake: false) && Voice.cancels(onlyAsk: false, askTake: true))
        check("clap-to-talk off still wakes from sleep", Trigger.decide(.clap, asleep: true, speaking: false, clapTalk: false, phrase: false, barge: false) == .wake)

        // The talk detector. "Playback" is Hydra's voice as it reaches the mic after echo cancellation (about 25 dB
        // down, with its own ups and downs); "voice" is the owner starting to talk, close to the mic.
        for rate in [48000.0, 16000.0] {
            var rng = ClapTest.Rng(s: 11)
            func onsetAt(_ buf: [Float]) -> Double? {
                let det = SpeechOnset(rate: rate)
                var i = 0
                while i < buf.count { let j = min(buf.count, i + 512); if det.feed(Array(buf[i ..< j])) { return Double(j) / rate }; i = j }
                return nil
            }
            func playback(_ secs: Double, level: Float) -> [Float] {
                var b = ClapTest.room(secs, rate: rate, rng: &rng)
                ClapTest.speech(&b, from: 0, to: secs, rate: rate, rng: &rng, level: level)
                return b
            }
            let r = Int(rate)
            check("\(r) Hz: a quiet room never fires", onsetAt(ClapTest.room(6, rate: rate, rng: &rng)) == nil)
            check("\(r) Hz: Hydra's voice from the speakers (after echo cancellation) never fires", onsetAt(playback(8, level: 0.02)) == nil)
            check("\(r) Hz: even with echo left louder than usual", onsetAt(playback(8, level: 0.05)) == nil)
            var click = playback(4, level: 0.02)
            ClapTest.clap(&click, at: 2.0, rate: rate, peak: 0.8, rng: &rng)
            check("\(r) Hz: one loud knock while Hydra speaks never fires", onsetAt(click) == nil)
            var talk = playback(6, level: 0.02)
            var voice = [Float](repeating: 0, count: talk.count)
            ClapTest.speech(&voice, from: 3.0, to: 5.5, rate: rate, rng: &rng, level: 0.3)
            for i in 0 ..< talk.count { talk[i] += voice[i] }
            let at = onsetAt(talk)
            check("\(r) Hz: the owner talking over Hydra fires within 300 ms (\(at.map { String(format: "%.0f ms", ($0 - 3.0) * 1000) } ?? "never"))", at.map { $0 >= 3.0 && $0 - 3.0 <= 0.3 } ?? false)
            // Build 4 C7, end to end with the recogniser stubbed: what stops Hydra while it speaks (echo cancelled).
            func stops(_ buf: [Float], _ words: [(Double, String)], echo: Bool = true, k: Double = 0.8) -> Double? {
                let f = BargeGate.interrupter(rate: rate, sensitivity: k, echo: echo)
                var i = 0
                while i < buf.count {
                    let j = min(buf.count, i + 512), now = Double(j) / rate
                    if f(Array(buf[i ..< j]), now, words.last { $0.0 <= now }?.1 ?? "") { return now }
                    i = j
                }
                return nil
            }
            var fan = playback(8, level: 0.02); ClapTest.fan(&fan, from: 0.5, to: 7.5, rate: rate, level: 0.004, rng: &rng)
            check("\(r) Hz: a fan spinning up while Hydra speaks never stops it (the recogniser hears \"Hmm.\")", stops(fan, [(1, "Hmm.")]) == nil)
            var keys = playback(8, level: 0.02)
            for t in stride(from: 0.8, to: 7.5, by: 0.21) { ClapTest.key(&keys, at: t, rate: rate, peak: 0.06, rng: &rng) }
            check("\(r) Hz: typing while Hydra speaks never stops it", stops(keys, []) == nil)
            var cough = playback(6, level: 0.02); ClapTest.speech(&cough, from: 3.0, to: 3.5, rate: rate, rng: &rng, level: 0.3)
            check("\(r) Hz: a sound that makes one filler (\"Uh.\") never stops it", stops(cough, [(3.4, "Uh.")]) == nil)
            let saidThe = stops(cough, [(3.4, "the")])
            check("\(r) Hz: one real word (\"the\") stops it (\(saidThe.map { String(format: "%.2f s", $0 - 3.0) } ?? "never"))", saidThe.map { $0 >= 3.4 && $0 < 3.6 } ?? false)
            for word in ["Wait.", "Stop", "Hold on"] {
                var said = playback(6, level: 0.02); ClapTest.speech(&said, from: 3.0, to: 3.5, rate: rate, rng: &rng, level: 0.3)
                let at = stops(said, [(3.45, word)])
                check("\(r) Hz: \"\(word)\" said over Hydra stops it once heard (\(at.map { String(format: "%.2f s", $0 - 3.0) } ?? "never"))", at.map { $0 >= 3.45 && $0 < 3.6 } ?? false)
            }
            var two = playback(6, level: 0.02); ClapTest.speech(&two, from: 3.0, to: 4.2, rate: rate, rng: &rng, level: 0.3)
            let oneWord = stops(two, [(3.4, "Can"), (3.8, "Can you")])
            check("\(r) Hz: one real word stops it, without a second word or the wake phrase", oneWord.map { $0 >= 3.4 && $0 < 3.8 } ?? false)
        }
        // The gate by itself.
        var g = BargeGate()
        check("an onset opens a check", g.onset(now: 0) == .check && g.checking)
        check("a second onset while checking does nothing", g.onset(now: 0.5) == .none)
        check("fillers aren't words", g.heard("Hmm, uh", now: 1) == .none && BargeGate.realWords("Um, uh, hmm.").isEmpty)
        check("too few words in 3 s: the check ends, Hydra goes on", g.tick(now: 2.9) == .none && g.tick(now: 3.0) == .drop && !g.checking)
        check("heard words count only in a check", g.heard("wait wait", now: 3.1) == .none)
        // Second verify pass: Hydra stopping doesn't end a check. Onset at 0, Hydra's last audio at 0.1 s, the owner's
        // words come at 0.9 s: one real word is the take (before: it waited for a second word at 1.2 s).
        var last = BargeGate()
        _ = last.onset(now: 0)
        var took: Double?
        for (t, text) in [(0.5, ""), (0.9, "Can"), (1.1, "Can"), (1.2, "Can you"), (2.0, "Can you check my balance")] where took == nil {
            if last.heard(text, now: t) == .take || last.tick(now: t) == .take { took = t }
        }
        check("words over the last moment of a reply are a take, though Hydra stopped (took at \(took.map { String(format: "%.1f s", $0) } ?? "never"))", took == 0.9)
        _ = g.onset(now: 10)
        check("Hydra stopped speaking: the check still ends only after its window with no words", g.tick(now: 11.5) == .none && g.tick(now: 13.0) == .drop)
        // The sleep word said over Hydra puts it to sleep, though the take would open on the name alone.
        for partials in [["Hydra", "Hydra sleep", "Hydra, sleep."], ["Hydra, sleep."], ["Hydra sleep"]] {
            var s = BargeGate()
            _ = s.onset(now: 0)
            var got: [BargeGate.Act] = []
            for (k, p) in partials.enumerated() { let t = 0.4 + 0.2 * Double(k); got.append(s.heard(p, now: t)); got.append(s.tick(now: t + 0.1)) }
            check("\(partials) said over Hydra: the sleep word (\(got.filter { $0 != .none }))", got.filter { $0 != .none } == [.sleep])
        }
        var bare = BargeGate()
        _ = bare.onset(now: 0)
        check("bare Hydra with a definite word boundary interrupts as soon as recognized", bare.heard("Hydra.", now: 0.5, generic: false) == .named)
        check("a recognized name fires only once", bare.heard("Hydra, open Finder", now: 0.6, generic: false) == .none)
        _ = bare.onset(now: 0)
        check("a final on-device result does not need punctuation", bare.heard("Hydra", now: 0.5, generic: false, confirmed: true) == .named)
        check("keep the follow-up attached to the name", WakeWord.interruption("Hydra, open Finder")?.rest == "open Finder")
        check("keep the follow-up after a greeting", WakeWord.interruption("Uh, hey Hydra — open Finder.")?.rest == "open Finder.")
        check("the bare name leaves an empty take waiting", WakeWord.interruption("Hydra.")?.rest == "")
        check("Hydra still works with another idle wake phrase", WakeWord.setPhrase("Okay Computer") && WakeWord.interruption("Hydra")?.prefix == 1 && WakeWord.match("Hydra") == nil)
        _ = WakeWord.setPhrase("Hey Hydra")
        for text in ["Hmm.", "the", "Hydraulic", "Hydra’s plans", "It is Hydra.", "No thanks"] {
            var checkGate = BargeGate()
            _ = checkGate.onset(now: 0)
            check("named-only hearing ignores " + text, checkGate.heard(text, now: 0.5, generic: false) == .none && checkGate.tick(now: 1) == .none)
        }
        var partialName = BargeGate()
        _ = partialName.onset(now: 0)
        check("a bare unpunctuated result settles promptly", partialName.heard("Hydra", now: 1, generic: false) == .none && partialName.tick(now: 1.36) == .named)
        _ = partialName.onset(now: 0)
        _ = partialName.heard("Hydra", now: 1, generic: false)
        _ = partialName.heard("Hydraulic power", now: 1.2, generic: false)
        check("a partial word that becomes hydraulic cannot interrupt", partialName.tick(now: 1.36) == .none)
        _ = partialName.heard("Hydra", now: 1.5, generic: false)
        partialName.end()
        check("stop drops a pending name", partialName.tick(now: 2.5) == .none)
        var playbackEcho = BargeGate()
        _ = playbackEcho.onset(now: 0)
        check("the player's name is suppressed even with generic barge enabled",
              playbackEcho.heard("Hydra.", now: 1, nameEcho: true) == .none)
        _ = playbackEcho.heard("Hydra", now: 1.2, generic: false)
        check("a new playback reference can invalidate a tentative name", playbackEcho.tick(now: 1.6, nameEcho: true) == .none)
        BargeGate.testNamedPlayback(check)
        for (t, want) in [("wait", true), ("Stop.", true), ("hold on", true), ("Hey Hydra", true), ("I think", true), ("the", true), ("no", true), ("", false), ("Mm.", false)] {
            check("\"\(t)\" is \(want ? "" : "not ")enough to stop Hydra", BargeGate.enough(t) == want)
        }
        return bad == 0 ? 0 : 1
    }
}
