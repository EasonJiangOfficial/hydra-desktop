import AppKit
import QuartzCore

struct CursorSession {
    enum Action: Equatable { case hide, show(CGPoint), home(CGPoint) }
    private(set) var id = 0
    private(set) var active = false
    private(set) var dock: RingTarget?
    private var step = -1

    mutating func receive(_ msg: [String: Any]) -> Action? {
        if msg["reset"] as? Bool == true {
            active = false
            dock = nil
            return .hide
        }
        guard let next = msg["id"] as? Int, next > 0, next >= id, let on = msg["on"] as? Bool else { return nil }
        if !on {
            guard active, next == id else { return nil }
            active = false
            return dock.map { .home($0.point) } ?? .hide
        }
        if msg["bounds"] == nil, msg["i"] == nil {
            if next == id {
                if active, let home = RingTarget(values: msg["dock"]) { dock = home }
                return nil
            }
            id = next
            step = -1
            active = true
            dock = RingTarget(values: msg["dock"])
            return nil
        }
        guard active, next == id, let index = msg["i"] as? Int, index > step else { return nil }
        guard let target = RingTarget(values: msg["bounds"]) else { return nil }
        step = index
        return .show(target.point)
    }
}

struct RingPose {
    let center: CGPoint
    let size: CGFloat
    let flipped: Bool

    init(center: CGPoint, size: CGFloat, flipped: Bool = false) {
        self.center = center
        self.size = size
        self.flipped = flipped
    }

    init(dock: RingTarget) {
        let diameter = min(dock.bounds.width, dock.bounds.height)
        self.init(center: dock.point, size: max(RingMark.size, diameter * RingMark.size / RingMark.diameter))
    }

    init(target: CGPoint, display: CGRect) {
        let flip = display.maxY - target.y < RingMark.size / 2 + RingMark.offset
        self.init(center: CGPoint(x: target.x, y: target.y + (flip ? -RingMark.offset : RingMark.offset)),
                  size: RingMark.size, flipped: flip)
    }

    func local(in display: CGRect) -> CGPoint {
        CGPoint(x: center.x - display.minX, y: display.maxY - center.y)
    }

    init(layer: CALayer, display: CGRect) {
        self.init(center: CGPoint(x: display.minX + layer.position.x, y: display.maxY - layer.position.y),
                  size: layer.bounds.width)
    }

    func apply(to body: CALayer, display: CGRect, from: RingPose?) {
        body.removeAllAnimations()
        body.bounds = CGRect(x: 0, y: 0, width: size, height: size)
        body.position = local(in: display)
        body.setAffineTransform(CGAffineTransform(scaleX: 1, y: flipped ? -1 : 1))
        let move = CABasicAnimation(keyPath: "position")
        move.fromValue = from?.local(in: display) ?? body.position
        move.toValue = body.position
        let scale = CABasicAnimation(keyPath: "bounds")
        let initial = from?.size ?? size
        scale.fromValue = CGRect(x: 0, y: 0, width: initial, height: initial)
        scale.toValue = body.bounds
        for animation in [move, scale] {
            animation.duration = 0.2
            animation.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            body.add(animation, forKey: animation.keyPath)
        }
    }
}

// Freefall OverlayPanel and BuddyModel's preview/return, adapted for Hydra's visual-only cursor.
final class RingCursor: NSObject {
    private let report: ([String: Any]) -> Void
    private var session = CursorSession()
    private struct Overlay {
        let panel: NSPanel
        let display: CGRect
        let body: CALayer
    }
    private var overlays = [Overlay]()
    private var origin: RingPose?
    private var visibleID: Int?
    private var flight = 0
    private var travelling = false

    init(report: @escaping ([String: Any]) -> Void) {
        self.report = report
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(screenChanged(_:)), name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }

    func receive(_ msg: [String: Any]) {
        let action = session.receive(msg)
        if travelling, msg["on"] as? Bool == false, msg["reset"] as? Bool != true { return }
        switch action {
        case .hide: hide()
        case .show(let point): fly(to: point, returning: false)
        case .home(let point): if !overlays.isEmpty { fly(to: point, returning: true) }
        case nil: break
        }
    }

    @objc private func screenChanged(_ note: Notification) { hide() }

    private func hide() {
        flight += 1
        travelling = false
        origin = nil
        for overlay in overlays {
            overlay.body.removeAllAnimations()
            overlay.panel.orderOut(nil)
        }
        overlays.removeAll()
        if visibleID != nil {
            visibleID = nil
            report(["type": "ring_cursor", "id": session.id, "visible": false])
        }
    }

    private func makePanel(_ screen: NSScreen) -> Overlay {
        let panel = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        panel.sharingType = .none
        panel.setFrame(screen.frame, display: false)
        let view = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
        view.wantsLayer = true
        panel.contentView = view
        let body = CALayer()
        view.layer?.addSublayer(body)
        return Overlay(panel: panel, display: Self.bounds(screen), body: body)
    }

    private func fly(to point: CGPoint, returning: Bool) {
        let screens = NSScreen.screens
        guard let screen = screens.first(where: { Self.bounds($0).contains(point) }) else { return hide() }
        let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if returning && reduce { return hide() }
        let dock = session.dock.flatMap { candidate in
            screens.contains(where: { Self.bounds($0).contains(candidate.point) }) ? RingPose(dock: candidate) : nil
        }
        let target = RingPose(target: point, display: Self.bounds(screen))
        let destination = returning ? dock ?? target : target
        let start = reduce ? nil : currentPose() ?? dock
        let opening = overlays.isEmpty
        if opening { overlays = screens.map(makePanel) }
        guard let panel = overlays.first?.panel else { return hide() }
        let dark = panel.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let extent = max(start?.size ?? RingMark.size, destination.size)
        guard let image = RingMark.image(dark: dark, extent: extent) else { return hide() }
        flight += 1
        let token = flight
        travelling = !returning
        origin = start ?? destination
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setCompletionBlock { [weak self] in
            guard let self, self.flight == token else { return }
            self.origin = nil
            self.travelling = false
            if returning { return self.hide() }
            guard !self.session.active else { return }
            if let dock = self.session.dock {
                self.fly(to: dock.point, returning: true)
            } else {
                self.hide()
            }
        }
        for overlay in overlays {
            overlay.body.contents = image
            destination.apply(to: overlay.body, display: overlay.display, from: start)
            if opening { overlay.panel.orderFrontRegardless() }
        }
        CATransaction.commit()
        if visibleID != session.id {
            visibleID = session.id
            report(["type": "ring_cursor", "id": session.id, "visible": true])
        }
    }

    private func currentPose() -> RingPose? {
        guard let overlay = overlays.first else { return nil }
        if let live = overlay.body.presentation(), !live.bounds.isEmpty {
            return RingPose(layer: live, display: overlay.display)
        }
        return origin ?? RingPose(layer: overlay.body, display: overlay.display)
    }

    private static func bounds(_ screen: NSScreen) -> CGRect {
        let id = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? CGMainDisplayID()
        return CGDisplayBounds(id)
    }
}

// The compact mark from Hydra Web rings/poses.ts and paint2d.ts, in Quartz points.
enum RingMark {
    static let size: CGFloat = 32
    private static let radius: CGFloat = 12 / (1 + 15.05 / 19.21)
    static let offset = 12 - radius

    static let diameter: CGFloat = 24

    static func image(dark: Bool, extent: CGFloat = size) -> CGImage? {
        let pixels = Int(min(extent, 8 * size).rounded(.up) * 2)
        let rgb = CGColorSpaceCreateDeviceRGB()
        guard let c = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                                space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let midpoint = CGFloat(pixels) / 2
        c.translateBy(x: midpoint, y: midpoint)
        c.scaleBy(x: CGFloat(pixels) / size, y: -CGFloat(pixels) / size)
        let hi: [CGFloat] = dark ? [244, 244, 247] : [176, 177, 183]
        let lo: [CGFloat] = dark ? [128, 129, 135] : [58, 58, 62]
        var colors = [CGFloat]()
        for shade in [CGFloat(1), 0.45, 0] {
            for i in 0..<3 { colors.append((lo[i] + (hi[i] - lo[i]) * shade) / 255) }
            colors.append(1)
        }
        guard let metal = CGGradient(colorSpace: rgb, colorComponents: colors, locations: [0, 0.55, 1], count: 3) else { return nil }
        let stroke = 1.6 * (1.25 + 0.6 * log2(24.0 / 16))
        for front in [false, true] {
            for angle in [-90.0, 150, 30] {
                let a = angle * .pi / 180
                let center = CGPoint(x: cos(a) * offset, y: sin(a) * offset)
                let path = CGMutablePath()
                let t = CGAffineTransform(translationX: center.x, y: center.y).rotated(by: a).scaledBy(x: 1, y: cos(18 * .pi / 180))
                path.addArc(center: .zero, radius: radius, startAngle: front ? 0 : .pi, endAngle: front ? .pi : .pi * 2, clockwise: false, transform: t)
                c.setStrokeColor(gray: dark ? 0 : 1, alpha: 0.45)
                c.setLineWidth(stroke + 2)
                c.addPath(path)
                c.strokePath()
                c.saveGState()
                c.setLineWidth(stroke)
                c.addPath(path)
                c.replacePathWithStrokedPath()
                c.clip()
                c.drawLinearGradient(metal, start: CGPoint(x: center.x - radius, y: center.y - radius),
                                     end: CGPoint(x: center.x + radius, y: center.y + radius), options: [])
                c.restoreGState()
            }
        }
        return c.makeImage()
    }
}
