import AVFoundation
import Foundation

/// The last word, sooner. Apple's recogniser hands over words about once a second, so the end of a sentence is known long after it was said.
/// When the voice rests, a second reader gets the same sound with its end marked, and has the last words at once. They only let Hydra start
/// thinking. The first reader goes on untouched, and it alone decides what was said and when the sentence is over (TurnEnd).
final class LastWords {
    static let quiet = 0.12
    /// Seconds of sound the feed remembers for this, in memory only. A longer stretch simply waits for the first reader.
    static let keep = 8.0
    private var reader: Recognizer?, askedAt = -1.0, known: (text: String, voiceAt: Double)?

    /// Once for each rest. sound: what the first reader is still working on, and the words before it.
    func look(now: Double, voiceAt: Double, sound: () -> (audio: [AVAudioPCMBuffer], before: String)?, make: (RecognizerCallbacks) -> Recognizer?, done: @escaping () -> Void = {}) {
        guard now - voiceAt > Self.quiet, voiceAt != askedAt else { return }
        stop()
        askedAt = voiceAt
        guard let (audio, before) = sound(), !audio.isEmpty else { return }
        var mine: Recognizer?, text = ""
        let over = { [weak self] in
            guard let self, let mine, self.reader === mine else { return }
            self.reader = nil
            guard !text.isEmpty else { return }
            self.known = (before.isEmpty || before.hasSuffix(" ") ? before + text : before + " " + text, voiceAt)
            done()
        }
        mine = make(RecognizerCallbacks(onText: { text = $0 }, onDone: over, onError: { [weak self] _ in if let self, let mine, self.reader === mine { self.reader = nil } }))
        reader = mine
        for buffer in audio { mine?.append(buffer) }
        mine?.end()
    }
    /// What it read, as long as nothing was said since.
    func text(voiceAt: Double) -> String? { known.flatMap { $0.voiceAt == voiceAt ? $0.text : nil } }
    func stop() { reader?.cancel(); reader = nil; known = nil; askedAt = -1 }

    /// The words to think about: the first reader's, unless the other one has more of the sentence.
    static func fuller(_ best: String, _ ahead: String?) -> String {
        guard let ahead, TurnEnd.words(ahead).count > TurnEnd.words(best).count else { return best }
        return ahead
    }
    /// The first reader only catches up with what is known already.
    static func behind(_ text: String, _ ahead: String?) -> Bool {
        guard let ahead, !text.isEmpty else { return false }
        return TurnEnd.words(ahead).starts(with: TurnEnd.words(text))
    }

    static func test(_ check: (String, Bool) -> Void) {
        final class Reader: Recognizer { let cb: RecognizerCallbacks; var heard = 0, ended = false, cancelled = false; init(_ cb: RecognizerCallbacks) { self.cb = cb }
            func append(_ buffer: AVAudioPCMBuffer) { heard += 1 }; func end() { ended = true }; func cancel() { cancelled = true } }
        let sound = AVAudioPCMBuffer(pcmFormat: AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)!, frameCapacity: 16)!
        let last = LastWords(); var readers: [Reader] = [], told = 0
        func look(_ now: Double, _ voiceAt: Double, before: String = "", audio: Int = 2) {
            last.look(now: now, voiceAt: voiceAt, sound: { (Array(repeating: sound, count: audio), before) }, make: { let r = Reader($0); readers.append(r); return r }, done: { told += 1 })
        }
        look(10.05, 10); check("nobody reads ahead while they talk", readers.isEmpty)
        look(10.13, 10); look(10.2, 10); check("one look for each rest, with its end marked", readers.count == 1 && readers[0].heard == 2 && readers[0].ended)
        readers[0].cb.onText("Open Safari"); check("not known before it is done", last.text(voiceAt: 10) == nil)
        readers[0].cb.onDone(); check("then it is", last.text(voiceAt: 10) == "Open Safari" && told == 1)
        check("gone as soon as they go on", last.text(voiceAt: 10.4) == nil)
        look(10.6, 10.4, before: "Open Safari"); readers[1].cb.onText("and Notes"); readers[1].cb.onDone()
        check("the words before it stay in front", last.text(voiceAt: 10.4) == "Open Safari and Notes")
        look(11, 10.8); look(12, 11.8); check("a new rest stops the old look", readers[2].cancelled && !readers[3].cancelled)
        readers[2].cb.onText("Old"); readers[2].cb.onDone(); check("which then says nothing", last.text(voiceAt: 10.8) == nil && last.text(voiceAt: 11.8) == nil)
        last.stop(); readers[3].cb.onText("Late"); readers[3].cb.onDone(); check("nor after the take", last.text(voiceAt: 11.8) == nil && told == 2)
        look(13, 12.8, audio: 0); check("no sound, no look", readers.count == 4)
        last.look(now: 13.5, voiceAt: 13.3, sound: { ([sound], "") }, make: { _ in nil }, done: { told += 1 })
        check("a language that isn't on this Mac has only the first reader", last.text(voiceAt: 13.3) == nil && told == 2 && fuller("Abre", last.text(voiceAt: 13.3)) == "Abre")
        look(14, 13.8); readers[4].cb.onDone(); check("silence is no words", last.text(voiceAt: 13.8) == nil)
        struct Broken: Error {}
        look(15, 14.8); readers[5].cb.onText("Abre"); readers[5].cb.onError(Broken()); check("a look that fails says nothing", last.text(voiceAt: 14.8) == nil && told == 2)
        check("the longer reading is thought about", fuller("Open", "Open Safari") == "Open Safari" && fuller("Open Safari now", "Open Safari") == "Open Safari now" && fuller("Open Safari", "Open Sofia") == "Open Safari" && fuller("Open", nil) == "Open")
        check("a reading that lags behind is no news", behind("Open", "Open Safari.") && behind("open safari", "Open Safari.") && !behind("Close", "Open Safari") && !behind("Open Safari now", "Open Safari") && !behind("Open", nil) && !behind("", "Open"))
    }
}
