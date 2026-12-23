import AVFoundation
import Foundation
import SoundAnalysis

/// The mono audio around a temporal candidate. Keep only enough to cover the pair and the detector's quiet tail.
struct ClapCandidateAudio {
    static let duration = 0.5
    private let rate: Double
    private var ring: [Float]
    private var end = 0

    init(rate: Double) {
        self.rate = rate
        let gap = ClapDetector.maxGap
        let retention = gap + ClapDetector.quietAfter(gap: gap) + Self.duration / 2 + 0.12
        ring = [Float](repeating: 0, count: Int((retention * rate).rounded(.up)))
    }

    mutating func append(_ samples: UnsafePointer<Float>, count: Int) {
        let retained = min(ring.count, count)
        let start = (end + count - retained) % ring.count
        let first = min(retained, ring.count - start)
        let source = samples + count - retained
        ring.withUnsafeMutableBufferPointer { ring in
            ring.baseAddress!.advanced(by: start).update(from: source, count: first)
            ring.baseAddress!.update(from: source + first, count: retained - first)
        }
        end += count
    }

    func window(center: Double) -> [Float]? {
        window(impact: impactCenter(near: Int((center * rate).rounded())))
    }

    /// Inspect both attacks in one window, with at least 25 ms of context on either side.
    func pairWindow(first: Double, second: Double) -> [Float]? {
        let a = impactCenter(near: Int((first * rate).rounded()))
        let b = impactCenter(near: Int((second * rate).rounded()))
        guard b - a <= Int((Self.duration - 0.05) * rate) else { return nil }
        return window(impact: (a + b) / 2)
    }

    /// Use one classifier window even when the measured rhythm exceeds its duration. Retain 250 ms
    /// centered on each independently matched attack, placing them 250 ms apart only for classification.
    /// Fade the join so the classifier does not see the cut as a third impact.
    static func packSeparatedAttacks(_ first: [Float], _ second: [Float], rate: Double) -> [Float] {
        let split = first.count / 2
        let start = split - split / 2
        let fade = max(1, Int((0.01 * rate).rounded()))
        var pair = Array(first[start ..< start + split])
        pair.append(contentsOf: second[start ..< start + second.count - split])
        for i in 0 ..< fade {
            let gain = Float(i) / Float(fade)
            pair[split - i - 1] *= gain
            pair[split + i] *= gain
        }
        return pair
    }

    /// Two follow-up views of separate claps. Each source sample belongs to at most one view.
    func fallbackWindows(first: Double, second: Double) -> ([Float], [Float])? {
        guard second - first >= 0.35 else { return nil }
        let shift = Int((0.085 * rate).rounded())
        let earlierImpact = impactCenter(near: Int((first * rate).rounded()))
        let laterImpact = impactCenter(near: Int((second * rate).rounded()))
        // Start the later view before its detector onset frame, including an earlier partial attack.
        let split = Int(((second - 0.025) * rate).rounded())
        let halfWindow = Int((Self.duration * rate).rounded()) / 2
        let leftStart = earlierImpact + shift - halfWindow
        let rightStart = laterImpact + shift - halfWindow
        guard var left = window(impact: earlierImpact + shift),
              var right = window(impact: laterImpact + shift) else { return nil }
        // Taper into silence at the split so the filter doesn't treat the edit as another impact.
        let cutoff = min(left.count, split - leftStart)
        let fade = max(1, Int((0.01 * rate).rounded()))
        for i in max(0, cutoff - fade) ..< left.count {
            left[i] *= Float(max(0, cutoff - i)) / Float(fade)
        }
        let rightCutoff = split - rightStart
        for i in 0 ..< min(right.count, max(0, rightCutoff + fade)) {
            right[i] *= Float(max(0, i - rightCutoff)) / Float(fade)
        }
        return (left, right)
    }

    static func filterForFallback(_ samples: [Float], rate: Double) -> [Float] {
        let pole = Float(1 - exp(-2 * Double.pi * 330 / rate))
        var low: Float = 0
        return samples.map { sample in
            low += pole * (sample - low)
            return (sample - low) * 0.5
        }
    }

    private func window(impact: Int) -> [Float]? {
        let length = Int((Self.duration * rate).rounded())
        let start = impact - length / 2
        let at = max(0, start)
        guard at >= end - ring.count, start + length <= end else { return nil }
        let index = at % ring.count
        let count = start + length - at
        let beforeWrap = min(count, ring.count - index)
        var audio = [Float](repeating: 0, count: at - start)
        audio.reserveCapacity(length)
        audio.append(contentsOf: ring[index ..< index + beforeWrap])
        audio.append(contentsOf: ring.prefix(count - beforeWrap))
        return audio
    }
    // Locate the impact inside the detector's nearby 10 ms frames so the classifier sees it
    // at the same position when the engine starts a few samples earlier or later.
    private func impactCenter(near nominal: Int) -> Int {
        let width = max(1, Int((rate * 0.002).rounded()))
        let span = Int((rate * 0.02).rounded())
        let first = max(0, end - ring.count, nominal - span)
        let last = min(end - width, nominal + span)
        guard first < last else { return nominal }

        func power(at i: Int) -> Double {
            let sample = Double(ring[i % ring.count])
            return sample * sample
        }
        var energy = (first ..< first + width).reduce(0) { $0 + power(at: $1) }
        var bestEnergy = energy
        var best = first
        for start in first + 1 ... last {
            energy += power(at: start + width - 1) - power(at: start - 1)
            if energy > bestEnergy {
                bestEnergy = energy
                best = start
            }
        }
        return best + width / 2
    }

}

/// A short bright impact can match a clap's timing or a click's. Compare the two attacks in small
/// local windows, so a single clap cannot provide the spectral evidence for both by window overlap.
enum ClapAttackSpectrum {
    private static let cutoffs: [Double] = [200, 400, 800, 1600, 3200, 6400, 12_800]
    private static let maximumBandDifferenceDb = 3.0
    private static let maximumTailDifferenceDb = 12.0

    static func matches(_ first: [Float], _ second: [Float], rate: Double) -> Bool {
        let poles = cutoffs.map { 1 - exp(-2 * Double.pi * $0 / rate) }
        let a = measure(first, rate: rate, poles: poles)
        let b = measure(second, rate: rate, poles: poles)
        let distance = zip(a.bands, b.bands).reduce(0.0) { $0 + abs($1.0 - $1.1) } / Double(a.bands.count)
        return distance <= maximumBandDifferenceDb && abs(a.tail - b.tail) <= maximumTailDifferenceDb
    }

    private static func measure(_ audio: [Float], rate: Double, poles: [Double]) -> (bands: [Double], tail: Double) {
        let step = Int(rate * 0.002)
        let center = audio.count / 2
        var peak = center, peakEnergy = -1.0
        // Use the strongest 2 ms near the detector's 10 ms onset frame.
        for start in stride(from: center - 12 * step, to: center + 10 * step, by: step) {
            let energy = audio[start ..< start + step].reduce(0.0) { $0 + Double($1 * $1) }
            if energy > peakEnergy { peakEnergy = energy; peak = start }
        }
        let attackStart = peak - 4 * step
        let attackEnd = peak + 10 * step
        let tailEnd = peak + 24 * step
        var bands = [Double](repeating: 0, count: poles.count + 1)
        var memory = [Double](repeating: 0, count: poles.count)
        var attack = 1e-12
        var tail = 1e-12
        for index in attackStart - 15 * step ..< tailEnd {
            let sample = Double(audio[index])
            for band in poles.indices { memory[band] += poles[band] * (sample - memory[band]) }
            if index >= attackEnd {
                tail += sample * sample
            } else if index >= attackStart {
                var previous = 0.0
                for band in memory.indices {
                    let component = memory[band] - previous
                    bands[band] += component * component
                    previous = memory[band]
                }
                let residual = sample - previous
                bands[memory.count] += residual * residual
                attack += sample * sample
            }
        }
        let strongest = max(1e-12, bands.max()!)
        return (bands.map { 10 * log10(max(0.001, $0 / strongest)) }, 10 * log10(attack / tail))
    }
}

/// SoundAnalysis v1 confirms a window centered on each of the two detector peaks.
/// Create and use this on one worker queue. No classifier work runs on the mic tap or the main queue.
final class AppleClapClassifier {
    static let label = "clapping"
    static let minimumConfidence = 0.02
    static let timeout = 0.5

    enum Failure: LocalizedError {
        case unavailable, missingLabel, unsupportedWindow, noResult, timeout

        var errorDescription: String? {
            switch self {
            case .unavailable: return "SoundAnalysis v1 requires macOS 12 or later"
            case .missingLabel: return "SoundAnalysis v1 has no clapping label"
            case .unsupportedWindow: return "SoundAnalysis v1 did not accept the clap analysis window"
            case .noResult: return "SoundAnalysis v1 returned no clap analysis window"
            case .timeout: return "SoundAnalysis v1 timed out"
            }
        }
    }

    private lazy var request = Result<SNClassifySoundRequest, Error> {
        guard #available(macOS 12, *) else { throw Failure.unavailable }
        let request = try SNClassifySoundRequest(classifierIdentifier: .version1)
        guard request.knownClassifications.contains(Self.label) else { throw Failure.missingLabel }
        request.windowDuration = CMTime(seconds: ClapCandidateAudio.duration, preferredTimescale: 16000)
        request.overlapFactor = 0
        guard abs(request.windowDuration.seconds - ClapCandidateAudio.duration) < 0.001 else { throw Failure.unsupportedWindow }
        return request
    }

    func prepare() { _ = request }

    func score(_ samples: [Float], rate: Double, deadline: DispatchTime) throws -> Double {
        guard DispatchTime.now() < deadline else { throw Failure.timeout }
        let request = try request.get()
        // Add converter headroom after the one full window. There is still only one full analysis window.
        let padding = Int((0.03 * rate).rounded(.up))
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count + padding)),
              let channel = buffer.floatChannelData?[0] else { throw Failure.noResult }
        buffer.frameLength = buffer.frameCapacity
        samples.withUnsafeBufferPointer { channel.update(from: $0.baseAddress!, count: $0.count) }
        (channel + samples.count).update(repeating: 0, count: padding)

        let observer = Observer()
        let analyzer = SNAudioStreamAnalyzer(format: format)
        try analyzer.add(request, withObserver: observer)
        defer { analyzer.removeAllRequests() }
        analyzer.analyze(buffer, atAudioFramePosition: 0)
        analyzer.completeAnalysis()
        guard observer.completed.wait(timeout: deadline) == .success, DispatchTime.now() <= deadline else { throw Failure.timeout }
        if let error = observer.error { throw error }
        guard let score = observer.score else { throw Failure.noResult }
        return score
    }

    private final class Observer: NSObject, SNResultsObserving {
        let completed = DispatchSemaphore(value: 0)
        private(set) var score: Double?, error: Error?

        func request(_ request: SNRequest, didProduce result: SNResult) {
            guard let result = result as? SNClassificationResult,
                  abs(result.timeRange.start.seconds) < 0.01,
                  abs(result.timeRange.duration.seconds - ClapCandidateAudio.duration) < 0.01 else { return }
            score = result.classifications.first { $0.identifier == AppleClapClassifier.label }?.confidence ?? 0
        }
        func request(_ request: SNRequest, didFailWithError error: Error) { self.error = error; completed.signal() }
        func requestDidComplete(_ request: SNRequest) { completed.signal() }
    }
}

// --test-own-sounds <folder>: none of Hydra's own sounds, alone or two in a row, may pass for a double clap, however loud
// it comes back into the mic and at every sensitivity. Prints what did; exits 1 if any.
enum OwnSoundTest {
    static func run(dir: String) -> Int32 {
        let url = URL(fileURLWithPath: dir)
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? []).filter { $0.hasSuffix(".wav") }.sorted()
        guard !names.isEmpty else { print("FAIL no sounds in \(dir)"); return 1 }
        let classifier = AppleClapClassifier()
        classifier.prepare()
        var pairs = 0, wakes = 0, trials = 0
        for name in names {
            guard let (sound, rate) = ClapBench.read(url.appendingPathComponent(name)) else { print("FAIL can't read \(name)"); return 1 }
            let loudest = sound.map(abs).max() ?? 0
            guard loudest > 0 else { continue }
            for peakDb in [-30.0, -20, -12, -6, -1] {
                for gap in [nil, 0.18, 0.3, 0.45, 0.6, 0.78] as [Double?] {
                    for sensitivity in [0.0, 0.5, 1.0] {
                        trials += 1
                        var rng = ClapTest.Rng(s: 2026)
                        let seconds = 2 + Double(sound.count) / rate + (gap ?? 0) + 2
                        var room = ClapTest.room(seconds, rate: rate, rng: &rng)
                        let gain = Float(pow(10, peakDb / 20)) / loudest
                        for start in [2.0] + (gap.map { [2.0 + $0] } ?? []) {
                            let at = Int(start * rate)
                            for i in 0 ..< sound.count where at + i < room.count { room[at + i] = max(-1, min(1, room[at + i] + sound[i] * gain)) }
                        }
                        let heard = Heard(rate: rate, sensitivity: sensitivity, classifier: classifier)
                        let result = heard.run(room)
                        pairs += result.pair ? 1 : 0
                        if result.wake { wakes += 1; print("WAKE \(name) at \(Int(peakDb)) dB, \(gap.map { "twice \($0) s apart" } ?? "once"), sensitivity \(sensitivity)") }
                    }
                }
            }
        }
        print("own sounds: \(names.count) sounds, \(trials) trials, \(pairs) looked like a pair, \(wakes) woke it")
        return wakes == 0 ? 0 : 1
    }

    /// The real tap, fed as the mic feeds it, with the answer collected on the main queue.
    private final class Heard {
        let tap: ClapTap, rate: Double
        private var woke = false, scored = false
        init(rate: Double, sensitivity: Double, classifier: AppleClapClassifier) {
            self.rate = rate
            var seen: (() -> Void)?
            tap = ClapTap(classify: { samples, rate, _ in seen?(); return try classifier.score(samples, rate: rate, deadline: .now() + 5) }, now: { 0 })
            seen = { [weak self] in self?.scored = true }
            tap.configure(sensitivity: sensitivity, calibration: nil)
            tap.setListening(true, guarded: false, speaking: false)
            tap.onClap = { [weak self] _ in self?.woke = true }
        }
        func run(_ samples: [Float]) -> (pair: Bool, wake: Bool) {
            let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!
            var at = 0
            while at < samples.count {
                let n = min(1024, samples.count - at)
                let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)!
                buffer.frameLength = AVAudioFrameCount(n)
                samples.withUnsafeBufferPointer { buffer.floatChannelData![0].update(from: $0.baseAddress! + at, count: n) }
                tap.feed(buffer)
                at += n
            }
            tap.drain()
            RunLoop.main.run(until: Date().addingTimeInterval(0.002))
            return (scored, woke)
        }
    }
}
