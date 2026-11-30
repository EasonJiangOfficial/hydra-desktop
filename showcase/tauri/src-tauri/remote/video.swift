// Optional Phone View video. Only the private buffer with concrete redactions is sent to the encoder.
import Accelerate
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

/// Exact owned BGRA bytes, captured before the caller returns its source buffer.
struct RemoteVideoSource {
    let bytes: CFData
    let width: Int
    let height: Int
    let stride: Int

    /// Compatibility with the #23 capture path. The joined capture path can reuse its owned CFData directly.
    init?(image: CGImage) {
        let alpha = image.alphaInfo
        guard image.bitsPerComponent == 8, image.bitsPerPixel == 32,
              image.bitmapInfo.contains(.byteOrder32Little), alpha == .premultipliedFirst || alpha == .noneSkipFirst,
              let bytes = image.dataProvider?.data else { return nil }
        self.init(bytes: bytes, width: image.width, height: image.height, stride: image.bytesPerRow)
    }

    init(bytes: CFData, width: Int, height: Int, stride: Int) {
        self.bytes = bytes
        self.width = width
        self.height = height
        self.stride = stride
    }
}

private struct RemoteAccessUnit {
    let bytes: Data
    let key: Bool
}

@available(macOS 14.0, *)
private final class RemoteH264 {
    private let session: VTCompressionSession
    private let duration: CMTime
    private let scratch: VideoScratch?

    init(width: Int, height: Int, sourceWidth: Int, sourceHeight: Int, fps: Int) throws {
        scratch = width == sourceWidth / 2 * 2 && height == sourceHeight / 2 * 2
            ? nil : VideoScratch(width: sourceWidth, height: sourceHeight)
        duration = CMTime(value: 1, timescale: Int32(fps))
        var result: VTCompressionSession?
        let spec = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true,
                    kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true] as CFDictionary
        let surface = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
                       kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary
        try Self.check(VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height),
                                                  codecType: kCMVideoCodecType_H264, encoderSpecification: spec,
                                                  imageBufferAttributes: surface, compressedDataAllocator: nil,
                                                  outputCallback: nil, refcon: nil, compressionSessionOut: &result))
        guard let result else { throw VideoFailure(stage: "session") }
        session = result
        do {
            try Self.check(VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue))
            try Self.check(VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel))
            try Self.check(VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: fps as CFNumber))
            let targetBitRate = 2_400_000
            try Self.check(VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: targetBitRate as CFNumber))
            try Self.check(VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: fps as CFNumber))
            try Self.check(VTCompressionSessionPrepareToEncodeFrames(session))
        } catch {
            VTCompressionSessionInvalidate(session)
            throw error
        }
    }

    deinit { VTCompressionSessionInvalidate(session) }

    private static func check(_ status: OSStatus, line: Int = #line) throws {
        guard status == noErr else { throw VideoFailure(stage: "VideoToolbox \(status) at line \(line)") }
    }

    private func outputBuffer() throws -> CVPixelBuffer {
        var pixelBuffer: CVPixelBuffer?
        guard let pool = VTCompressionSessionGetPixelBufferPool(session) else { throw VideoFailure(stage: "pool") }
        try Self.check(CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixelBuffer))
        guard let pixelBuffer else { throw VideoFailure(stage: "surface") }
        return pixelBuffer
    }

    // Only owned memory with concrete masks enters VideoToolbox. Paint before resizing,
    // so resampling cannot pull pixels from under a shield into its visible neighbors.
    func copyRedacted(_ source: RemoteVideoSource, shields: [CGRect]) throws -> CVPixelBuffer {
        let pixelBuffer = try outputBuffer()
        let width = CVPixelBufferGetWidth(pixelBuffer), height = CVPixelBufferGetHeight(pixelBuffer)
        guard source.stride >= source.width * 4, CFDataGetLength(source.bytes) >= source.stride * source.height,
              let from = CFDataGetBytePtr(source.bytes),
              CVPixelBufferGetPixelFormatType(pixelBuffer) == kCVPixelFormatType_32BGRA,
              shields.allSatisfy({ [$0.minX, $0.minY, $0.maxX, $0.maxY].allSatisfy(\.isFinite) }) else {
            throw VideoFailure(stage: "capture format or mask mismatch")
        }
        try Self.check(CVPixelBufferLockBaseAddress(pixelBuffer, []))
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
        guard let to = CVPixelBufferGetBaseAddress(pixelBuffer) else { throw VideoFailure(stage: "no pixel surface") }
        let dstStride = CVPixelBufferGetBytesPerRow(pixelBuffer)
        guard dstStride >= width * 4 else { throw VideoFailure(stage: "pixel buffer stride") }
        if let scratch {
            Self.copy(from, sourceStride: source.stride, to: scratch.data, stride: scratch.stride,
                      width: source.width, height: source.height)
            Self.paint(shields, into: scratch.data, width: source.width, height: source.height, stride: scratch.stride)
            var input = vImage_Buffer(data: scratch.data, height: vImagePixelCount(source.height),
                                      width: vImagePixelCount(source.width), rowBytes: scratch.stride)
            var output = vImage_Buffer(data: to, height: vImagePixelCount(height),
                                       width: vImagePixelCount(width), rowBytes: dstStride)
            guard vImageScale_ARGB8888(&input, &output, nil, vImage_Flags(kvImageNoFlags)) == kvImageNoError else {
                throw VideoFailure(stage: "protected resize")
            }
            let map = CGAffineTransform(scaleX: CGFloat(width) / CGFloat(source.width),
                                        y: CGFloat(height) / CGFloat(source.height))
            Self.paint(shields.map { $0.applying(map) }, into: to, width: width, height: height, stride: dstStride)
        } else {
            Self.copy(from, sourceStride: source.stride, to: to, stride: dstStride, width: width, height: height)
            Self.paint(shields, into: to, width: width, height: height, stride: dstStride)
        }
        Self.clearPadding(to, width: width, height: height, stride: dstStride)
        return pixelBuffer
    }

    private static func copy(_ from: UnsafeRawPointer, sourceStride: Int, to: UnsafeMutableRawPointer, stride: Int,
                             width: Int, height: Int) {
        for y in 0..<height { memcpy(to + y * stride, from + y * sourceStride, width * 4) }
    }

    private static func clearPadding(_ surface: UnsafeMutableRawPointer, width: Int, height: Int, stride: Int) {
        let visible = width * 4
        if stride > visible {
            for y in 0..<height { memset(surface + y * stride + visible, 0, stride - visible) }
        }
    }

    private static func paint(_ shields: [CGRect], into surface: UnsafeMutableRawPointer, width: Int, height: Int, stride: Int) {
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        for shield in shields {
            let rect = shield.integral.insetBy(dx: -2, dy: -2).intersection(bounds)
            if rect.isNull || rect.isEmpty { continue }
            for y in Int(rect.minY)..<Int(rect.maxY) {
                let row = (surface + y * stride).assumingMemoryBound(to: UInt32.self)
                for x in Int(rect.minX)..<Int(rect.maxX) { row[x] = 0xff000000 }
            }
        }
    }

    func encode(_ buffer: CVPixelBuffer, index: UInt32, key: Bool, complete: @escaping (Result<RemoteAccessUnit?, Error>) -> Void) throws {
        let pts = CMTime(value: Int64(index), timescale: duration.timescale)
        let options = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        try Self.check(VTCompressionSessionEncodeFrame(session, imageBuffer: buffer, presentationTimeStamp: pts,
                                                       duration: duration, frameProperties: options, infoFlagsOut: nil) { status, flags, sample in
            complete(Result {
                try Self.check(status)
                if flags.contains(.frameDropped) { return nil }
                guard let sample else { throw VideoFailure(stage: "missing sample") }
                return try Self.annexB(sample)
            })
        })
    }

    private static func annexB(_ sample: CMSampleBuffer) throws -> RemoteAccessUnit {
        guard let format = CMSampleBufferGetFormatDescription(sample), let block = CMSampleBufferGetDataBuffer(sample) else {
            throw VideoFailure(stage: "empty access unit")
        }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
        let key = (attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) != true
        var result = Data()
        let start = Data([0, 0, 0, 1])
        var nalHeader: Int32 = 0
        var count = 0
        try check(CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: 0, parameterSetPointerOut: nil,
                                                                    parameterSetSizeOut: nil, parameterSetCountOut: &count,
                                                                    nalUnitHeaderLengthOut: &nalHeader))
        guard nalHeader == 4 else { throw VideoFailure(stage: "NAL length width") }
        if key {
            for index in 0..<count {
                var pointer: UnsafePointer<UInt8>?
                var length = 0
                try check(CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index,
                                                                            parameterSetPointerOut: &pointer,
                                                                            parameterSetSizeOut: &length,
                                                                            parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil))
                guard let pointer else { throw VideoFailure(stage: "parameter set") }
                result.append(start)
                result.append(pointer, count: length)
            }
        }
        var unit = Data(count: CMBlockBufferGetDataLength(block))
        try unit.withUnsafeMutableBytes { bytes in
            guard let base = bytes.baseAddress else { throw VideoFailure(stage: "empty block") }
            try check(CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: bytes.count, destination: base))
        }
        var offset = 0
        while offset < unit.count {
            guard offset + 4 <= unit.count else { throw VideoFailure(stage: "NAL prefix") }
            let length = unit.withUnsafeBytes { bytes in Int(UInt32(bigEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self))) }
            offset += 4
            guard length > 0, offset + length <= unit.count else { throw VideoFailure(stage: "NAL length") }
            result.append(start)
            result.append(unit[offset..<offset + length])
            offset += length
        }
        return RemoteAccessUnit(bytes: result, key: key)
    }
}

private final class VideoScratch {
    let data: UnsafeMutableRawPointer
    let stride: Int

    init(width: Int, height: Int) {
        stride = width * 4
        data = UnsafeMutableRawPointer.allocate(byteCount: stride * height, alignment: 64)
    }

    deinit { data.deallocate() }
}

private struct VideoFailure: Error { let stage: String }

enum RemoteVideoDrop: String {
    case encoderDropped
    case absentKey
    case messageTooLarge
}

enum RemoteVideoOutput {
    case frame(Data)
    case dropped(RemoteVideoDrop)
}

/// One in-flight access unit. The Remote owner checks the original capture and mask stamp again before sending it.
/// All methods and completion run on the main queue. The encoder callback never publishes bytes on its own.
@available(macOS 14.0, *)
final class RemoteVideo {
    static let version: UInt8 = 1
    static let fps = 60
    private static let keyInterval: UInt32 = 6
    private static let maxMessage = 60_000
    private let codec: RemoteH264
    private let width: Int
    private let height: Int
    private let work = DispatchQueue(label: "remote.video", qos: .userInitiated)
    private var active = true
    private var busy = false
    private var lastKey: UInt32?
    private var forceKey = true
    private var encodeWatchdog: DispatchWorkItem?

    init(width: Int, height: Int, maxWidth: Int? = nil, maxHeight: Int? = nil) throws {
        guard width >= 2, height >= 2 else { throw VideoFailure(stage: "invalid video geometry") }
        self.width = width
        self.height = height
        // The viewport changes only the coded surface. Input, masks and screen
        // geometry stay in the exact coordinate system the capture owner approved.
        let scale = min(1, Double(maxWidth ?? width) / Double(width), Double(maxHeight ?? height) / Double(height))
        let codedWidth = Int(Double(width) * scale) / 2 * 2
        let codedHeight = Int(Double(height) * scale) / 2 * 2
        guard codedWidth >= 2, codedHeight >= 2 else { throw VideoFailure(stage: "invalid video viewport") }
        codec = try RemoteH264(width: codedWidth, height: codedHeight, sourceWidth: width, sourceHeight: height, fps: Self.fps)
    }

    /// The explicit reset prevents referencing any input rejected by the pre-publication privacy fence.
    func invalidatePrediction() {
        forceKey = true
    }

    /// Cancels publications synchronously, even when hardware still owns an encode callback.
    func stop() {
        active = false
        encodeWatchdog?.cancel()
        encodeWatchdog = nil
    }

    /// False means no frame was admitted. Result includes the exact geometry and epoch in the wire header.
    func submit(_ source: RemoteVideoSource, masks: [CGRect], gen: UInt8, epoch: UInt32, id: UInt32,
                complete: @escaping (Result<RemoteVideoOutput, Error>) -> Void) -> Bool {
        guard active, !busy, source.width == width, source.height == height, epoch > 0, id > 0 else { return false }
        busy = true
        let key = forceKey || id &- (lastKey ?? 0) >= Self.keyInterval
        forceKey = false
        let timeout = DispatchWorkItem { [weak self] in
            guard let self, self.active, self.busy else { return }
            self.stop()
            complete(.failure(VideoFailure(stage: "encode deadline")))
        }
        encodeWatchdog = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(400), execute: timeout)
        let codec = self.codec
        work.async { [weak self] in
            let finish: (Result<RemoteAccessUnit?, Error>) -> Void = { outcome in
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.active, self.busy else { return }
                    self.busy = false
                    self.encodeWatchdog?.cancel()
                    self.encodeWatchdog = nil
                    switch outcome {
                    case let .failure(error):
                        self.invalidatePrediction()
                        complete(.failure(error))
                    case let .success(unit):
                        guard let unit else {
                            self.invalidatePrediction()
                            complete(.success(.dropped(.encoderDropped)))
                            return
                        }
                        if key && !unit.key {
                            self.invalidatePrediction()
                            complete(.success(.dropped(.absentKey)))
                            return
                        }
                        if unit.bytes.count + 12 > Self.maxMessage {
                            self.invalidatePrediction()
                            complete(.success(.dropped(.messageTooLarge)))
                            return
                        }
                        if unit.key { self.lastKey = id }
                        var frame = Data([Self.version, gen, unit.key ? 1 : 0, 0])
                        for value in [id, epoch] {
                            var network = value.bigEndian
                            Swift.withUnsafeBytes(of: &network) { frame.append(contentsOf: $0) }
                        }
                        frame.append(unit.bytes)
                        complete(.success(.frame(frame)))
                    }
                }
            }
            do {
                let redacted = try codec.copyRedacted(source, shields: masks)
                try codec.encode(redacted, index: id, key: key, complete: finish)
            } catch {
                finish(.failure(error))
            }
        }
        return true
    }
}
