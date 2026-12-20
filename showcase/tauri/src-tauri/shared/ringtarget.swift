import Foundation

struct RingTarget {
    let bounds: CGRect
    var point: CGPoint { CGPoint(x: bounds.midX, y: bounds.midY) }

    init?(_ bounds: CGRect?) {
        guard let b = bounds, b.width > 0, b.height > 0, b.midX.isFinite, b.midY.isFinite else { return nil }
        self.bounds = b
    }

    init?(values: Any?) {
        guard let a = values as? [Double], a.count == 4, a[2] > 0, a[3] > 0 else { return nil }
        self.init(CGRect(x: a[0], y: a[1], width: a[2], height: a[3]))
    }

    static func spot(_ p: CGPoint) -> CGRect {
        CGRect(x: p.x - 6, y: p.y - 6, width: 12, height: 12)
    }

    func event(step: Int, foreground: Bool, interrupted: Bool) -> [String: Any]? {
        guard foreground, !interrupted else { return nil }
        return ["ev": "target", "i": step, "bounds": [bounds.minX, bounds.minY, bounds.width, bounds.height]]
    }
}
