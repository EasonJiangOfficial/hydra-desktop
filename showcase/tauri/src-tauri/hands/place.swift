import AppKit
import ApplicationServices
import Foundation

// Puts windows and apps back as they were before Hydra acted on a guess. Both looks are the voice's own screen reports (screenNow).
// Only the window or app the act was about is touched, and only while it still stands exactly as Hydra left it: anything a person changed,
// opened or closed stays theirs. What can't be told apart is left as it is. Quit only an app whose process started after the act began.

/// {"before":<look>,"after":<look>,"last":<look>,"began":<ms>,"act":{"pid","window","opened":{"pid","window"},"failed"}}
func place(_ spec: [String: Any]) -> Never {
    guard let b = spec["before"] as? [String: Any], let a = spec["after"] as? [String: Any], let act = spec["act"] as? [String: Any] else { fail("place needs both looks and the act.") }
    let before = PlaceLook(b), steps = placeSteps(before: before, after: PlaceLook(a), now: PlaceLook(screenNow()), act: PlaceAct(act), began: spec["began"] as? Int ?? 0, last: (spec["last"] as? [String: Any]).map(PlaceLook.init))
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
        case "quit": ok = startedAt(run) == step.started && !axWindows(app).contains(where: edited) && run.terminate()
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
            default: break
            }
        }
        if !ok { left.append(step.what) }
    }
    out(["ok": true, "done": steps.map(\.what), "left": left])
}

func placeSelfTest(_ check: (String, Bool) -> Void) {
    func look(front: (Int, Int), shown: [(Int, Int, [Int])], minimized: [(Int, Int)] = [], apps: [Int: Bool], all: [Int] = [10, 20], input: [String: Any] = ["all": 5, "watch": 9]) -> PlaceLook {
        PlaceLook(["front": ["pid": front.0, "window": front.1], "windows": shown.map { ["id": $0.0, "pid": $0.1, "bounds": $0.2] as [String: Any] },
                   "minimized": minimized.map { ["id": $0.0, "pid": $0.1] as [String: Any] }, "apps": apps.map { ["pid": $0.key, "hidden": $0.value, "started": $0.key == 3 ? 100 : 1] as [String: Any] }, "all": all, "input": input])
    }
    let r = [0, 0, 400, 300], s = [500, 0, 400, 300], two = [1: false, 2: false]
    let base = look(front: (1, 10), shown: [(10, 1, r), (20, 2, r)], apps: two)
    let steps = { (b: PlaceLook, a: PlaceLook, n: PlaceLook, act: PlaceAct) in placeSteps(before: b, after: a, now: n, act: act, began: 100, last: n) }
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
    check("place: a window an app that ran already opened stays, behind what was in front", steps(bare, opened, opened, PlaceAct(pid: 2, openedWindow: 21)).map(\.what) == ["front"])
    let menuBar = look(front: (1, 10), shown: [(10, 1, r)], apps: [1: false])
    check("place: an app that ran in the menu bar is never quit", steps(menuBar, opened, opened, PlaceAct(pid: 2, openedApp: 2)).map(\.what) == ["front"])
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
    let moreInIt = look(front: (3, 31), shown: [(31, 3, r), (30, 3, r), (10, 1, r), (20, 2, r)], apps: [1: false, 2: false, 3: false], input: ["all": 6, "watch": 9, "touched": [3]])
    check("place: an app Hydra started stays once the person opened a window in it", !steps(base, launched, moreInIt, PlaceAct(pid: 3, openedApp: 3)).contains { $0.what == "quit" })
    let windowless = look(front: (3, 0), shown: [(10, 1, r), (20, 2, r)], apps: [1: false, 2: false, 3: false])
    check("place: an app Hydra started is quit also when its window came later", steps(base, windowless, launched, PlaceAct(pid: 3, openedApp: 3)).map(\.what) == ["quit", "front"])
    for (what, input) in [("another counter", ["all": 5, "watch": 8]), ("a key since the last look", ["all": 6, "watch": 9]), ("no count", [:])] as [(String, [String: Any])] {
        var last = launched; last.input = PlaceInput(input)
        check("place: \(what): it stays open", !placeSteps(before: base, after: windowless, now: launched, act: PlaceAct(pid: 3, openedApp: 3), began: 100, last: last).contains { $0.what == "quit" })
    }
    check("place: when the act began is not known: it stays open", placeSteps(before: base, after: launched, now: launched, act: PlaceAct(pid: 3, openedApp: 3), last: launched).map(\.what) == ["front"])
    let me = NSRunningApplication.current, now = Int(Date().timeIntervalSince1970 * 1000)
    check("place: when a process started is read, or not known", (0...now).contains(startedAt(me)))
    let others = look(front: (2, 20), shown: [(20, 2, s)], minimized: [(10, 1)], apps: two)
    check("place: a window the person moved or put away during the act stays so", steps(base, others, others, PlaceAct(pid: 2, window: 20)).map(\.window).contains(10) == false)
    check("place: an act about nothing known touches nothing", steps(base, launched, launched, PlaceAct()).isEmpty)
    check("place: an app that made a window for Hydra is never quit", PlaceAct(["opened": ["pid": 2, "window": 21]]).openedApp == 0)
}
