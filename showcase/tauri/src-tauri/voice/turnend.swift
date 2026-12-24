import AVFoundation
import Foundation
import Speech

/// When a person who stopped talking has finished: the words decide how long the quiet must last.
enum TurnEnd {
    static let short = 0.45, question = 0.6, normal = 1.0, hanging = 1.5
    static let settle = 0.2
    /// While a yes or no is open: room to take it back ("Okay… no, wait"), whatever the words or the language.
    static let approving = 1.2
    static let wordsStopped = 2.5
    private static let hangingWords: Set<String> = [
        "and", "or", "but", "so", "because", "then", "also", "plus", "if", "when", "while", "which", "who", "where",
        "to", "the", "a", "an", "my", "your", "our", "their", "his", "her", "its", "some", "any", "every",
        "of", "for", "with", "at", "from", "about", "into", "by", "than", "as", "between", "after", "before", "like",
        "is", "are", "was", "were", "am", "be", "can", "could", "would", "will", "should", "do", "does", "did", "have", "has",
        "i", "i'm", "i'd", "i'll", "we", "let's", "it's", "there's", "um", "uh", "er", "erm", "hmm", "well", "actually", "maybe",
        "open", "close", "play", "show", "find", "search", "send", "tell", "remind", "add", "make", "create", "write", "call", "text", "message", "set", "turn", "go", "put", "move",
    ]
    private static let commands: Set<String> = [
        "open", "close", "play", "pause", "stop", "show", "hide", "find", "search", "go", "switch", "minimize", "minimise", "scroll", "turn", "mute", "skip", "start", "launch", "quit",
    ]
    private static let questions: Set<String> = ["what", "what's", "who", "who's", "when", "when's", "where", "where's", "how", "how's", "why", "which", "is", "are", "do", "does", "did", "can", "could", "will", "would"]
    private static let politeOpeners: Set<String> = ["please", "okay", "ok", "hey", "now", "can", "could", "you", "just", "alright"]
    /// Openers that need more words, whatever comes before them.
    private static let openers: Set<String> = [
        "remind me", "tell me", "show me", "give me", "send me", "help me", "let me", "i want", "i need", "i need you", "i want you", "i was", "i was thinking", "i think",
        "can you", "could you", "would you", "will you", "do you", "are you", "did you", "what", "what's", "how", "how's", "who", "who's", "when", "where", "where's", "why", "which", "what if", "what about", "how about", "how do", "how do i", "how much", "how many", "how long", "what happens", "what time", "what kind",
    ]
    private static let whole: Set<String> = ["yes", "no", "yeah", "yep", "nope", "stop", "thanks", "okay", "ok", "cancel", "sure", "correct", "wait", "never mind", "thank you", "do it", "go ahead", "go back", "not now"]
    private static let things: Set<String> = ["it", "that", "this", "those", "these"], particles: Set<String> = ["on", "off", "up", "down", "in", "out"]

    static func polite(_ word: String) -> Bool { politeOpeners.contains(word.lowercased()) }
    static func asks(_ word: String) -> Bool { questions.contains(word.lowercased().replacingOccurrences(of: "’", with: "'")) }

    private static let endInAnd: Set<String> = ["thousand", "errand", "operand", "ampersand", "quicksand", "ferdinand", "fernand", "samarkand", "chateaubriand", "brigand", "versand",
        "leinwand", "aufwand", "einwand", "gewand", "rückwand", "pinnwand", "trennwand"]
    private static let andEndings = ["land", "hand", "stand", "band", "mand", "brand", "pand", "grand", "strand"]
    /// The recogniser sometimes writes a trailing "and" onto the word before it: "Turn on the lightsand".
    static func gluedAnd(_ word: String) -> Bool {
        word.hasSuffix("and") && word.count >= 6 && !endInAnd.contains(word) && !andEndings.contains(where: word.hasSuffix)
    }

    static func words(_ text: String) -> [String] {
        text.lowercased().replacingOccurrences(of: "’", with: "'")
            .split { !($0.isLetter || $0.isNumber || $0 == "'") }.map(String.init)
    }

    /// Seconds of quiet that end the turn after these words.
    static func pause(after text: String) -> Double {
        let all = words(text)
        guard let last = all.last else { return hanging }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if whole.contains(all.joined(separator: " ")) { return short }
        if trimmed.hasSuffix(",") || trimmed.hasSuffix("-") || trimmed.hasSuffix("…") || trimmed.hasSuffix("...") { return hanging }
        let core = Array(all.drop(while: politeOpeners.contains))
        let command = core.first.map(commands.contains) ?? false
        if hangingWords.contains(last) || gluedAnd(last) { return hanging }
        if particles.contains(last), !(command && (core.count >= 3 || ["go", "scroll"].contains(core[0]))) { return hanging }
        if things.contains(last), !(command || questions.contains(all[0]) && all.count >= 3) { return normal }
        if openers.contains(core.joined(separator: " ")) || openers.contains(all.joined(separator: " ")) || openers.contains(all.suffix(2).joined(separator: " ")) && all.count <= 5 { return hanging }
        guard all.count >= 2 else { return normal }
        if all.count > 24 { return 1.0 }
        if command && core.count >= 2 && !all.contains("and") { return short }
        if questions.contains(core.first ?? all[0]) || questions.contains(all[0]), all.count >= 4 { return question }
        return normal
    }

    /// The voice went quiet after words that can stand alone. The turn is not over yet, but thinking about it can begin.
    static let restQuiet = 0.3
    static func rests(text: String, now: Double, voiceAt: Double) -> Bool {
        !text.isEmpty && now - voiceAt > restQuiet && pause(after: text) < hanging
    }

    static func ended(text: String, now: Double, heardAt: Double, voiceAt: Double, approving: Bool = false) -> (ended: Bool, quiet: Bool) {
        guard !text.isEmpty else { return (false, false) }
        let need = approving ? max(Self.approving, pause(after: text)) : pause(after: text)
        if now - voiceAt > need && now - heardAt > min(settle, need) { return (true, true) }
        return (now - heardAt > wordsStopped, false)
    }
}

/// Silences Hydra as soon as someone starts talking over it. The words then decide whether the reply ends or goes on.
struct Hush {
    static let confirm = 0.9, rest = 3.0, mostMistakes = 2
    private(set) var since: Double?
    private var quietUntil = 0.0, mistakes = 0, reply = ""
    var on: Bool { since != nil }

    mutating func onset(reply id: String, now: Double) -> Bool {
        if id != reply { reply = id; mistakes = 0; quietUntil = 0; since = nil }
        guard since == nil, now >= quietUntil, mistakes < Self.mostMistakes else { return false }
        since = now
        return true
    }
    /// True when nobody said a word: the reply goes on.
    mutating func expired(now: Double, words: Bool) -> Bool {
        guard let since, now - since >= (words ? Self.confirm * 2 : Self.confirm) else { return false }
        self.since = nil
        mistakes += 1
        quietUntil = now + Self.rest
        return true
    }
    mutating func taken() { since = nil }
}

enum TurnEndTest {
    static func run() -> Int32 {
        var bad = 0
        func check(_ name: String, _ ok: Bool) { print("\(ok ? "ok" : "FAIL") \(name)"); if !ok { bad += 1 } }
        for t in ["Open Safari.", "Hey, can you open Discord?", "Yes.", "Thank you.", "Go to Entertainment.", "Turn the lights off.", "Close that tab.", "Minimize it.", "Stop.", "Go to Thailand.", "Play Thousand Island.", "Open Disneyland."] {
            check("ends soon after: \(t)", TurnEnd.pause(after: t) <= TurnEnd.short)
        }
        for t in ["What time is it?", "How are you doing today", "Can you hear me?"] { check("ends a question soon: \(t)", TurnEnd.pause(after: t) <= TurnEnd.question) }
        for t in ["Text Ferdinand", "Call Ferdinand", "Zeig es auf der Leinwand", "Was ist der Aufwand"] { check("a word that ends in and is no trailing and: \(t)", TurnEnd.pause(after: t) <= TurnEnd.normal) }
        for t in ["Remind me", "Can you", "I want", "Please show me", "What", "Open", "Remind me to", "Can you find the", "I want to go to the store and", "Send a message to", "Open Safari and", "So, um", "What is the", "Tell me about,", "Play", "", "I think I'm", "Turn on", "Turn on the lightsand", "Close the windowand", "Turn on the lights and."] {
            check("waits after: \(t)", TurnEnd.pause(after: t) >= TurnEnd.hanging)
        }
        check("a short quiet after whole words lets thinking begin", TurnEnd.rests(text: "What's on my calendar tomorrow", now: 10.35, voiceAt: 10))
        check("not after a word that needs more", !TurnEnd.rests(text: "What's on my", now: 11, voiceAt: 10))
        check("not while they are still talking", !TurnEnd.rests(text: "What's on my calendar", now: 10.2, voiceAt: 10))
        check("not without words", !TurnEnd.rests(text: "", now: 11, voiceAt: 10))
        check("quiet and settled words end it", TurnEnd.ended(text: "Open Safari.", now: 10, heardAt: 9.7, voiceAt: 9.5) == (true, true))
        check("a word that just arrived does not", TurnEnd.ended(text: "Open Safari.", now: 10, heardAt: 9.9, voiceAt: 9.5) == (false, false))
        check("someone still making sound is not cut off", TurnEnd.ended(text: "Open Safari.", now: 10, heardAt: 9, voiceAt: 9.9) == (false, false))
        check("steady noise ends it once words stop", TurnEnd.ended(text: "Open Safari.", now: 10, heardAt: 7, voiceAt: 10) == (true, false))
        check("no words never ends it", TurnEnd.ended(text: "", now: 10, heardAt: 0, voiceAt: 0) == (false, false))

        for t in ["Okay", "Yes", "Yes, please.", "Sure.", "Do it", "Go ahead.", "Yeah", "Allow", "Alright", "Yes, open it.", "No", "Sí", "Да", "はい", "Pay it."] {
            check("a yes or no can be taken back for 1.2 s: \(t)", TurnEnd.ended(text: t, now: 11.15, heardAt: 10, voiceAt: 10, approving: true) == (false, false)
                && TurnEnd.ended(text: t, now: 10 + max(1.2, TurnEnd.pause(after: t)) + 0.05, heardAt: 10, voiceAt: 10, approving: true).ended)
        }
        check("new sound restarts that time", TurnEnd.ended(text: "Okay", now: 11.3, heardAt: 10, voiceAt: 10.8, approving: true) == (false, false))
        check("words still arriving hold it", TurnEnd.ended(text: "Okay. No", now: 11.3, heardAt: 11.2, voiceAt: 10, approving: true) == (false, false))
        check("without an approval a yes still ends soon", TurnEnd.ended(text: "Okay", now: 10.5, heardAt: 10, voiceAt: 10).ended)

        var h = Hush()
        check("a voice hushes the reply", h.onset(reply: "a", now: 1) && h.on)
        check("one hush at a time", !h.onset(reply: "a", now: 1.1))
        check("it waits for words", !h.expired(now: 1.5, words: false))
        check("no words: the reply goes on", h.expired(now: 1.95, words: false) && !h.on)
        check("a mistake rests the hush", !h.onset(reply: "a", now: 3))
        check("then it works again", h.onset(reply: "a", now: 5))
        check("two mistakes in one reply turn it off", h.expired(now: 6, words: false) && !h.onset(reply: "a", now: 20))
        check("the next reply starts fresh", h.onset(reply: "b", now: 20))

        for rate in [48000.0, 16000.0] {
            var rng = ClapTest.Rng(s: 17), delays: [Double] = [], falses = 0
            for seed in 0 ..< 10 {
                rng = ClapTest.Rng(s: UInt64(100 + seed))
                var b = ClapTest.room(4, rate: rate, rng: &rng)
                ClapTest.speech(&b, from: 0, to: 4, rate: rate, rng: &rng, level: 0.02)
                var voice = [Float](repeating: 0, count: b.count)
                ClapTest.speech(&voice, from: 2.5, to: 4, rate: rate, rng: &rng, level: 0.3)
                for i in b.indices { b[i] += voice[i] }
                let first = voice.firstIndex { abs($0) > 0.03 }.map { Double($0) / rate } ?? 2.5
                let d = SpeechOnset(rate: rate, window: SpeechOnset.hushWindow, needed: SpeechOnset.hushNeeded)
                var i = 0
                while i < b.count {
                    let j = min(b.count, i + 1024)
                    if d.feed(Array(b[i ..< j])) { let at = Double(j) / rate; if at < first { falses += 1 } else { delays.append(at - first) }; break }
                    i = j
                }
            }
            delays.sort()
            let p75 = delays.isEmpty ? 9 : delays[Int(0.75 * Double(delays.count - 1))]
            check("\(Int(rate)) Hz: talking over it is noticed within 130 ms p75 (\(Int(p75 * 1000)) ms, \(delays.count)/10, \(falses) early)", p75 <= 0.13 && delays.count >= 10 && falses == 0)
        }
        return bad == 0 ? 0 : 1
    }
}

/// For EndBench only: other lengths for the short, question and normal pause, judged on the same words and levels.
extension TurnEnd {
    static let tries: [(name: String, short: Double, question: Double, normal: Double)] = [
        ("now", short, question, normal), ("a", 0.45, 0.6, 0.8), ("b", 0.45, 0.5, 0.7), ("c", 0.35, 0.45, 0.6), ("d", 0.3, 0.35, 0.45),
    ]
    static func ended(_ t: (name: String, short: Double, question: Double, normal: Double), text: String, now: Double, heardAt: Double, voiceAt: Double) -> Bool {
        guard !text.isEmpty else { return false }
        let base = pause(after: text), need = base == short ? t.short : base == question ? t.question : base == normal ? t.normal : base
        return now - voiceAt > need && now - heardAt > min(settle, need) || now - heardAt > wordsStopped
    }
}

/// --bench-end <dir>: each clip played in real time to the recogniser, with the fixed 1.2 s pause and TurnEnd judging the
/// same words and levels. One JSON line per clip.
enum EndBench {
    final class Job {
        let file: String, samples: [Float], rate: Double, started = uptime()
        var rec: Recognizer?, text = "", heardAt = uptime(), voiceAt = 0.0, pos = 0
        var old: (Double, String)?, new: (Double, String)?, lastVoice = 0.0, timer: Timer?, words: [(Double, String)] = [], tries: [String: [String: Any]] = [:]
        let last = LastWords()
        var ahead: [(Double, String)] = [], fed: [(Double, AVAudioPCMBuffer)] = []
        init(file: String, samples: [Float], rate: Double) { self.file = file; self.samples = samples; self.rate = rate }
    }
    static func level(_ b: UnsafePointer<Float>, _ n: Int) -> Double {
        var s: Float = 0
        for i in 0 ..< n { s += b[i] * b[i] }
        return min(1, max(0, (Double(20 * log10(max(sqrt(s / Float(max(n, 1))), 1e-7))) + 55) / 40))
    }
    static func run(dir: String, prefix: String, approving: Bool = false) -> Never {
        let base = URL(fileURLWithPath: dir)
        let files = ((try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? []).filter { $0.hasPrefix(prefix) && $0.hasSuffix(".wav") }.sorted()
        var queue = files, live: [ObjectIdentifier: Job] = [:]
        func next() {
            if queue.isEmpty { if live.isEmpty { exit(0) }; return }
            let f = queue.removeFirst()
            guard let (x, rate) = ClapBench.read(base.appendingPathComponent(f)), let fmt = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else { next(); return }
            let job = Job(file: f, samples: [Float](repeating: 0, count: Int(0.3 * rate)) + x + [Float](repeating: 0, count: Int(3 * rate)), rate: rate)
            live[ObjectIdentifier(job)] = job
            let cb = RecognizerCallbacks(onText: { t in guard t != job.text else { return }; job.text = t; job.heardAt = uptime(); job.words.append((uptime() - job.started, t)) }, onDone: {}, onError: { e in log("bench-end: \(e.localizedDescription)") })
            guard #available(macOS 26, *), SpeechTranscriber.isAvailable else { print("speech recognition unavailable"); exit(2) }
            job.rec = AnalyzerRecognizer(cb)
            let timer = Timer(timeInterval: 0.02, repeats: true) { t in
                let now = uptime(), due = min(job.samples.count, Int((now - job.started) * rate))
                while job.pos + 1024 <= due {
                    let b = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 1024)!
                    b.frameLength = 1024
                    job.samples.withUnsafeBufferPointer { b.floatChannelData![0].update(from: $0.baseAddress! + job.pos, count: 1024) }
                    job.pos += 1024
                    if level(b.floatChannelData![0], 1024) > 0.2 { job.voiceAt = now; job.lastVoice = Double(job.pos) / rate }
                    job.rec?.append(b); job.fed.append((Double(job.pos - 1024) / rate, b))
                }
                let at = now - job.started
                if #available(macOS 26, *), job.voiceAt > 0 {
                    job.last.look(now: now, voiceAt: job.voiceAt, sound: { let from = job.rec?.stretch; let since = from?.start ?? at - LastWords.keep; return (at - since > LastWords.keep ? [] : job.fed.filter { $0.0 + 1024 / rate > since }.map(\.1), from?.before ?? "") },
                        make: { AnalyzerRecognizer($0) }, done: { [voiceAt = job.voiceAt] in job.ahead.append((uptime() - job.started, job.last.text(voiceAt: voiceAt) ?? "")) })
                }
                if job.old == nil, !job.text.isEmpty, now - max(job.heardAt, job.voiceAt) > 1.2 || now - job.heardAt > 2.5 { job.old = (at, job.text) }
                if job.new == nil, TurnEnd.ended(text: job.text, now: now, heardAt: job.heardAt, voiceAt: job.voiceAt, approving: approving).ended { job.new = (at, job.text) }
                for t in TurnEnd.tries where job.tries[t.name] == nil {
                    if TurnEnd.ended(t, text: job.text, now: now, heardAt: job.heardAt, voiceAt: job.voiceAt) { job.tries[t.name] = ["at": at, "text": job.text] }
                }
                guard job.pos + 1024 > job.samples.count else { return }
                t.invalidate(); job.rec?.cancel()
                let row: [String: Any] = ["file": f, "speechEnd": job.lastVoice, "old": job.old?.0 ?? -1, "oldText": job.old?.1 ?? "", "new": job.new?.0 ?? -1, "newText": job.new?.1 ?? "", "text": job.text, "tries": job.tries, "ahead": job.ahead.map { ["at": $0.0, "text": $0.1] as [String: Any] }, "words": job.words.map { ["at": $0.0, "text": $0.1] as [String: Any] }]
                if let d = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) { print(String(decoding: d, as: UTF8.self)); fflush(stdout) }
                live[ObjectIdentifier(job)] = nil
                next()
            }
            job.timer = timer
            RunLoop.main.add(timer, forMode: .common)
        }
        _ = { if #available(macOS 26, *) { _ = AnalyzerRecognizer.prepare() } }()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { for _ in 0 ..< 4 { next() } }
        RunLoop.main.run()
        exit(0)
    }
}
