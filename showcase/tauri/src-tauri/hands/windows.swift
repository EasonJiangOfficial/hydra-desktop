import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// Waits for the Mac to show what was asked for: every answer below is read back, never assumed.
func settles(_ seconds: Double, _ ready: () -> Bool) -> Bool {
    let deadline = ProcessInfo.processInfo.systemUptime + seconds
    while !ready() {
        guard ProcessInfo.processInfo.systemUptime < deadline else { return false }
        RunLoop.current.run(until: Date().addingTimeInterval(0.025))
    }
    return true
}

func quoted(_ title: String, _ app: String) -> String { title.isEmpty ? "the \(app) window" : "the \(app) window “\(title.prefix(80))”" }

func axWindows(_ app: AXUIElement) -> [AXUIElement] { attr(app, kAXWindowsAttribute) as? [AXUIElement] ?? [] }
func flag(_ el: AXUIElement, _ name: String) -> Bool { attr(el, name) as? Bool == true }

/// The sheet or dialog in which an app asks something: this window's own, else (for nil) any window's.
func questionBox(_ app: AXUIElement, for win: AXUIElement?) -> AXUIElement? {
    if let win, axRole(win) == "AXSheet" { return win }
    let owners = win.map { [$0] } ?? axWindows(app)
    let sheets = owners.flatMap { attr($0, kAXChildrenAttribute) as? [AXUIElement] ?? [] }.filter { axRole($0) == "AXSheet" }
    return sheets.first ?? axWindows(app).first { flag($0, kAXModalAttribute) || ["AXDialog", "AXSystemDialog"].contains(str($0, kAXSubroleAttribute) ?? "") }
}
/// The question an app shows about the thing being closed ("Save changes?"): its words and its buttons.
func question(in app: AXUIElement, for win: AXUIElement?) -> [String: Any]? {
    guard let box = questionBox(app, for: win) else { return nil }
    var words: [String] = [], buttons: [String] = [], stack = [box], seen = 0
    while let el = stack.popLast(), seen < 200 {
        seen += 1
        switch axRole(el) {
        case "AXStaticText": if let t = str(el, kAXValueAttribute) { words.append(t) }
        case "AXButton": if let t = str(el, kAXTitleAttribute) { buttons.append(t) }
        default: stack.append(contentsOf: (attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? []).reversed())
        }
    }
    return ["text": String(words.joined(separator: " ").prefix(300)), "buttons": Array(buttons.prefix(6))]
}

/// Presses the question's own Cancel button, the one macOS marks as such: nothing is saved, closed or lost.
func cancelQuestion(_ app: AXUIElement, _ name: String) -> Never {
    guard let box = questionBox(app, for: nil) else { fail("\(name) isn't asking anything.") }
    guard let button = attr(box, kAXCancelButtonAttribute) ?? cancelNamed(box) else { fail("\(name)'s question has no Cancel button.") }
    axPress(button as! AXUIElement)
    guard settles(1.5, { questionBox(app, for: nil) == nil }) else { fail("\(name) is still asking.") }
    out(["ok": true, "done": "\(name)'s question is cancelled, nothing was closed or saved"])
}
func cancelNamed(_ box: AXUIElement) -> AXUIElement? {
    var stack = [box], seen = 0
    while let el = stack.popLast(), seen < 200 {
        seen += 1
        if axRole(el) == "AXButton", str(el, kAXTitleAttribute) == "Cancel" || str(el, "AXIdentifier") == "CancelButton" { return el }
        stack.append(contentsOf: attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    return nil
}

func asks(_ q: [String: Any], _ name: String) -> Never { out(["ok": false, "asking": q, "app": name]) }

/// To the top or end by the window's own scroll bar: no mouse is needed, so a person using theirs is not disturbed. Not for a browser,
/// whose page can load more as it goes.
func scrollBarTo(_ win: AXUIElement, top: Bool) -> Bool {
    var stack = [win], best: (bar: AXUIElement, size: CGFloat)?, seen = 0
    while let el = stack.popLast(), seen < 400 {
        seen += 1
        if axRole(el) == "AXScrollArea", let bar = attr(el, kAXVerticalScrollBarAttribute), let size = frame(el)?.area, size > best?.size ?? 0 { best = (bar as! AXUIElement, size) }
        stack.append(contentsOf: attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    guard let bar = best?.bar else { return false }
    let want = top ? 0.0 : 1.0
    guard AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, want as CFNumber) == .success else { return false }
    return settles(0.8) { (attr(bar, kAXValueAttribute) as? NSNumber).map { abs($0.doubleValue - want) < 0.02 } == true }
}

struct Tab { let el: AXUIElement; let title: String; let selected: Bool }

/// Chromium adds what a tab is doing to its name ("Inbox - Memory usage - 32 MB"), which changes by itself.
func tabTitle(_ s: String) -> String {
    s.replacingOccurrences(of: #"( - (High memory usage|Memory usage) - [\d.,]+ .B| - (Audio playing|Audio muted|Unresponsive))+$"#, with: "", options: .regularExpression)
}

/// A browser window's tabs, left to right. A window that shows no tab strip has one tab, its own title.
func tabs(of win: AXUIElement) -> [Tab] {
    var stack = [win], found: [Tab] = [], seen = 0
    while let el = stack.popLast(), seen < 1500 {
        seen += 1
        let data = attrs(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXChildrenAttribute])
        guard let role = strOf(data[0]), !["AXWebArea", "AXSheet", "AXMenu", "AXDocument"].contains(role) else { continue }
        if role == "AXTab" || (role == "AXRadioButton" && strOf(data[1]) == "AXTabButton") {
            let v = attrs(el, [kAXTitleAttribute, kAXDescriptionAttribute, kAXSelectedAttribute, kAXValueAttribute])
            found.append(Tab(el: el, title: tabTitle(strOf(v[0]) ?? strOf(v[1]) ?? ""), selected: v[2] as? Bool == true || (v[3] as? NSNumber)?.boolValue == true))
        } else if let kids = data[2] as? [AXUIElement] { stack.append(contentsOf: kids.reversed()) }
    }
    return found
}

func raise(_ win: AXUIElement, _ app: AXUIElement, _ run: NSRunningApplication) -> Bool {
    run.unhide()
    if flag(win, kAXMinimizedAttribute) { AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse) }
    run.activate(options: [])
    AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
    AXUIElementPerformAction(win, kAXRaiseAction as CFString)
    return settles(1.2) { inFront(win, app, run) }
}
/// Its own sheet counts: a window that asks for a file name is still the window in front.
func inFront(_ win: AXUIElement, _ app: AXUIElement, _ run: NSRunningApplication) -> Bool {
    guard frontPid() == run.processIdentifier, let f = attr(app, kAXFocusedWindowAttribute) else { return false }
    if CFEqual(f, win) { return true }
    return axRole(f as! AXUIElement) == "AXSheet" && attr(f as! AXUIElement, kAXParentAttribute).map { CFEqual($0, win) } == true
}

func closeWindow(_ w: AXUIElement, _ app: AXUIElement, _ name: String) -> Never {
    let title = str(w, kAXTitleAttribute) ?? "", id = windowNumber(w)
    guard let button = attr(w, kAXCloseButtonAttribute) else { fail("\(quoted(title, name)) has no close button.") }
    guard axPress(button as! AXUIElement) == .success else { fail("\(quoted(title, name)) didn't take the close button.") }
    var asked: [String: Any]?
    let gone = settles(2) {
        if !axWindows(app).contains(where: { CFEqual($0, w) || (id != nil && windowNumber($0) == id) }) { return true }
        asked = question(in: app, for: w)
        return asked != nil
    }
    if let asked { asks(asked, name) }
    guard gone else { fail("\(quoted(title, name)) is still open.") }
    out(["ok": true, "done": "\(quoted(title, name)) is gone", "left": axWindows(app).count])
}

func quit(_ run: NSRunningApplication, _ app: AXUIElement, _ name: String) -> Never {
    guard run.terminate() else { fail("\(name) didn't take the request to quit.") }
    var asked: [String: Any]?
    let gone = settles(4) {
        if run.isTerminated { return true }
        asked = question(in: app, for: nil)
        return asked != nil
    }
    if let asked, !run.isTerminated { asks(asked, name) }
    if !gone, axWindows(app).isEmpty { out(["ok": true, "done": "\(name) closed its windows and is finishing up"]) }
    guard gone else { fail("\(name) is still open. It hasn't finished quitting.") }
    out(["ok": true, "done": "\(name) has quit"])
}

func minimize(_ w: AXUIElement, _ on: Bool, _ name: String) -> Never {
    let title = str(w, kAXTitleAttribute) ?? ""
    AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, on ? kCFBooleanTrue : kCFBooleanFalse)
    guard settles(1.5, { flag(w, kAXMinimizedAttribute) == on }) else { fail("\(quoted(title, name)) didn't \(on ? "minimize" : "come back").") }
    out(["ok": true, "done": "\(quoted(title, name)) is \(on ? "minimized" : "back on screen")"])
}

func fullScreen(_ w: AXUIElement, _ on: Bool, _ name: String) -> Never {
    let title = str(w, kAXTitleAttribute) ?? ""
    AXUIElementSetAttributeValue(w, "AXFullScreen" as CFString, on ? kCFBooleanTrue : kCFBooleanFalse)
    guard settles(2.5, { flag(w, "AXFullScreen") == on }) else { fail("\(quoted(title, name)) can't \(on ? "go" : "leave") full screen.") }
    out(["ok": true, "done": "\(quoted(title, name)) is \(on ? "in" : "out of") full screen"])
}

/// The same place on the next display, scaled to fit it.
func nextDisplay(_ r: CGRect, _ areas: [CGRect]) -> CGRect? {
    guard areas.count > 1, let here = areas.indices.max(by: { areas[$0].intersection(r).area < areas[$1].intersection(r).area }) else { return nil }
    let from = areas[here], to = areas[(here + 1) % areas.count]
    let w = min(r.width, to.width), h = min(r.height, to.height)
    let x = to.minX + (r.minX - from.minX) / from.width * to.width, y = to.minY + (r.minY - from.minY) / from.height * to.height
    return CGRect(x: max(to.minX, min(x, to.maxX - w)), y: max(to.minY, min(y, to.maxY - h)), width: w, height: h)
}

func arrange(_ w: AXUIElement, _ app: AXUIElement, _ run: NSRunningApplication, _ layout: String, _ name: String) -> Never {
    let title = str(w, kAXTitleAttribute) ?? ""
    if flag(w, "AXFullScreen") {
        AXUIElementSetAttributeValue(w, "AXFullScreen" as CFString, kCFBooleanFalse)
        guard settles(2.5, { !flag(w, "AXFullScreen") }) else { fail("\(quoted(title, name)) is in full screen and wouldn't leave it.") }
    }
    _ = raise(w, app, run)
    guard let before = frame(w) else { fail("\(quoted(title, name)) can't be moved.") }
    let primary = NSScreen.screens.first?.frame.height ?? 0
    let areas = NSScreen.screens.map(\.visibleFrame).map { CGRect(x: $0.minX, y: primary - $0.maxY, width: $0.width, height: $0.height) }.sorted { ($0.minX, $0.minY) < ($1.minX, $1.minY) }
    if layout == "next_display", areas.count < 2 { fail("Only one display is connected.") }
    guard let want = layout == "next_display" ? nextDisplay(before, areas) : layoutRect(layout, visible: visibleArea(for: before), current: before) else { fail("Layouts: left, right, top, bottom, full, center, next_display.") }
    // A window still sliding from its last move keeps its old place for a moment: set again until it is there.
    let near = settles(1.2) { setFrame(w, want) && frame(w).map { abs($0.minX - want.minX) < 40 && abs($0.minY - want.minY) < 40 } == true }
    guard let now = frame(w) else { fail("\(quoted(title, name)) can't be moved.") }
    guard near else { fail("\(quoted(title, name)) stayed at \(Int(now.minX)), \(Int(now.minY)), \(Int(now.width)) by \(Int(now.height)).") }
    let place = ["full": "fills the screen", "center": "is in the center", "next_display": "is on the next display"][layout] ?? "is on the \(layout) half"
    let short = abs(now.width - want.width) > 40 || abs(now.height - want.height) > 40 ? ", at the size it allows" : ""
    out(["ok": true, "done": "\(quoted(title, name)) \(place)\(short)", "bounds": [Int(now.minX), Int(now.minY), Int(now.width), Int(now.height)]])
}

/// {"do":"list|switch|close|new|reopen|back|forward|reload","window":12,"index":2,"title":"Inbox"}. index counts from 1. title is
/// what the caller saw at that index: another title there now means the tabs changed, and nothing is pressed.
func tab(_ spec: [String: Any]) -> Never {
    let what = spec["do"] as? String ?? ""
    guard let id = spec["window"] as? Int, let w = windows().first(where: { $0.id == id }) else { fail("That browser window isn't open any more.") }
    guard BROWSERS.contains(w.app), let run = NSRunningApplication(processIdentifier: w.pid) else { fail("\(w.app) isn't a browser.") }
    let app = AXUIElementCreateApplication(w.pid)
    AXUIElementSetMessagingTimeout(app, 1)
    guard let win = axWindow(app, w, strict: true) else { fail("I can't read that \(w.app) window.") }
    if what == "list" { out(["ok": true, "tabs": tabs(of: win).map { ["title": $0.title, "selected": $0.selected] }]) }
    guard raise(win, app, run) else { fail("I couldn't bring that \(w.app) window forward.") }
    let before = tabs(of: win), url = browserURL(win), title = str(win, kAXTitleAttribute) ?? ""
    func at() -> Tab? {
        guard let i = spec["index"] as? Int else { return before.first(where: \.selected) }
        guard before.indices.contains(i - 1) else { fail("There is no tab \(i). This window has \(max(1, before.count)).") }
        let t = before[i - 1]
        if let seen = spec["title"] as? String, seen != t.title { fail("The tabs changed. Tab \(i) is “\(t.title.prefix(80))” now, so nothing was done.") }
        return t
    }
    func select(_ t: Tab) {
        if t.selected { return }
        axPress(t.el)
        guard settles(1.5, { tabs(of: win).first(where: \.selected)?.title == t.title }) else { fail("That tab didn't come forward.") }
    }
    func press(_ keys: String) {
        guard settles(0.6, { pressMenuShortcut(app, keys) == .pressed }) else { fail("\(w.app) can't do that right now.") }
    }
    func current() -> String { let t = str(win, kAXTitleAttribute) ?? ""; return t.isEmpty ? "a blank tab" : "“\(t.prefix(80))”" }
    switch what {
    case "switch":
        guard let t = at() else { fail("I can't see the tabs in this window.") }
        select(t)
        out(["ok": true, "done": "tab “\(t.title.prefix(80))” is in front"])
    case "close":
        let t = at()
        if let t { select(t) }
        press("cmd+w")
        var asked: [String: Any]?
        let closed = settles(2) {
            if !axWindows(app).contains(where: { CFEqual($0, win) }) { return true }
            asked = question(in: app, for: win)
            return asked != nil || (before.count > 1 && tabs(of: win).count < before.count)
        }
        if let asked { asks(asked, w.app) }
        guard closed else { fail("The tab is still open.") }
        let open = axWindows(app).contains { CFEqual($0, win) }
        out(["ok": true, "done": "tab “\((t?.title ?? title).prefix(80))” is gone\(open ? ", \(current()) is in front" : " and so is its window")"])
    case "new", "reopen":
        press(what == "new" ? "cmd+t" : "cmd+shift+t")
        let count = max(1, before.count), wins = axWindows(app).count
        guard settles(2, { tabs(of: win).count > count || axWindows(app).count > wins }) else { fail(what == "new" ? "No new tab opened." : "There was no closed tab to bring back.") }
        out(["ok": true, "done": what == "new" ? "a new tab is open" : "the closed tab is back: \(current())"])
    case "back", "forward":
        press(what == "back" ? "cmd+[" : "cmd+]")
        guard settles(2.5, { browserURL(win) != url || str(win, kAXTitleAttribute) != title }) else { fail("The page didn't change. There may be nothing to go \(what) to.") }
        out(["ok": true, "done": "went \(what) to \(current())"])
    case "reload":
        press("cmd+r")
        out(["ok": true, "done": "asked \(w.app) to reload \(current())"])
    default: fail("Unknown tab step \(what).")
    }
}

/// What a menu item would act on: the window in front and what is selected in it. A yes is to exactly this.
struct MenuTarget: Equatable {
    let window: Int, title: String, selected: [String]
    var json: [String: Any] { ["window": window, "title": title, "selected": selected] }
    init(window: Int, title: String, selected: [String]) { self.window = window; self.title = title; self.selected = selected }
    init?(_ o: Any?) {
        guard let o = o as? [String: Any], let window = o["window"] as? Int, let title = o["title"] as? String, let selected = o["selected"] as? [String] else { return nil }
        self.init(window: window, title: title, selected: selected)
    }
}

/// The names of the selected rows, icons or messages around the focused control, else the selected text.
func selection(_ app: AXUIElement) -> [String] {
    func name(_ el: AXUIElement) -> String {
        for key in ["AXFilename", kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute] { if let s = strOf(attr(el, key)), !s.isEmpty { return s } }
        var stack = (attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? []).reversed() as [AXUIElement], words: [String] = [], seen = 0
        while let kid = stack.popLast(), seen < 60, words.count < 4 {
            seen += 1
            if let s = strOf(attr(kid, "AXFilename")) ?? strOf(attr(kid, kAXValueAttribute)) ?? strOf(attr(kid, kAXTitleAttribute)), !s.isEmpty { words.append(s) }
            else { stack.append(contentsOf: (attr(kid, kAXChildrenAttribute) as? [AXUIElement] ?? []).reversed()) }
        }
        return words.joined(separator: ", ")
    }
    var at = attr(app, kAXFocusedUIElementAttribute).map { $0 as! AXUIElement }, steps = 0
    while let el = at, steps < 6, axRole(el) != "AXWindow" {
        steps += 1
        for key in [kAXSelectedRowsAttribute, kAXSelectedChildrenAttribute, kAXSelectedCellsAttribute] {
            if let some = attr(el, key) as? [AXUIElement], !some.isEmpty { return some.prefix(200).map { let n = name($0); return n.isEmpty ? "something without a name" : n } }
        }
        if let text = str(el, kAXSelectedTextAttribute), !text.isEmpty { return [text] }
        at = attr(el, kAXParentAttribute).map { $0 as! AXUIElement }
    }
    return []
}

/// The key a menu item shows, when it is Paste's: Command and V, with or without more keys.
func pasteKey(_ char: String?, _ modifiers: Int) -> String? {
    guard char?.uppercased() == "V", modifiers & 8 == 0 else { return nil }
    return (modifiers & 4 != 0 ? "ctrl+" : "") + (modifiers & 2 != 0 ? "opt+" : "") + (modifiers & 1 != 0 ? "shift+" : "") + "cmd+v"
}

/// {"app":"TextEdit","window":12,"path":["Format","Make Plain Text"],"look":true,"expect":{...}}
/// Without expect, an item that needs a yes is only looked at: the answer says what it would act on. expect is that same answer, after the
/// yes. When the window or the selection is another one by then, nothing is chosen.
func menu(_ spec: [String: Any]) -> Never {
    let path = (spec["path"] as? [String] ?? []).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    guard !path.isEmpty else { fail("Name the menu item.") }
    let pinned = (spec["window"] as? Int).flatMap { id in windows().first { $0.id == id } }
    if spec["window"] != nil, pinned == nil { fail("That window isn't open any more.") }
    guard let run = pinned.flatMap({ NSRunningApplication(processIdentifier: $0.pid) }) ?? (spec["app"] as? String).flatMap({ runningPick($0) }) else { fail("That app isn't open.") }
    let pid = run.processIdentifier, name = run.localizedName ?? "The app"
    if isRoamies(pid) { fail("That's Hydra itself.") }
    if let off = handsOff(pid) { fail("Blocked for safety: I never use \(off)'s menus.") }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 1)
    var win: AXUIElement?
    if let pinned {
        guard let w = axWindow(app, pinned, strict: true), raise(w, app, run) else { fail("I couldn't bring that \(name) window to the front, so nothing was chosen.") }
        win = w
    } else {
        run.activate(options: [])
        guard settles(1.2, { frontPid() == pid }) else { fail("I couldn't bring \(name) to the front, so nothing was chosen.") }
    }
    guard let bar = attr(app, kAXMenuBarAttribute) else { fail("\(name) has no menus.") }
    func items(_ el: AXUIElement) -> [AXUIElement] {
        let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? []
        return kids.count == 1 && axRole(kids[0]) == "AXMenu" ? items(kids[0]) : kids
    }
    func plainTitle(_ s: String) -> String { fold(s).replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "").trimmingCharacters(in: .whitespaces) }
    func named(_ list: [AXUIElement], _ want: String) -> AXUIElement? { list.first { plainTitle(str($0, kAXTitleAttribute) ?? "") == plainTitle(want) } }
    var level = items(bar as! AXUIElement), chosen: AXUIElement?
    if path.count == 1 { level = level.dropFirst().flatMap(items) }
    for (i, step) in path.enumerated() {
        guard let hit = named(level, step) else {
            fail("\(name) has no menu item “\(step)”. There: \(level.compactMap { str($0, kAXTitleAttribute) }.prefix(30).joined(separator: ", ")).")
        }
        chosen = hit
        if i < path.count - 1 { level = items(hit) }
    }
    guard let item = chosen else { fail("Name the menu item.") }
    guard !(items(item).count > 0) else { fail("“\(path.last!)” is a menu. In it: \(items(item).compactMap { str($0, kAXTitleAttribute) }.prefix(30).joined(separator: ", ")).") }
    guard attr(item, kAXEnabledAttribute) as? Bool != false else { fail("“\(path.last!)” is greyed out in \(name) right now.") }
    let label = str(item, kAXTitleAttribute) ?? path.last!
    if let key = pasteKey(strOf(attr(item, kAXMenuItemCmdCharAttribute)), (attr(item, kAXMenuItemCmdModifiersAttribute) as? NSNumber)?.intValue ?? 0) { out(["ok": false, "paste": key, "app": name]) }
    func target() -> MenuTarget {
        let w = win ?? attr(app, kAXFocusedWindowAttribute).map { $0 as! AXUIElement }
        return MenuTarget(window: w.flatMap(windowNumber) ?? 0, title: w.flatMap { str($0, kAXTitleAttribute) } ?? "", selected: selection(app))
    }
    if let agreed = spec["expect"] {
        guard MenuTarget(agreed) == target() else { fail("What is in front or selected in \(name) changed since the question, so nothing was chosen.") }
    } else {
        let why = pressStop(label)
        if why != nil || spec["look"] as? Bool == true { out(["ok": false, "needsConfirm": true, "why": why ?? "", "app": name, "label": label, "target": target().json]) }
    }
    if let win { guard inFront(win, app, run) else { fail("Another window came to the front, so nothing was chosen.") } }
    let count = axWindows(app).count
    guard axPress(item) == .success else { fail("\(name) didn't take “\(label)”.") }
    _ = settles(0.6) { axWindows(app).count != count || question(in: app, for: axWindows(app).first) != nil }
    let front = attr(app, kAXFocusedWindowAttribute).flatMap { str($0 as! AXUIElement, kAXTitleAttribute) } ?? ""
    var o: [String: Any] = ["ok": true, "done": "chose “\(label)” in \(name)", "windows": axWindows(app).count, "front": front]
    if let q = question(in: app, for: axWindows(app).first) { o["asking"] = q }
    out(o)
}

/// The displays the way a person counts them: from the left, and from the top where one stands on another.
func leftToRight(_ displays: [[Int]]) -> [[Int]] { displays.sorted { ($0[0], $0[1]) < ($1[0], $1[1]) } }
/// Which of them holds the middle of a window, counted from 1. A window dragged past every edge counts as on the one it still touches most.
func displayHolding(_ r: CGRect, _ displays: [[Int]]) -> Int {
    let areas = displays.map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }
    if let i = areas.firstIndex(where: { $0.contains(CGPoint(x: r.midX, y: r.midY)) }) { return i + 1 }
    func shared(_ a: CGRect) -> CGFloat { let i = a.intersection(r); return i.isNull ? 0 : i.width * i.height }
    return (areas.indices.max { shared(areas[$0]) < shared(areas[$1]) } ?? 0) + 1
}
/// "screen:2": that display's place, nil when there is none.
func displayNamed(_ target: String, _ displays: [[Int]]) -> CGRect? {
    guard target.hasPrefix("screen:"), let n = Int(target.dropFirst(7)), displays.indices.contains(n - 1) else { return nil }
    let d = leftToRight(displays)[n - 1]
    return CGRect(x: d[0], y: d[1], width: d[2], height: d[3])
}
private func builtInDisplay() -> [Int]? {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
    CGGetActiveDisplayList(16, &ids, &n)
    return ids.prefix(Int(n)).first { CGDisplayIsBuiltin($0) != 0 }.map { let b = CGDisplayBounds($0); return [Int(b.minX), Int(b.minY), Int(b.width), Int(b.height)] }
}

/// Only counted and listened to, never sent (byhand.test.mjs holds this).
let HEARD_CLICKS: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
/// How often the person pressed a key, scrolled or pressed a mouse button since they signed in, never which. What Hydra sends may count too, which only
/// leaves an app open. A scroll counts for the app in front, like a key.
func inputs() -> (keys: Int, clicks: Int) {
    func count(_ of: [CGEventType]) -> Int { of.reduce(0) { $0 + Int(CGEventSource.counterForEventType(.hidSystemState, eventType: $1)) } }
    return (count([.keyDown, .scrollWheel]), count(HEARD_CLICKS))
}

/// When an app's process started, in milliseconds since 1970: the earlier of what the system and Launch Services say, 0 unless both know.
func startedAt(_ run: NSRunningApplication) -> Int {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard let launched = run.launchDate, proc_pidinfo(run.processIdentifier, PROC_PIDTBSDINFO, 0, &info, size) == size else { return 0 }
    return min(Int(launched.timeIntervalSince1970 * 1000), Int(info.pbi_start_tvsec) * 1000 + Int(info.pbi_start_tvusec) / 1000)
}

/// What is on screen, for the voice's context: the app and window in front, every open or minimized window, the front browser's tabs.
func screenNow() -> [String: Any] {
    let list = windows(), front = NSWorkspace.shared.frontmostApplication
    let own = front.map { isRoamies($0.processIdentifier) } ?? true
    let pid = own ? list.first?.pid : front?.processIdentifier
    let screens = leftToRight(displayBounds()), builtIn = builtInDisplay()
    func screen(_ w: Win) -> Int { displayHolding(CGRect(x: w.x, y: w.y, width: w.w, height: w.h), screens) }
    var o: [String: Any] = ["displays": screens.count, "windows": list.prefix(30).map { w in winInfo(w).merging(["pid": Int(w.pid), "screen": screen(w)]) { a, _ in a } }]
    o["screens"] = screens.map { ["bounds": $0, "builtIn": $0 == builtIn] as [String: Any] }
    var minimized: [[String: Any]] = [], apps: [[String: Any]] = []
    for run in NSWorkspace.shared.runningApplications where run.activationPolicy == .regular && !isRoamies(run.processIdentifier) {
        apps.append(["app": run.localizedName ?? "", "pid": Int(run.processIdentifier), "bundle": run.bundleIdentifier ?? "", "hidden": run.isHidden, "started": startedAt(run)])
        let app = AXUIElementCreateApplication(run.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.1)
        for w in axWindows(app) where flag(w, kAXMinimizedAttribute) {
            minimized.append(["id": windowNumber(w) ?? 0, "app": run.localizedName ?? "", "pid": Int(run.processIdentifier), "bundle": run.bundleIdentifier ?? "", "title": str(w, kAXTitleAttribute) ?? ""])
        }
    }
    o["apps"] = apps
    o["all"] = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []).filter { $0[kCGWindowLayer as String] as? Int == 0 }.compactMap { $0[kCGWindowNumber as String] as? Int }
    let input = inputs()
    o["input"] = ["all": input.keys + input.clicks]
    if own, let front, front.processIdentifier != me { o["own"] = Int(front.processIdentifier) }
    o["minimized"] = Array(minimized.prefix(12))
    guard let pid, let run = NSRunningApplication(processIdentifier: pid) else { return o }
    let app = AXUIElementCreateApplication(pid), name = run.localizedName ?? ""
    AXUIElementSetMessagingTimeout(app, 0.25)
    var at: [String: Any] = ["app": name, "pid": Int(pid), "bundle": run.bundleIdentifier ?? ""]
    let focused = attr(app, kAXFocusedWindowAttribute).map { $0 as! AXUIElement } ?? axWindows(app).first
    if let win = focused {
        if let id = windowNumber(win) { at["window"] = id }
        if let place = frame(win) { at["screen"] = displayHolding(place, screens) }
        at["title"] = str(win, kAXTitleAttribute) ?? ""
        if flag(win, "AXFullScreen") { at["fullscreen"] = true }
        if let d = documentPath(win) { at["document"] = d }
        if let q = question(in: app, for: win) { at["asking"] = q }
        if BROWSERS.contains(name) {
            if let u = browserURL(win) { at["url"] = u }
            at["tabs"] = tabs(of: win).prefix(40).map { ["title": $0.title, "selected": $0.selected] }
        }
    }
    o["front"] = at
    return o
}

final class ScreenWatch {
    private var observer: AXObserver?, watched: pid_t = 0, due = false
    private var touches = Touches(), tap: CFMachPort?
    private static let events = [kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification, kAXWindowCreatedNotification, kAXTitleChangedNotification,
                                 kAXWindowMiniaturizedNotification, kAXWindowDeminiaturizedNotification, kAXUIElementDestroyedNotification, kAXSheetCreatedNotification]

    func say(_ asked: Int? = nil) {
        var o = screenNow()
        let input = touch()
        o["input"] = ["all": input, "watch": Int(me), "touched": touches.touched.sorted(), "came": touches.came.map { [$0.key, $0.value] }.sorted { $0[0] < $1[0] }] as [String: Any]
        if let asked { o["asked"] = asked }
        guard let d = try? JSONSerialization.data(withJSONObject: o), let line = String(data: d, encoding: .utf8) else { return }
        print(line)
    }
    /// Whose the keys and clicks since the last look were. Gives the count it went by.
    @discardableResult private func touch() -> Int {
        let input = inputs()
        touches.look(front: Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0), keys: input.keys, clicks: input.clicks)
        return input.keys + input.clicks
    }
    /// Which app each click lands in. Only listens, to the mouse alone, and keeps no place. Without it every click counts for the app in front.
    private func watchClicks() {
        guard AXIsProcessTrusted() else { return }
        tap = CGEvent.tapCreate(tap: .cgAnnotatedSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: HEARD_CLICKS.reduce(0) { $0 | 1 << $1.rawValue }, callback: { _, type, event, ref in
            if let ref { Unmanaged<ScreenWatch>.fromOpaque(ref).takeUnretainedValue().clicked(type, event) }
            return Unmanaged.passUnretained(event)
        }, userInfo: Unmanaged.passUnretained(self).toOpaque())
        if let tap { CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes) }
    }
    private func clicked(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { if let tap { CGEvent.tapEnable(tap: tap, enable: true) }; return }
        let target = pid_t(event.getIntegerValueField(.eventTargetUnixProcessID))
        let dock = NSRunningApplication(processIdentifier: target)?.bundleIdentifier == "com.apple.dock"
        touches.click(target: Int(target), top: topPid(event.location).map(Int.init), passes: dock || isRoamies(target))
    }
    /// Many events come at once when a window opens: one look for all of them.
    func soon() {
        if due { return }
        due = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { self.due = false; self.follow(); self.say() }
    }
    func follow() {
        guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier, front != watched, !isRoamies(front) else { return }
        if let observer { CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode) }
        observer = nil; watched = front
        var made: AXObserver?
        guard AXObserverCreate(front, { _, _, _, ref in Unmanaged<ScreenWatch>.fromOpaque(ref!).takeUnretainedValue().soon() }, &made) == .success, let made else { return }
        let app = AXUIElementCreateApplication(front), ref = Unmanaged.passUnretained(self).toOpaque()
        for e in Self.events { AXObserverAddNotification(made, app, e as CFString, ref) }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(made), .defaultMode)
        observer = made
    }
    func run() -> Never {
        let center = NSWorkspace.shared.notificationCenter
        for n in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification,
                  NSWorkspace.didHideApplicationNotification, NSWorkspace.didUnhideApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
            center.addObserver(forName: n, object: nil, queue: .main) { _ in self.touch(); self.soon() }
        }
        // A display plugged in or taken away: macOS moves the windows a moment later, so it looks twice.
        CGDisplayRegisterReconfigurationCallback({ _, how, ref in
            guard !how.contains(.beginConfigurationFlag), let ref else { return }
            let me = Unmanaged<ScreenWatch>.fromOpaque(ref).takeUnretainedValue()
            me.soon()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { me.soon() }
        }, Unmanaged.passUnretained(self).toOpaque())
        // A number on stdin asks for a look now; the end of stdin means Hydra is gone.
        DispatchQueue.global().async {
            while let line = readLine() { if let n = Int(line) { DispatchQueue.main.async { self.follow(); self.say(n) } } }
            exit(0)
        }
        watchClicks(); follow(); say()
        RunLoop.main.run()
        exit(0)
    }
}
