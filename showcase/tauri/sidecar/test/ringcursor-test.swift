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
        try expect(start, .hide)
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
        try expect(start, .hide, id: 2)
        try expect(event, .show(point), id: 2)
        try expect(dock, .hide, id: 3)
        try expect(stop, nil, id: 2)
        try expect(event, nil, id: 2)
        try expect(event, .show(point), id: 3)
        try expect(["bounds": [10, 30, 20, -40], "i": 1], .hide, id: 3)
        try expect(["bounds": [10, 30], "i": 2], .hide, id: 3)
        try expect(["reset": true], .hide)
        try expect(event, nil, id: 3)
        try expect(dock, nil, id: 3)
        try expect(event, nil, id: 3)
        try expect(start, .hide, id: 4)
        try expect(event, .show(point), id: 4)
        try expect(stop, .hide, id: 4)
        let display = CGRect(x: -1440, y: -900, width: 1440, height: 900)
        let (normal, flipped) = RingMark.placement(point, in: display, dock: false)
        precondition(!flipped && normal.x == 815.5 && normal.y + RingMark.offset == 180.25)
        let bottom = CGPoint(x: -10, y: -10)
        let (high, inverted) = RingMark.placement(bottom, in: display, dock: false)
        precondition(inverted && high.y - RingMark.offset == 10)
        let home = RingMark.placement(point, in: display, dock: true)
        precondition(!home.flipped && home.position == CGPoint(x: 815.5, y: 180.25))
        for dark in [false, true] {
            guard let mark = RingMark.image(dark: dark) else { fatalError("Missing mark") }
            precondition(mark.width == 64 && mark.height == 64)
        }
    }
}
