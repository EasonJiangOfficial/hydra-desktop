import Foundation

// The helper's own rules (hands/placerules.swift) for a pretend Mac: one line of JSON in, one line out.
var touches = Touches()
while let line = readLine() {
    let o = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
    var said: Any = [String]()
    switch o["do"] as! String {
    case "look":
        touches.look(front: o["front"] as! Int, keys: o["keys"] as! Int, clicks: o["clicks"] as! Int)
        said = ["touched": touches.touched.sorted(), "came": touches.came.map { [$0.key, $0.value] }] as [String: Any]
    case "click": touches.click(target: o["target"] as! Int, top: o["top"] as? Int, passes: o["passes"] as? Bool ?? false)
    default:
        func look(_ key: String) -> PlaceLook? { (o[key] as? [String: Any]).map(PlaceLook.init) }
        said = placeSteps(before: look("before")!, after: look("after")!, now: look("now")!, act: PlaceAct(o["act"] as! [String: Any]), began: o["began"] as? Int ?? 0, last: look("last")).map(\.what)
    }
    print(String(decoding: try! JSONSerialization.data(withJSONObject: said), as: UTF8.self)); fflush(stdout)
}
