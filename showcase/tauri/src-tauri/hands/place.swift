import AppKit
import ApplicationServices
import Foundation

// Puts windows and apps back as they were before Hydra acted on a guess. Both looks are the voice's own screen reports (screenNow).
// Only the window or app the act was about is touched, and only while it still stands exactly as Hydra left it: anything a person changed,
// opened or closed stays theirs. What can't be told apart is left as it is.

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

/// What the act was about, and what it made: known by number, or nothing. failed: it was refused or stopped, so what else changed was a person.
struct PlaceAct {
    var pid = 0, window = 0, openedApp = 0, openedWindow = 0, failed = false
    init(pid: Int = 0, window: Int = 0, openedApp: Int = 0, openedWindow: Int = 0, failed: Bool = false) {
        self.pid = pid; self.window = window; self.openedApp = openedApp; self.openedWindow = openedWindow; self.failed = failed
    }
    init(_ o: [String: Any]) {
        let made = o["opened"] as? [String: Any], id = made?["window"] as? Int ?? 0
        failed = o["failed"] as? Bool ?? false
        pid = o["pid"] as? Int ?? 0; window = o["window"] as? Int ?? 0
        openedWindow = failed ? 0 : id; openedApp = failed || id != 0 ? 0 : made?["pid"] as? Int ?? 0
    }
    func covers(_ w: PlaceLook.Window) -> Bool { window != 0 ? w.id == window : pid != 0 && w.pid == pid }
}

func samePlace(_ a: [Int], _ b: [Int]) -> Bool { a.count == 4 && b.count == 4 && zip(a, b).allSatisfy { abs($0 - $1) <= 2 } }

/// The windows to raise, deepest first, that turn the order `now` back into `then`: the fewest that do.
func raisesBack(from now: [Int], to then: [Int]) -> [Int] {
    let both = Set(now).intersection(then), a = now.filter(both.contains), b = then.filter(both.contains)
    let kept = (0...b.count).first { k in a.filter { !b[..<k].contains($0) } == Array(b[k...]) } ?? b.count
    return b[..<kept].reversed()
}

/// What to do so that `before` is there again, as far as `now` still equals `after`.
func placeSteps(before: PlaceLook, after: PlaceLook, now: PlaceLook, act: PlaceAct) -> [PlaceStep] {
    var steps: [PlaceStep] = []
    for w in before.minimized where act.covers(w) && after.shows(w.id) != nil && now.shows(w.id) != nil { steps.append(PlaceStep(what: "minimize", pid: w.pid, window: w.id)) }
    for w in before.shown where act.covers(w) {
        if after.holds(w.id), now.holds(w.id) { steps.append(PlaceStep(what: "restore", pid: w.pid, window: w.id)) }
        if act.window != 0, let a = after.shows(w.id), let n = now.shows(w.id), !samePlace(a.frame, w.frame), samePlace(n.frame, a.frame) { steps.append(PlaceStep(what: "move", pid: w.pid, window: w.id, frame: w.frame)) }
    }
    for a in before.apps where a.pid == act.pid {
        guard let then = after.app(a.pid), let here = now.app(a.pid), then.hidden != a.hidden, here.hidden == then.hidden else { continue }
        steps.append(PlaceStep(what: a.hidden ? "hide" : "unhide", pid: a.pid))
    }
    // Closed only when this act made it and it did not exist anywhere before: a window on another Space was merely out of sight.
    if act.openedWindow != 0, let all = before.all, !all.contains(act.openedWindow), let w = after.shows(act.openedWindow), before.app(w.pid) != nil, now.shows(w.id) != nil {
        steps.append(PlaceStep(what: "close", pid: w.pid, window: w.id))
    }
    // Quit only when this act started it, and nobody has opened a window in it since.
    if act.openedApp != 0, before.app(act.openedApp) == nil, after.app(act.openedApp) != nil, now.app(act.openedApp) != nil,
       now.shown.allSatisfy({ $0.pid != act.openedApp || after.shows($0.id) != nil }), now.minimized.allSatisfy({ $0.pid != act.openedApp || after.holds($0.id) }) {
        steps.append(PlaceStep(what: "quit", pid: act.openedApp))
    }
    guard !steps.isEmpty || !act.failed && act.pid != 0 && after.front == act.pid && (act.window == 0 || after.frontWindow == act.window) else { return steps }
    // In front of something that did not exist before and that this act did not make: the person opened it.
    let theirs = before.app(after.front) == nil && after.front != act.openedApp || before.all.map { after.frontWindow != 0 && !$0.contains(after.frontWindow) && after.front != act.openedApp && after.frontWindow != act.openedWindow } ?? false
    let untouched = !theirs && now.front == after.front && (now.frontWindow == after.frontWindow || after.frontWindow == 0)
    // What was in front has to be there still, or come back by these steps: put away by the person, it stays put away.
    let there = before.frontWindow == 0 || now.shows(before.frontWindow) != nil || steps.contains { $0.what == "restore" && $0.window == before.frontWindow || $0.what == "unhide" && $0.pid == before.front }
    guard untouched, there, before.front != 0 else { return steps }
    let order = now.shown.map(\.id).filter { id in after.shows(id) != nil }
    if order == after.shown.map(\.id).filter({ id in now.shows(id) != nil }) {
        for id in raisesBack(from: order, to: before.shown.map(\.id)) where id != before.frontWindow {
            if let w = before.shows(id) { steps.append(PlaceStep(what: "raise", pid: w.pid, window: id)) }
        }
    }
    if before.front != after.front || before.frontWindow != after.frontWindow || !steps.isEmpty { steps.append(PlaceStep(what: "front", pid: before.front, window: before.frontWindow)) }
    return steps
}

/// {"before":<look>,"after":<look>,"act":{"pid","window","opened":{"pid","window"},"failed"}}
func place(_ spec: [String: Any]) -> Never {
    guard let b = spec["before"] as? [String: Any], let a = spec["after"] as? [String: Any], let act = spec["act"] as? [String: Any] else { fail("place needs both looks and the act.") }
    let before = PlaceLook(b), steps = placeSteps(before: before, after: PlaceLook(a), now: PlaceLook(screenNow()), act: PlaceAct(act))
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
                axPress(button as! AXUIElement)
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
    let steps = { (b: PlaceLook, a: PlaceLook, n: PlaceLook, act: PlaceAct) in placeSteps(before: b, after: a, now: n, act: act) }
    let forward = look(front: (2, 20), shown: [(20, 2, r), (10, 1, r)], apps: two)
    check("place: an app that came forward goes back behind the one that was in front", steps(base, forward, forward, PlaceAct(pid: 2)) == [PlaceStep(what: "front", pid: 1, window: 10)])
    let elsewhere = look(front: (1, 11), shown: [(11, 1, r), (20, 2, r), (10, 1, r)], apps: two)
    check("place: when a person went to another window since, the front is theirs", steps(base, forward, elsewhere, PlaceAct(pid: 2)).isEmpty)
    let moved = look(front: (1, 10), shown: [(10, 1, s), (20, 2, r)], apps: two), movedAgain = look(front: (1, 10), shown: [(10, 1, [9, 9, 100, 100]), (20, 2, r)], apps: two)
    check("place: a moved window gets its old frame", steps(base, moved, moved, PlaceAct(pid: 1, window: 10)).first == PlaceStep(what: "move", pid: 1, window: 10, frame: r))
    check("place: a window the person moved since stays there", steps(base, moved, movedAgain, PlaceAct(pid: 1, window: 10)).isEmpty)
    let down = look(front: (2, 20), shown: [(20, 2, r)], minimized: [(10, 1)], apps: two), gone = look(front: (2, 20), shown: [(20, 2, r)], apps: two)
    check("place: a minimized window comes back to the front", steps(base, down, down, PlaceAct(pid: 1, window: 10)) == [PlaceStep(what: "restore", pid: 1, window: 10), PlaceStep(what: "front", pid: 1, window: 10)])
    check("place: a window that is closed by now is not looked for", !steps(base, down, gone, PlaceAct(pid: 1, window: 10)).contains { $0.what == "restore" })
    let hidden = look(front: (2, 20), shown: [(20, 2, r)], apps: [1: true, 2: false])
    check("place: a hidden app is shown again", steps(base, hidden, hidden, PlaceAct(pid: 1)).first == PlaceStep(what: "unhide", pid: 1))
    let wasHidden = look(front: (2, 20), shown: [(20, 2, r)], apps: [1: true, 2: false]), shownNow = look(front: (1, 10), shown: [(10, 1, r), (20, 2, r)], apps: two)
    check("place: an app that was hidden is hidden, and its window is never closed", steps(wasHidden, shownNow, shownNow, PlaceAct(pid: 1)).map(\.what) == ["hide", "front"])
    let launched = look(front: (3, 30), shown: [(30, 3, r), (10, 1, r), (20, 2, r)], apps: [1: false, 2: false, 3: false])
    check("place: only an app Hydra started is quit", steps(base, launched, launched, PlaceAct(pid: 3, openedApp: 3)).map(\.what) == ["quit", "front"])
    let bare = look(front: (1, 10), shown: [(10, 1, r)], apps: two), opened = look(front: (2, 21), shown: [(21, 2, r), (10, 1, r)], apps: two)
    check("place: a window an open app made for Hydra is closed", steps(bare, opened, opened, PlaceAct(pid: 2, openedWindow: 21)).map(\.what) == ["close", "front"])
    let otherSpace = look(front: (1, 10), shown: [(10, 1, r)], apps: two, all: [10, 20, 21])
    check("place: a window that was on another Space is never closed", steps(otherSpace, opened, opened, PlaceAct(pid: 2, openedWindow: 21)).map(\.what) == ["front"])
    check("place: a window with no record of what there was before is never closed", !steps(PlaceLook(["front": ["pid": 1, "window": 10], "apps": [["pid": 1], ["pid": 2]]]), opened, opened, PlaceAct(pid: 2, openedWindow: 21)).contains { $0.what == "close" })
    check("place: the fewest raises give the old order back", raisesBack(from: [3, 1, 2], to: [1, 2, 3]) == [2, 1] && raisesBack(from: [2, 1, 3], to: [1, 2, 3]) == [1] && raisesBack(from: [1, 2], to: [1, 2]).isEmpty && raisesBack(from: [4, 1], to: [1, 2]).isEmpty)
    check("place: nothing changed, nothing is done", steps(base, base, base, PlaceAct(pid: 1)).isEmpty)
    // Whatever else appeared meanwhile is the person's.
    let theirApp = look(front: (3, 30), shown: [(30, 3, r), (20, 2, r)], minimized: [(10, 1)], apps: [1: false, 2: false, 3: false])
    check("place: an app the person opened during the act is not quit, and stays in front", steps(base, theirApp, theirApp, PlaceAct(pid: 1, window: 10)).map(\.what) == ["restore"])
    let theirWindow = look(front: (2, 21), shown: [(21, 2, r), (20, 2, r)], minimized: [(10, 1)], apps: two)
    check("place: a window the person opened during the act is not closed, and stays in front", steps(base, theirWindow, theirWindow, PlaceAct(pid: 1, window: 10)).map(\.what) == ["restore"])
    for (name, look) in [("an app", launched), ("a window", look(front: (2, 21), shown: [(21, 2, r), (10, 1, r), (20, 2, r)], apps: two))] {
        for pid in [1, 2, 3] { check("place: after a refused act \(name) that appeared stays, and so does the front (\(pid))", steps(base, look, look, PlaceAct(["pid": pid, "failed": true, "opened": ["pid": 3, "window": 21]])).isEmpty) }
    }
    check("place: a refused act that did put its window away gives it back", steps(base, down, down, PlaceAct(pid: 1, window: 10, failed: true)).map(\.what) == ["restore", "front"])
    let moreInIt = look(front: (3, 31), shown: [(31, 3, r), (30, 3, r), (10, 1, r), (20, 2, r)], apps: [1: false, 2: false, 3: false])
    check("place: an app Hydra started stays once the person opened a window in it", !steps(base, launched, moreInIt, PlaceAct(pid: 3, openedApp: 3)).contains { $0.what == "quit" })
    let others = look(front: (2, 20), shown: [(20, 2, s)], minimized: [(10, 1)], apps: two)
    check("place: a window the person moved or put away during the act stays so", steps(base, others, others, PlaceAct(pid: 2, window: 20)).map(\.window).contains(10) == false)
    check("place: an act about nothing known touches nothing", steps(base, launched, launched, PlaceAct()).isEmpty)
    check("place: a window made is closed, never its app quit", PlaceAct(["opened": ["pid": 2, "window": 21]]).openedApp == 0)
}
