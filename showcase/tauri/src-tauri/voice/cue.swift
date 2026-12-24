// Hydra's cues, played here in the voice helper (build 4 E4, recon-sounds fix). The helper is the one process that
// sees every trigger with its source. Listen and wake are the overlay's own rendered chimes (showcase/roamies/sounds,
// bundled as resources, --sounds <dir>). Nothing plays while Hydra works on an answer. All follow
// the sound switch ('sound') and Hydra's volume (play_volume).
import AVFoundation
import Foundation

enum Cue {
    static var soundOn = true
    static var dir: URL?
    static var volume: Float = 1
    /// An older shell sent one common volume. Current shells send separate speech and cue levels.
    static func levels(speech: Double, cue: Double?) -> (speech: Float, cue: Float) {
        (Float(max(0, min(1, speech))), Float(max(0, min(1, cue ?? speech))))
    }
    private static var players: [String: AVAudioPlayer] = [:]
    private static var missing = Set<String>()
    /// When the last one-shot cue ends (uptime): a take's empty-silence check waits for it (Voice.chimeCovers).
    private(set) static var until = 0.0
    /// The shell is playing one of Hydra's sounds itself (the opening tone, a done chime): until it says it ended.
    private static var shellUntil = 0.0
    static let shellLimit = 5.0, roomTail = 0.35
    static func shellSound(_ on: Bool, now: Double) { shellUntil = on ? now + shellLimit : min(shellUntil, now) }
    /// One of Hydra's own short sounds is in the room, or was a moment ago: what the mic hears is not a clap.
    static func inRoom(now: Double) -> Bool { inRoom(now: now, until: max(until, shellUntil)) }
    static func inRoom(now: Double, until: Double) -> Bool { until > 0 && now < until + roomTail }

    /// Which takes chime as they open: the owner's own triggers (a double clap, the key phrase, the talk keys, an orb
    /// tap). Not an auto-listen follow-up or an area snap ('listen'), barge-in, or the take a wake opens ('wake': the
    /// wake chime already played).
    static func audible(via: String) -> Bool { ["clap", "phrase", "keys", "orb"].contains(via) }

    static func player(_ name: String) -> AVAudioPlayer? {
        if let p = players[name] { return p }
        guard let dir, !missing.contains(name) else { return nil }
        guard let p = try? AVAudioPlayer(contentsOf: dir.appendingPathComponent("\(name).wav")) else {
            missing.insert(name); log("cue: no \(name).wav in \(dir.path)"); return nil
        }
        p.prepareToPlay()
        players[name] = p
        return p
    }

    /// A one-shot chime (listen, wake).
    static func play(_ name: String) {
        guard soundOn, volume > 0, let p = player(name) else { return }
        p.numberOfLoops = 0; p.volume = volume; p.currentTime = 0; p.play()
        until = uptime() + p.duration
    }
}

// --test-cue [<sounds dir>]: which takes chime, the sound switch, and (with a folder) that
// the chimes load. Nothing is played. Exits 1 on a failure.
enum CueTest {
    static func run(dir: String?) -> Int32 {
        var bad = 0
        func check(_ name: String, _ ok: Bool) { if !ok { bad += 1; print("FAIL: \(name)") } }
        for via in ["clap", "phrase", "keys", "orb"] { check("a take from \(via) chimes", Cue.audible(via: via)) }
        for via in ["listen", "barge", "wake", ""] { check("a take from '\(via)' opens silently", !Cue.audible(via: via)) }
        let muted = Cue.levels(speech: 0, cue: 0.37)
        check("muting speech keeps the cues at their configured level", muted.speech == 0 && muted.cue == 0.37)
        let common = Cue.levels(speech: 0.5, cue: nil)
        check("older shells still set both levels", common.speech == 0.5 && common.cue == 0.5)
        check("nothing played yet: a clap counts", !Cue.inRoom(now: 0.1))
        Cue.shellSound(true, now: 10)
        check("Hydra's opening tone is no clap", Cue.inRoom(now: 10) && Cue.inRoom(now: 14))
        check("a lost end of a sound can't keep claps off", !Cue.inRoom(now: 10 + Cue.shellLimit + Cue.roomTail))
        Cue.shellSound(false, now: 11.2)
        check("nor is its echo in the room", Cue.inRoom(now: 11.5))
        check("then a clap counts again", !Cue.inRoom(now: 11.6))
        check("ask take: waits for the voice to start", Voice.afterVoiceDue(started: false, quietFor: 0, waited: 1) == nil)
        check("ask take: no voice in 4 s, it listens", Voice.afterVoiceDue(started: false, quietFor: 0, waited: 4.1) == true)
        check("ask take: waits while the voice plays", Voice.afterVoiceDue(started: true, quietFor: 0.1, waited: 2) == nil)
        check("ask take: listens 0.4 s after the voice", Voice.afterVoiceDue(started: true, quietFor: 0.45, waited: 3) == true)
        check("ask take: still speaking after 30 s, none", Voice.afterVoiceDue(started: true, quietFor: 0, waited: 31) == false)
        if let dir {
            Cue.dir = URL(fileURLWithPath: dir, isDirectory: true)
            for (n, len) in [("listen", 0.5), ("wake", 0.9), ("startup", 1.2)] {
                let p = Cue.player(n)
                check("\(n).wav loads", p != nil)
                check("\(n).wav is \(len) s", abs((p?.duration ?? 0) - len) < 0.02)
            }
            check("a missing file is no cue", Cue.player("nope") == nil)
            // The startup tone (the app plays it at launch, main.rs) heard by the mic (clap-to-talk is on by default and
            // is not told Hydra is speaking) is no double clap: at every sensitivity, 16 and 48 kHz, from 6 dB under the
            // file to 20 dB over it (0 dBFS).
            if let (x, r) = ClapBench.read(URL(fileURLWithPath: dir).appendingPathComponent("startup.wav")) {
                var rng = ClapTest.Rng(s: 2026), fired = 0
                for rate in [48000.0, 16000.0] { for gain: Float in [0.5, 1, 3, 10] { for k in [0.2, 0.5, 0.8] {
                    var b = ClapTest.room(2.5, rate: rate, rng: &rng)
                    let y = ClapBench.resample(x, from: r, to: rate), at = Int(0.5 * rate)
                    for i in 0 ..< y.count where at + i < b.count { b[at + i] += y[i] * gain }
                    let d = ClapDetector(rate: rate, sensitivity: k)
                    var i = 0
                    while i < b.count { let j = min(b.count, i + 1024); if d.feed(Array(b[i ..< j])) { fired += 1 }; i = j }
                } } }
                check("the startup tone in the mic is no double clap (\(fired) of 24 fired)", fired == 0)
            } else { check("startup.wav reads", false) }
            // Sound off: nothing plays (and nothing is started here either way).
            Cue.soundOn = false
            let before = Cue.until
            Cue.play("listen")
            check("sound off: no chime", Cue.until == before)
        }
        print(bad == 0 ? "cue: all passed" : "cue: \(bad) failed")
        return bad == 0 ? 0 : 1
    }
}
