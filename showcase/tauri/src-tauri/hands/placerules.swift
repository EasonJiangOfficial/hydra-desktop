import Foundation

// Which windows and apps go back, and whose an app is that Hydra started. Nothing here looks at the Mac, so a test can run it.

struct PlaceStep: Equatable {
    let what: String, pid: Int
    var started = 0
    var window = 0, frame: [Int] = []
}

struct PlaceLook {
    /// started: when its process did, in milliseconds since 1970. 0: not known.
    struct App: Equatable { let pid: Int, hidden: Bool, started: Int }
    struct Window: Equatable { let id: Int, pid: Int, frame: [Int] }
    var front = 0, frontWindow = 0
    var apps: [App] = [], shown: [Window] = [], minimized: [Window] = [], all: Set<Int>? = nil
    var input: PlaceInput? = nil

    init(_ o: [String: Any]) {
        let at = o["front"] as? [String: Any]
        front = o["own"] as? Int ?? at?["pid"] as? Int ?? 0
        frontWindow = o["own"] == nil ? at?["window"] as? Int ?? 0 : 0
        apps = (o["apps"] as? [[String: Any]] ?? []).map { App(pid: $0["pid"] as? Int ?? 0, hidden: $0["hidden"] as? Bool ?? false, started: $0["started"] as? Int ?? 0) }
        let list = { (key: String) in (o[key] as? [[String: Any]] ?? []).map { Window(id: $0["id"] as? Int ?? 0, pid: $0["pid"] as? Int ?? 0, frame: $0["bounds"] as? [Int] ?? []) }.filter { $0.id != 0 } }
        shown = list("windows"); minimized = list("minimized"); all = (o["all"] as? [Int]).map(Set.init)
        input = (o["input"] as? [String: Any]).flatMap(PlaceInput.init)
    }
    func app(_ pid: Int) -> App? { apps.first { $0.pid == pid } }
    func shows(_ id: Int) -> Window? { shown.first { $0.id == id } }
    func holds(_ id: Int) -> Bool { minimized.contains { $0.id == id } }
}

/// The person's own keys and clicks, only counted. all: since they signed in. watch: who counted. The rest: which apps they can have gone to.
struct PlaceInput {
    var all: Int, watch = 0, touched: Set<Int> = [], came: [Int: Int] = [:]
    init?(_ o: [String: Any]) {
        guard let n = o["all"] as? Int else { return nil }
        all = n; watch = o["watch"] as? Int ?? 0; touched = Set(o["touched"] as? [Int] ?? [])
        came = (o["came"] as? [[Int]] ?? []).reduce(into: [:]) { if $1.count == 2 { $0[$1[0]] = $1[1] } }
    }
}

/// Which app a key or click went to. A key goes to the app in front. A click does too, unless it was seen landing in another one.
struct Touches {
    private(set) var touched: Set<Int> = []
    /// The count as the app came to the front, the last time it did: a person who brought it there clicked or typed first.
    private(set) var came: [Int: Int] = [:]
    private var front: Int?, keys = 0, clicks = 0, elsewhere = 0

    /// target: the app the click was given to. top: the app whose window is on top there. passes: the Dock or Hydra itself.
    mutating func click(target: Int, top: Int?, passes: Bool) {
        if target != 0 { touched.insert(target) }
        if passes || target != 0 && target != front && target == top { elsewhere += 1 }
    }
    mutating func look(front now: Int, keys k: Int, clicks c: Int) {
        defer { front = now; keys = k; clicks = c; elsewhere = 0 }
        guard let was = front else { came[now] = k + c; return }
        if k != keys || c - clicks != elsewhere && c != clicks { touched.insert(was) }
        if now != was { came[now] = k + c }
    }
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

/// An app this act started is Hydra's to quit until the person can have used it, however late its windows come. Not known: it is theirs.
/// last: a look by the same counter just before now.
func stillOurs(_ pid: Int, before: PlaceLook, last: PlaceLook?, now: PlaceLook) -> Bool {
    guard let then = before.input, let here = last?.input, then.watch != 0, then.watch == here.watch, now.input?.all == here.all else { return false }
    return !here.touched.contains(pid) && (here.came[pid] ?? here.all) == then.all
}

/// Which app this act started, by its process: no list of windows or apps tells, an app in the menu bar is in none. began: when the act did. Not known: none.
func startedBy(_ act: PlaceAct, began: Int, after: PlaceLook, now: PlaceLook) -> PlaceLook.App? {
    guard act.openedApp != 0, began != 0, let made = after.app(act.openedApp), let here = now.app(act.openedApp), made.started >= began, here.started == made.started else { return nil }
    return here
}

/// What to do so that `before` is there again, as far as `now` still equals `after`.
func placeSteps(before: PlaceLook, after: PlaceLook, now: PlaceLook, act: PlaceAct, began: Int = 0, last: PlaceLook? = nil) -> [PlaceStep] {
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
    // Quit only when this act started it and nobody has used it since. An app that ran already keeps what it opened, and only goes behind again.
    if let app = startedBy(act, began: began, after: after, now: now), stillOurs(app.pid, before: before, last: last, now: now) {
        steps.append(PlaceStep(what: "quit", pid: app.pid, started: app.started))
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
