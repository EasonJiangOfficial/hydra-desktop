import AppKit
import ApplicationServices
import Foundation

// Puts windows and apps back as they were before Hydra acted on a guess. Both looks are the voice's own screen reports (screenNow).
// Only what still stands exactly as Hydra left it is put back: anything a person changed since stays theirs.

struct PlaceStep: Equatable {
    let what: String, pid: Int
    var window = 0, frame: [Int] = []
}

struct PlaceLook {
    struct App: Equatable { let pid: Int, hidden: Bool }
    struct Window: Equatable { let id: Int, pid: Int, frame: [Int] }
    var front = 0, frontWindow = 0
    var apps: [App] = [], shown: [Window] = [], minimized: [Window] = [], all: Set<Int>? = nil

    init(_ o: [String: Any]) {
        let at = o["front"] as? [String: Any]
        front = o["own"] as? Int ?? at?["pid"] as? Int ?? 0
        frontWindow = o["own"] == nil ? at?["window"] as? Int ?? 0 : 0
        apps = (o["apps"] as? [[String: Any]] ?? []).map { App(pid: $0["pid"] as? Int ?? 0, hidden: $0["hidden"] as? Bool ?? false) }
        let list = { (key: String) in (o[key] as? [[String: Any]] ?? []).map { Window(id: $0["id"] as? Int ?? 0, pid: $0["pid"] as? Int ?? 0, frame: $0["bounds"] as? [Int] ?? []) }.filter { $0.id != 0 } }
        shown = list("windows"); minimized = list("minimized"); all = (o["all"] as? [Int]).map(Set.init)
    }
    func app(_ pid: Int) -> App? { apps.first { $0.pid == pid } }
    func shows(_ id: Int) -> Window? { shown.first { $0.id == id } }
    func holds(_ id: Int) -> Bool { minimized.contains { $0.id == id } }
}

func samePlace(_ a: [Int], _ b: [Int]) -> Bool { a.count == 4 && b.count == 4 && zip(a, b).allSatisfy { abs($0 - $1) <= 2 } }

/// The windows to raise, deepest first, that turn the order `now` back into `then`: the fewest that do.
func raisesBack(from now: [Int], to then: [Int]) -> [Int] {
    let both = Set(now).intersection(then), a = now.filter(both.contains), b = then.filter(both.contains)
    let kept = (0...b.count).first { k in a.filter { !b[..<k].contains($0) } == Array(b[k...]) } ?? b.count
    return b[..<kept].reversed()
}

/// What to do so that `before` is there again, as far as `now` still equals `after`.
func placeSteps(before: PlaceLook, after: PlaceLook, now: PlaceLook) -> [PlaceStep] {
    var steps: [PlaceStep] = []
    let started = after.apps.filter { a in before.app(a.pid) == nil && now.app(a.pid) != nil }.map(\.pid)
    for w in before.minimized where after.shows(w.id) != nil && now.shows(w.id) != nil { steps.append(PlaceStep(what: "minimize", pid: w.pid, window: w.id)) }
    for w in before.shown {
        if after.holds(w.id), now.holds(w.id) { steps.append(PlaceStep(what: "restore", pid: w.pid, window: w.id)) }
        if let a = after.shows(w.id), let n = now.shows(w.id), !samePlace(a.frame, w.frame), samePlace(n.frame, a.frame) { steps.append(PlaceStep(what: "move", pid: w.pid, window: w.id, frame: w.frame)) }
    }
    for a in before.apps {
        guard let then = after.app(a.pid), let here = now.app(a.pid), then.hidden != a.hidden, here.hidden == then.hidden else { continue }
        steps.append(PlaceStep(what: a.hidden ? "hide" : "unhide", pid: a.pid))
    }
    // Closed only when it did not exist anywhere before: a window on another Space was merely out of sight.
    if let all = before.all {
        for w in after.shown where !all.contains(w.id) && before.app(w.pid) != nil && now.shows(w.id) != nil { steps.append(PlaceStep(what: "close", pid: w.pid, window: w.id)) }
    }
    steps += started.map { PlaceStep(what: "quit", pid: $0) }
    let untouched = now.front == after.front && (now.frontWindow == after.frontWindow || after.frontWindow == 0)
    guard untouched, before.front != 0 else { return steps }
    let order = now.shown.map(\.id).filter { id in after.shows(id) != nil }
    if order == after.shown.map(\.id).filter({ id in now.shows(id) != nil }) {
        for id in raisesBack(from: order, to: before.shown.map(\.id)) where id != before.frontWindow {
            if let w = before.shows(id) { steps.append(PlaceStep(what: "raise", pid: w.pid, window: id)) }
        }
    }
    if before.front != after.front || before.frontWindow != after.frontWindow || !steps.isEmpty { steps.append(PlaceStep(what: "front", pid: before.front, window: before.frontWindow)) }
    return steps
}

/// {"before":<look>,"after":<look>}
func place(_ spec: [String: Any]) -> Never {
    guard let b = spec["before"] as? [String: Any], let a = spec["after"] as? [String: Any] else { fail("place needs both looks.") }
    let before = PlaceLook(b), steps = placeSteps(before: before, after: PlaceLook(a), now: PlaceLook(screenNow()))
    var left: [String] = []
    for step in steps {
        guard let run = NSRunningApplication(processIdentifier: pid_t(step.pid)), !run.isTerminated else { left.append(step.what); continue }
        let app = AXUIElementCreateApplication(run.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 1)
        let win = step.window == 0 ? nil : axWindows(app).first { windowNumber($0) == step.window }
        var ok = false
        switch step.what {
        case "hide": run.hide(); ok = settles(1) { run.isHidden }
        case "unhide": run.unhide(); ok = settles(1) { !run.isHidden }
        case "quit": ok = !axWindows(app).contains(where: edited) && run.terminate()
        case "front":
            if let win { ok = raise(win, app, run) } else { run.activate(options: []); ok = settles(1) { frontPid() == run.processIdentifier } }
        default:
            guard let win else { break }
            switch step.what {
            case "minimize", "restore":
                let on = step.what == "minimize"
                AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, on ? kCFBooleanTrue : kCFBooleanFalse)
                ok = settles(1.2) { flag(win, kAXMinimizedAttribute) == on }
            case "move":
                let r = CGRect(x: step.frame[0], y: step.frame[1], width: step.frame[2], height: step.frame[3])
                ok = settles(1.2) { setFrame(win, r) && frame(win).map { samePlace([Int($0.minX), Int($0.minY), Int($0.width), Int($0.height)], step.frame) } == true }
            case "raise": ok = AXUIElementPerformAction(win, kAXRaiseAction as CFString) == .success
            case "close":
                guard !edited(win), let button = attr(win, kAXCloseButtonAttribute) else { break }
                AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString)
                ok = settles(1) { !axWindows(app).contains { windowNumber($0) == step.window } }
            default: break
            }
        }
        if !ok { left.append(step.what) }
    }
    out(["ok": true, "done": steps.map(\.what), "left": left])
}

func placeSelfTest(_ check: (String, Bool) -> Void) {
    func look(front: (Int, Int), shown: [(Int, Int, [Int])], minimized: [(Int, Int)] = [], apps: [Int: Bool], all: [Int] = [10, 20]) -> PlaceLook {
        PlaceLook(["front": ["pid": front.0, "window": front.1], "windows": shown.map { ["id": $0.0, "pid": $0.1, "bounds": $0.2] as [String: Any] },
                   "minimized": minimized.map { ["id": $0.0, "pid": $0.1] as [String: Any] }, "apps": apps.map { ["pid": $0.key, "hidden": $0.value] as [String: Any] }, "all": all])
    }
    let r = [0, 0, 400, 300], s = [500, 0, 400, 300], two = [1: false, 2: false]
    let base = look(front: (1, 10), shown: [(10, 1, r), (20, 2, r)], apps: two)
    let steps = { (b: PlaceLook, a: PlaceLook, n: PlaceLook) in placeSteps(before: b, after: a, now: n) }
    let forward = look(front: (2, 20), shown: [(20, 2, r), (10, 1, r)], apps: two)
    check("place: an app that came forward goes back behind the one that was in front", steps(base, forward, forward) == [PlaceStep(what: "front", pid: 1, window: 10)])
    let elsewhere = look(front: (1, 11), shown: [(11, 1, r), (20, 2, r), (10, 1, r)], apps: two)
    check("place: when a person went to another window since, the front is theirs", steps(base, forward, elsewhere).isEmpty)
    let moved = look(front: (1, 10), shown: [(10, 1, s), (20, 2, r)], apps: two), movedAgain = look(front: (1, 10), shown: [(10, 1, [9, 9, 100, 100]), (20, 2, r)], apps: two)
    check("place: a moved window gets its old frame", steps(base, moved, moved).first == PlaceStep(what: "move", pid: 1, window: 10, frame: r))
    check("place: a window the person moved since stays there", steps(base, moved, movedAgain).isEmpty)
    let down = look(front: (2, 20), shown: [(20, 2, r)], minimized: [(10, 1)], apps: two), gone = look(front: (2, 20), shown: [(20, 2, r)], apps: two)
    check("place: a minimized window comes back to the front", steps(base, down, down) == [PlaceStep(what: "restore", pid: 1, window: 10), PlaceStep(what: "front", pid: 1, window: 10)])
    check("place: a window that is closed by now is not looked for", !steps(base, down, gone).contains { $0.what == "restore" })
    let hidden = look(front: (2, 20), shown: [(20, 2, r)], apps: [1: true, 2: false])
    check("place: a hidden app is shown again", steps(base, hidden, hidden).first == PlaceStep(what: "unhide", pid: 1))
    let wasHidden = look(front: (2, 20), shown: [(20, 2, r)], apps: [1: true, 2: false]), shownNow = look(front: (1, 10), shown: [(10, 1, r), (20, 2, r)], apps: two)
    check("place: an app that was hidden is hidden, and its window is never closed", steps(wasHidden, shownNow, shownNow).map(\.what) == ["hide", "front"])
    let launched = look(front: (3, 30), shown: [(30, 3, r), (10, 1, r), (20, 2, r)], apps: [1: false, 2: false, 3: false])
    check("place: only an app Hydra started is quit", steps(base, launched, launched).map(\.what) == ["quit", "front"])
    let bare = look(front: (1, 10), shown: [(10, 1, r)], apps: two), opened = look(front: (2, 21), shown: [(21, 2, r), (10, 1, r)], apps: two)
    check("place: a window an open app made for Hydra is closed", steps(bare, opened, opened).map(\.what) == ["close", "front"])
    let otherSpace = look(front: (1, 10), shown: [(10, 1, r)], apps: two, all: [10, 20, 21])
    check("place: a window that was on another Space is never closed", steps(otherSpace, opened, opened).map(\.what) == ["front"])
    check("place: a window with no record of what there was before is never closed", !steps(PlaceLook(["front": ["pid": 1, "window": 10], "apps": [["pid": 1], ["pid": 2]]]), opened, opened).contains { $0.what == "close" })
    check("place: the fewest raises give the old order back", raisesBack(from: [3, 1, 2], to: [1, 2, 3]) == [2, 1] && raisesBack(from: [2, 1, 3], to: [1, 2, 3]) == [1] && raisesBack(from: [1, 2], to: [1, 2]).isEmpty && raisesBack(from: [4, 1], to: [1, 2]).isEmpty)
    check("place: nothing changed, nothing is done", steps(base, base, base).isEmpty)
}
