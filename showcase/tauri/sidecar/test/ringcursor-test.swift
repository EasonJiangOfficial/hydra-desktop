import AppKit

@main
struct CursorTest {
    static func main() throws {
        let point = CGPoint(x: -624.5, y: -180.25)
        let target = RingTarget(RingTarget.spot(point))!
        let event = target.event(step: 0, foreground: true, interrupted: false)!
        precondition(Set(event.keys) == ["ev", "i", "bounds"] && event["ev"] as? String == "target")
        precondition(target.event(step: 0, foreground: false, interrupted: false) == nil)
        precondition(target.event(step: 0, foreground: true, interrupted: true) == nil)
        precondition(RingTarget(.zero) == nil && RingTarget(nil) == nil)
        var session = CursorSession()
        func receive(_ msg: [String: Any], id: Int = 1) throws -> CursorSession.Action? {
            var command: [String: Any] = ["cmd": "ring_cursor", "id": id, "on": true]
            command.merge(msg) { _, value in value }
            let wire = try JSONSerialization.data(withJSONObject: command)
            return session.receive(try JSONSerialization.jsonObject(with: wire) as! [String: Any])
        }
        let start: [String: Any] = [:]
        let stop: [String: Any] = ["on": false]
        let dock: [String: Any] = ["dock": [100, 120, 40, 40]]
        let expectedHome = CGPoint(x: 120, y: 140)
        func expect(_ msg: [String: Any], _ action: CursorSession.Action?, id: Int = 1) throws {
            let actual = try receive(msg, id: id)
            precondition(actual == action, "Expected \(String(describing: action)), got \(String(describing: actual))")
        }
        try expect(event, nil)
        try expect(start, nil)
        try expect(start, nil)
        try expect(event, .show(point))
        try expect(event, nil)
        try expect(dock, nil)
        try expect(["bounds": [10, 30, 20, 40], "i": 2], .show(CGPoint(x: 20, y: 50)))
        try expect(["bounds": [10, 30, 20, 40], "i": 1], nil)
        try expect(stop, .home(expectedHome))
        try expect(stop, nil)
        try expect(dock, nil)
        try expect(["bounds": [10, 30, 20, 40], "i": 3], nil)
        try expect(start, nil, id: 2)
        try expect(event, .show(point), id: 2)
        try expect(dock, nil, id: 3)
        try expect(stop, nil, id: 2)
        try expect(event, nil, id: 2)
        try expect(event, .show(point), id: 3)
        try expect(["bounds": [10, 30, 20, -40], "i": 1], nil, id: 3)
        try expect(["bounds": [10, 30], "i": 2], nil, id: 3)
        try expect(["bounds": [10, 30, 20, 40], "i": 2], .show(CGPoint(x: 20, y: 50)), id: 3)
        try expect(["reset": true], .hide)
        try expect(event, nil, id: 3)
        try expect(dock, nil, id: 3)
        try expect(event, nil, id: 3)
        try expect(start, nil, id: 4)
        try expect(event, .show(point), id: 4)
        try expect(stop, .hide, id: 4)
        let display = CGRect(x: -1440, y: -900, width: 1440, height: 900)
        let cursor = RingPose(target: point, display: display)
        let normal = cursor.local(in: display)
        precondition(!cursor.flipped && normal.x == 815.5 && normal.y + RingMark.offset == 180.25)
        let edge = RingPose(target: CGPoint(x: -10, y: -10), display: display)
        precondition(edge.flipped && edge.local(in: display).y - RingMark.offset == 10)
        let primary = CGRect(x: 0, y: 0, width: 1280, height: 920)
        let home = RingPose(dock: RingTarget(values: [100.0, 120.0, 40.0, 40.0])!)
        precondition(home.center == expectedHome && home.size > cursor.size)
        precondition(home.local(in: primary) == CGPoint(x: 120, y: 780))
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for screen in [display, primary] {
            let layer = CALayer()
            func checkFlight(_ from: RingPose?, _ to: RingPose) {
                to.apply(to: layer, display: screen, from: from)
                let move = layer.animation(forKey: "position") as! CABasicAnimation
                let scale = layer.animation(forKey: "bounds") as! CABasicAnimation
                precondition(move.fromValue as? CGPoint == (from ?? to).local(in: screen))
                precondition(move.toValue as? CGPoint == to.local(in: screen))
                precondition((scale.fromValue as! CGRect).width == (from ?? to).size)
                precondition((scale.toValue as! CGRect).width == to.size)
                precondition(move.duration == scale.duration)
                let pose = RingPose(layer: layer, display: screen)
                precondition(abs(pose.center.x - to.center.x) < 0.001 && abs(pose.center.y - to.center.y) < 0.001)
            }
            checkFlight(home, cursor)
            checkFlight(cursor, edge)
            checkFlight(edge, home)
            checkFlight(nil, cursor)
        }
        CATransaction.commit()
        for dark in [false, true] {
            guard let mark = RingMark.image(dark: dark) else { fatalError("Missing mark") }
            precondition(mark.width == 64 && mark.height == 64)
            precondition(RingMark.image(dark: dark, extent: home.size)!.width >= Int(home.size * 2))
        }
    }
}
