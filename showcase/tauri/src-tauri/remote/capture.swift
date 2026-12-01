// The live screen: one SCStream on one display, cursor shown, 1 pixel per point, long side capped.
// The filter leaves out the pill and the windows the sidecar names (password apps), by window id. Each complete frame
// is kept as a copy with the rects that changed since the last one sent.
import AppKit
import CoreMedia
import ScreenCaptureKit

struct CaptureCheck {
    let display: CGDirectDisplayID
    let bounds: CGRect
    let size: CGSize
    let shields: Int

    func matches(display actual: CGDirectDisplayID?, bounds actualBounds: CGRect, size actualSize: CGSize, shields current: Int) -> Bool {
        actual == display && actualBounds == bounds && actualSize == size && current >= shields
    }
}

/// The capture queue binds pixels to this decision before it copies them. An AX notification can close the
/// fence without waiting for any pending render, AX read, or main-queue delivery.
final class CaptureSampleFence {
    struct Stamp: Equatable {
        let capture: Int
        let windows: Int
        let focus: Int
        let shields: Int
        let focusRevision: UInt64
    }

    private let lock = NSLock()
    private var revision: UInt64 = 0
    private var decision: (stamp: Stamp, after: UInt64)?

    var focusRevision: UInt64 { lock.withLock { revision } }

    func invalidateFocus() {
        lock.withLock {
            revision &+= 1
            decision = nil
        }
    }

    func clear() { lock.withLock { decision = nil } }

    func allow(_ stamp: Stamp, after: UInt64) {
        lock.withLock {
            guard stamp.focusRevision == revision else { return }
            decision = (stamp, after)
        }
    }

    func stamp(displayed: UInt64) -> Stamp? {
        lock.withLock {
            guard let decision, displayed >= decision.after else { return nil }
            return decision.stamp
        }
    }

    func whileCurrent<T>(_ stamp: Stamp, _ action: () -> T) -> T? {
        lock.withLock {
            guard decision?.stamp == stamp else { return nil }
            return action()
        }
    }

    func isCurrent(_ stamp: Stamp) -> Bool { whileCurrent(stamp) { true } ?? false }
}

/// Transfers copied samples across the sample and main queues.
final class CaptureDelivery<Stream: AnyObject, Pixels> {
    struct Sample {
        let stream: Stream
        let pixels: Pixels
        var dirty: [CGRect]?
        let displayed: UInt64
        let stamp: CaptureSampleFence.Stamp

        func authorized(stream current: Stream?, after ready: UInt64?, fence: CaptureSampleFence) -> Bool {
            guard stream === current, let ready, displayed >= ready else { return false }
            return fence.isCurrent(stamp)
        }
    }

    private let lock = NSLock()
    private var pending: Sample?

    /// A nonempty mailbox already has a drain scheduled. Keep the latest pixels and carry forward damage
    /// from samples that the renderer will never see. Multiple damaged intervals require a whole repaint.
    func enqueue(_ sample: Sample) -> Bool {
        lock.withLock {
            guard let previous = pending else {
                pending = sample
                return true
            }
            let sameSource = previous.stream === sample.stream && previous.stamp == sample.stamp
            if sameSource && sample.displayed < previous.displayed { return false }
            var latest = sample
            if sameSource && sample.dirty?.isEmpty == true {
                latest.dirty = previous.dirty
            } else if !sameSource || previous.dirty?.isEmpty != true {
                latest.dirty = nil
            }
            pending = latest
            return false
        }
    }

    func take() -> Sample? {
        lock.withLock {
            let sample = pending
            pending = nil
            return sample
        }
    }
}

/// Owns an immutable BGRA snapshot. ScreenCaptureKit can report damage between identical complete samples.
struct CapturePixels {
    let image: CGImage
    private let bytes: CFData
    private static let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
    private static let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)

    init?(base: UnsafeRawPointer, width: Int, height: Int, stride: Int) {
        guard width > 0, height > 0, stride >= width * 4,
              let bytes = CFDataCreate(kCFAllocatorDefault, base.assumingMemoryBound(to: UInt8.self), stride * height),
              let provider = CGDataProvider(data: bytes),
              let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: stride,
                                  space: Self.colorSpace, bitmapInfo: Self.bitmapInfo, provider: provider,
                                  decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return nil }
        self.bytes = bytes
        self.image = image
    }

    var videoSource: RemoteVideoSource {
        RemoteVideoSource(bytes: bytes, width: image.width, height: image.height, stride: image.bytesPerRow)
    }

    func matches(base: UnsafeRawPointer, width: Int, height: Int, stride: Int) -> Bool {
        guard width == image.width, height == image.height, stride >= width * 4,
              let old = CFDataGetBytePtr(bytes) else { return false }
        for row in 0..<height {
            if memcmp(old + row * image.bytesPerRow, base + row * stride, width * 4) != 0 { return false }
        }
        return true
    }
}

@available(macOS 14.0, *)
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    var stream: SCStream?
    var display: SCDisplay?
    var size = CGSize.zero          // frame pixels
    var exclude: Set<Int> = []
    var maxLong = 1920
    let sampleFence = CaptureSampleFence()
    /// On the main queue: frame, dirty rects (nil means the whole frame), display time, and source stamp.
    var onFrame: ((CapturePixels, [CGRect]?, UInt64, CaptureSampleFence.Stamp) -> Void)?
    var onStop: ((String) -> Void)?
    private var revision = 0
    private var updatingFilter = false
    private var framesAfter: UInt64?
    var readyForFrames: Bool { framesAfter != nil }
    private let q = DispatchQueue(label: "remote.capture")
    // Only the sample queue reads or writes these. The published timestamp remains independent of the pixel cache.
    private var sampleStream: SCStream?
    private var lastPixels: CapturePixels?
    private let delivery = CaptureDelivery<SCStream, CapturePixels>()

    static func content(_ done: @escaping (SCShareableContent?) -> Void) {
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { c, _ in DispatchQueue.main.async { done(c) } }
    }

    static func frameSize(_ d: SCDisplay, maxLong: Int) -> CGSize {
        var w = Double(d.width), h = Double(d.height)
        if max(w, h) > Double(maxLong) { let k = Double(maxLong) / max(w, h); w *= k; h *= k }
        return CGSize(width: w.rounded(), height: h.rounded())
    }

    func prepare(displayID: CGDirectDisplayID, done: @escaping (CGSize?) -> Void) {
        Capture.content { [self] c in
            let display = c?.displays.first { $0.displayID == displayID }
            done(display.map { Capture.frameSize($0, maxLong: maxLong) })
        }
    }

    func start(_ expected: CaptureCheck, done: @escaping (Bool) -> Void) {
        let attempt = revision
        Capture.content { [self] c in
            guard attempt == revision else { return }
            guard let c, let d = c.displays.first(where: { $0.displayID == expected.display }),
                  CGDisplayIsActive(d.displayID) != 0,
                  expected.matches(display: d.displayID, bounds: CGDisplayBounds(d.displayID),
                                   size: Capture.frameSize(d, maxLong: maxLong), shields: expected.shields) else { return done(false) }
            display = d
            size = Capture.frameSize(d, maxLong: maxLong)
            let cfg = SCStreamConfiguration()
            cfg.width = Int(size.width); cfg.height = Int(size.height)
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: Pace.maximumFPS)
            cfg.showsCursor = true
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.queueDepth = 3
            let s = SCStream(filter: filter(c, d), configuration: cfg, delegate: self)
            do { try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: q) } catch { return done(false) }
            stream = s
            q.async { self.sampleStream = s; self.lastPixels = nil }
            s.startCapture { [weak self] err in
                DispatchQueue.main.async {
                    guard let self, self.stream === s, self.revision == attempt else { return }
                    if err == nil && !self.updatingFilter { self.framesAfter = mach_absolute_time() }
                    done(err == nil)
                }
            }
        }
    }

    func filter(_ c: SCShareableContent, _ d: SCDisplay) -> SCContentFilter {
        SCContentFilter(display: d, excludingWindows: c.windows.filter { exclude.contains(Int($0.windowID)) })
    }

    /// New windows to leave out (the pill, password apps): the filter is swapped on the running stream.
    func setExclude(_ ids: Set<Int>) {
        guard ids != exclude else { return }
        exclude = ids
        framesAfter = nil
        q.async { self.lastPixels = nil }
        updateFilter()
    }

    private func updateFilter() {
        guard !updatingFilter else { return }
        guard let s = stream, let d = display else { return }
        updatingFilter = true
        Capture.content { [self] c in
            guard stream === s else { return }
            guard let c else { onStop?("filter"); return }
            let request = exclude
            s.updateContentFilter(filter(c, d)) { [weak self] err in
                DispatchQueue.main.async {
                    guard let self, self.stream === s else { return }
                    self.updatingFilter = false
                    if err != nil { self.onStop?("filter"); return }
                    self.q.async { self.lastPixels = nil }
                    if self.exclude == request { self.framesAfter = mach_absolute_time() }
                    else { self.updateFilter() }
                }
            }
        }
    }

    func stop() {
        revision += 1; framesAfter = nil; updatingFilter = false
        stream?.stopCapture { _ in }
        stream = nil
        display = nil
        q.async { self.sampleStream = nil; self.lastPixels = nil }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { if self.stream === stream { self.onStop?(error.localizedDescription) } }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard stream === sampleStream, type == .screen, sb.isValid,
              let att = (CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let raw = att[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
              let displayed = att[.displayTime] as? UInt64, let stamp = sampleFence.stamp(displayed: displayed),
              let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        guard CVPixelBufferGetPixelFormatType(pb) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(pb, .readOnly) == kCVReturnSuccess else { return }
        defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
        let width = CVPixelBufferGetWidth(pb), height = CVPixelBufferGetHeight(pb), stride = CVPixelBufferGetBytesPerRow(pb)
        let pixels: CapturePixels, dirty: [CGRect]?
        if let lastPixels, lastPixels.matches(base: base, width: width, height: height, stride: stride) {
            pixels = lastPixels
            dirty = []
        } else {
            guard let fresh = CapturePixels(base: base, width: width, height: height, stride: stride) else { return }
            lastPixels = fresh
            pixels = fresh
            let reported = (att[.dirtyRects] as? [NSDictionary])?.compactMap { CGRect(dictionaryRepresentation: $0) }
            dirty = reported?.isEmpty == true ? nil : reported
        }
        guard delivery.enqueue(.init(stream: stream, pixels: pixels, dirty: dirty, displayed: displayed, stamp: stamp)) else { return }
        DispatchQueue.main.async {
            guard let sample = self.delivery.take(),
                  sample.authorized(stream: self.stream, after: self.framesAfter, fence: self.sampleFence) else { return }
            self.onFrame?(sample.pixels, sample.dirty, sample.displayed, sample.stamp)
        }
    }
}
