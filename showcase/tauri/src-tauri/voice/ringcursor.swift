import AppKit
import QuartzCore

struct CursorSession {
    enum Action: Equatable { case hide, show(CGPoint), home(CGPoint) }
    private(set) var id = 0
    private(set) var active = false
    private(set) var dock: CGPoint?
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
            return dock.map(Action.home) ?? .hide
        }
        if msg["bounds"] == nil, msg["i"] == nil {
            if next == id {
                if active, let home = RingTarget(values: msg["dock"]) { dock = home.point }
                return nil
            }
            id = next
            step = -1
            active = true
            dock = RingTarget(values: msg["dock"])?.point
            return .hide
        }
        guard active, next == id, let index = msg["i"] as? Int, index > step else { return nil }
        step = index
        guard let target = RingTarget(values: msg["bounds"]) else { return .hide }
        return .show(target.point)
    }
}

// Freefall OverlayPanel and BuddyModel's preview/return, adapted for Hydra's visual-only cursor.
final class RingCursor: NSObject {
    private let report: ([String: Any]) -> Void
    private var session = CursorSession()
    private var panel: NSPanel?
    private var visibleID: Int?
    private let body = CALayer()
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
        case .home(let point): if panel != nil { fly(to: point, returning: true) }
        case nil: break
        }
    }

    @objc private func screenChanged(_ note: Notification) { hide() }

    private func hide() {
        flight += 1
        travelling = false
        body.removeAllAnimations()
        panel?.orderOut(nil)
        panel = nil
        if let id = visibleID {
            visibleID = nil
            report(["type": "ring_cursor", "id": id, "visible": false])
        }
    }

    private func makePanel(_ screen: NSScreen) -> NSPanel {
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
        view.layer?.addSublayer(body)
        return panel
    }

    private func fly(to point: CGPoint, returning: Bool) {
        guard let screen = NSScreen.screens.first(where: { Self.bounds($0).contains(point) }) else { return hide() }
        let bounds = Self.bounds(screen)
        let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let same = panel?.frame == screen.frame
        if returning && (reduce || !same) { return hide() }
        let from = same ? (body.presentation() ?? body).position : session.dock.flatMap {
            panel == nil && bounds.contains($0) ? RingMark.placement($0, in: bounds, dock: true).position : nil
        }
        if !same {
            panel?.orderOut(nil)
            panel = makePanel(screen)
        }
        guard let panel else { return }
        let (to, flip) = RingMark.placement(point, in: bounds, dock: returning)
        let dark = panel.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        guard let image = RingMark.image(dark: dark) else { return hide() }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        flight += 1
        let token = flight
        travelling = !returning
        body.removeAllAnimations()
        body.bounds = CGRect(x: 0, y: 0, width: RingMark.size, height: RingMark.size)
        body.contents = image
        body.setAffineTransform(CGAffineTransform(scaleX: 1, y: flip ? -1 : 1))
        body.position = to
        let animation: CABasicAnimation
        if !reduce, let from {
            animation = CABasicAnimation(keyPath: "position")
            animation.fromValue = from
            animation.toValue = to
        } else {
            animation = CABasicAnimation(keyPath: "opacity")
            animation.fromValue = reduce ? 1 : 0
            animation.toValue = 1
        }
        animation.duration = 0.2
        animation.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        CATransaction.setCompletionBlock { [weak self] in
            guard let self, self.flight == token else { return }
            self.travelling = false
            guard !self.session.active else { return }
            if !returning, let dock = self.session.dock {
                self.fly(to: dock, returning: true)
            } else {
                self.hide()
            }
        }
        body.add(animation, forKey: "flight")
        CATransaction.commit()
        if !same { panel.orderFrontRegardless() }
        if visibleID == nil {
            visibleID = session.id
            report(["type": "ring_cursor", "id": session.id, "visible": true])
        }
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

    static func placement(_ point: CGPoint, in bounds: CGRect, dock: Bool) -> (position: CGPoint, flipped: Bool) {
        var local = CGPoint(x: point.x - bounds.minX, y: bounds.maxY - point.y)
        let flip = !dock && local.y < size / 2 + offset
        if !dock { local.y += flip ? offset : -offset }
        return (local, flip)
    }

    static func image(dark: Bool) -> CGImage? {
        let pixels = Int(size * 2)
        let rgb = CGColorSpaceCreateDeviceRGB()
        guard let c = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                                space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        c.translateBy(x: size, y: size)
        c.scaleBy(x: 2, y: -2)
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
