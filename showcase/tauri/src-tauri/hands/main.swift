// Hands helper for Roamies (macOS): lets the agent see one window or app, read its controls, and type,
// press keys or click into it. One command per run; prints one JSON object. Runs as a child of Roamies,
// so macOS attributes Screen Recording and Accessibility to Roamies.
//
//   roamies-hands windows                      visible windows, front to back
//   roamies-hands capture <out.jpg> front|app:<name>|window:<id>|screen
//   roamies-hands locate front|app:<name>|window:<id>   which window that is, without capturing (for the animation)
//   roamies-hands resolve app:<name>           its window on screen and the running app it would bring forward, doing neither
//                                              (only the app named in ROAMIES_FORWARD is ever brought forward for app:<name>)
//   roamies-hands select-tab <json>           select one verified browser tab without sending a shortcut
//   roamies-hands select <out.png>             drag to choose an area (built-in macOS selection UI)
//   roamies-hands ui front|app:<name>          the window's buttons, fields, etc. with ids
//   roamies-hands act <json>                   {"app":"Brave","steps":[{"do":"focus","id":3},{"do":"type","text":"hi"}]}
//   roamies-hands trusted [--prompt]           Accessibility permission status
//   roamies-hands manage <json>                {"do":"quit|force_quit|hide|activate|close|minimize|arrange","app":"Notes","window":12,"layout":"left","confirmed":false,"exact":false}
//   roamies-hands locate-control <target> <id>  where one control (from `ui`) is on screen, for pointing
//   roamies-hands screencheck                  takes (and deletes) one test screenshot: {"seen": true|false}
//   roamies-hands guide accessibility|screen [<Roamies.app>] [--preview]  drag-me-in panel under System Settings (until stdin closes)
import AppKit
import ApplicationServices
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import Security
import UniformTypeIdentifiers
import Vision

setvbuf(stdout, nil, _IOLBF, 0)
func out(_ o: [String: Any]) -> Never {
    giveBack()
    let d = (try? JSONSerialization.data(withJSONObject: o)) ?? Data("{}".utf8)
    print(String(data: d, encoding: .utf8) ?? "{}")
    exit(0)
}
func fail(_ msg: String) -> Never { out(["ok": false, "error": msg]) }

let me = ProcessInfo.processInfo.processIdentifier
let myParent = getppid()
// Never point at Roamies itself (its overlay windows cover every screen).
func isRoamies(_ pid: pid_t) -> Bool {
    pid == me || pid == myParent || NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.easonjiang.hydra"
}

// ---------- windows ----------

struct Win { let id: Int; let pid: pid_t; let app: String; let title: String; let x, y, w, h: Double }

func windows() -> [Win] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.compactMap { w in
        guard (w[kCGWindowLayer as String] as? Int) == 0,
              let id = w[kCGWindowNumber as String] as? Int,
              let pid = w[kCGWindowOwnerPID as String] as? Int32, !isRoamies(pid),
              let b = w[kCGWindowBounds as String] as? [String: Double],
              (b["Width"] ?? 0) > 80, (b["Height"] ?? 0) > 60 else { return nil }
        return Win(id: id, pid: pid, app: (w[kCGWindowOwnerName as String] as? String) ?? "?",
                   title: (w[kCGWindowName as String] as? String) ?? "", x: b["X"] ?? 0, y: b["Y"] ?? 0, w: b["Width"] ?? 0, h: b["Height"] ?? 0)
    }
}

/// Fuzzy app match: "browser" finds the frontmost known browser; otherwise a case-insensitive name match.
let BROWSERS = ["Aside", "Brave Browser", "Google Chrome", "Safari", "Arc", "Firefox", "Microsoft Edge", "Opera", "Vivaldi", "Chromium", "Orion", "Zen"]
func appMatches(_ app: String, _ want: String) -> Bool {
    let w = want.lowercased().trimmingCharacters(in: .whitespaces)
    if ["browser", "web browser", "my browser"].contains(w) { return BROWSERS.contains(app) }
    let a = app.lowercased()
    return a == w || a.contains(w) || w.contains(a)
}
/// The running app 'app:X' brings forward when none of its windows is on screen, and the one manage acts on: one named
/// X itself first, then the fuzzy match. "Photos" is Photos, not Adobe Photoshop 2025 running before it (R11i-1).
/// exact: only the app named exactly so (the name the owner said yes to).
func pickRunning(_ names: [String], _ want: String, exact: Bool = false) -> Int? {
    if exact { return names.firstIndex { $0 == want } }
    let w = want.lowercased().trimmingCharacters(in: .whitespaces)
    return names.firstIndex { $0.lowercased() == w } ?? names.firstIndex { appMatches($0, want) }
}
func runningPick(_ want: String, exact: Bool = false) -> NSRunningApplication? {
    let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    return pickRunning(apps.map { $0.localizedName ?? "" }, want, exact: exact).map { apps[$0] }
}
/// The app the sidecar may bring forward for this run (ROAMIES_FORWARD): set only after the owner's yes to a question
/// naming that app, as resolve picked it. Nothing else is ever unhidden or activated to find 'app:X' (B4-1, B4-2).
let FORWARD = ProcessInfo.processInfo.environment["ROAMIES_FORWARD"].flatMap { $0.isEmpty ? nil : $0 }
func mayBringForward(_ picked: String?, _ forward: String?) -> Bool { picked != nil && picked == forward }
/// One yes, one bring-forward: at most once a run, even when the run looks for the window again (act re-reads it after
/// a step, and a step may have hidden the app).
var forwardTaken = false
func takeForward(_ picked: String?, _ forward: String?) -> Bool {
    guard !forwardTaken, mayBringForward(picked, forward) else { return false }
    forwardTaken = true
    return true
}

/// Resolves a target to a window. "front" = the frontmost app that isn't Roamies.
func resolve(_ target: String) -> Win? {
    let w = resolveWin(target)
    if BG, let w { bgPid = w.pid }
    return w
}
/// An app's window to use, from its windows front to back: the frontmost one, passing over small untitled ones
/// floating above a much bigger window (CapCut's EditPilot button). Capturing one of those gave the big window's
/// picture with the button's bounds, so drawings landed squeezed into the button's corner.
func mainWindow(_ wins: [Win]) -> Win? {
    let big = wins.map { $0.w * $0.h }.max() ?? 0
    return wins.first { !$0.title.isEmpty || $0.w * $0.h >= big * 0.05 } ?? wins.first
}

// The same app's windows that opened over the plan's window (a new document, a dialog), front first, at most 3;
// all of that app's windows when the plan's window has closed. Never the older windows behind it.
func newerWindows(_ all: [Win], pinned: Win) -> [Win] {
    let own = all.filter { $0.pid == pinned.pid }
    return Array((own.firstIndex { $0.id == pinned.id }.map { own[..<$0] } ?? own[...]).prefix(3))
}

// The plan's window as it is now (it may have moved or been resized); once it has closed, that app's front window.
// nil: the app has no window open.
func currentWindow(_ all: [Win], pinned: Win) -> Win? {
    all.first { $0.id == pinned.id } ?? mainWindow(all.filter { $0.pid == pinned.pid })
}

/// What a window capture really shows, when it isn't just the window: macOS adds the window's child windows
/// (CapCut's EditPilot button hangs past its corner), so the picture covers both. nil: the window alone.
func shotArea(_ w: Win, _ all: [Win], _ px: [Int]) -> CGRect? {
    let own = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    let group = all.filter { $0.pid == w.pid && $0.id != w.id }.map { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h) }
        .filter { $0.intersects(own) }.reduce(own) { $0.union($1) }
    guard group != own, px.count == 2, px[1] > 0 else { return nil }
    let ratio = Double(px[0]) / Double(px[1]), off = { (r: CGRect) in abs(r.width / r.height - ratio) }
    return off(group) < off(own) ? group : nil
}

func resolveWin(_ target: String) -> Win? {
    let all = windows()
    if target == "front" {
        if let f = NSWorkspace.shared.frontmostApplication, !isRoamies(f.processIdentifier), let w = mainWindow(all.filter { $0.pid == f.processIdentifier }) { return w }
        return all.first
    }
    if target.hasPrefix("window:"), let id = Int(target.dropFirst(7)) { return all.first { $0.id == id } }
    if target.hasPrefix("app:") {
        let name = String(target.dropFirst(4))
        if let w = mainWindow(all.filter { appMatches($0.app, name) }) { return w }
        // Running but no visible window (hidden or minimised): brought forward only when it is the app said yes to.
        if let app = runningPick(name), takeForward(app.localizedName, FORWARD) {
            app.unhide()
            app.activate(options: [.activateAllWindows])
            Thread.sleep(forTimeInterval: 0.6)
            return windows().first { $0.pid == app.processIdentifier }
        }
    }
    return nil
}

/// The app's bundle id too (round 4): a password manager is known by it under any localized name.
func winInfo(_ w: Win) -> [String: Any] { ["id": w.id, "app": w.app, "title": w.title, "bounds": [Int(w.x), Int(w.y), Int(w.w), Int(w.h)], "bundle": NSRunningApplication(processIdentifier: w.pid)?.bundleIdentifier ?? ""] }
/// winInfo plus what the window shows (its file, its address): for every result that carries the window's text or picture,
/// and for the windows the sidecar checks before it reads any (windows, locate). url: false leaves out a browser's
/// address (a walk of its window), so the whole window list stays cheap.
func winShows(_ w: Win, url: Bool = true) -> [String: Any] { winInfo(w).merging(shows(w, url: url)) { a, _ in a } }
let readback = ProcessInfo.processInfo.environment["ROAMIES_READBACK"] ?? ""
func actionWindow(_ w: Win) -> [String: Any] {
    var info = winShows(w)
    if !readback.isEmpty { info["pid"] = w.pid }
    return info
}

// Bind a fresh capture to the checked result without passing its title, URL or file in the process environment.
func windowFingerprint(_ info: [String: Any]) -> String? {
    guard let data = try? JSONSerialization.data(withJSONObject: info, options: .sortedKeys) else { return nil }
    return Data(SHA256.hash(data: data)).base64EncodedString()
}
func browserStamp(_ info: [String: Any], pid: pid_t) -> String? {
    guard let app = info["app"] as? String, BROWSERS.contains(app),
          let url = info["url"] as? String, !url.isEmpty, info["document"] == nil else { return nil }
    var current = info
    current["pid"] = pid
    return windowFingerprint(current)
}

func requireBrowserTab(_ stamp: String, _ w: Win, _ app: AXUIElement) {
    guard frontPid() == w.pid, let current = resolveWin("front"), current.id == w.id, current.pid == w.pid,
          let focused = attr(app, kAXFocusedWindowAttribute), let win = axWindow(app, current),
          CFEqual(focused, win), (attr(win, kAXModalAttribute) as? Bool) != true,
          !(attr(win, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains(where: { str($0, kAXRoleAttribute) == "AXSheet" }),
          browserStamp(actionWindow(current), pid: w.pid) == stamp, frontPid() == w.pid else {
        fail("The active browser tab changed. No shortcut was sent.")
    }
}

struct SiteChange: Decodable {
    let window: Int
    let app: String
    let previous: String
    let next: String
    let browserGuard: String

    static func isRoot(_ value: String) -> Bool {
        guard value.utf8.count <= 262,
              value.range(of: #"\Ahttps://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/\z"#, options: .regularExpression) != nil,
              let url = URL(string: value), let host = url.host, value == "https://\(host)/",
              !host.hasSuffix(".localhost"), !host.hasSuffix(".local") else { return false }
        return true
    }

    func matches(_ info: [String: Any], pid: pid_t) -> Bool {
        window > 0 && info["id"] as? Int == window && info["app"] as? String == app &&
        previous != next && Self.isRoot(previous) && Self.isRoot(next) && info["url"] as? String == previous &&
        browserStamp(info, pid: pid) == browserGuard
    }
}

func isLocationField(_ role: String, _ label: String, _ value: String, previous: String) -> Bool {
    guard ["AXTextField", "AXComboBox", "AXSearchField"].contains(role),
          ["address and search bar", "search or enter website name", "address bar", "smart search field", "url bar", "omnibox"].contains(label.lowercased()),
          let host = URL(string: previous)?.host else { return false }
    let bare = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    return [previous, String(previous.dropLast()), host, bare].contains(value)
}

func locationField(_ win: AXUIElement, previous: String) -> AXUIElement? {
    var stack = [win], fields = [AXUIElement](), seen = 0
    while let el = stack.popLast() {
        seen += 1
        if seen > 400 { return nil }
        let role = axRole(el)
        if ["AXWebArea", "AXSheet", "AXDialog", "AXMenu", "AXList"].contains(role) { continue }
        if ["AXTextField", "AXComboBox", "AXSearchField"].contains(role),
           let value = str(el, kAXValueAttribute), !credentialEl(el), !inWebPage(el),
           [kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXTitleAttribute, "AXIdentifier"].contains(where: {
               isLocationField(role, str(el, $0) ?? "", value, previous: previous)
           }) {
            fields.append(el)
        }
        stack.append(contentsOf: attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    return fields.count == 1 ? fields[0] : nil
}

func replaceSite(_ change: SiteChange) {
    guard AXIsProcessTrusted(), let w = resolveWin("front"), change.matches(actionWindow(w), pid: w.pid),
          handsOff(w.pid) == nil, !vaultTitle(w.title), !signinTitle(w.title) else { fail("The active site changed.") }
    let app = axApp(w)
    guard let win = axWindow(app, w), let field = locationField(win, previous: change.previous) else { fail("No verified address field.") }
    var actions: CFArray?
    guard AXUIElementCopyActionNames(field, &actions) == .success, (actions as? [String])?.contains(kAXConfirmAction) == true else {
        fail("Browser does not support address confirmation.")
    }
    requireBrowserTab(change.browserGuard, w, app)
    guard AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success,
          let focused = focusedEl(app), CFEqual(focused, field),
          let value = str(field, kAXValueAttribute), [change.previous, String(change.previous.dropLast())].contains(value) else {
        fail("The address field changed.")
    }
    requireBrowserTab(change.browserGuard, w, app)
    guard AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, change.next as CFString) == .success,
          str(field, kAXValueAttribute) == change.next else { fail("Browser refused the new address.") }
    requireBrowserTab(change.browserGuard, w, app)
    guard let current = focusedEl(app), CFEqual(current, field), str(field, kAXValueAttribute) == change.next,
          AXUIElementPerformAction(field, kAXConfirmAction as CFString) == .success else { fail("Browser declined navigation.") }
    _ = settle(app, w)
    guard let now = resolveWin("front"), now.id == w.id, now.pid == w.pid, frontPid() == w.pid,
          actionWindow(now)["url"] as? String == change.next else { fail("Browser navigation was not verified.") }
    out(["ok": true])
}

func requireForeground(_ w: Win) {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == w.pid,
          resolveWin("front")?.id == w.id else { fail("Foreground changed.") }
}

func checkedFrame(_ target: String) -> [String: Any] {
    guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess(), let w = resolveWin(target),
          target == "window:\(w.id)", !signinTitle(w.title) else { fail("Window unavailable.") }
    let app = AXUIElementCreateApplication(w.pid)
    AXUIElementSetMessagingTimeout(app, 0.25)
    guard let win = axWindow(app, w), frame(win) == CGRect(x: w.x, y: w.y, width: w.w, height: w.h),
          !walk(app, w).contains(where: { credentialEl($0.0, label: ($0.1["label"] as? String) ?? "") }),
          let current = resolveWin(target) else { fail("Window unavailable.") }
    if args.count == 5 && args[4] == "observe" { requireForeground(current) }
    let info = actionWindow(current)
    guard windowFingerprint(info) == readback else { fail("Window changed.") }
    return info
}
/// The file a window's document is (AXDocument, a file URL), as a path; nil for none.
func documentPath(_ win: AXUIElement) -> String? {
    guard let d = str(win, "AXDocument") ?? (attr(win, "AXDocument") as? URL)?.absoluteString, let u = URL(string: d), u.isFileURL else { return nil }
    return u.path
}
/// A browser window's address: on the window (Safari) or on the web area inside it (Chromium browsers).
func browserURL(_ win: AXUIElement) -> String? {
    if let u = str(win, "AXURL") ?? (attr(win, "AXURL") as? URL)?.absoluteString { return u }
    var queue: [AXUIElement] = [win], seen = 0
    while !queue.isEmpty, seen < 400 {
        let el = queue.removeFirst(); seen += 1
        if str(el, kAXRoleAttribute) == "AXWebArea", let u = (attr(el, "AXURL") as? URL)?.absoluteString ?? str(el, "AXURL") { return u }
        if let kids = attr(el, kAXChildrenAttribute) as? [AXUIElement] { queue.append(contentsOf: kids.prefix(40)) }
    }
    return nil
}
/// What a window shows that the sidecar checks like a file read before any of it reaches the model: its document's
/// file ("document") and, in a browser, its address ("url": a file:// page is a file).
func shows(_ w: Win, url: Bool = true) -> [String: Any] {
    let ax = AXUIElementCreateApplication(w.pid)
    AXUIElementSetMessagingTimeout(ax, 0.25)
    guard let win = axWindow(ax, w) else { return [:] }
    var o: [String: Any] = [:]
    if let d = documentPath(win) { o["document"] = d }
    if url, BROWSERS.contains(w.app), let u = browserURL(win) { o["url"] = u }
    return o
}
/// The files open in the plan's window and in its app's focused window (keys go there): typing, keys and saving in
/// either can change that file (editors autosave), so each needs the user's yes before a step acts there.
func openDocuments(_ app: AXUIElement, _ w: Win) -> [String] {
    var out: [String] = []
    for win in [axWindow(app, w), attr(app, kAXFocusedWindowAttribute).map { $0 as! AXUIElement }].compactMap({ $0 }) {
        if let d = documentPath(win), !out.contains(d) { out.append(d) }
    }
    return out
}
/// A save chord that opens a Save panel (where any folder can be picked): Save As (cmd+shift+s, cmd+opt+shift+s),
/// or cmd+s in a window with no file yet.
func saveOpensPanel(_ combo: String, hasDocument: Bool) -> Bool {
    guard let (flags, key) = parseKey(combo), key == 1, flags.contains(.maskCommand), !flags.contains(.maskControl) else { return false }
    return flags.contains(.maskShift) || !hasDocument
}
/// Sandboxed apps' Save and Open panels are drawn by this system service, not by the app.
let PANEL_SERVICE = "com.apple.appkit.xpc.openAndSavePanelService"
/// Whether what a window or sheet holds is a file panel (Save, Open, Export, Choose, a browser's upload): the panel's
/// name field or file browser by id, a column browser, or the panel's own controls beside Cancel.
func looksLikeFilePanel(ids: [String], roles: [String], titles: [String]) -> Bool {
    if ids.contains(where: { $0 == "saveAsNameTextField" || $0.hasPrefix("NSSavePanel") || $0.hasPrefix("NSOpenPanel") || $0.hasPrefix("NSNavBrowser") || $0.hasPrefix("FINav") }) { return true }
    let t = Set(titles.map { $0.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) })
    guard t.contains("cancel") else { return false }
    if roles.contains("AXBrowser") { return true }
    let bits: Set<String> = ["new folder", "hide extension", "show options", "hide options", "options", "where:", "tags:", "save as:", "date modified", "favorites", "recents", "locations", "go to folder", "show hidden files"]
    return !t.isDisjoint(with: bits)
}
/// Whether a Save, Open or other file panel is up in the app: the panel service's window on screen, or a sheet or the
/// focused window holding one. In one, any file in any folder can be picked or made (eighth review V8-3, V8-4), so a
/// step there needs the owner's yes, with every step shown.
func filePanelShown(_ app: AXUIElement) -> Bool {
    if windows().contains(where: { NSRunningApplication(processIdentifier: $0.pid)?.bundleIdentifier == PANEL_SERVICE }) { return true }
    guard let f = attr(app, kAXFocusedWindowAttribute) else { return false }
    let win = f as! AXUIElement
    let roots = (attr(win, kAXChildrenAttribute) as? [AXUIElement] ?? []).filter { str($0, kAXRoleAttribute) == "AXSheet" } + [win]
    for r in roots {
        var ids: [String] = [], roles: [String] = [], titles: [String] = []
        var queue = [r], seen = 0
        while !queue.isEmpty, seen < 400 {
            let e = queue.removeFirst(); seen += 1
            let v = attrs(e, [kAXRoleAttribute, "AXIdentifier", kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute, kAXChildrenAttribute])
            let role = (v[0] as? String) ?? ""
            roles.append(role)
            if let i = v[1] as? String { ids.append(i) }
            for x in v[2...4] { if let t = x as? String, !t.isEmpty, t.count <= 40 { titles.append(t) } }
            if role == "AXWebArea" { continue } // a page's own words say nothing about a panel
            if let kids = v[5] as? [AXUIElement] { queue.append(contentsOf: kids.prefix(60)) }
        }
        if looksLikeFilePanel(ids: ids, roles: roles, titles: titles) { return true }
    }
    return false
}
/// The user's yes covers this plan only in the app it was asked about (wholeOk "plan" and planApp, any case).
func planApproved(_ plan: [String: Any], app: String) -> Bool {
    guard ((plan["wholeOk"] as? [String]) ?? []).contains("plan"), let asked = plan["planApp"] as? String else { return false }
    return asked.trimmingCharacters(in: .whitespaces).lowercased() == app.trimmingCharacters(in: .whitespaces).lowercased()
}
/// A plan as the user reads it before saying yes: the app and every step, with all the text it types (never cut).
func planText(_ app: String, _ steps: [[String: Any]]) -> String {
    func q(_ v: Any?) -> String { "\"\((v as? String) ?? "")\"" }
    func n(_ v: Any?) -> String { (v as? NSNumber).map { "\($0)" } ?? "?" }
    let lines = steps.enumerated().map { (i, s) -> String in
        let d = s["do"] as? String ?? ""
        let t: String
        switch d {
        case "click_text": t = "click \(q(s["text"]))" + ((s["near"] as? String).map { " near \(q($0))" } ?? "")
        case "click", "focus": t = "\(d) control \(n(s["id"]))" + ((s["shown"] as? String).map { " (\(q($0)))" } ?? "")
        case "fill": t = "fill \(q(s["field"])) with \(q(s["text"]))"
        case "set": t = "set control \(n(s["id"])) to \(q(s["text"]))"
        case "type": t = "type \(q(s["text"]))"
        case "choose": t = "choose \(q(s["option"]))"
        case "key": t = "press \((s["key"] as? String) ?? "")"
        case "click_at": t = "click at \(n(s["x"])), \(n(s["y"]))"
        default: t = d
        }
        return "\(i + 1). \(t)"
    }
    return "In \(app), every step I'd take:\n" + lines.joined(separator: "\n")
}
/// Finder: clicks and keys there rename, move, open and delete files, so a plan in it is asked about as a whole.
let FINDER = "com.apple.finder"
func isFinder(_ pid: pid_t?) -> Bool { pid.flatMap { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier } == FINDER }

func run(_ path: String, _ args: [String]) -> Int32 {
    let p = Process(); p.executableURL = URL(fileURLWithPath: path); p.arguments = args
    p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return -1 }
    p.waitUntilExit()
    return p.terminationStatus
}

// ---------- accessibility tree ----------

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func str(_ el: AXUIElement, _ name: String) -> String? {
    guard let v = attr(el, name) else { return nil }
    if let s = v as? String { return s.isEmpty ? nil : s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
}
/// Several attributes in one round trip to the app: each attr() call is its own message to the app, and walking a
/// web page makes thousands of them. Missing attributes come back nil. Falls back to one call each if the app refuses.
func attrs(_ el: AXUIElement, _ names: [String]) -> [AnyObject?] {
    var v: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(el, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &v) == .success,
          let arr = v as [AnyObject]?, arr.count == names.count else { return names.map { attr(el, $0) } }
    return arr.map { x in
        if x is NSNull { return nil }
        if CFGetTypeID(x) == AXValueGetTypeID(), AXValueGetType(x as! AXValue) == .axError { return nil }
        return x
    }
}
/// str() for a value already fetched.
func strOf(_ v: AnyObject?) -> String? {
    if let s = v as? String { return s.isEmpty ? nil : s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
}
/// frame() from already-fetched position and size.
func frameOf(_ p: AnyObject?, _ s: AnyObject?) -> CGRect? {
    guard let p, let s, CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var pt = CGPoint.zero, sz = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &pt), AXValueGetValue(s as! AXValue, .cgSize, &sz) else { return nil }
    return CGRect(origin: pt, size: sz)
}
func frame(_ el: AXUIElement) -> CGRect? {
    guard let p = attr(el, kAXPositionAttribute), let s = attr(el, kAXSizeAttribute) else { return nil }
    var pt = CGPoint.zero, sz = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &pt), AXValueGetValue(s as! AXValue, .cgSize, &sz) else { return nil }
    return CGRect(origin: pt, size: sz)
}

let INTERACTIVE: Set<String> = ["AXButton", "AXTextField", "AXTextArea", "AXSearchField", "AXSecureTextField", "AXCheckBox", "AXRadioButton",
                                "AXPopUpButton", "AXComboBox", "AXMenuButton", "AXLink", "AXSlider", "AXTab", "AXDisclosureTriangle", "AXIncrementor",
                                "AXDateField", "AXTimeField", "AXDateTimeArea"]
let ROLE_NAME: [String: String] = ["AXButton": "button", "AXTextField": "text field", "AXTextArea": "text area", "AXSearchField": "search field",
                                   "AXSecureTextField": "password field", "AXCheckBox": "checkbox", "AXRadioButton": "radio", "AXPopUpButton": "dropdown",
                                   "AXComboBox": "combo box", "AXMenuButton": "menu button", "AXLink": "link", "AXSlider": "slider", "AXTab": "tab",
                                   "AXDisclosureTriangle": "disclosure", "AXIncrementor": "stepper",
                                   "AXDateField": "date field", "AXTimeField": "time field", "AXDateTimeArea": "date field"]

@_silgen_name("_AXUIElementGetWindow") func axWindowNumber(_ e: AXUIElement, _ id: UnsafeMutablePointer<CGWindowID>) -> AXError
func windowNumber(_ e: AXUIElement) -> Int? {
    var id: CGWindowID = 0
    guard axWindowNumber(e, &id) == .success, id != 0 else { return nil }
    return Int(id)
}

/// Which of an app's windows is `w`: its own number first, else its place, size and title, so apps with several windows
/// are read from the one that was asked for, not whichever has focus.
func pickWindow<T>(_ all: [T], _ w: Win, strict: Bool, number: (T) -> Int?, frame: (T) -> CGRect?, title: (T) -> String?) -> T? {
    if let own = all.first(where: { number($0) == w.id }) { return own }
    let same = all.filter { frame($0).map { abs($0.minX - w.x) <= 2 && abs($0.minY - w.y) <= 2 && abs($0.width - w.w) <= 2 && abs($0.height - w.h) <= 2 } ?? false }
    // Windows stacked at the same size (Safari's often are): the title tells them apart.
    if strict {
        if same.count == 1 { return same[0] }
        let titled = same.filter { !w.title.isEmpty && title($0) == w.title }
        return titled.count == 1 ? titled[0] : nil
    }
    return same.first(where: { title($0) == w.title }) ?? same.first
}
func axWindow(_ app: AXUIElement, _ w: Win?, strict: Bool = false) -> AXUIElement? {
    let all = attr(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    if let w {
        let own = pickWindow(all, w, strict: strict, number: windowNumber, frame: { frame($0) }, title: { str($0, kAXTitleAttribute) })
        if strict || own != nil { return own }
    }
    if let f = attr(app, kAXFocusedWindowAttribute) { return (f as! AXUIElement) }
    return all.first
}

/// Walks the window's tree and numbers every control. Ids are stable for the same walk, so
/// `act` re-walks and finds the same element by id (checking its label still matches).
func frontPid() -> pid_t? { NSWorkspace.shared.frontmostApplication?.processIdentifier }

/// Brings the window's app forward and waits until macOS reports it frontmost (up to ~1.2 s).
func bringToFront(_ w: Win, _ app: AXUIElement, raise: Bool = true) -> Bool {
    if BG, !fgActive { return true }
    if frontPid() == w.pid { return true }
    let run = NSRunningApplication(processIdentifier: w.pid)
    for attempt in 0..<3 {
        run?.unhide()
        run?.activate(options: [.activateAllWindows])
        AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        if raise, let win = axWindow(app, w) { AXUIElementPerformAction(win, kAXRaiseAction as CFString) }
        if attempt == 2, let url = run?.bundleURL {
            // Last resort: open the app again, which macOS always honours.
            let cfg = NSWorkspace.OpenConfiguration(); cfg.activates = true
            NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in }
        }
        // Opening the app again is asynchronous, so give the last attempt longer.
        for _ in 0..<(attempt == 2 ? 40 : 8) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
            if frontPid() == w.pid { Thread.sleep(forTimeInterval: 0.1); return true }
        }
    }
    return frontPid() == w.pid
}

/// A field with no label of its own: the text just before it in its row (many forms put the label in a
/// plain element next to the field instead of a linked <label>).
func nearbyLabel(_ e: AXUIElement) -> String? {
    var cur = e
    for _ in 0..<3 {
        guard let parent = attr(cur, kAXParentAttribute).map({ $0 as! AXUIElement }),
              let kids = attr(parent, kAXChildrenAttribute) as? [AXUIElement],
              let at = kids.firstIndex(where: { CFEqual($0, cur) }) else { return nil }
        for sib in kids[..<at].reversed() {
            var stack: [(AXUIElement, Int)] = [(sib, 0)]
            while let (el, d) = stack.popLast() {
                let role = axRole(el)
                if FIELD_ROLES.contains(role) || INTERACTIVE.contains(role) { break }
                if role == "AXStaticText", let t = str(el, kAXValueAttribute), t.trimmingCharacters(in: .whitespaces).count >= 2 {
                    return String(t.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
                }
                if d < 3 { stack += ((attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []).reversed().map { ($0, d + 1) } }
            }
        }
        cur = parent
    }
    return nil
}

func pointedControls(_ w: Win, _ controls: [(AXUIElement, [String: Any])]) -> [String: Any]? {
    guard let p = CGEvent(source: nil)?.location, CGRect(x: w.x, y: w.y, width: w.w, height: w.h).contains(p) else { return nil }
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success,
          var el = hit else { return nil }
    var ids: [Int] = []
    for _ in 0..<12 {
        if let match = controls.first(where: { CFEqual($0.0, el) }),
           match.1["offscreen"] == nil, let id = match.1["id"] as? Int { ids.append(id) }
        guard let next = attr(el, kAXParentAttribute), CFGetTypeID(next) == AXUIElementGetTypeID() else { break }
        el = next as! AXUIElement
    }
    return ids.isEmpty ? nil : ["at": [p.x, p.y], "ids": ids]
}

/// Controls scrolled out of view come after the visible ones (marked offscreen), so long pages and chat
/// histories can't push what's actually on screen off the list.
func walk(_ app: AXUIElement, _ w: Win? = nil, limit: Int = 260, marks: Bool = false) -> [(AXUIElement, [String: Any])] {
    guard let root = axWindow(app, w) else { return [] }
    let view = w.map { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h) } ?? frame(root) ?? .infinite
    var found: [(AXUIElement, [String: Any])] = [], hidden: [(AXUIElement, [String: Any])] = []
    var stack: [(AXUIElement, Int)] = [(root as! AXUIElement, 0)]
    var visited = 0
    let number = windowNumber(root as! AXUIElement) ?? w?.id ?? 0, eyes = remember(AX)
    func place(_ el: AXUIElement, _ item: inout [String: Any]) {
        guard marks else { return }
        let target = Target(el, number, eyes), named = target.names.contains(where: \.worded) ? target.names.filter(\.worded) : target.names.filter { $0.el != nil }, ask = (words: joinedWords(named.map(\.text)), which: which(el, target, eyes))
        item["mark"] = target.mark
        if let name = rowName(ask.words) { item["beside"] = name }
        if !ask.which.isEmpty { item["which"] = ask.which }
    }
    while let (el, depth) = stack.popLast(), found.count < limit, visited < 8000 {
        visited += 1
        let rc = attrs(el, [kAXRoleAttribute, kAXChildrenAttribute])
        let role = strOf(rc[0]) ?? ""
        // Everything a control's line needs, in one round trip.
        let c = INTERACTIVE.contains(role) ? attrs(el, [kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
                                                        "AXPlaceholderValue", kAXHelpAttribute, kAXTitleUIElementAttribute, kAXValueAttribute, kAXFocusedAttribute]) : []
        if !c.isEmpty, let f = frameOf(c[0], c[1]), f.width > 1, f.height > 1 {
            if (c[2] as? Bool) != false {
                let title = strOf(c[3]), placeholder = strOf(c[5])
                var label = title ?? strOf(c[4]) ?? placeholder ?? strOf(c[6]) ?? ""
                if label.isEmpty, let t = c[7], CFGetTypeID(t) == AXUIElementGetTypeID() { label = str(t as! AXUIElement, kAXValueAttribute) ?? "" }
                if label.isEmpty, FIELD_ROLES.contains(role) { label = nearbyLabel(el) ?? "" }
                // A placeholder alone hides the real label ("e.g. Jane Doe" is the Full Name field): add the label too.
                if FIELD_ROLES.contains(role), title == nil, let ph = placeholder, label == ph, let near = nearbyLabel(el), near != ph { label = "\(near) (\(ph))" }
                var item: [String: Any] = ["role": ROLE_NAME[role] ?? role, "label": String(label.prefix(80)),
                                           "bounds": [Int(f.minX), Int(f.minY), Int(f.width), Int(f.height)]]
                if role != "AXSecureTextField", let v = strOf(c[8]), !v.isEmpty { item["value"] = String(v.prefix(80)) }
                if (c[9] as? Bool) == true { item["focused"] = true }
                if role == "AXRadioButton", browserTab(el) { item["tab"] = true }
                if !label.contains(where: { $0.isLetter || $0.isNumber }) || !label.allSatisfy(\.isASCII), ["blank", "unread"].contains(pressCheck(label, role: role) ?? "") { place(el, &item) }
                // Mostly on screen counts as visible; a sliver at the edge doesn't.
                let seen = view.intersection(f)
                if !seen.isNull, seen.width * seen.height >= f.width * f.height * 0.5 { found.append((el, item)) }
                else if hidden.count < 40 { item["offscreen"] = true; hidden.append((el, item)) }
            }
        }
        if depth < 40, let kids = rc[1] as? [AXUIElement] {
            for k in kids.reversed() { stack.append((k, depth + 1)) }
        }
    }
    let all = found + hidden.prefix(max(0, limit - found.count))
    let named = Dictionary(grouping: all.compactMap { $0.1["label"] as? String }, by: { $0 })
    return all.enumerated().map { i, c in
        var item = c.1; item["id"] = i + 1
        if item["mark"] == nil, let l = item["label"] as? String, named[l]!.count > 1, pressStop(l, role: axRole(c.0)) != nil { place(c.0, &item) }
        return (c.0, item)
    }
}

/// Any visible element whose text matches `query` (labels, headings, version numbers, plain text), best first:
/// exact matches, then whole words, then contains; on screen in this window; smallest first (the text, not its container).
func findText(_ app: AXUIElement, _ w: Win, _ query: String) -> [[String: Any]] { findTextEls(app, w, query).map { $0.1 } }

/// How text (lowercased, trimmed) holds the query: 0 the whole text, 1 a whole word or phrase in it, 2 only inside other
/// words. Joined by . : _ / @ or \ isn't a word of its own: "speed" in a clip called "MTLSVideoP:speed.mp4" is part of a
/// name. (\b fails when the text starts or ends with a symbol, like "$1,250".)
func matchScore(_ low: String, _ q: String) -> Int {
    if low == q { return 0 }
    let pat = "(?<![\\p{L}\\p{N}_./:@\\\\])\(NSRegularExpression.escapedPattern(for: q))(?![\\p{L}\\p{N}_])(?![./:@\\\\][\\p{L}\\p{N}])"
    return low.range(of: pat, options: .regularExpression) != nil ? 1 : 2
}

func findTextEls(_ app: AXUIElement, _ w: Win, _ query: String, hidden: Bool = false, limit: Int = 8) -> [(AXUIElement, [String: Any])] {
    guard let root = axWindow(app, w) else { return [] }
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !q.isEmpty else { return [] }
    let win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    var hits: [(score: Int, web: Bool, area: CGFloat, el: AXUIElement, item: [String: Any])] = []
    var stack: [(AXUIElement, Int)] = [(root, 0)]
    var visited = 0
    while let (el, depth) = stack.popLast(), visited < 12000 {
        visited += 1
        let a = attrs(el, [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXRoleAttribute])
        let texts = a[0..<4].compactMap { strOf($0) }
        if let t = texts.first(where: { $0.lowercased().contains(q) }), let f = frameOf(a[5], a[6]), f.width > 1, f.height > 1, hidden || win.intersects(f) {
            let low = t.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            // A whole word: no letter or digit right before or after. (\\b fails when the text starts or ends with a symbol, like "$1,250".)
            let score = matchScore(low, q)
            let role = strOf(a[7]) ?? ""
            hits.append((score, inWebPage(el), f.width * f.height, el, ["text": String(t.prefix(80)), "match": ["exact", "word", "partial"][score], "role": ROLE_NAME[role] ?? role.replacingOccurrences(of: "AX", with: "").lowercased(),
                                                     "bounds": [Int(f.minX), Int(f.minY), Int(f.width), Int(f.height)]]))
        }
        if depth < 60, let kids = a[4] as? [AXUIElement] {
            for k in kids.reversed() { stack.append((k, depth + 1)) }
        }
    }
    // Words on the page beat the same words in the browser's own tabs and toolbar (a tab titled "Sign in").
    return hits.sorted { $0.score != $1.score ? $0.score < $1.score : $0.web != $1.web ? $0.web : $0.area < $1.area }.prefix(limit).map { ($0.el, $0.item) }
}

/// Activates what a piece of text belongs to: focuses a text field, else presses the element or the nearest
/// ancestor that can be pressed (a link around its text, a button around its label). Returns false if nothing could.
func pressText(_ e: AXUIElement) -> Bool {
    // Words inside a button or link (a web "Sign in" button holds a text "Sign in"): press the button itself. Safari
    // reports pressing the inner text as done but never submits the form, so the login silently didn't happen.
    if ["AXStaticText", "AXImage", "AXHeading", "AXGroup"].contains(str(e, kAXRoleAttribute) ?? "") {
        var up = attr(e, kAXParentAttribute).map { $0 as! AXUIElement }
        for _ in 0..<3 {
            guard let c = up else { break }
            if ["AXButton", "AXLink", "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXTab", "AXCheckBox", "AXRadioButton"].contains(str(c, kAXRoleAttribute) ?? ""),
               AXUIElementPerformAction(c, kAXPressAction as CFString) == .success { return true }
            up = attr(c, kAXParentAttribute).map { $0 as! AXUIElement }
        }
    }
    var cur: AXUIElement? = e
    for _ in 0..<6 {
        guard let c = cur else { break }
        let role = str(c, kAXRoleAttribute) ?? ""
        if ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(role) {
            AXUIElementSetAttributeValue(c, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            if let f = frame(c) { click(CGPoint(x: f.midX, y: f.midY)) }
            return true
        }
        var names: CFArray?
        if AXUIElementCopyActionNames(c, &names) == .success, let n = names as? [String], n.contains(kAXPressAction as String),
           AXUIElementPerformAction(c, kAXPressAction as CFString) == .success { return true }
        cur = attr(c, kAXParentAttribute).map { $0 as! AXUIElement }
    }
    return false
}

// Clicks that delete, pay, send or sign out (in English and other common languages) run only when the sidecar
// has asked the user ("confirmed").
// Kept in sync with RISKY_CLICK in sidecar/safety.mjs.
let RISKY = try! NSRegularExpression(pattern: #"(?:^|[^\p{L}])(delete|remove|erase|destroy|wipe|reset|deactivate|close (my |your )?account|close without saving|quit anyway|quit|replace|trash|empty (the )?bin|shut down|restart|post|reply|tweet|don[’']?t save|do not save|move to (the )?(trash|bin)|force quit|overwrite|submit|cancel (my |your |the )?(subscription|plan|membership|account|order)|unsubscribe|pay|purchase|buy|place (the |your )?order|checkout|check out|confirm (payment|order|purchase|transfer)|confirm|send|transfer|withdraw|uninstall|empty trash|discard|sign out|log out|logout|format|revoke|publish|sell|trade|swap|subscribe|deposit|donate|tip|bid|wire|top up|add funds|redeem|stake|cash out|order now|submit order|complete order|book now|start (?:a )?(?:free )?trial|upgrade now|bestellen|verkaufen|vender|vendre|eliminar|borrar|pagar|comprar|enviar|cerrar sesi[oó]n|supprimer|effacer|payer|acheter|envoyer|se d[eé]connecter|d[eé]connexion|l[oö]schen|entfernen|bezahlen|kaufen|senden|abmelden|excluir|apagar|terminar sess[aã]o|elimina|cancella|paga|acquista|invia|esci|verwijderen|betalen|kopen|verzenden|uitloggen|afmelden|padam|hapus|bayar|beli|hantar|kirim|log keluar|nyahlanggan)(?![\p{L}])|删除|刪除|移除|清空|支付|付款|购买|購買|发送|發送|退出登录|登出|注销|削除|消去|支払|購入|送信|ログアウト|退会|삭제|결제|구매|전송|보내기|로그아웃|转账|轉帳|下单|下單|卖出|賣出|买入|買入|提现|提現|充值|注文|送金|入金|出金|売却|송금|이체|주문|충전|매수|매도|출금"#, options: .caseInsensitive)
// The name check of sidecar/button-names.mjs, written from it by test/swiftsync.mjs --write.
let RISKY_NAME = try! NSRegularExpression(pattern: #"(?:^|[^\p{L}\p{M}])(?:ال|وال|ה|ו)?(?:repost|resend|unsend|retweet|abschicken|absenden|versenden|verschicken|veröffentlichen|posten|antworten|kündigen|zurücksetzen|beenden|ersetzen|überschreiben|verwerfen|einreichen|überweisen|bestätigen|abbestellen|deinstallieren|neustarten|ausschalten|abonnieren|leeren|nicht sichern|nicht speichern|papierkorb entleeren|papierkorb leeren|in den papierkorb|in den papierkorb legen|neu starten|jetzt zahlen|sofort zahlen|bar zahlen|rechnung zahlen|zahlen mit|quitar|publicar|responder|descartar|vaciar|restablecer|reemplazar|sobrescribir|transferir|confirmar|desinstalar|reiniciar|apagar|salir|suscribirse|retirar|reenviar|no guardar|cancelar suscripción|cancelar la suscripción|darse de baja|mover a la papelera|tirar a la papelera|vaciar papelera|vaciar la papelera|publier|répondre|jeter|vider|réinitialiser|remplacer|écraser|transférer|confirmer|désinstaller|redémarrer|éteindre|quitter|retirer|soumettre|expédier|virer|ne pas enregistrer|se désabonner|s'abonner|mettre à la corbeille|placer dans la corbeille|vider la corbeille|remover|postar|esvaziar|redefinir|substituir|desligar|encerrar|assinar|encaminhar|não salvar|não guardar|cancelar assinatura|mover para o lixo|mover para a lixeira|esvaziar lixo|cancella|rimuovi|pubblica|rispondi|scarta|svuota|ripristina|sostituisci|sovrascrivi|trasferisci|conferma|disinstalla|riavvia|spegni|inoltra|abbonati|non salvare|non registrare|annulla iscrizione|annulla abbonamento|sposta nel cestino|vuota il cestino|versturen|publiceren|plaatsen|beantwoorden|weggooien|vervangen|overschrijven|overmaken|bevestigen|opzeggen|afsluiten|indienen|abonneren|doorsturen|niet bewaren|niet opslaan|opnieuw opstarten|prullenmand legen|alles wissen|gegevens wissen|geschiedenis wissen|gesprek wissen|wissen en opnieuw beginnen|buang|terbitkan|publikasikan|siarkan|balas|kosongkan|ganti|timpa|sahkan|konfirmasi|pindahkan|langgan|berlangganan|keluar|set semula|atur ulang|jangan simpan|but semula|copot pemasangan|mulai ulang|usuń|usunąć|skasuj|wyślij|wysłać|opublikuj|publikuj|odpowiedz|wyczyść|opróżnij|zresetuj|zastąp|nadpisz|zapłać|kup|zamów|przelej|potwierdź|odinstaluj|wyloguj|zakończ|odrzuć|sprzedaj|subskrybuj|prześlij|zatwierdź|wypłać|wpłać|nie zachowuj|nie zapisuj|uruchom ponownie|anuluj subskrypcję|przenieś do kosza|do kosza|gönder|sil|silin|kaldır|yayınla|paylaş|yanıtla|temizle|boşalt|sıfırla|değiştir|öde|onayla|çık|kaydetme|üzerine yaz|satın al|sipariş ver|çıkış yap|oturumu kapat|çöpe at|çöp sepetine taşı|satış yap|aboneliği iptal et|abone ol|yeniden başlat|para gönder|kaydetmeden kapat|skicka|radera|publicera|svara|släng|töm|återställ|ersätt|betala|köp|beställ|bekräfta|avsluta|avinstallera|överför|sälj|prenumerera|kasta|vidarebefordra|ta bort|skriv över|logga ut|spara inte|starta om|stäng av|flytta till papperskorgen|töm papperskorgen|posta nu|posta inlägg|отправить|удалить|стереть|очистить|опубликовать|ответить|заменить|перезаписать|сбросить|оплатить|заплатить|купить|заказать|перевести|подтвердить|выйти|завершить|продать|подписаться|отписаться|перезагрузить|перезапустить|выключить|разместить|запостить|переслать|пополнить|вывести|не сохранять|переместить в корзину|в корзину|очистить корзину|отменить подписку|надіслати|видалити|відправити|опублікувати|відповісти|оплатити|купити|замовити|підтвердити|вийти|ارسال|ارسل|حذف|احذف|ازاله|مسح|نشر|انشر|رد|دفع|ادفع|شراء|اشتر|اشتري|طلب|تاكيد|تحويل|حول|خروج|انهاء|اشتراك|استبدال|تقديم|بيع|سحب|ايداع|افراغ|تسجيل الخروج|الغاء الاشتراك|عدم الحفظ|لا تحفظ|اعاده تعيين|اعاده تشغيل|ايقاف التشغيل|الغاء التثبيت|نقل الي سله المهملات|سله المهملات|भेजें|भेजो|भेजिए|भेजे|हटाएं|हटाएँ|हटाए|हटाओ|मिटाएं|मिटाएँ|मिटाओ|डिलीट|पोस्ट|प्रकाशित|जवाब|उत्तर|भुगतान|खरीदें|ख़रीदें|ऑर्डर|पुष्टि|कन्फर्म|सब्सक्राइब|अनसब्सक्राइब|सबमिट|रीसेट|बदलें|ट्रांसफर|बेचें|अनइंस्टॉल|निकालें|सेंड|लॉग आउट|लॉगआउट|साइन आउट|जमा करें|सेव न करें|खाली करें|पे करें|שלח|שליחה|שלחו|מחק|מחיקה|הסר|הסרה|פרסם|פרסום|השב|תגובה|שלם|תשלום|קנה|רכישה|הזמן|אישור|אשר|העבר|העברה|התנתק|יציאה|אפס|החלף|הירשם|מכור|אל תשמור|בטל מנוי|רוקן אשפה|odeslat|smazat|odstranit|zveřejnit|zaplatit|koupit|potvrdit|slet|slett|svar|besvar|udgiv|publiser|betal|køb|kjøp|bekræft|bekreft|lähetä|poista|julkaise|maksa|osta|vahvista|küldés|küldése|törlés|törlése|közzététel|fizetés|megrendelés|trimite|șterge|ștergeți|publică|plătește|cumpără|gửi|xóa|xoá|đăng|mua|log ud|logg ut|trả lời|thanh toán|xác nhận|đăng xuất|abandonați|abmelden|abonează‐mă|abonneer|abonner|abonnera|acheter|acquista|alaphelyzet|antw|antwoord|apaga|avinstaller|azzera|beküldés|borrar|brisanje|comprar|confirma|confirmați|copot|csere|cumpărați|deinstaliraj|delete|desinstal·la|dezabonare|dezabonează‐mă|dezinstalați|effacer|elimina|eliminació|eliminación|eliminar|eliminați|elimină|eltávolítás|elvetés|entfernen|envia|enviar|envoyer|envío|erstat|erstatt|esborra|esci|feliratkozás|fjern|forkast|hantar|hapus|hapuskan|herstart|inizializza|invia|iscriviti|izbris|izbriši|izbrišite|izpiši|keluarkan|kicserélés|kijelentkezés|kilépés|kirim|koop|korvaa|kupi|kúpiť|l'eliminació|l'enviament|lecserélés|leiratkozás|logout|löschen|megerősítés|memadam|nahradit|nahradiť|neukladať|neukládat|nollaa|nollställ|nullstill|nulstil|nyahlanggan|nyahpasang|objavi|obriši|odebrat|odebírat|odgovori|odinstalovat|odinštalovať|odjava|odoslať|odpovedať|odpovědět|odstrani|odstranjevanje|odstrániť|padam|poisto|ponastavi|ponastavitev|postaa|postați|posting|pošalji|pošlji|publica|publicer|radering|reimposta|reinicia|reinicio|repor|reset|reset-taste|resetați|resetiraj|resetiranje|resetovat|resetovať|restableix|restartovat|reštartovať|sammuta|send|senden|siar|sletting|stuur|subscriu‐m'hi|substitueix|supprimer|suprimați|terminați|thoát|trimiterea|trimiteți|tvångsavsluta|tyhjennä|ukloni|verstuur|vervang|verwijder|verwijderen|verzend|visszaállítás|vymazat|vymazať|vymaže|vynulovat|wis|wymaż|wyzeruj|zahodit|zahodiť|zamenjaj|zavrzi|zverejniť|éliminer|înlocuiți|újraindítás|šalji|ștergere|ștergerea|ανάρτηση|αντικατάσταση|απεγγραφή|απεγκατάσταση|αποστολή|αφαίρεση|διαγραφή|επαναφορά|επανεκκίνηση|επιβεβαίωση|σβήσιμο|συνδρομή|τερματισμός|υποβολή|видалення|вилучити|відписатись|відписатися|деінсталювати|замінити|надсилання|отправку|передати|перезапустити|подати|підписатися|сброс|скинути|слати|стерти|убрать|удаление|איפוס|החלפה|הרשמה|로그아웃|보내기|재설정|재시동|재시동합니다|지우기)(?![\p{L}\p{M}])|投稿(?!一覧|者|日|を見|を表示|を検索)|返信|公開|申し込|申込|登録解除|初期化|上書き|置き換え|ゴミ箱|保存しない|購読|转发|轉發|发布|發佈|發布|发表|發表|提交|回复|回覆|重置|清除|替换|替換|覆盖|覆蓋|不保存|不儲存|退订|退訂|取消订阅|取消訂閱|卸载|解除安裝|关机|關機|重新启动|重新啟動|重启|退出|订阅|訂閱|废纸篓|垃圾桶|게시(?!물|판|글)|제출|답장|답글|발행|초기화|구독|탈퇴|비우기|덮어쓰기|저장 안 함|재시동|시스템 종료|발송|제거|지우기|바꾸기|전달하기|^(?:确认|確認|確認する|確定|終了|종료|재시작)$|จบการทํางาน|ตอบกลับ|ตอบกลับทั้งหมด|ถอนการติดตั้ง|ทิ้งการแก้ไข|บังคับออก|ยกเลิกส่ง|ยืนยันจะส่ง|ย้ายไปยังถังขยะ|รีเซ็ต|ลงชื่อออก|ลบกิจกรรม|ลบข้อความ|ลบข้อมูล|ลบทันที|ลบทั้งหมด|ลบรูปถ่าย|ลบรูปภาพ|ลบโน้ต|ลบโฟลเดอร์|สมัครรับ|ส่งภายหลัง|ส่งอีกครั้ง|ออกจากระบบ|เริ่มการทํางานเครื่องใหม่|เลิกสมัครรับ|เอาทั้งหมดออก|เอาออก|แทนที่|แทนที่ทั้งหมด|โพสต์|あとで送信|このまま送信|すぐに削除|すべてを削除|すべて削除|そのまま送信|もう一度送信|アンインストール|サインアウト|システム終了|フォルダを削除|メッセージを削除|メモを削除|リセット|ログアウト|予定を削除|仍然发送|仍要傳送|傳送|全部删除|全部刪除|全部取代|全部移除|再次傳送|再次发送|再起動|再録音|写真を削除|删除|删除便条|删除备忘录|删除文件夹|删除日程|删除照片|删除邮件|刪除|刪除便條|刪除備忘錄|刪除檔案夾|刪除照片|刪除相片|刪除行程|刪除資料夾|刪除郵件|削除|发送|取代|取消傳送|取消訂閲|変更内容を破棄|复位|強制傳送|強制結束|抹掉|捨棄|捨棄所作更動|捨棄所作變更|捨棄變更|撤回|擦除|放弃|放弃更改|消去|照会を解除|登出|破棄|移除|移除全部|稍后发送|稍後傳送|立即删除|立即刪除|訂閲|購入|購買|购买|还原|送信|送信を取り消す|送出|重設"#, options: [.caseInsensitive])
let RISKY_FOLDED = try! NSRegularExpression(pattern: #"(?:^|[^\p{L}\p{M}])(?:ال|وال|ה|ו)?(?:veroffentlichen|kundigen|zurucksetzen|uberschreiben|uberweisen|bestatigen|cancelar suscripcion|cancelar la suscripcion|repondre|reinitialiser|ecraser|transferer|desinstaller|redemarrer|eteindre|expedier|se desabonner|mettre a la corbeille|nao salvar|nao guardar|usun|usunac|wyslij|wyslac|wyczysc|oproznij|zastap|zaplac|zamow|potwierdz|zakoncz|odrzuc|przeslij|zatwierdz|wyplac|wplac|anuluj subskrypcje|przenies do kosza|gonder|kaldir|yayinla|paylas|yanitla|bosalt|sifirla|degistir|uzerine yaz|satin al|siparis ver|cikis yap|cope at|cop sepetine tasi|satis yap|aboneligi iptal et|yeniden baslat|para gonder|slang|aterstall|ersatt|bestall|bekrafta|overfor|salj|skriv over|stang av|tom papperskorgen|posta inlagg|zverejnit|kjop|laheta|kuldes|kuldese|torles|torlese|kozzetetel|fizetes|megrendeles|sterge|stergeti|publica|plateste|cumpara|dang|tra loi|thanh toan|xac nhan|dang xuat|abandonati|bekuldes|confirmati|cumparati|dezinstalati|eliminacio|eliminacion|eliminati|elimina|eltavolitas|elvetes|envio|feliratkozas|izbrisi|izbrisite|izpisi|kicsereles|kijelentkezes|kilepes|kupit|l'eliminacio|lecsereles|leiratkozas|loschen|megerosites|nahradit|neukladat|nollstall|obrisi|odebirat|odinstalovat|odoslat|odpovedat|odpovedet|odstranit|postati|posalji|poslji|resetati|resetovat|restartovat|suprimati|terminati|thoat|trimiteti|tvangsavsluta|tyhjenna|visszaallitas|vymazat|vymaze|wymaz|zahodit|eliminer|inlocuiti|ujrainditas|salji|stergere|stergerea)(?![\p{L}\p{M}])"#, options: [.caseInsensitive])
let UNREAD = try! NSRegularExpression(pattern: #"[^\P{L}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Hebrew}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー々〆ʼʻʹ]|[ѓєѕіїјљњћќўџґғҕҗҙқҝҟҡңҥҧҩҫҭүұҳҷҹһҽҿӀ-ӿԀ-ԯ]|[پچژگڈٹڑںھہۂۃےۓکیەۆۇۋېڭټډړږښڼ]"#, options: [])
let MIXED = try! NSRegularExpression(pattern: #"\p{Script=Latin}[\p{M}\p{N}]*[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]|[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}][\p{M}\p{N}]*\p{Script=Latin}"#, options: [])
let INVISIBLE = try! NSRegularExpression(pattern: #"[\p{Cf}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFE00-\uFE0F\uFFA0]"#, options: [])
let LOOKALIKE = #"АA аa ВB вb СC сc ԁd ЕE еe ЁE ёe Ғf ԌG НH һh ІI іi ЇI їi ЈJ јj КK кk ӏl МM мm ОO оo РP рp ԚQ ԛq гr ЅS ѕs ТT тt УY уy ѴV ѵv ԜW ԝw ХX хx ΑA αa ΒB ϹC ϲc ΕE εe ΗH ΙI ιi ΚK κk ΜM ΝN νv ΟO οo ΡP ρp ΤT τt υu ΥY ΧX χx ΖZ γy օo սu հh ոn ᴀa ʙb ᴄc ᴅd ᴇe ꜰf ɢg ɡg ʜh ɪi ᴊj ᴋk ʟl ᴍm ɴn ᴏo ᴘp ʀr ꜱs ᴛt ᴜu ᴠv ᴡw ʏy ᴢz ıi łl øo đd"#
let WHOLE_NAMES = #"poster|posta|استبعاد|ख़ारिज करें|hylkää|matikan|wyłącz|вимкнути|כיבוי|vypnout|slå av|kikapcsolás|oprire|aan allen|abandonați|abandonați modificările|abmelden|abo beenden|abone ol|abonează‐mă|aboneliği bitir|abonneer|abonner|abonnera|abonnieren|acheter|acquista|afbryd|afmeld abonnement|alaphelyzet|alaphelyzetbe állítás|alle entfernen|alle löschen|allen antworten|alles ersetzen|angre sending|annuler l'envoi|annuler les modifications|annulla invio|annulla iscrizione|annuller ændringer|antw|antw. allen|antwoord|antwoord allen|antworten|anular assinatura|anular suscripción|anuluj subskrypcję|anul·la la subscripció|apaga|apagar|apagar evento|apagar foto|apagar fotografia|apagar imediatamente|apagar mensagem|apagar nota|apagar pasta|apagar todos|apagar tudo|assinar|atur ulang|ausschalten|avbryt abonnemang|avinstaller|avinstallera|avsluta|avslutt|avslutt abonnement|azzera|balas|balas semua|beenden|bekreft|bekräfta|bekræft|beküldés|beli|berhenti berlangganan|berlangganan|bestätigen|bevestig|bewaar niet|borrar|borrar todo|brisanje|buang|buang perubahan|buat asal hantar|bắt buộc thoát|cancelar assinatura|cancelar envío|cancelar suscripción|cancella|cerrar sesión|chuyển vào thùng rác|cofnij wysłanie|compra|comprar|conferma|confirma|confirmar|confirmați|confirmer|copot|csere|cumpărați|daftar keluar|deinstaliraj|deinstallieren|delete|descarta|descarta els canvis|descartar alterações|desfazer envio|desfés l'enviament|deshacer envío|desinstalar|desinstal·la|dezabonare|dezabonează‐mă|dezinstalați|değişikliklerden vazgeç|değiştir|disinstalla|dra tillbaka|déconnexion|désinstaller|e-mail löschen|efectuați logout|effacer|elimina|elimina cartella|elimina el missatge|elimina evento|elimina foto|elimina immediatament|elimina l'esdeveniment|elimina la carpeta|elimina la foto|elimina la nota|elimina messaggio|elimina modifiche|elimina nota|elimina subito|elimina tutte|elimina tutti|elimina tutto|elimina un missatge|eliminació|eliminació de foto|eliminació de nota|eliminación|eliminación de carpeta|eliminación de mensaje|eliminar|eliminar carpeta|eliminar evento|eliminar foto|eliminar inmediatamente|eliminar mensaje|eliminar nota|eliminar permanentemente|eliminar todas|eliminar todo|eliminar todos|eliminați|eliminați tot|elimina‐ho tot|elimină|eltávolítás|elvetés|encerrar|endgültig löschen|entfernen|envia|envia de tota manera|envia més endavant|enviar|enviar de todas formas|enviar de todos modos|enviar depois|enviar mais tarde|enviar mesmo assim|enviar más tarde|enviar novamente|envoyer|envoyer malgré tout|envoyer plus tard|envoyer quand même|envoyer tout de même|envoyer à nouveau|envío|ereignis löschen|erneut senden|ersetzen|erstat|erstat alle|erstatt|erstatt alle|ersätt|ersätt allt|esborra|esci|esemény törlése|etkinliği sil|feliratkozás|fermer la session|finalizar sessão|fjern|fjern alle|flyt til papirkurv|flytt til papirkurv|flytta till papperskorgen|forceer stop|forcer à quitter|forkast|forkast endringer|fortryd afsendelse|forzar salida|força la sortida|forçar encerrar|forçar terminação|foto löschen|foto verwijderen|fotoğrafı sil|fotó törlése|ganti|ganti semua|gem ikke|gönder|gönderimi geri al|gỡ bỏ|gỡ cài đặt|gửi|gửi lại|gửi sau|hantar|hantar juga|hantar kemudian|hantar semula|hapus|hapus acara|hapus catatan|hapus folder|hapus foto|hapus pesan|hapus semua|hapuskan|hemen sil|herstart|hoàn tác gửi|hylkää muutokset|hủy bỏ|hủy bỏ thay đổi|hủy đăng ký|ieșiți|ieșiți din cont|ignorar alterações|ignorer ændringer|ihned smazat|ikke arkiver|ikke lagre|in den papierkorb legen|in papierkorb|infirmați trimiterea|inizializza|invia|invia comunque|invia di nuovo|invia più tardi|iscriviti|izbris|izbriši|izbriši dogodek|izbriši fotografijo|izbriši listek|izbriši mapo|izbriši sporočilo|izbriši takoj|izbriši vse|izbriši zapisek|izbrišite|izpis|izpiši|i̇letiyi sil|jangan simpan|jegyzet törlése|kaikille|kaldır|kaufen|kaydetme|keluar|keluar paksa|keluarkan|keluarkan semua|không lưu|khởi động lại|kicserélés|kijelentkezés|kilépés|kilépésre kényszerítés|kirim|kirim lagi|kirim nanti|kirjaudu ulos|kjøp|klasörü sil|konfirmasi|koop|korvaa|korvaa kaikki|koupit|kup|kupi|käynnistä uudelleen|köp|køb|kúpiť|küldés|küldés később|küldés mindenképp|küldés visszavonása|küldés újra|l'eliminació|l'eliminació de la carpeta|l'eliminació del missatge|l'enviament|langgan|lecserélés|leeren|leiratkozás|lepas|log keluar|log ud|log uit|logg av|logga ut|logout|lopeta|luk ned|lähetä|lähetä myöhemmin|lähetä silti|lähetä uudelleen|löschen|maak ongedaan|maak verzenden ongedaan|maak wijzigingen ongedaan|mappa törlése|megerősítés|meld me af|memadam|memadam folder|mentés mellőzése|mover al basurero|mover para o lixo|mua|mula semula|mulai ulang|mutați în coș|módosítások elvetése|nahradit|nahradit vše|nahradiť|nahradiť všetky|naroči se|ne pas enregistrer|ne shrani|nemoj spremiti|neukladať|neukládat|neustart|nicht sichern|nie zachowuj|no desis|no guardar|no guardar cambios|nollaa|nollställ|non salvare|non salvare le modifiche|non salvare modifiche|notiz löschen|notu sil|nu salvați|nullstill|nulstil|nyahlanggan|nyahpasang|não guardar|não salvar|objavi|obriši|obriši bilješku|obriši događaj|obriši fotografiju|obriši mapu|obriši poruku|obriši sve|odbaci promjene|odebrat|odebírat|odeslat|odeslat později|odeslat znovu|odgovori|odgovori svima|odgovori vsem|odhlásit odběr|odhlásit se|odhlásiť sa|odinstalovat|odinstaluj|odinštalovať|odjava|odjavi naročnino|odjavi pretplatu|odjavi se|odmah obriši|odoslať|odoslať aj tak|odoslať neskôr|odoslať znovu|odpovedať|odpovedať všetkým|odpovědět|odpovědět všem|odpowiedz|odpowiedz wszystkim|odrzuć zmiany|odstrani|odstrani vse|odstranit|odstranit vše|odstranjevanje|odstrániť|odstrániť všetky|odvolať odoslanie|okamžite vymazať|omstart|opublikuj|ordner löschen|osta|oturumu kapat|padam|padam folder|padam foto|padam mesej|padam nota|padam peristiwa|padam segera|padam semua|padamkan foto|pakota lopettamaan|peru lähetys|peru tilaus|pindah ke sampah|pindahkan ke tong sampah|placer dans la corbeille|poista|poista kaikki|poista kansio|poista kuva|poista muistiinpano|poista tapahtuma|poista viesti|poista välittömästi|poisto|ponastavi|ponastavitev|poništi slanje|ponovno uključi|postaa|postați|posten|posting|potrdi|potvrdi|potvrdit|potwierdź|poursuivre l'envoi|poznejše pošiljanje|pozwala usunąć|pošalji|pošalji kasnije|pošaljite kasnije|pošlji|pošlji pozneje|pošlji znova|premakni v koš|premjesti u smeće|presunúť do koša|pretplati se|prisilno zapri|prisilno zatvori|programmé|provede restart|przenieś do kosza|pubblica|publica|publicar|publicer|publier|publiser|přepsat|přesto odeslat|přesunout do koše|quitar|quitter|radera|radera aktivitet|radera alla|radera anteckning|radera bild|radera direkt|radera mapp|radering|razveljavi pošiljanje|redefinir|redémarrer|reemplazar|reemplazar todo|reimposta|reinicia|reiniciar|reinicio|remover|remover todos|remover tudo|remplacer|repetir envio|repor|reporniți computerul|reset|reset-taste|resetați|resetiraj|resetiranje|resetovat|resetovať|respon|respon a tothom|responder|responder a todos|restablecer|restableix|restartovat|retirer|reštartovať|riavvia|rimuovi|rimuovi tutto|rispondi|rispondi a tutti|réinitialiser|répondre|répondre à tous|răspundeți|răspundeți tuturor|s'abonner|sahkan|sair|salir|sammuta|satın al|se déconnecter|se désabonner|segera hapus|send|send alligevel|send igen|send igjen|send inn|send likevel|send senere|senden|senden widerrufen|siar|siirrä roskakoriin|sil|sistemi kapat|skicka|skicka igen|skicka senare|skicka ändå|slet|slet alle|slet alt|slet begivenhed|slet besked|slet foto|slet mappe|slet med det samme|slet note|slet ændringer|slett|slett alle|slett bilde|slett hendelse|slett mappe|slett melding|slett notat|slett umiddelbart|sletting|sletting av mappe|slut|sluta abonnera|smazat|smazat fotku|smazat lísteček|smazat poznámku|smazat složku|smazat událost|smazat vše|smazat zprávu|sofort beenden|sofort löschen|sonra gönder|sostituisci|sostituisci tutto|soumettre|spara inte|spara inte ändringar|spegni|sposta nel cestino|später senden|start igen|starta om|stel opnieuw in|stuur|stuur later|subscriu‐m'hi|subskrybuj|substitueix|substitueix‐ho tot|substituir|substituir tudo|supprimer|supprimer immédiatement|supprimer l'évènement|supprimer l'événement|supprimer la note|supprimer la photo|supprimer le dossier|supprimer le message|supprimer tout|suprimați|surt|suscribirse|svar|svar alle|svara|svara alla|sıfırla|ta bort|ta bort alla|ta bort mejl|tanca la sessió|terminar sessão|terminați|tetap kirim|thay thế|thay thế tất cả|thoát|tilaa|torna a enviar|tout remplacer|tout supprimer|trajno izbriši|trasladar a la papelera|trasllada a la paperera|trimitere ulterioară|trimiterea|trimiteți|trimiteți din nou|trimiteți oricum|trotzdem senden|trả lời|trả lời tất cả|tutup paksa|tving avslutning|tvångsavsluta|tyhjennä|törlés|törlés azonnal|tümünü değiştir|tümünü sil|tümünü yanıtla|tắt máy|ukloni|ukloni sve|ukončení|ukončit|ukončiť|uruchom ponownie|uruchom ponownie skrypt|urung kirim|uscita forzata|usuń|usuń folder|usuń natychmiast|usuń notatkę|usuń wiadomość|usuń wszystkie|usuń wszystko|usuń wydarzenie|usuń zdjęcie|vahvista|vastaa|vastaa kaikille|verplaats naar prullenmand|verstuur|verstuur opnieuw|verstuur toch|vervang|vervang alles|verwerfen|verwijder|verwijder activiteit|verwijder alle|verwijder alles|verwijder bericht|verwijder foto|verwijder installatie|verwijder map|verwijder notitie|verwijder onmiddellijk|verwijder overal|verwijder wijzigingen|verwijderen|verzend|viestin poisto|visszaállítás|volver a enviar|vseeno pošlji|vymazat|vymazať|vymazať fotku|vymazať poznámku|vymazať priečinok|vymazať správu|vymazať udalosť|vymazať všetko|vymazať všetky|vymaže|vynulovat|vynutit ukončení|vynútené ukončenie|válasz|válasz mindenkinek|vásárlás|vẫn gửi|wis|wyloguj|wyloguj się|wymaż|wymuś koniec|wyzeruj|wyślij|wyślij mimo to|wyślij ponownie|wyślij później|xác nhận|xóa|xóa ghi chú|xóa ngay|xóa sự kiện|xóa thư|xóa thư mục|xóa tất cả|xóa ảnh|yanıtla|yeniden başlat|yeniden gönder|yine de gönder|yüklemeyi kaldır|zahodit|zahodit změny|zahodiť|zahodiť zmeny|zakończ|zamenjaj|zamenjaj vse|zamijeni|zamijeni sve|zastąp|zastąp wszystko|zavrzi|zavrzi spremembe|zeg abonnement op|zerar|zet uit|znova zaženi|zrušit odeslání|zrušiť odber|zurücksetzen|zverejniť|zveřejnit|áthelyezés a kukába|älä tallenna|änderungen verwerfen|återställ|çöp sepeti'ne taşı|çık|çıkmaya zorla|çıkış yap|éliminer|éliminer les modifications|éteindre|închideți aplicația|închideți forțat aplicația|înlocuiți|înlocuiți tot|összes cseréje|összes eltávolítása|összes törlése|újraindítás|üzenet törlése|đăng|đăng ký|đăng xuất|đặt lại|šalji|šalji kasnije|šalji ponovno|šalji svejedno|ștergere|ștergere mesaj|ștergerea|ștergerea dosarului|ștergerea mesajului|ștergerea pozei|ștergeți|ștergeți dosarul|ștergeți evenimentul|ștergeți imediat|ștergeți mesajul|ștergeți nota|ștergeți notița|ștergeți poza|ștergeți toate|ștergeți tot|άμεση διαγραφή|αγορά|ανάρτηση|αναίρεση αποστολής|αντικατάσταση|αντικατάσταση όλων|απάντηση|απάντηση σε όλους|απεγγραφή|απεγκατάσταση|αποστολή|αποστολή μετά|αποστολή ξανά|αποστολή οπωσδήποτε|αποσύνδεση|απόρριψη αλλαγών|αφαίρεση|αφαίρεση όλων|διαγραφή|διαγραφή γεγονότος|διαγραφή μηνύματος|διαγραφή σημείωσης|διαγραφή φακέλου|διαγραφή φωτογραφίας|διαγραφή όλων|επαναφορά|επανεκκίνηση|επιβεβαίωση|επιβολή τερματισμού|μετακίνηση στον κάδο|να μη γίνει αποθήκευση|να μην αποθηκευτεί|σβήσιμο|συνδρομή|τερματισμός|υποβολή|в корзину|видалення|видалення листа|видалення папки|видалити|видалити всі|видалити лист|видалити наліпку|видалити негайно|видалити нотатку|видалити папку|видалити подію|видалити фото|видалити фотографію|вийти|вийти із системи|вилучити|вилучити все|вилучити всі|все одно відправити|выйти|відмінити надсилання|відписатись|відписатися|відповісти|відповісти всім|відправити|відхилити зміни|деінсталювати|з надсиланням пізніше|завершити|завершить|завершить принудительно|завершить сеанс|заменить|заменить все|замінити|замінити всі|купити|купить|на нуль|надсилання|надіслати|надіслати знову|надіслати пізніше|не зберігати|не сохранять|опубликовать|ответить|ответить всем|отменить изменения|отменить отправку|отправить|отправить позже|отправить снова|отправку|передати|перезагрузить|перезапустити|переместить в корзину|перемістити в смітник|подати|подтвердить|примусово завершити|підписатися|підтвердити|сброс|сбросить|скинути|слати|створити допис|стереть|стерти|убрать|удаление|удаление папки|удаление письма|удалить|удалить все|удалить заметку|удалить записку|удалить немедленно|удалить папку|удалить письмо|удалить событие|удалить фото|удалить фотографию|усе одно надіслати|איפוס|ביטול המינוי|ביטול הרישום|ביטול השינויים|ביטול השליחה|החלפה|החלפת הכול|הסרה|הסרת כולם|העברה לפח|הפעלה מחדש|הרשמה|התנתקות|לא לשמור|מחיקה|מחיקה מיידית|מחיקת האירוע|מחיקת ההודעה|מחיקת הכול|מחיקת הפתק|מחיקת הפתקית|מחיקת התיקיה|מחיקת התמונה|מחיקת כולם|מחיקת כולן|מחיקת פתק|מחיקת תיקיה|סיום מיידי|פרסום|רכישה|שליחה|שליחה בכל זאת|שליחה מתוזמנת|שליחה נוספת|תגובה|תשובה|תשובה לכולם|ارسال|ارسال علي اي حال|ارسال مره اخري|ازاله|ازاله الكل|اعاده التعيين|اعاده تعيين|الغاء الاشتراك|انهاء|ايقاف التشغيل|استبدال|استبدال الكل|استبعاد التغييرات|اشتراك|الارسال لاحقا|التراجع عن الارسال|الحذف فورا|تاكيد|تجاهل التغييرات|تسجيل الخروج|حذف|حذف الحدث|حذف الرساله|حذف الصوره|حذف الكل|حذف المجلد|حذف الملاحظه|حذف صوره|رد|رد علي الكل|شراء|عدم الحفظ|فرض الانهاء|مسح|نشر|نقل الي سله المهملات|अनइंस्टॉल करें|अनसब्सक्राइब करें|अप्रेषित करें|इवेंट डिलीट करें|ख़रीदें|जबरन बंद करें|जवाब दें|डिलीट करें|डेटा मिटाएँ|तस्वीर डिलीट करें|तुरंत डिलीट करें|दर्ज करें|न सहेजें|नोट डिलीट करें|परिवर्तन ख़ारिज करें|परिवर्तनों को ख़ारिज करें|पुष्टि करें|पोस्ट करें|फ़ोल्डर डिलीट करें|फिर भी भेजें|फिर से भेजें|बदलाव ख़ारिज करें|बदलें|बाद में भेजें|भेजें|मिटाएँ|रद्दी में मूव करें|रीसेट करें|रीस्टार्ट करें|लॉग आउट करें|शटडाउन करें|संदेश डिलीट करें|सबमिट करें|सब्सक्राइब करें|सभी को जवाब दें|सभी को बदलें|सभी डिलीट करें|सभी बदलें|सभी हटाएँ|साइन आउट करें|हटाएँ|จบการทํางาน|ซื้อ|ตอบกลับ|ตอบกลับทั้งหมด|ถอนการติดตั้ง|ทิ้ง|ทิ้งการแก้ไข|บังคับออก|ปิดเครื่อง|ยกเลิกส่ง|ยืนยัน|ยืนยันจะส่ง|ย้ายไปยังถังขยะ|รีเซ็ต|ลงชื่อออก|ลบ|ลบกิจกรรม|ลบข้อความ|ลบข้อมูล|ลบทันที|ลบทั้งหมด|ลบรูปถ่าย|ลบรูปภาพ|ลบโน้ต|ลบโฟลเดอร์|สมัครรับ|ส่ง|ส่งภายหลัง|ส่งอีกครั้ง|ออก|ออกจากระบบ|เริ่มการทํางานเครื่องใหม่|เลิกสมัครรับ|เอาทั้งหมดออก|เอาออก|แทนที่|แทนที่ทั้งหมด|โพสต์|ไม่บันทึก|あとで送信|このまま送信|すぐに削除|すべてを削除|すべて削除|すべて置き換え|そのまま送信|もう一度送信|アンインストール|ゴミ箱に入れる|サインアウト|サブスクリプション登録解除|システム終了|フォルダを削除|メッセージを削除|メモを削除|リセット|ログアウト|不保存|不儲存|丟到垃圾桶|予定を削除|仍然发送|仍要傳送|保存しない|傳送|全員に返信|全部删除|全部刪除|全部取代|全部回覆|全部替换|全部移除|关机|再次傳送|再次发送|再起動|再録音|再開します|写真を削除|删除|删除便条|删除备忘录|删除文件夹|删除日程|删除照片|删除邮件|刪除|刪除便條|刪除備忘錄|刪除檔案夾|刪除照片|刪除相片|刪除行程|刪除資料夾|刪除郵件|削除|卸载|发布|发送|取代|取消傳送|取消訂閱|取消訂閲|取消订阅|回复|回复所有人|回覆|回覆所有人|変更内容を破棄|复位|強制傳送|強制終了|強制結束|强制退出|投稿|抹掉|捨棄|捨棄所作更動|捨棄所作變更|捨棄變更|提交|撤回|擦除|放弃|放弃更改|替换|消去|清除|照会|照会を解除|登出|發佈|破棄|确认|確認|移到废纸篓|移至垃圾桶|移除|移除全部|稍后发送|稍後傳送|立即删除|立即刪除|終了|結束|置き換え|置き換える|解除|解除安裝|訂閱|訂閲|订阅|購入|購買|购买|返信|还原|退出|退出登录|送信|送信を取り消す|送出|重启|重新啟動|重新開機|重置|重設|關機|강제 종료|게시|구독|구독 취소|구입|그래도 보내기|나중에 보내기|다시 보내기|답장|대치|로그아웃|메모 삭제|메시지 삭제|모두 답장|모두 대치|모두 삭제|모두 제거|변경 사항 폐기|보내기|사진 삭제|삭제|시스템 종료|이벤트 삭제|재설정|재시동|재시동합니다|저장 안 함|저장하지 않음|전송|전송 취소|제거|제출|종료|즉시 삭제|지우기|폐기|폴더 삭제|휴지통으로 이동"#
let NAMELESS_OK: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXSecureTextField", "AXComboBox", "AXDateField", "AXTimeField", "AXDateTimeArea", "AXTab", "AXSlider", "AXDisclosureTriangle"]
let LOOKALIKES: [Unicode.Scalar: Unicode.Scalar] = Dictionary(LOOKALIKE.split(separator: " ").compactMap { $0.unicodeScalars.count == 2 ? ($0.unicodeScalars.first!, $0.unicodeScalars.last!) : nil }, uniquingKeysWith: { a, _ in a })
let WHOLE: Set<String> = Set(WHOLE_NAMES.components(separatedBy: "|"))
let LEET: [Character: Character] = ["0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "|": "l", "!": "i", "€": "e", "¥": "y"]
func hits(_ r: NSRegularExpression, _ s: String) -> Bool { r.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }
func cleanName(_ s: String) -> String {
    var t = s.precomposedStringWithCompatibilityMapping
    t = INVISIBLE.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: "")
    t = t.replacingOccurrences(of: "[\\u064B-\\u0652\\u0670\\u0640]", with: "", options: .regularExpression)
    t = t.replacingOccurrences(of: "[أإآٱ]", with: "ا", options: .regularExpression).replacingOccurrences(of: "ى", with: "ي").replacingOccurrences(of: "ة", with: "ه")
    return t.replacingOccurrences(of: "[’‘`´]", with: "'", options: .regularExpression).replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
}
func latinName(_ s: String) -> String {
    String(String.UnicodeScalarView(s.unicodeScalars.map { LOOKALIKES[$0] ?? $0 })).decomposedStringWithCanonicalMapping
        .replacingOccurrences(of: "(\\p{Script=Latin})\\p{Mn}+", with: "$1", options: .regularExpression).precomposedStringWithCanonicalMapping.lowercased()
}
/// A name without the marks around it ("Delete…").
func bareName(_ s: String) -> String { s.replacingOccurrences(of: #"^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$"#, with: "", options: .regularExpression) }
/// The ways a name can be read: as written, look-alikes and marks folded, spaced letters joined, digits as letters.
func nameForms(_ s: String) -> [String] {
    let written = cleanName(s), folded = latinName(written)
    var forms = [written.lowercased(), folded]
    let split = written.replacingOccurrences(of: #"(\p{Ll})(?!Pal(?!\p{Ll}))(?=\p{Lu})"#, with: "$1 ", options: .regularExpression)
    if split != written { forms.append(latinName(split)) }
    if written.range(of: #"\p{Ll}I"#, options: .regularExpression) != nil { forms.append(latinName(written.replacingOccurrences(of: #"(?<=\p{L})I(?=\p{Ll})"#, with: "l", options: .regularExpression))) }
    if s.unicodeScalars.contains(where: { [0x202B, 0x202E, 0x2067].contains($0.value) }) || folded.range(of: #"^\p{L}{6,}$"#, options: .regularExpression) != nil {
        forms.append(String(String.UnicodeScalarView(folded.unicodeScalars.reversed())))
    }
    if folded.range(of: "^\\p{L}(?:[\\s._·-]+\\p{L}){2,}$", options: .regularExpression) != nil { forms.append(folded.replacingOccurrences(of: "[\\s._·-]+", with: "", options: .regularExpression)) }
    var leet = "", word = ""
    func close() {
        let mixed = word.contains { $0.isASCII && $0.isLetter } && word.contains { LEET[$0] != nil }
        leet += mixed ? String(word.map { LEET[$0] ?? $0 }) : word
        word = ""
    }
    for c in folded { if ("a" ... "z").contains(c) || LEET[c] != nil { word.append(c) } else { close(); leet.append(c) } }
    close()
    return forms + [leet]
}
func risky(_ s: String) -> Bool { hits(RISKY, s) || nameForms(s).contains { hits(RISKY, $0) || hits(RISKY_NAME, $0) || hits(RISKY_FOLDED, $0) || WHOLE.contains(bareName($0)) } }
/// "risky", "blank" (nothing to read) or "unread" (letters no list covers, two alphabets in one word); nil: harmless.
func pressCheck(_ s: String, role: String? = nil, tab: Bool = false) -> String? {
    if labelParts(s).contains(where: risky) { return "risky" }
    if tab || NAMELESS_OK.contains(role ?? "") { return nil }
    let written = cleanName(s)
    if written.range(of: "[\\p{L}\\p{N}]", options: .regularExpression) == nil { return "blank" }
    return hits(UNREAD, written.lowercased()) || hits(MIXED, written) ? "unread" : nil
}
/// Presses the planner refused in this request: the same name asks whoever presses it.
var refusedNames: Set<String> = []
func refusedName(_ s: String) -> Bool { !refusedNames.isEmpty && labelParts(s).contains { refusedNames.contains(nameForms($0)[1]) } }
/// Whether this press waits for a yes, and what the question says about it. nil: go on.
func pressStop(_ s: String, role: String? = nil, tab: Bool = false) -> String? {
    if stopsAt(s) || refusedName(s) { return "It could delete, send, quit or sign out." }
    switch pressCheck(s, role: role, tab: tab) {
    case "blank": return "It has no name I can read, so I can't tell what it does."
    case "unread": return "I can't read its name, so it could send, post or delete."
    default: return nil
    }
}
func browserTab(_ e: AXUIElement) -> Bool { str(e, kAXSubroleAttribute) == "AXTabButton" }
/// Owner's hard limit 2 (B2): money words stop a click by a spot or an id, so the sidecar asks with the label and
/// judges it with the window the plan is in by then: a clear pay label in many languages (Pay now, Place order, Kopen,
/// Оплатить, 提交订单), a money word (Trade, Short, Long, Rent, Order, Open position) or a price button ($4.99, Rent
/// $3.99). With plan.money (the sidecar sends it on every plan) a plain Confirm, Continue, Next or OK, in many
/// languages, stops too; the sidecar lets one that is not money there run on. Generated from hardlimits-core.mjs
/// (PAY_WORDS, PAY_FOREIGN, MONEY_WORD, PAY_CJK, PAY_AMOUNT, PRICE; CONFIRM_WORD, CONFIRM_CJK): kept in sync with
/// moneyStop and confirmWord there.
let MONEY = try! NSRegularExpression(pattern: #"^(pay|pay now|pay (it|the bill|the balance|the invoice|in full|securely|online|today)|pay with [\w .-]+|buy|buy (it )?now|buy with [\w .-]+|buy for .+|purchase|purchase now|complete (my |the |your )?(purchase|payment|booking|reservation|transfer|order)|confirm (and pay|payment|purchase|order|transfer|booking|reservation|trade|subscription)|confirm (&|and) (pay|buy|book)|place (my |your |the )?order|submit (my |your |the )?order|order now|book now|reserve now|request to book|get tickets|buy tickets|checkout now|proceed to (checkout|payment)|continue to (checkout|payment)|go to checkout|send money|send payment|transfer (money|funds|now)|move money|make (a )?payment|add money|add funds|top up|cash out|donate( now)?|start (a |your |my )?(free )?trial|start (my |your )?subscription|subscribe now|upgrade now|upgrade to [\w ]+|place bid|pledge|pledge now|back (this|the) project|make (an |a )?offer|submit (my |your |an |a )?(bid|offer|pledge)|confirm (my |your |the |an |a )?(bid|offer|pledge)|request (a |an )?(uber\w*|lyft\w*|ride|taxi|cab|car|driver|pickup)|confirm (uber\w*|lyft\w*|ride|pickup)|(create|send|make|initiate|request|schedule|start) (an |a )?(instant |manual )?payouts?|instant payouts?|pay ?out( now)?|1-click|buy with 1-click|apple pay|google pay|paypal|venmo|zelle|klarna|afterpay|slide to (send|pay)|hold to (confirm|pay|send)|swipe to (pay|send)|betalen|nu betalen|afrekenen|kopen|nu kopen|bestellen|jetzt bestellen|kostenpflichtig bestellen|zahlungspflichtig bestellen|jetzt kaufen|kaufen|zur kasse|bezahlen|jetzt bezahlen|uberweisen|überweisen|paga|paga ora|ordina|ordina ora|acquista|acquista ora|compra|compra ora|compra ahora|comprar|comprar ahora|pagar|pagar ahora|realizar pedido|finalizar pedido|finalizar compra|tramitar pedido|transferir|valider la commande|commander|passer la commande|payer|acheter|acheter maintenant|bayar|bayar sekarang|beli|beli sekarang|kop|köp|köp nu|betala|kup|kup teraz|zaplac|zapłać|kupuje|satin al|satın al|ode|öde|thanh toan|thanh toán|mua ngay|ชําระเงิน|ซื้อเลย|ادفع|ادفع الآن|اشتر الآن|שלם|לתשלום|оплатить|купить|оформить заказ|перевести|खरीदें|भुगतान करें|अभी खरीदें|transfer|withdraw|deposit|wire|tip|swap|trade|sell|sell all|vender|vendre|vendi|verkaufen|buy|short|long|go long|go short|stake|bid|bet|place bet|wager|order|set order|checkout|check out|subscribe|rent|book|reserve|upgrade|renew|redeem|exercise|roll|repay|broadcast|open position|close position|open (a )?(long|short)|close (all|position|trade)|review (order|trade|transfer|payment)|schedule (transfer|payment)|send now|transfer now|sign|convert|convert now|capture|charge|refund|give|give now|approve [a-z0-9]{2,10}|(un)?wrap( [a-z0-9]{2,10})?|bridge|mint|zahlen|buchen|pedir|reservar|regler|régler|reserver|réserver|prenota|bestil|objednat|fizetek|megrendelem|comanda|comandă|pesan|(go )?(long|short) [a-z0-9]{2,10}(-perp)?|request (uber|lyft)( [a-z0-9]+){0,2}|request (a )?ride|提交订单|去结算|结算|立即购买|立即支付|确认支付|确认付款|支付|付款|购买|下单|立即下单|买入|卖出|转账|充值|提现|提交訂單|結帳|立即購買|確認付款|購買|轉帳|買う|購入|購入する|今すぐ購入|お支払い|支払う|注文する|注文を確定する|送金|送金する|入金|出金|売却|결제|결제하기|구매|구매하기|주문하기|송금|이체|충전|매수|매도|출금)(\s*(→|>|›|»))?$|(^|[^\p{L}-])(pay|payer|payez|pagar|pague|paga|zahlen|bezahlen|betalen|betala|bayar|buy|purchase|transfer|withdraw|sell|trade|swap|renew|refund|donate|compra|comprar|achat|acheter|acquista|acquisto|kaufen|kopen|bestellung|commande|ordine|pedido)(?![\p{L}-])(?!\s+((to|for|on|in|with|from|of|by) )?((the|our|my|your|this|these|that|a|an) )?(attention|heed|tribute|respects?|history|details?|status|summary|settings|preferences|options?|methods?|info|information|overview|reports?|statements?|activity|records?|logs?|lists?|ideas?|guides?|tracking|photos?|pictures?|images?|videos?|files?|folders?|documents?|data|ownership|applications?|requests?|newsletters?|channels?|updates|calendars?|feeds?|podcasts?|notifications|emails?|threads?|comments?|alerts?|branch(es)?|calculator|periods?|stubs?|slips?|rates?|scale|grades?|cycles?|columns?|rows?|layers?|panes?|tabs?|views?|themes?|instances?|components?|variants?|colou?rs?|sides|layouts?|loans?|books?|articles?|posts?|pages?|links?|show|shows|secrets|domains? (list|settings)|policy|policies|terms|consent|repository|repo|issues?|project|projects|board|boards|call|calls|chat|chats|conversation|contacts?|lease|dhcp|certificate|certs?|screens?|displays?|monitors?|audio|left|right|on (amazon|ebay|etsy|shopify|facebook|marketplace|craigslist|poshmark|depop|mercari|google|apple)|by (date|name|newest|oldest|price|size|type|relevance|status|title))(\s|$))|(支付|付款|下单|下單|购买|購買|買う|購入|支払|送金|결제|송금|구매|주문|이체|转账|轉帳|振込)(?!\s?(履歴|历史|歷史|記録|记录|紀錄|内訳|明細|明细|내역|方式|方法|設定|设置|設置|설정|수단|기록))|\b(confirm|confirmar|confirmer|conferma|bestatigen|approve|authori[sz]e|submit|complete|finish|finali[sz]e|process|make|send|accept|agree|valider|place|run|issue|review and|go to|proceed to|continue to)( (and|&|to|the|my|your|this|a|an|le|la|il|el|o))* (l'|d')?(payments?|purchase|order|transaction|transfer|withdrawal|swap|sale|trade|checkout|payroll|refund|charge|bid|offer|pledge|pagamento|pago|compra|achat|ordine|commande|pedido|bestellung|zahlung|paiement|acquisto)\b|^(run|submit|approve|process|pay|send|finish|confirm|preview) payroll\b|^charge( (the|this|a))? (customer|card|client|[$€£¥]\d)|^upgrade (plan|subscription|membership|account|tier|workspace|team)\b|(^|[^\p{L}\p{M}])((zahlung|bezahlung|bestellung|kauf|auftrag|zahlungsauftrag|überweisung|uberweisung) (jetzt )?(bestätigen|bestatigen|ausführen|ausfuhren|absenden|freigeben|abschließen|abschliessen|durchführen|durchfuhren|senden)|(jetzt |sofort )?(überweisen|uberweisen)|geld (senden|überweisen|uberweisen)|(confirmer|valider|effectuer|finaliser|faire) (le |la |l'|mon |ma |votre )?(paiement|virement|achat|commande|transfert|versement)|passer (la |ma )?commande|(confirmar|realizar|hacer|completar|finalizar|tramitar|efetuar|fazer|concluir) (el |la |mi |tu |su |o |a |meu |minha )?(pago|pagamento|transferencia|transferência|compra|pedido|pix)|transferir (agora|ahora|ya)|enviar (dinero|dinheiro)|(conferma|effettua|esegui|completa) (il |la |l'|lo )?(pagamento|bonifico|acquisto|ordine|trasferimento)|invia denaro|(bestelling|betaling|overboeking|overschrijving) (plaatsen|bevestigen|afronden|uitvoeren|voltooien)|(nu )?overboeken|geld overmaken|zapłać( teraz)?|płacę|kupuję|kup teraz|zamawiam|zamów|(wykonaj|zleć|wyślij) przelew|potwierdź (płatność|zamówienie|przelew|zakup)|(ödemeyi|ödeme|siparişi|sipariş|satın almayı) (tamamla|onayla|yap|ver|gönder)|para gönder|şimdi öde|hemen al|оплатить|оплатите|оплатити|купить|купите|купити|перевести (деньги|средства)|переказати кошти|отправить деньги|подтвердить (оплату|заказ|перевод|покупку)|оформить заказ|(إتمام|اتمام|تأكيد|تاكيد) (الشراء|الطلب|الدفع)|تحويل (الأموال|الاموال|المال)|ادفع|اشتر|ऑर्डर (करें|दें)|भुगतान करें|खरीदें|पैसे भेजें|đặt hàng|chuyển tiền|thanh toán|mua ngay|buat pesanan|kirim uang|transfer sekarang|bayar sekarang|beli sekarang|קנה|בצע הזמנה|לתשלום|שלם|העבר כסף|העברת כסף)(?![\p{L}\p{M}])|で払う|を払う|チャージする|チップを送る|สั่งซื้อ|โอนเงิน|ชําระเงิน|ซื้อเลย|ซื้อทันที|转账|轉帳|抢购|搶購|马上抢|立即抢|振込|振り込|お振込|^(pay|pay now|pay (it|the bill|the balance|the invoice|in full|securely|online|today)|pay with [\w .-]+|buy|buy (it )?now|buy with [\w .-]+|buy for .+|purchase|purchase now|complete (my |the |your )?(purchase|payment|booking|reservation|transfer|order)|confirm (and pay|payment|purchase|order|transfer|booking|reservation|trade|subscription)|confirm (&|and) (pay|buy|book)|place (my |your |the )?order|submit (my |your |the )?order|order now|book now|reserve now|request to book|get tickets|buy tickets|checkout now|proceed to (checkout|payment)|continue to (checkout|payment)|go to checkout|send money|send payment|transfer (money|funds|now)|move money|make (a )?payment|add money|add funds|top up|cash out|donate( now)?|start (a |your |my )?(free )?trial|start (my |your )?subscription|subscribe now|upgrade now|upgrade to [\w ]+|place bid|pledge|pledge now|back (this|the) project|make (an |a )?offer|submit (my |your |an |a )?(bid|offer|pledge)|confirm (my |your |the |an |a )?(bid|offer|pledge)|request (a |an )?(uber\w*|lyft\w*|ride|taxi|cab|car|driver|pickup)|confirm (uber\w*|lyft\w*|ride|pickup)|(create|send|make|initiate|request|schedule|start) (an |a )?(instant |manual )?payouts?|instant payouts?|pay ?out( now)?|1-click|buy with 1-click|apple pay|google pay|paypal|venmo|zelle|klarna|afterpay|slide to (send|pay)|hold to (confirm|pay|send)|swipe to (pay|send)|betalen|nu betalen|afrekenen|kopen|nu kopen|bestellen|jetzt bestellen|kostenpflichtig bestellen|zahlungspflichtig bestellen|jetzt kaufen|kaufen|zur kasse|bezahlen|jetzt bezahlen|uberweisen|überweisen|paga|paga ora|ordina|ordina ora|acquista|acquista ora|compra|compra ora|compra ahora|comprar|comprar ahora|pagar|pagar ahora|realizar pedido|finalizar pedido|finalizar compra|tramitar pedido|transferir|valider la commande|commander|passer la commande|payer|acheter|acheter maintenant|bayar|bayar sekarang|beli|beli sekarang|kop|köp|köp nu|betala|kup|kup teraz|zaplac|zapłać|kupuje|satin al|satın al|ode|öde|thanh toan|thanh toán|mua ngay|ชําระเงิน|ซื้อเลย|ادفع|ادفع الآن|اشتر الآن|שלם|לתשלום|оплатить|купить|оформить заказ|перевести|खरीदें|भुगतान करें|अभी खरीदें|перевест(и|ь)|переведи(те)?|перечисл(ить|ите|и)|оплат(ить|ите|и)|заплат(ить|ите|и)|куп(ить|ите|и)|отправить (деньги|средства|перевод)|сплатити|оплатити|переказати|купити|zapłać|zapłacić|zaplac|zaplacic|przelej|przelać|przelac|przelew|kupuję|kupię|kupuje|kupie|zamów|zamow|zamawiam|overmaken|maak over|overboeken|betaal( nu)?|koop( nu)?|bestel( nu)?|virer|virez|envoyer (de )?l['’]argent|payez|achetez|pague|compre|enviar pix|pagar (com|con) pix|enviar (dinero|dinheiro)|(havale|eft|fast) yap|havale gönder|havale gonder|ödeme yap|odeme yap|para gönder|para gonder|satın alın|satin alin|شراء|اشتري|اشتر|ادفع|ادفع الآن|إرسال الأموال|ارسال الاموال|ซื้อ|ชําระ|ชําระเลย|จ่าย|จ่ายเงิน|โอน|โอนเลย|注文(を)?確定(する)?|購入(を)?確定(する)?|支払(い)?(を)?確定(する)?|今すぐ支払う|送金(を)?確定(する)?|确认购买|確認購買)( (za |for |pour |por |für |fur |per )?(\d[\d .,]*\s?(₽|руб|р|₴|грн|zł|zl|pln|₺|tl|₹|rs|₩|₫|đ|฿|บาท|₪|kr|chf|r\$|\$|€|£|¥|eur|usd|gbp)?|(r\$|₽|₺|₹|₩|₫|฿|₪|\$|€|£|¥|zł)\s?\d[\d .,]*))?$|^((pay|buy|purchase|sell|trade|swap|subscribe|donate|bid|bet|wager|order|tip|stake|redeem|repay|re-?order|pre-?order) (?!((to|for|on|in|with|from|of) )?((the|our|my|your|this|a|an) )?(attention|history|details?|status|summary|settings|preferences|options?|methods?|info|information|overview|reports?|statements?|activity|records?|logs?|lists?|ideas?|guides?|tracking|numbers?|ids?|dates?|photos?|pictures?|images?|videos?|files?|folders?|documents?|data|ownership|applications?|requests?|newsletters?|channels?|updates|calendars?|feeds?|podcasts?|notifications|emails?|threads?|comments?|alerts?|branch(es)?|of|by (date|name|newest|oldest|price|size|type|relevance|status|title)|calculator|offs?|periods?|stubs?|slips?|rates?|scale|grades?|cycles?|days?|columns?|rows?|layers?|panes?|tabs?|places|sides|views?|colou?rs?|themes?|instances?|components?|variants?|screens?|displays?|monitors?|audio|left|right|policy|policies|consent|on (amazon|ebay|etsy|shopify|facebook|marketplace|craigslist|poshmark|depop|mercari|google|apple)|#\d*|no\.? ?\d+|\d+$)(\s|$))\S.*|send (money|payment|funds|cash|crypto|bitcoin|btc|eth|usdc|usdt|sol|tokens?|coins?|(with|via|by) (zelle|venmo|paypal|cash app|apple cash|wise|revolut|interac))\b.*|make (a |the )?(transfer|payment|deposit|withdrawal|purchase|trade|bet|donation)\b.*|submit (a |my |your |the )?((buy|sell|limit|market|stop) )?(order|payment|transfer|trade|bet)\b.*|place (a |my |your |the )?([$€£¥]?[\d.,]+ )?(bet|bid|order|trade|wager)s?\b.*|open (a |new )?(trade|position|long|short)\b.*|(get|try|join|start) ([\w-]+ )?(premium|pro|plus|gold|ultimate|unlimited|membership)\b.*)$|^(pay|send|transfer|donate|tip|buy|purchase|deposit|withdraw|give|top up|add|join|subscribe|bet|wager|order|renew|upgrade|book|place|start|try)\b.{0,20}([$€£¥]\s?\d|\d[\d,.]*\s?([$€£¥]|(dollars?|bucks|usd|eur|euros?|gbp|pounds|yen|btc|eth|usdc|usdt|sol)\b)|\b(usd|eur|gbp) ?\d)|^(withdraw|deposit|transfer|send|move)\b.{0,30}\b(funds|money|cash|to (checking|savings|bank|account|wallet|card)|from (checking|savings|bank|account|wallet))\b|^([\p{L}'-]+ ){0,4}(from |for |only |just |under )?([$€£¥]\s?\d|\d[\d,.]*\s?([$€£¥]|(dollars?|bucks|usd|eur|euros?|gbp|pounds|yen|btc|eth|usdc|usdt|sol)\b)|\b(usd|eur|gbp) ?\d)[\d.,]*( ?/ ?(mo|month|yr|year|wk|week))?( [\p{L}'-]+){0,2}$"#, options: [.caseInsensitive])
let AMBIG = try! NSRegularExpression(pattern: #"^[^\p{L}\p{N}]*(schedule|confirm|confirm (on|in|with|via) [\w .-]+|submit|continue|send|approve|authori[sz]e|proceed|place|finish|complete|slide|swipe|hold to confirm|slide to send|join( now)?|enroll( now)?|become a member|start membership|activate( plan| membership| subscription)?|weiter|bestatigen|bestätigen|senden|absenden|fortfahren|abschicken|confirmar|continuar|enviar|confirmer|continuer|valider|envoyer|conferma|continua|invia|bevestigen|doorgaan|verzenden|fortsatt|fortsätt|bekrafta|bekräfta|skicka|potwierdz|potwierdź|wyslij|wyślij|devam|onayla|gonder|gönder|продолжить|подтвердить|отправить|xac nhan|xác nhận|tiep tuc|tiếp tục|konfirmasi|lanjutkan|kirim|review|get|install|done|ok|okay|next|return|enter|accept|agree|yes|verify|go|siguiente|aceptar|suivant|avanti|volgende|dalej|далее|确认|確認|确定|確定|继续|繼續|提交|发送|發送|送信|続ける|확인|계속|보내기|전송|제출|下一步|同意|次へ|다음|request)(?![\p{L}])|^[^\p{L}\p{N}]*[\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]"#, options: .caseInsensitive)
var moneyPlan = false
/// A label as the money rules read it: compatibility forms folded, lower case, no outer punctuation (a trailing →).
func labelForms(_ s: String) -> [String] {
    var l = s.precomposedStringWithCompatibilityMapping.lowercased().replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    l = l.replacingOccurrences(of: #"^[^\p{L}\p{N}$€£¥]+|[^\p{L}\p{M}\p{N}$€£¥%)]+$"#, with: "", options: .regularExpression)
    let folded = l.folding(options: [.diacriticInsensitive, .widthInsensitive], locale: nil)
    return folded == l ? [l] : [l, folded]
}
/// A spot's words come as "words | words" (its text and the button it sits in, wordsAt): each part is a label of its
/// own, and any part that is money makes the whole money (round 3: "Pay now | Pay now" and "$4.99 | $4.99" slipped by).
func labelParts(_ s: String) -> [String] {
    let p = s.components(separatedBy: " | ").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    return p.isEmpty ? [s] : p
}
func moneyWord(_ s: String) -> Bool {
    labelParts(s).contains { labelForms($0).contains { $0.split(separator: " ").count <= 6 && !$0.isEmpty && MONEY.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil } }
}
func ambiguous(_ s: String) -> Bool {
    labelParts(s).contains { labelForms($0).contains { AMBIG.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil && $0.split(whereSeparator: { $0 == " " }).count <= 5 } }
}
/// Owner's hard limit 1: a control that copies or shows a secret (Copy password, Show password, Copy verification code)
/// reads a credential, so it is never clicked, whatever the sidecar sent. Generated from hardlimits-core.mjs REVEAL.
let REVEAL = try! NSRegularExpression(pattern: #"^(copy|show|reveal|view|display|unhide|unmask|see)( the| my| your)? (password|passcode|passphrase|pin|secret|secret key|api key|access key|token|access token|recovery (phrase|key|codes?)|seed phrase|secret phrase|private key|card number|cvv|cvc)s?$|^copy( the| my| your)? (verification|one-time|2fa|otp|sms|authenticator|security|sign-?in|login|backup) codes?$|^copy (otp|2fa|totp)$|^copy username and password$|^(toggle|show/hide|show or hide|hide/show)( the| my| your)? (password|passcode|passphrase|pin)( visibility)?$|^(show |reveal |toggle )?(password|passcode|pin) visibility( toggle)?$|^copy one-time (password|code)$|^(passwort|kennwort|pin|code) (kopieren|anzeigen|einblenden)$|^(copier|afficher|voir) (le |la |l')?(mot de passe|code)$|^(copiar|mostrar|ver) (la |el |a |o )?(contraseña|contrasena|senha|código|codigo|clave)$|^(copia|mostra) (la |il )?(password|codice)$|^(kopieer|toon) (het |de )?(wachtwoord|code)$|^(kopiuj|pokaż|pokaz) hasło$|^(скопировать|показать|копировать) (пароль|код)$|^(复制|显示|查看|複製|顯示)(密码|密碼|验证码|驗證碼)$|^パスワードを(コピー|表示)$|^비밀번호 (복사|보기|표시)$"#, options: [.caseInsensitive])
func revealRefused(_ s: String) -> Bool {
    labelParts(s).contains { labelForms($0).contains { REVEAL.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil } }
}
/// A terminal's last line asks for a password or passphrase (sudo, ssh, gpg): typing there is typing the password, and
/// the shell shows no secure field. Generated from hardlimits-core.mjs PROMPT.
let PROMPT = try! NSRegularExpression(pattern: #"^(?:(?=.*\b(paste|enter|type|provide|input)\s+((the|this|that|a|an|your|new|my)\s+)*(api[ _-]?key|token|access key|secret key|key|secret|password)\b)|(?!.*\b((name|label|description|title|comment|note)\s+(for|of)|name)\s+((the|this|that|a|an|your|new|my)\s+)*(api[ _-]?key|token|access key|secret key|key)\b)(?!.*\bgive\s+((the|this|that|a|an|your|new|my)\s+)*(api[ _-]?key|token|access key|secret key|key)\s+a\s+name\b)).*?((pass(word|phrase|code)|\bpin\b|verification code|one-time code|\botp\b|\btotp\b|\bmfa\b|\b2fa\b|two-factor|authenticator|authentication (code|token)|recovery code|backup code)|(\btoken\b|api[ _-]?key|secret key|access key)(?!\s+(name|nickname|alias|label|description|title|comment|note|limit|expiration|expiry|expires|lifetime|ttl|scopes?|type)\b))[^:]{0,80}:\s*$|^enter passphrase\b|^password for\b"#, options: [.caseInsensitive])
let TERMINAL_APPS: Set<String> = ["terminal", "iterm", "iterm2", "warp", "ghostty", "kitty", "alacritty", "wezterm", "hyper", "tabby", "rio", "wave"]
func passwordPrompt(_ text: String) -> Bool {
    guard let last = text.components(separatedBy: .newlines).map({ $0.trimmingCharacters(in: .whitespaces) }).last(where: { !$0.isEmpty }), last.count <= 160 else { return false }
    return PROMPT.firstMatch(in: last, range: NSRange(last.startIndex..., in: last)) != nil
}
/// The pure rule (self-tested): typing into a terminal whose shown text ends at a password prompt.
func promptRefused(app: String, text: String?) -> Bool {
    TERMINAL_APPS.contains(app.lowercased()) && passwordPrompt(String((text ?? "").suffix(4000)))
}
/// A window that became a password manager's vault mid-plan (a click on Passwords in Settings): nothing more is done in
/// it. By its title, as the sidecar's vault rule reads a browser's title.
func vaultTitle(_ t: String) -> Bool {
    let first = t.components(separatedBy: CharacterSet(charactersIn: "-–—|·:")).first?.trimmingCharacters(in: .whitespaces).lowercased() ?? ""
    // Round 6: in other languages too (System Settings' Passwords pane and the Passwords app as macOS names them, Google's
    // password manager in a browser's title), and in any part of the title.
    let parts = t.components(separatedBy: CharacterSet(charactersIn: "-–—|·:")).map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
    let local = #"^(passwörter|passworter|kennwörter|mots de passe|contraseñas|contrasenas|senhas|wachtwoorden|lösenord|adgangskoder|passord|salasanat|hasła|hesla|jelszavak|şifreler|пароли|密码|密碼|パスワード|암호|비밀번호|كلمات السر|סיסמאות|รหัสผ่าน|mật khẩu|kata sandi)$"#
    let manager = #"(google[- ]passwortmanager|gestionnaire de mots de passe( google)?|administrador de contraseñas( de google)?|gestore delle password( di google)?|gerenciador de senhas( do google)?|wachtwoordmanager( van google)?|менеджер паролей|密码管理器|密碼管理工具|パスワード マネージャー|비밀번호 관리자)"#
    return first.range(of: #"^(passwords|saved passwords|google password manager|password manager|(1password|bitwarden|vaultwarden|lastpass|dashlane|keeper|nordpass|proton pass|roboform|enpass|keepass\w*)( web vault| vault| password manager)?)$"#, options: .regularExpression) != nil
        || t.lowercased().contains("google password manager")
        || first.range(of: local, options: .regularExpression) != nil
        || parts.contains { $0.range(of: manager, options: .regularExpression) != nil }
}
/// A click the sidecar must ask about (or judge) first: risky anywhere, a money word or price, or (plan.money) one
/// whose words don't say.
func stopsAt(_ s: String, money: Bool = moneyPlan) -> Bool { risky(s) || moneyWord(s) || (money && ambiguous(s)) }

/// Owner's hard limit 1 (B1): no password, credential or card number is typed, into any field, whatever the sidecar
/// sent. A password field, or a field whose label, placeholder or title asks for a password, a PIN, a code, a key, a
/// recovery phrase or a card's number, CVV or expiry (in several languages), is never typed, filled, set, keyed or
/// pasted into. Kept in sync with CRED_FIELD in sidecar/hardlimits-core.mjs (the sidecar's early check).
let CRED_FIELD = try! NSRegularExpression(pattern: #"pass ?(word|wd|code|phrase|key)|passwort|\bpwd\b|^pw$|kennwort|contrasena|contraseña|mot de passe|senha|parola d'ordine|^parola$|wachtwoord|losenord|lösenord|adgangskode|haslo|hasło|heslo|jelszo|jelszó|sifre|şifre|kata ?sandi|mat khau|mật khẩu|salasana|lozinka|geslo|parool|jelszó|κωδικ(ος|ός) προσβασης|κωδικός πρόσβασης|סיסמה|סיסמא|كلمة (ال)?(مرور|سر)|รหัสผ่าน|пароль|密码|密碼|口令|パスワード|暗証番号|비밀번호|암호|पासवर्ड|रहस्यशब्द|^clave$|clave de acceso|clave secreta|^nip$|geheimzahl|geheimnummer|^((enter|your|card|atm|sim|new|current|confirm|security|bank|debit) )?pin( ?(number|#|code))?[ :*]*$|\b(card|atm|sim|bank|debit|security) pin\b|\bssn\b|social security|security answer|secret answer|answer to (your |the )?security question|mother'?s maiden name|recovery (phrase|key|code|words)|seed (phrase|words)|wallet seed|\b(12|24)[- ]word|secret (recovery )?phrase|mnemonic|private key|secret key|secret access key|client secret|^secret$|api[ _-]?key(?! (name|label|description|title))|access key(?! (name|label|description|title))|access token|auth(entication)? token|bearer token|personal access token|^token$|auth(entication)? code|verification code|security code|one[- ]time (code|password|passcode)|\b\d[- ]digit code|\b2fa\b|\bmfa\b|\botp\b|\btotp\b|(sign|log)[- ]?in code|backup code|recovery code|confirmation code|access code|codigo de (verificacion|seguridad|acceso)|code de (verification|securite|confirmation)|bestatigungscode|verifizierungscode|sicherheitscode|codice di verifica|verificatiecode|kod weryfikacyjny|kod (sms|jednorazowy)|код подтверждения|验证码|驗證碼|校验码|認証コード|確認コード|인증 ?번호|인증 ?코드|otp कोड|(?<!gift )card ?(number|no\b)|cardnumber|credit card|debit card|card information|card details|numero de (la )?tarjeta|número de (la )?tarjeta|numero do cartao|número do cartão|numero de carte|numéro de carte|kartennummer|numero (della )?carta|kaartnummer|numer karty|номер карты|卡号|卡號|カード番号|카드 ?번호|kortnummer|kart numarasi|kart numarası|\bcvv2?\b|\bcvc2?\b|\bcvn\b|\bcsc\b|card (verification|security)|\bmm ?/ ?(yy|aa|jj)(yy|aa|jj)?\b|card expir|codigo de (verificacao|seguranca|confirmacao)|código de (verificação|segurança|confirmação)|cryptogramme|kartenprufnummer|kartenprüfnummer|prufnummer|prüfnummer|einmalcode|einmalpasswort|codice di sicurezza|codice (otp|monouso)|beveiligingscode|eenmalige code|セキュリティコード|安全码|安全碼|보안 ?코드|ma bao mat|mã bảo mật|engangskode|engangskod|engångskod|bekræftelseskode|bekraftelseskode|bekreftelseskode|verifieringskod|verifiseringskode|bekraftelsekod|bekräftelsekod|sikkerhedskode|sikkerhetskode|sakerhetskod|säkerhetskod|vahvistuskoodi|turvakoodi|kertakayttokoodi|kertakäyttökoodi|overovaci kod|ověřovací kód|bezpecnostni kod|bezpečnostní kód|kod bezpieczenstwa|kod bezpieczeństwa|passord|contrasenya|^parole$|slaptazodis|slaptažodis|kata laluan|lykilorð|lykilord|парола|лозинка|құпия сөз|رمز عبور|پاس ورڈ|পাসওয়ার্ড|^[•●*·]{4,}$|\b(two|2)[- ]?(factor|step) (auth(entication)? )?(code|pin)|card code|^cid$|^pin-code$|\bpin[- ](kode|kod)\b|\b(code|codigo|código|kod|kode|ma|mã|numero|número|numéro) (pin|nip)\b|\b(verify|verification|2fa|mfa|otp|sms|security|authenticator|authentication|confirmation|login|sign-?in) (pin|kod|kode|codigo|código)\b|رمز التحقق|رمز الأمان|cod de verificare|codul de verificare|bevestigingscode|код підтвердження|kod potwierdzający|kod potwierdzajacy|ellenőrző kód|ellenorzo kod|biztonsági kód|קוד אימות|סיסמה חד פעמית|सत्यापन कोड|ओटीपी|รหัสยืนยัน|รหัส otp|κωδικός επαλήθευσης|κωδικος επαληθευσης|kod pengesahan|kode keamanan|kod keselamatan|prüfziffer|prufziffer|kartenprüfziffer|^sandi$|kode sandi|kata kunci sandi|^κωδικός$|^κωδικος$|şifrə|sifrə|contrasinal|introduceți parola|introduceti parola|parola (ta|dvs|contului)|nenosiri|cyfrinair|գաղտնաբառ|პაროლი|கடவுச்சொல்|పాస్‌వర్డ్|ពាក្យសម្ងាត់|စကားဝှက်|^((please|enter|re-?enter|type|confirm|create|choose|set|change|verify|your|the|a|new|current|old|existing|card|atm|sim|bank|debit|credit|security|transaction|transfer|port-?out|account|carrier|wireless|mobile|phone|app|device|login|sign-?in|unlock|access|personal|spending|payment|wallet|voicemail|parental|\d+-?digit|four-?digit|six-?digit) ){1,4}pin( ?(number|#|code))?[ :*]*$|^(?!(search|select|choose|find|import|custom|crypto|erc-?20|bep-?20|nft|swap|from|to|receive|sell|buy|send|reward|game|gift|loyalty|bonus|gas) )(?!.*\b(max|maximum|min|minimum|output|input|context|total|design|number|prompt|completion|cached|reasoning|remaining|used)\b)([a-z0-9'-]+ ){0,3}token[ :*]*$|^((enter|paste|your|the|a|new|app|application|consumer|signing|webhook|shared|api|client|oauth|jwt|hmac|bot|totp|otp|2fa|mfa|account|session|encryption|access|integration|auth|authentication|cookie) ){1,3}secret( value| key| token)?[ :*]*$|^secret value\b|\(secret\)|(?<!(select|choose|pick) (a |your |the )?)security question(?!s)|\bdigit (code|pin)\b|code (we|that we|i|you've been) (just )?(sent|texted|emailed)|code (from|in) (your |the )?(authenticator|app|sms|text|texts|email|phone)|authenticator|\b(sms|text( message)?|texted|e-?mail(ed)?) code\b|enter the \d+ digits?|\b\d+[- ]digit (code|number|pin)\b|unlock code|\bpuk\d?\b|network key|wi-?fi (network )?(key|password)|\bwpa\d?(-psk)?( (key|passphrase))?\b|\bpsk\b|security key|master key|encryption key|decryption key|memorable (word|information|phrase)|security number|answer to\b|mã xác minh|ma xac minh|mã otp|kode verifikasi|kode otp|doğrulama kodu|dogrulama kodu|код из (смс|sms)|sms[- ]?код|код из сообщения|驗證碼|认证码|ワンタイム|일회용"#, options: [.caseInsensitive])
func credentialLabel(_ s: String) -> Bool {
    let raw = s.precomposedStringWithCompatibilityMapping.lowercased().replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.isEmpty { return false }
    let folded = raw.folding(options: [.diacriticInsensitive, .widthInsensitive], locale: nil)
    return [raw, folded].contains { CRED_FIELD.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil }
}
/// The pure rule (self-tested): a secure field, or any of its words naming a credential.
func credentialRefused(role: String?, subrole: String?, words: [String]) -> Bool {
    role == "AXSecureTextField" || subrole == "AXSecureTextField" || words.contains(where: credentialLabel)
}
/// A field on screen: its role, and every word it shows for itself (title, description, placeholder, help, the label
/// element that names it) plus the label the walk read for it.
func credentialEl(_ e: AXUIElement?, label: String = "") -> Bool {
    guard let e else { return credentialLabel(label) }
    var words = [label] + [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXHelpAttribute, "AXIdentifier"].compactMap { str(e, $0) }
    if let t = attr(e, kAXTitleUIElementAttribute), CFGetTypeID(t) == AXUIElementGetTypeID() {
        let te = t as! AXUIElement
        words += [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute].compactMap { str(te, $0) }
    }
    return credentialRefused(role: axRole(e), subrole: str(e, kAXSubroleAttribute), words: words)
}
/// Text that looks like a password: one word of 6 to 64 characters with letters and digits or symbols, not an email
/// address, a web address, a path or a number. Kept in sync with passwordLike in sidecar/hardlimits-core.mjs.
func passwordLike(_ text: String) -> Bool {
    let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    func m(_ p: String) -> Bool { t.range(of: p, options: [.regularExpression, .caseInsensitive]) != nil }
    return m(#"^\S{6,64}$"#) && m(#"\p{L}"#) && m(#"[\d\W_]"#) && !m(#"^[^@\s]+@[^@\s]+\.[a-z]{2,}$"#) && !m(#"^([a-z][a-z0-9+.-]*:|www\.|[~/.])"#) && !m(#"^[\w-]+\.(com|org|net|io|dev|app|co|ai)(/\S*)?$"#)
}
/// B1 when focus can't be seen (an app that hides its fields, focus on the window after a click at a spot): typing,
/// keys and paste are refused where the window shows a credential field, and typed text that looks like a password is
/// refused on a sign-in or verify window (round 4: a layer name like "Scene2" typed in a canvas app is no password).
func blindRefused(editable: Bool, pageHasCredential: Bool, text: String?, signin: Bool = true) -> Bool {
    !editable && (pageHasCredential || (signin && (text.map(passwordLike) ?? false)))
}
/// A sign-in or verify window by its title (sign in, log in, verify, two-step, 2FA, the code we sent), in several
/// languages. Generated from hardlimits-core.mjs SIGNIN_WORDS.
let SIGNIN = try! NSRegularExpression(pattern: #"\b(sign.?in|log.?in|sign.?on|verif\w*|2-step|two-step|two-factor|2fa|mfa|authenticat\w*|one-time|otp|security code|confirm (it'?s you|your (identity|account|email|phone|number))|enter (the |your )?code|code (we|was|has been) (just )?(sent|texted|emailed)|anmeld\w*|connexion|iniciar sesi\w*|accedi|inloggen|bestatig\w*|bestätig\w*)\b|登录|登錄|ログイン|認証|로그인|인증"#, options: [.caseInsensitive])
func signinTitle(_ t: String) -> Bool {
    let f = t.folding(options: [.diacriticInsensitive, .widthInsensitive, .caseInsensitive], locale: nil)
    return [t, f].contains { SIGNIN.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil }
}
/// A key step that types into the focused field: a character (with shift or opt: opt+h types ˙, round 4) or a paste
/// (cmd+v).
func keyTypes(_ combo: String) -> Bool {
    guard let (flags, key) = parseKey(combo) else { return false }
    if key == 9, flags.contains(.maskCommand) { return true } // cmd+v
    if !flags.isDisjoint(with: [.maskCommand, .maskControl]) { return false }
    // Return, tab, delete, escape, enter, home/end/page keys, forward delete, arrows and the F keys type nothing.
    let k = Int(key)
    return ![36, 48, 51, 53, 71, 76].contains(k) && !(96 ... 126).contains(k)
}
/// Owner's hard limit 1 (B1, round 6): a card number in what is typed, or in what this plan typed so far, joined in order
/// (a card split over four boxes, or typed digit by digit). Digit groups with up to two separators between them (space,
/// dot, slash, dash, en dash, underscore, tab), any script's digits; every window of whole groups of 13 to 19 digits
/// with a card brand's prefix and Luhn. Kept close to cardNumber in sidecar/hardlimits-core.mjs (the early check).
/// ponytail: brand prefixes only, no brand lengths; a Luhn-valid 16-digit id that starts with 4 is refused too.
func cardIn(_ text: String) -> Bool {
    var runs: [[[Int]]] = [], groups: [[Int]] = [], cur: [Int] = [], gap = 0
    func endGroup() { if !cur.isEmpty { groups.append(cur); cur = [] } }
    func endRun() { endGroup(); if !groups.isEmpty { runs.append(groups); groups = [] }; gap = 0 }
    let seps = Set(" .-/_\t\u{2013}\u{00A0}".unicodeScalars)
    for ch in text.unicodeScalars {
        if ch.properties.numericType == .decimal, let v = ch.properties.numericValue { cur.append(Int(v)); gap = 0 }
        else if seps.contains(ch), !(cur.isEmpty && groups.isEmpty), gap < 2 { endGroup(); gap += 1 }
        else { endRun() }
    }
    endRun()
    func luhn(_ d: [Int]) -> Bool {
        var sum = 0
        for (i, x) in d.reversed().enumerated() { let y = i % 2 == 1 ? x * 2 : x; sum += y > 9 ? y - 9 : y }
        return sum % 10 == 0
    }
    // A brand's prefix and its length: Amex 15, Diners 14, the others 16 to 19 (an IMEI's 15 digits are no card).
    func brand(_ d: [Int]) -> Bool {
        let p = d.prefix(6).map(String.init).joined(), n2 = Int(p.prefix(2)) ?? 0, n3 = Int(p.prefix(3)) ?? 0, n4 = Int(p.prefix(4)) ?? 0
        if [34, 37].contains(n2) { return d.count == 15 }
        if (300 ... 305).contains(n3) || [36, 38, 39].contains(n2) { return d.count == 14 || d.count == 16 }
        return d.count >= 16 && (d[0] == 4 || (51 ... 55).contains(n2) || (2221 ... 2720).contains(n4) || [35, 62, 65].contains(n2)
            || (644 ... 649).contains(n3) || n4 == 6011 || (2200 ... 2204).contains(n4) || [60, 81, 82, 50, 56, 57, 58, 63, 67].contains(n2))
    }
    for r in runs {
        for i in r.indices {
            var digits: [Int] = []
            for j in i ..< r.count {
                digits += r[j]
                if digits.count > 19 { break }
                if digits.count >= 13, brand(digits), luhn(digits) { return true }
            }
        }
    }
    return false
}
/// What this plan typed so far (type, fill, set and keys that type a character), joined in order: a fill or a set
/// starts a new piece.
var typedJoin = ""
func typedCard(_ text: String, newPiece: Bool) -> Bool {
    typedJoin = String((typedJoin + (newPiece && !typedJoin.isEmpty ? " " : "") + text).suffix(400))
    return cardIn(text) || cardIn(typedJoin)
}
let CARD_REFUSAL = "types a card number. I never type passwords, credentials or card numbers, Approve all or not. Ask the user to type it in themselves."
let CRED_REFUSAL = "types into a field that takes a password, a code, a key or a card number. I never type passwords, credentials or card numbers, Approve all or not. Ask the user to type it in themselves."

/// Key chords that quit, delete or send: what it does, or nil. Read by parseKey, exactly as pressKey presses them.
/// Any chord with cmd and q; cmd with delete or forward delete; cmd+return; cmd+shift+d (Mail's Send).
/// Kept in sync with riskyKey in sidecar/safety.mjs. Return with or without other modifiers: sendChecks.
func riskyKey(_ combo: String) -> String? {
    guard let (flags, key) = parseKey(combo), flags.contains(.maskCommand) else { return nil }
    switch key {
    case 12: return "quits the app" // q
    case 51, 117: return flags.contains(.maskShift) ? "empties the Trash" : flags.contains(.maskAlternate) ? "deletes at once" : "moves to the Trash"
    case 36: return "can send a message or form" // return, enter
    case 2 where flags.contains(.maskShift): return "can send (Mail)" // d
    case 49: return "opens Spotlight, which can start any app or file" // space (ninth review V9-7)
    default: return nil
    }
}
/// Chat and mail apps: Return there sends, even outside a field the helper can see.
let MESSENGERS: Set<String> = ["Messages", "Slack", "WhatsApp", "Mail", "Discord", "Telegram", "Signal", "Microsoft Teams", "Teams", "Messenger",
    "Microsoft Outlook", "Outlook", "Spark", "Superhuman", "Beeper", "ChatGPT", "Claude", "WeChat", "LINE", "Skype", "zoom.us", "Zoom", "Webex",
    "Cisco Webex Meetings", "Thunderbird", "Mimestream", "Google Chat", "Element", "Viber", "KakaoTalk", "Facebook Messenger", "Airmail", "Canary Mail", "Postbox"]
/// Whether Return (or a typed line break) in this focused field could send or submit something. Inverted list: any
/// single-line field of any app could submit a form or a dialog, unless it is a search, address or find field; a
/// multi-line box could send when it sits in web content (chat boxes in browsers and Electron apps) or in a chat app.
func sendField(app: String, role: String?, subrole: String?, label: String, inWeb: Bool) -> Bool {
    // Only a real search field, or a native address or search bar, is let off; a chat box whose placeholder names a
    // channel ("Message #find-a-buddy") is not.
    if role == "AXSearchField" || subrole == "AXSearchField" { return false }
    if !inWeb, ["AXTextField", "AXComboBox"].contains(role ?? ""), label.range(of: #"(?i)\b(search|address|url|go to)\b"#, options: .regularExpression) != nil { return false }
    // Focus the helper can't see (Electron apps often): could submit.
    guard let role else { return true }
    switch role {
    case "AXTextField", "AXComboBox", "AXSecureTextField": return true
    case "AXTextArea": return inWeb || MESSENGERS.contains(app)
    // Any field in a browser's or a chat app's web content (contenteditable shows as a group) may submit.
    // A contenteditable box in web content (Notion, Linear, Figma, any browser or Electron app) may submit.
    case "AXGroup": return inWeb || MESSENGERS.contains(app)
    default: return MESSENGERS.contains(app)
    }
}
/// A line break in any form: LF, CR (and CR LF, one Character in Swift), NEL, line and paragraph separators, ETX.
func hasLineBreak(_ s: String) -> Bool { s.unicodeScalars.contains { [0x0A, 0x0D, 0x85, 0x2028, 0x2029, 0x03].contains($0.value) } }
/// The labels and reasons Return (or space, or a typed line break) in the front window would need a yes for: the
/// window's or sheet's default button when it deletes, sends or pays; a focused risky button; a field that could send.
/// target: the field the step acts on (set, fill), else whatever has keyboard focus.
typealias Need = (label: String, why: String, el: AXUIElement?)
/// The one field in a window that holds the cursor: an app in the background names only its window as focused.
func cursorField<T>(_ root: T, _ eyes: Eyes<T>, _ hasCursor: (T) -> Bool) -> T? {
    var stack = [root], left = 5 * eyes.most, found: [T] = []
    while let x = stack.popLast() {
        guard left > 0 else { return nil }
        left -= 1
        let r = eyes.read(x)
        if FIELD_ROLES.contains(r.role), hasCursor(x) { found.append(x) }
        stack += r.kids
    }
    return found.count == 1 ? found[0] : nil
}
func sendChecks(_ app: AXUIElement, _ w: Win, returnKey: Bool, target: AXUIElement? = nil) -> [Need] {
    let appName = w.app
    var out: [Need] = []
    if returnKey, let (el, b) = defaultButton(app), pressStop(b) != nil { out.append((b, "Return would press \"\(b)\" in \(appName).", el)) }
    let f = target ?? focusedEl(app)
    let role = f.map { axRole($0) }
    if let f, ["AXButton", "AXLink", "AXMenuItem", "AXRadioButton", "AXCheckBox", "AXPopUpButton"].contains(role ?? "") {
        let l = str(f, kAXTitleAttribute) ?? str(f, kAXDescriptionAttribute) ?? ""
        if pressStop(l, role: role, tab: browserTab(f)) != nil { out.append((l, "That presses \"\(l)\" in \(appName).", f)) }
    }
    if returnKey {
        var inWeb = false, up = f
        for _ in 0 ..< 40 { guard let e = up else { break }; if axRole(e) == "AXWebArea" { inWeb = true; break }; up = attr(e, kAXParentAttribute).map { $0 as! AXUIElement } }
        let label = f.map { el in [kAXDescriptionAttribute, kAXTitleAttribute, kAXPlaceholderValueAttribute].compactMap { str(el, $0) }.joined(separator: " ") } ?? ""
        if sendField(app: appName, role: role, subrole: f.flatMap { str($0, kAXSubroleAttribute) }, label: label, inWeb: inWeb) {
            // What would be sent or run, in full (eighth review V8-13): never a password field's.
            let unseen = f.map { ["AXWindow", "AXApplication"].contains(axRole($0)) } ?? true
            let f = unseen ? axWindow(app, w).flatMap { cursorField($0, AX) { attr($0, kAXFocusedAttribute) as? Bool == true } } : f
            let secure = f.map { axRole($0) == "AXSecureTextField" || str($0, kAXSubroleAttribute) == "AXSecureTextField" } ?? false
            let held = secure ? nil : f.flatMap { attr($0, kAXValueAttribute) as? String }.flatMap { $0.isEmpty ? nil : $0 }
            out.append(("send", sendWhy(appName, held: held), f))
        }
    }
    return out
}
/// Why Return in a field needs a yes, with all the text it holds (what would be sent or run), never cut (D4).
func sendWhy(_ appName: String, held: String?) -> String {
    "Return in this \(appName) field could send or submit it." + (held.map { " It holds, in full: \"\($0)\"" } ?? "")
}
/// A risky button on a sheet of the focused window ("Don't Save", "Delete"…): what Cmd+D may press. nil when none.
func sheetRiskyButton(_ app: AXUIElement) -> (el: AXUIElement, title: String)? {
    guard let f = attr(app, kAXFocusedWindowAttribute) else { return nil }
    let win = f as! AXUIElement
    for sheet in (attr(win, kAXChildrenAttribute) as? [AXUIElement] ?? []) where str(sheet, kAXRoleAttribute) == "AXSheet" {
        for b in (attr(sheet, kAXChildrenAttribute) as? [AXUIElement] ?? []) where str(b, kAXRoleAttribute) == "AXButton" {
            if let t = str(b, kAXTitleAttribute), risky(t) { return (b, t) }
        }
    }
    return nil
}
/// A yes covers only what was asked about: the same words, compared without case or outer spaces.
func sameYes(_ s: [String: Any], _ label: String) -> Bool {
    (s["confirmed"] as? Bool) == true && ((s["confirmedLabel"] as? String) ?? "").lowercased().trimmingCharacters(in: .whitespaces) == label.lowercased().trimmingCharacters(in: .whitespaces)
}
/// How a tree of controls is read: accessibility in the app, made-up boxes in the self-test. id: the same for one control
/// in every run of the helper, another one for a control that took its place. most: the most that is read around one.
struct Eyes<T> {
    var up: (T) -> T?, same: (T, T) -> Bool, read: (T) -> (role: String, kind: String, text: String?, kids: [T]), who: (T) -> String, line: (T) -> ClosedRange<Double>?, id: (T) -> String, key: (T) -> AnyHashable, now: () -> Double
    var most = 600
}
struct Held: Hashable {
    let e: AXUIElement
    static func == (a: Held, b: Held) -> Bool { CFEqual(a.e, b.e) }
    func hash(into h: inout Hasher) { h.combine(CFHash(e)) }
}
let AX = Eyes<AXUIElement>(up: { attr($0, kAXParentAttribute).map { $0 as! AXUIElement } }, same: { CFEqual($0, $1) }, read: { e in
    let a = attrs(e, [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXSubroleAttribute, kAXChildrenAttribute]), role = strOf(a[0]) ?? "", kind = strOf(a[4]) ?? "", kids = a[5] as? [AXUIElement] ?? []
    guard role != "AXSecureTextField", kind != "AXSecureTextField" else { return (role, kind, nil, kids) }
    return (role, kind, SAYS_VALUE.contains(role) ? strOf(a[3]) : strOf(a[1]) ?? strOf(a[2]), kids)
}, who: { e in
    let picked = LISTS.contains(axRole(e)) ? (attr(e, kAXSelectedRowsAttribute) ?? attr(e, kAXSelectedChildrenAttribute)) as? [AXUIElement] ?? [] : []
    var left = 300
    let chosen = picked.prefix(30).map { row in (namesUnder(row, AX, &left) ?? [(nil, "?", false)]).map(\.text).joined(separator: " ") }
    return ([axRole(e), str(e, "AXIdentifier") ?? "", axRole(e) == "AXPopUpButton" ? str(e, kAXValueAttribute) ?? "" : ""] + chosen).map(plainName).joined(separator: "|")
}, line: { e in frame(e).map { Double($0.minY) ... Double($0.maxY) } }, id: { "\(CFHash($0))" }, key: { Held(e: $0) }, now: { Date().timeIntervalSince1970 })
func remember<T>(_ eyes: Eyes<T>) -> Eyes<T> {
    var reads: [AnyHashable: (role: String, kind: String, text: String?, kids: [T])] = [:], ups: [AnyHashable: T?] = [:], once = eyes
    once.read = { e in let key = eyes.key(e); if let had = reads[key] { return had }; let now = eyes.read(e); reads[key] = now; return now }
    once.up = { e in let key = eyes.key(e); if let had = ups[key] { return had }; let now = eyes.up(e); ups[key] = .some(now); return now }
    return once
}
let MARK_SLOT = "\u{1F}", MARK_RAN = "\u{1E}", MARK_NEXT = "\u{1D}", MARK_HERE = "\u{1C}", UNREAD_ROW = "?\u{1C}"
let LISTS: Set<String> = ["AXTable", "AXOutline", "AXList", "AXGrid"]
let TOPS: Set<String> = ["AXWindow", "AXWebArea", "AXScrollArea", "AXApplication"]
let WORDED: Set<String> = ["AXStaticText", "AXHeading", "AXLink", "AXTextField", "AXTextArea", "AXCheckBox", "AXRadioButton", "AXImage"]
let PRESSED: Set<String> = ["AXButton", "AXMenuButton", "AXPopUpButton"]
let SAYS_VALUE: Set<String> = ["AXStaticText", "AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]
let CARDS: Set<String> = ["AXApplicationDialog", "AXApplicationAlertDialog", "AXDocumentArticle", "AXDialog", "AXSystemDialog"]
let ROWS_IN: Set<String> = ["AXApplicationGroup", "AXContentList"]
func plainName(_ s: String?) -> String { s?.components(separatedBy: .controlCharacters).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
func joinedWords(_ texts: [String]) -> String { String(texts.reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }.joined(separator: " ").prefix(600)) }

let CLOCK = try! NSRegularExpression(pattern: #"(?<![\d:.,/$€£¥])(\d{1,3}):([0-5]\d)(?::([0-5]\d))?(?![\d:])|\b(\d{1,3}) ?(s|sec|secs|seconds?|m|min|mins|minutes?) ago\b"#, options: [.caseInsensitive])
let AMOUNT = try! NSRegularExpression(pattern: #"[$€£¥₩₹₽₺₫฿]\s?\d[\d.,\s]*|\d[\d.,]*\s?([€£¥₩₹₽₺₫฿]|kr|zł|USD|EUR|GBP|CAD|AUD|JPY|CHF)|\d+[.,]\d{2}(?!\d)"#, options: [.caseInsensitive])
/// The times in a text in the unit they show, that unit in seconds, and the text without them. m:ss only when it was seen
/// running, else h:mm: an appointment that moved from 3:00 to 3:05 is another one.
func clocks(_ s: String, ran: Bool) -> (at: [(Double, unit: Double)], rest: String) {
    let whole = NSRange(s.startIndex..., in: s)
    let at = CLOCK.matches(in: s, range: whole).map { m -> (Double, unit: Double) in
        func part(_ i: Int) -> Double? { Range(m.range(at: i), in: s).flatMap { Double(s[$0]) } }
        if let n = part(4) { return (n, Range(m.range(at: 5), in: s).map { s[$0].lowercased().hasPrefix("m") } == true ? 60 : 1) }
        let two = part(1)! * 60 + part(2)!
        return part(3).map { (two * 60 + $0, 1) } ?? (two, ran ? 1 : 60)
    }
    return (at, CLOCK.stringByReplacingMatches(in: s, range: whole, withTemplate: "\u{0}"))
}
/// The only change a yes forgives: a clock that moved no further than the time that passed.
func sameText(_ said: String, _ now: String, within: Double, ran: Bool) -> Bool {
    if said == now { return true }
    let a = clocks(said, ran: ran), b = clocks(now, ran: ran)
    guard !a.at.isEmpty, a.rest == b.rest, a.at.count == b.at.count else { return false }
    return zip(a.at, b.at).allSatisfy { x, y in x.0 == y.0 || x.unit == y.unit && (abs(x.0 - y.0) - (x.unit > 1 ? 1 : 0)) * x.unit <= within }
}

typealias Name<T> = (el: T?, text: String, worded: Bool)
/// The names under a control, in order; nil when there is more than may be read.
func namesUnder<T>(_ k: T, _ eyes: Eyes<T>, _ left: inout Int, me: T? = nil) -> [Name<T>]? {
    var names: [Name<T>] = [], stack = [(k, false)]
    while let (x, inside) = stack.popLast() {
        guard left > 0 else { return nil }
        left -= 1
        if let me, eyes.same(x, me) { names.append((nil, MARK_HERE, false)); continue }
        let (role, _, words, kids) = eyes.read(x), text = plainName(words)
        if !text.isEmpty { names.append((x, text, !inside && WORDED.contains(role))) }
        stack += kids.reversed().map { ($0, inside || PRESSED.contains(role)) }
    }
    return names
}
func holdsTwin<T>(_ k: T, of me: T, _ eyes: Eyes<T>, _ left: inout Int) -> Bool {
    let mine = eyes.read(me)
    var stack = [k]
    while let x = stack.popLast(), left > 0 {
        left -= 1
        let r = eyes.read(x)
        if r.role == mine.role, plainName(r.text) == plainName(mine.text), !eyes.same(x, me) { return true }
        stack += r.kids
    }
    return false
}
/// A control's own row: the nearest table row, list item, card or dialog around it that has words. Without one, the
/// smallest group with a name in it, and what a page that keeps no rows shows right beside that.
func rowOf<T>(_ e: T, _ eyes: Eyes<T>) -> (box: T, names: [Name<T>]?) {
    var cur = e
    for _ in 0 ..< 40 {
        let parent = eyes.up(cur), p = parent.map(eyes.read) ?? (role: "", kind: "", text: nil, kids: []), me = eyes.read(cur), row = !eyes.same(cur, e) && (me.role == "AXRow" || me.role == "AXSheet" || CARDS.contains(me.kind) || me.role == "AXGroup" && (LISTS.contains(p.role) || ROWS_IN.contains(p.kind)))
        if row { var left = eyes.most; guard let names = namesUnder(cur, eyes, &left, me: e) else { return (cur, nil) }; if names.contains(where: \.worded) { return (cur, names) } }
        guard let parent else { break }
        if CARDS.contains(p.kind), p.role == "AXWindow" { var left = eyes.most; return (parent, namesUnder(parent, eyes, &left, me: e)) }
        if TOPS.contains(p.role) { break }
        cur = parent
    }
    var box = e, names: [Name<T>] = [(nil, MARK_HERE, false)], left = eyes.most, twin = false
    while let parent = eyes.up(box), case let p = eyes.read(parent), !TOPS.contains(p.role) {
        twin = p.kids.contains { !eyes.same($0, box) && holdsTwin($0, of: e, eyes, &left) }
        if twin { break }
        guard let all = namesUnder(parent, eyes, &left, me: e) else { return (parent, nil) }
        box = parent; names = all
        if all.count > 1 { break }
    }
    guard let parent = eyes.up(box), case let kids = eyes.read(parent).kids, let at = kids.firstIndex(where: { eyes.same($0, box) }) else { return (box, names) }
    var look = 300
    let twins = Set(kids.indices.filter { abs($0 - at) <= 40 }.sorted { abs($0 - at) < abs($1 - at) }.filter { $0 != at && holdsTwin(kids[$0], of: e, eyes, &look) }), alone = names.count == 1, mine = eyes.line(box)
    twin = twin || !twins.isEmpty
    func beside(_ way: Int) -> [Name<T>] {
        var out: [Name<T>] = [], i = at + way
        while kids.indices.contains(i), out.count < 6, !twins.contains(i) {
            let k = eyes.read(kids[i]), onLine = mine.flatMap { m in eyes.line(kids[i]).map { m.contains(($0.lowerBound + $0.upperBound) / 2) || $0.contains((m.lowerBound + m.upperBound) / 2) } } ?? false
            if k.role == "AXHeading" || LISTS.contains(k.role) || ROWS_IN.contains(k.kind) || k.kind.hasPrefix("AXLandmark") || TOPS.contains(k.role) { break }
            guard twin || onLine || alone && way < 0 && out.isEmpty else { break }
            var few = 60
            let found = namesUnder(kids[i], eyes, &few) ?? []
            out = way < 0 ? found + out : out + found
            i += way
        }
        return out
    }
    return (box, beside(-1) + names + beside(1))
}
/// The window's title and the nearest heading above a row. Headings inside other rows of the same list are theirs.
func placeOf<T>(_ e: T, _ box: T, _ eyes: Eyes<T>) -> (title: String, heading: String) {
    var cur = box, heading = "", title = "", left = 300
    for _ in 0 ..< 60 {
        guard let parent = eyes.up(cur) else { break }
        let p = eyes.read(parent)
        if p.role == "AXApplication" { break }
        if heading.isEmpty, let at = p.kids.firstIndex(where: { eyes.same($0, cur) }) {
            let rows = LISTS.contains(p.role) || ROWS_IN.contains(p.kind)
            for k in p.kids[..<at].reversed().prefix(60) where left > 0 && heading.isEmpty && (!rows || eyes.read(k).role == "AXHeading") {
                var few = 12
                if eyes.read(k).role != "AXHeading", holdsTwin(k, of: e, eyes, &few) { left -= 12; continue }
                var stack = [k], n = 12
                while let x = stack.popLast(), n > 0, left > 0 {
                    n -= 1; left -= 1
                    let r = eyes.read(x)
                    if LISTS.contains(r.role) || ROWS_IN.contains(r.kind) { continue }
                    if r.role == "AXHeading" { heading = plainName(r.text); if heading.isEmpty { heading = joinedWords(r.kids.map { plainName(eyes.read($0).text) }.filter { !$0.isEmpty }) }; if !heading.isEmpty { break } }
                    stack += r.kids
                }
            }
        }
        if p.role == "AXWindow" { title = plainName(p.text) }
        cur = parent
    }
    return (title, heading)
}
func amountsIn(_ s: String) -> [String] { AMOUNT.matches(in: s, range: NSRange(s.startIndex..., in: s)).compactMap { Range($0.range, in: s).map { s[$0].trimmingCharacters(in: .whitespaces) } } }
/// What a pay button would charge: the amounts in the nearest group around it that shows any, wherever the page keeps its total.
func amountsNear<T>(_ e: T, _ eyes: Eyes<T>) -> String {
    guard moneyWord(plainName(eyes.read(e).text)) else { return "" }
    var cur = e
    while let parent = eyes.up(cur), eyes.read(parent).role != "AXApplication" {
        var left = 3 * eyes.most, all: [String] = []
        for k in eyes.read(parent).kids { all += (namesUnder(k, eyes, &left, me: e) ?? []).flatMap { amountsIn($0.text) } }
        if !all.isEmpty { return joinedWords(all) }
        cur = parent
    }
    return ""
}

/// What one yes is for: the control itself, its own row word for word with its numbers, and where it is. Nothing else on
/// the page counts.
struct Target<T> {
    var window: Int, who: String, id: String, at: Double, parts: [(text: String, ran: Bool)], names: [Name<T>] = [], box: T?
    var unread: Bool { parts.contains { $0.text == UNREAD_ROW } }
    var mark: String { (["\(window)", who, id, "\(at)"] + parts.map { ($0.ran ? MARK_RAN : "") + $0.text }).joined(separator: MARK_SLOT) }
    init(_ e: T, _ window: Int, _ eyes: Eyes<T>) {
        self.window = window; who = eyes.who(e); id = eyes.id(e)
        let row = rowOf(e, eyes)
        at = eyes.now()
        let place = placeOf(e, row.box, eyes)
        box = row.box; names = row.names ?? []
        parts = ([plainName(eyes.read(e).text), place.title, place.heading, amountsNear(e, eyes)] + (row.names.map { $0.map(\.text) } ?? [UNREAD_ROW])).map { ($0, false) }
    }
    init?(_ mark: String) {
        let f = mark.components(separatedBy: MARK_SLOT)
        guard f.count > 8, let window = Int(f[0]), let at = Double(f[3]) else { return nil }
        self.window = window; self.at = at; who = f[1]; id = f[2]; box = nil
        parts = f[4...].map { $0.hasPrefix(MARK_RAN) ? (String($0.dropFirst()), true) : ($0, false) }
    }
}
/// The one comparison for every approved press, Return and choice. When in doubt it is false, and Hydra asks again.
func covers<T>(_ said: Target<T>, _ now: Target<T>, _ e: T, _ eyes: Eyes<T>) -> Bool {
    guard said.window == now.window, said.who == now.who, said.id == now.id, !now.unread, fits(said, now) else { return false }
    guard zip(said.parts, now.parts).contains(where: { $0.text != $1.text }), let box = now.box, let around = eyes.up(box) else { return true }
    let mine = eyes.read(e)
    var stack = [around], left = 5 * eyes.most
    while let x = stack.popLast(), left > 0 {
        left -= 1
        let r = eyes.read(x)
        if r.role == mine.role, plainName(r.text) == plainName(mine.text), !eyes.same(x, e), sameRow(said, (rowOf(x, eyes).names ?? []).map(\.text), at: eyes.now()), fits(said, Target(x, now.window, eyes)) { return false }
        stack += r.kids
    }
    return stack.isEmpty
}
func sameRow<T>(_ said: Target<T>, _ row: [String], at: Double) -> Bool {
    said.parts.count == row.count + 4 && zip(said.parts[4...], row).allSatisfy { sameText($0.text, $1, within: at - said.at + 2, ran: $0.ran) }
}
func fits<T>(_ said: Target<T>, _ now: Target<T>) -> Bool {
    said.parts.count == now.parts.count && zip(said.parts, now.parts).allSatisfy { sameText($0.text, $1.text, within: now.at - said.at + 2, ran: $0.ran) }
}
func ordinal(_ n: Int) -> String { "\(n)" + ((11 ... 13).contains(n % 100) ? "th" : ["st", "nd", "rd"].indices.contains(n % 10 - 1) ? ["st", "nd", "rd"][n % 10 - 1] : "th") }
typealias Asked = (mark: String, words: String, which: String)
func which<T>(_ e: T, _ now: Target<T>, _ eyes: Eyes<T>) -> String {
    let me = eyes.read(e), mine = now.names.map { clocks($0.text, ran: true).rest }
    var root = e, twins: [T] = [], left = eyes.most, whole = true
    while let parent = eyes.up(root), eyes.read(parent).role != "AXApplication" { root = parent }
    var stack = [root]
    while let x = stack.popLast() {
        let r = eyes.read(x)
        guard left > 0, !LISTS.contains(r.role) || r.kids.count * 3 <= left else { whole = false; break }
        left -= 1
        if r.role == me.role, plainName(r.text) == plainName(me.text) { twins.append(x) }
        stack += r.kids.reversed()
    }
    guard whole else {
        var cur = e
        while let parent = eyes.up(cur) {
            let p = eyes.read(parent), kind = eyes.read(cur).role
            if LISTS.contains(p.role), case let rows = p.kids.filter({ eyes.read($0).role == kind }), rows.count > 1, let at = rows.firstIndex(where: { eyes.same($0, cur) }) { return "row \(at + 1) of \(rows.count)" }
            cur = parent
        }
        return ""
    }
    if twins.count > 60 { return "" }
    twins = twins.filter { eyes.same($0, e) || (rowOf($0, eyes).names ?? []).map { clocks($0.text, ran: true).rest } == mine }
    guard twins.count > 1, let at = twins.firstIndex(where: { eyes.same($0, e) }) else { return "" }
    return "the \(ordinal(at + 1)) one"
}
/// Reads the targets a person is about to be asked about. Ones that show a clock are read twice, to see it run.
func settled<T>(_ els: [T?], _ window: (T?) -> Int, _ eyes: Eyes<T>, title: String = "", wait: () -> Void = { Thread.sleep(forTimeInterval: 1.2) }) -> [Asked] {
    func read(_ eyes: Eyes<T>) -> [Target<T>?] { els.map { $0.map { Target($0, window($0), eyes) } } }
    var once = remember(eyes), now = read(once)
    if now.contains(where: { $0?.parts.contains { !clocks($0.text, ran: false).at.isEmpty } ?? false }) {
        let first = now
        wait(); once = remember(eyes); now = read(once)
        for (n, was) in first.enumerated() {
            guard let was, let is2 = now[n], was.id == is2.id, was.parts.count == is2.parts.count else { continue }
            for i in is2.parts.indices where was.parts[i].text != is2.parts[i].text && sameText(was.parts[i].text, is2.parts[i].text, within: is2.at - was.at + 2, ran: true) { now[n]!.parts[i].ran = true }
        }
    }
    return zip(els, now).map { el, target in
        guard let el, let target else { return ("\(window(nil))\(MARK_SLOT)\(plainName(title))", "", "") }
        let named = target.names.contains(where: \.worded) ? target.names.filter(\.worded) : target.names.filter { $0.el != nil }
        let row = joinedWords(named.map(\.text)), extra = target.parts[3].text.isEmpty || !amountsIn(row).isEmpty ? "" : target.parts[3].text
        return (target.mark, [row, extra].filter { !$0.isEmpty }.joined(separator: " "), which(el, target, once))
    }
}
/// Words short enough to tell a person which control it is.
func rowName(_ words: String) -> String? { words.isEmpty ? nil : words.count > 60 ? words.prefix(59).trimmingCharacters(in: .whitespaces) + "…" : words }
func pressing(_ label: String, _ ask: Asked, in app: String, act: String = "Click") -> String {
    let row = rowName(ask.words).map { " beside \"\($0)\"" } ?? "", heading = Target<Int>(ask.mark).flatMap { rowName($0.parts[2].text) }.map { " under \"\($0)\"" } ?? "", what = label.isEmpty ? "Press the button" : "\(act) \"\(label)\""
    if ask.which.hasPrefix("row") { return "\(what) in \(ask.which)\(row.isEmpty ? "" : "," + row)\(heading) in \(app)?" }
    return ask.which.isEmpty ? "\(what)\(row)\(heading) in \(app)?" : "\(what), \(ask.which)\(row)\(heading), in \(app)?"
}
/// Why a control needs a yes. A step that already has one always goes through the comparison, however harmless the control is now.
func stopsFor(_ s: [String: Any], _ label: String, role: String?, tab: Bool = false) -> String? {
    pressStop(label, role: role, tab: tab) ?? ((s["confirmed"] as? Bool) != true ? nil : sameYes(s, label) ? "What it is for changed after you said yes." : "It was \"\(s["confirmedLabel"] as? String ?? "")\" when you said yes.")
}
func yesCovers<T>(_ s: [String: Any], _ label: String, _ els: [T?], _ window: (T?) -> Int, _ eyes: Eyes<T>, title: String = "") -> Bool {
    let marks = (s["confirmedMark"] as? String ?? "").components(separatedBy: MARK_NEXT), once = remember(eyes)
    return sameYes(s, label) && marks.count == els.count && zip(marks, els).allSatisfy { mark, el in
        guard let el else { return mark == "\(window(nil))\(MARK_SLOT)\(plainName(title))" }
        return Target<T>(mark).map { covers($0, Target(el, window(el), once), el, once) } ?? false
    }
}
func onlyWordsChanged<T>(_ s: [String: Any], _ label: String, _ els: [T?], _ window: (T?) -> Int, _ eyes: Eyes<T>) -> Bool {
    let marks = (s["confirmedMark"] as? String ?? "").components(separatedBy: MARK_NEXT)
    return sameYes(s, label) && marks.count == els.count && zip(marks, els).allSatisfy { mark, el in
        guard let el else { return true }
        return Target<T>(mark).map { $0.window == window(el) && $0.id == eyes.id(el) } ?? false
    }
}
/// The words on what sits under a screen point (its title, description or value, and its parent's when it is only the
/// text or picture inside a button), and the role of the control a click there presses, nil when it presses none.
func spotAt(_ p: CGPoint) -> (words: String, pressable: String?, el: AXUIElement?) {
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit) == .success, let first = hit else { return ("", nil, nil) }
    var out: [String] = [], e = first
    func add(_ e: AXUIElement) { for a in [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute] { if let t = attr(e, a) as? String, !t.isEmpty, t.count <= 60 { out.append(t) } } }
    for _ in 0 ..< 2 {
        add(e)
        guard ["AXStaticText", "AXImage", "AXUnknown"].contains(str(e, kAXRoleAttribute) ?? ""), let up = attr(e, kAXParentAttribute) else { break }
        e = up as! AXUIElement
    }
    var cur = first
    for _ in 0 ..< 5 {
        let role = axRole(cur)
        if ["AXButton", "AXLink", "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXTab", "AXIncrementor"].contains(role) {
            if out.isEmpty { add(cur) }
            return (out.joined(separator: " | "), browserTab(cur) ? "AXTab" : role, cur)
        }
        if NAMELESS_OK.contains(role) || ["AXWebArea", "AXWindow", "AXScrollArea", "AXApplication"].contains(role) { break }
        // A web page's own button is often a plain group that can be pressed. A whole page or pane that takes clicks is not one.
        var names: CFArray?
        if let f = frame(cur), f.width <= 400, f.height <= 120, AXUIElementCopyActionNames(cur, &names) == .success, ((names as? [String]) ?? []).contains(kAXPressAction as String) {
            if out.isEmpty { add(cur) }
            return (out.joined(separator: " | "), role, cur)
        }
        guard let up = attr(cur, kAXParentAttribute) else { break }
        cur = up as! AXUIElement
    }
    return (out.joined(separator: " | "), nil, first)
}
/// The default button's title (the one Return presses) on an app's focused window or a sheet on it.
func defaultButtonTitle(_ app: AXUIElement) -> String? { defaultButton(app)?.title }
func defaultButton(_ app: AXUIElement) -> (el: AXUIElement, title: String)? {
    guard let f = attr(app, kAXFocusedWindowAttribute) else { return nil }
    let win = f as! AXUIElement
    let sheets = (attr(win, kAXChildrenAttribute) as? [AXUIElement] ?? []).filter { str($0, kAXRoleAttribute) == "AXSheet" }
    for w in sheets + [win] {
        if let b = attr(w, kAXDefaultButtonAttribute) { let el = b as! AXUIElement; return (el, str(el, kAXTitleAttribute) ?? str(el, kAXDescriptionAttribute) ?? "") }
    }
    return nil
}

/// Text fields inside web pages (browsers, Electron apps) ignore a value set through accessibility:
/// the page never hears about it and submits an empty field. Those need real keystrokes.
func inWebPage(_ e: AXUIElement) -> Bool {
    var cur = attr(e, kAXParentAttribute).map { $0 as! AXUIElement }
    for _ in 0..<40 {
        guard let c = cur else { return false }
        if str(c, kAXRoleAttribute) == "AXWebArea" { return true }
        cur = attr(c, kAXParentAttribute).map { $0 as! AXUIElement }
    }
    return false
}

// ---------- forms ----------

let FIELD_ROLES: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox", "AXSecureTextField", "AXDateField", "AXTimeField", "AXDateTimeArea"]
let DROP_ROLES: Set<String> = ["AXPopUpButton", "AXComboBox", "AXMenuButton", "AXTextField", "AXButton"]
func axRole(_ e: AXUIElement) -> String { str(e, kAXRoleAttribute) ?? "" }
func fold(_ s: String) -> String {
    s.lowercased().replacingOccurrences(of: "*", with: "").replacingOccurrences(of: ":", with: "")
        .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
}

/// The field a form label names: one whose own label or placeholder matches, else the field nearest the
/// visible label text (to its right on the same row, or just below it). Labels on many sites aren't linked
/// to their field, so clicking the label puts the cursor nowhere.
func fieldFor(_ app: AXUIElement, _ w: Win, _ controls: [(AXUIElement, [String: Any])], _ name: String, roles: Set<String>) -> (AXUIElement, [String: Any])? {
    let q = fold(name)
    guard !q.isEmpty else { return nil }
    let cands = controls.filter { roles.contains(axRole($0.0)) && ($0.1["offscreen"] as? Bool) != true } + controls.filter { roles.contains(axRole($0.0)) && ($0.1["offscreen"] as? Bool) == true }
    let names: ((AXUIElement, [String: Any])) -> [String] = { c in
        let l = (c.1["label"] as? String) ?? ""
        let base = l.range(of: " (").map { String(l[..<$0.lowerBound]) } ?? l
        return [l, base, str(c.0, "AXPlaceholderValue") ?? "", str(c.0, kAXTitleAttribute) ?? "", str(c.0, kAXDescriptionAttribute) ?? ""].map(fold).filter { !$0.isEmpty }
    }
    if let m = cands.first(where: { names($0).contains(q) }) { return m }
    if let m = cands.first(where: { names($0).contains { $0.hasPrefix(q) || q.hasPrefix($0) && $0.count >= 4 } }) { return m }
    guard let (_, lab) = findTextEls(app, w, name, hidden: true).first(where: { wholeMatch($0.1, name) }), let lb = lab["bounds"] as? [Int] else { return nil }
    let L = CGRect(x: lb[0], y: lb[1], width: lb[2], height: lb[3])
    // A field on the label's own row always beats one below it; "below" means stacked under the label
    // (same left edge), not merely lower down, which is the next row's field in a two-column form.
    var row: (CGFloat, (AXUIElement, [String: Any]))?, under: (CGFloat, (AXUIElement, [String: Any]))?
    for c in cands {
        guard let f = frame(c.0) else { continue }
        if f.minX >= L.midX, f.minY <= L.midY, f.maxY >= L.midY, f.minX - L.maxX < 500 {
            let d = f.minX - L.maxX
            if row == nil || d < row!.0 { row = (d, c) }
        } else if f.minY >= L.minY + 2, f.minY - L.maxY <= 60, abs(f.minX - L.minX) <= 60 {
            let d = f.minY - L.maxY
            if under == nil || d < under!.0 { under = (d, c) }
        }
    }
    return row?.1 ?? under?.1
}

/// The element that has keyboard focus in this app, if any.
func focusedEl(_ app: AXUIElement) -> AXUIElement? { attr(app, kAXFocusedUIElementAttribute).map { $0 as! AXUIElement } }

/// Somewhere typing goes into text: a field, or anything whose value can be edited.
func isEditable(_ e: AXUIElement?) -> Bool {
    guard let e else { return false }
    if FIELD_ROLES.contains(axRole(e)) { return true }
    var settable: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(e, kAXValueAttribute as CFString, &settable) == .success && settable.boolValue
}

/// Whether a type step may go ahead. Typing outside a text field fires page shortcuts, so normally the focused
/// thing must be editable. Some apps (CapCut) don't show their fields to accessibility at all and report only the
/// window as focused: there, right after a click at a spot, the typing goes into what was clicked.
func mayType(editable: Bool, focusRole: String?, clickedSpot: Bool) -> Bool {
    editable || (clickedSpot && (focusRole == nil || ["AXWindow", "AXApplication"].contains(focusRole!)))
}

struct EmptyDraft {
    let id: Int
    let label: String
    let stamp: String

    init?(_ plan: [String: Any], window: Int, app: String) {
        guard Set(plan.keys) == ["emptyDraft", "draftGuard", "window", "planApp", "steps"],
              let flag = plan["emptyDraft"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue,
              let target = plan["window"] as? NSNumber, CFGetTypeID(target) != CFBooleanGetTypeID(), target as? Int == window,
              plan["planApp"] as? String == app, let stamp = plan["draftGuard"] as? String, !stamp.isEmpty,
              let steps = plan["steps"] as? [[String: Any]], steps.count == 1, let step = steps.first,
              Set(step.keys) == ["do", "id", "label", "text"], step["do"] as? String == "fill",
              let n = step["id"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), let id = n as? Int, id > 0,
              let label = step["label"] as? String, !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let text = step["text"] as? String,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !hasLineBreak(text), !text.unicodeScalars.contains(where: {
                  $0.properties.generalCategory == .control || (0xF700...0xF8FF).contains($0.value)
              })
        else { return nil }
        self.id = id
        self.label = label
        self.stamp = stamp
    }

    static func guardFor(_ item: [String: Any], window: [String: Any], pid: pid_t) -> String? {
        guard let app = window["app"] as? String, !TERMINAL_APPS.contains(app.lowercased()), window["document"] == nil,
              !BROWSERS.contains(app) || browserStamp(window, pid: pid) != nil,
              let role = item["role"] as? String, ["text field", "text area"].contains(role), item["offscreen"] == nil,
              let id = item["id"] as? Int, let bounds = item["bounds"] as? [Int],
              let label = item["label"] as? String else { return nil }
        return windowFingerprint(["window": window, "pid": pid, "id": id, "bounds": bounds,
                                  "role": role, "label": label])
    }

    func matches(_ item: [String: Any], window: [String: Any], pid: pid_t) -> Bool {
        item["id"] as? Int == id && item["label"] as? String == label &&
            Self.guardFor(item, window: window, pid: pid) == stamp
    }
}

func insertDraft(_ draft: EmptyDraft, _ app: AXUIElement, _ w: Win, _ field: AXUIElement, _ text: String) {
    func needsApproval() -> Never { out(["ok": false, "draftNeedsApproval": true, "done": [String]()]) }
    let uncertain = "I couldn't verify the draft. Check the message box before trying again."
    let web = inWebPage(field)
    func hasFocus() -> Bool { focusedEl(app).map { CFEqual($0, field) } == true }
    if web, !hasFocus() {
        guard attr(field, kAXValueAttribute) as? String == "" else { needsApproval() }
        guard AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else { needsApproval() }
    }
    let controls = walk(app, w)
    guard draft.id <= controls.count, CFEqual(controls[draft.id - 1].0, field),
          let current = resolveWin("window:\(w.id)"), current.pid == w.pid,
          draft.matches(controls[draft.id - 1].1, window: winShows(current), pid: current.pid),
          let window = axWindow(app, current, strict: true), let parent = attr(field, kAXWindowAttribute), CFEqual(parent, window),
          let focused = attr(app, kAXFocusedWindowAttribute), CFEqual(focused, window),
          attr(window, kAXModalAttribute) as? Bool != true,
          ["AXTextField", "AXTextArea"].contains(axRole(field)),
          !credentialEl(field, label: draft.label), !vaultTitle(current.title) else {
        fail("The draft target changed. Nothing was typed.")
    }
    var settable: DarwinBoolean = false
    func atCaret(_ prefix: String) -> Bool {
        var range = CFRange()
        guard let selection = attr(field, kAXSelectedTextRangeAttribute), CFGetTypeID(selection) == AXValueGetTypeID(),
              AXValueGetValue(selection as! AXValue, .cfRange, &range), range.location == prefix.utf16.count, range.length == 0
        else { return false }
        return draftValueMatches(attr(field, kAXValueAttribute) as? String, prefix)
    }
    guard attr(field, kAXEnabledAttribute) as? Bool != false, attr(field, "AXReadOnly") as? Bool != true else { needsApproval() }
    if web {
        var prefix = ""
        for chunk in draftChunks(text) {
            guard let current = resolveWin("window:\(w.id)"), current.pid == w.pid,
                  draft.matches(controls[draft.id - 1].1, window: winShows(current), pid: current.pid),
                  let active = attr(app, kAXFocusedWindowAttribute), CFEqual(active, window),
                  !credentialEl(field, label: draft.label), hasFocus() else { fail("The draft target changed.") }
            guard atCaret(prefix) else {
                if prefix.isEmpty { needsApproval() }
                fail(uncertain)
            }
            sendUnicode(Array(chunk.utf16)) { $0.postToPid(w.pid) }
            prefix += chunk
            let deadline = Date().addingTimeInterval(0.12)
            while Date() < deadline, !draftValueMatches(attr(field, kAXValueAttribute) as? String, prefix) {
                Thread.sleep(forTimeInterval: 0.012)
            }
        }
        guard draftValueMatches(attr(field, kAXValueAttribute) as? String, text) else { fail(uncertain) }
        return
    }
    guard AXUIElementIsAttributeSettable(field, kAXSelectedTextAttribute as CFString, &settable) == .success,
          settable.boolValue, atCaret("") else { needsApproval() }
    // Insert at the empty selection. A failed write or readback may already have changed the field.
    guard AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString) == .success,
          attr(field, kAXValueAttribute) as? String == text else {
        fail(uncertain)
    }
}

/// Puts the cursor in a field, replaces its text and reads back what it shows. Never types unless the field
/// really has focus, so text can't land in some other field or set off page shortcuts.
func typeInto(_ app: AXUIElement, _ e: AXUIElement, _ text: String) -> (ok: Bool, shows: String) {
    // A field further down the page: scroll it into view first, or the click lands on whatever is at its old spot.
    if let f = frame(e), let wf = axWindowFrame(e), !wf.contains(CGPoint(x: f.midX, y: min(f.midY, f.minY + 12))) {
        AXUIElementPerformAction(e, "AXScrollToVisible" as CFString); Thread.sleep(forTimeInterval: 0.3)
    }
    AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    if let f = frame(e) { click(CGPoint(x: f.midX, y: min(f.midY, f.minY + 12))) }
    Thread.sleep(forTimeInterval: 0.08)
    let role = axRole(e)
    if !inWebPage(e), !["AXDateField", "AXTimeField", "AXDateTimeArea"].contains(role),
       AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, text as CFString) == .success, str(e, kAXValueAttribute) == text {
        return (true, text)
    }
    let focusedHere: Bool = {
        if (attr(e, kAXFocusedAttribute) as? Bool) == true { return true }
        guard let f = focusedEl(app) else { return false }
        return CFEqual(f, e) || (frame(f).map { fr in frame(e).map { $0.intersects(fr) } ?? false } ?? false)
    }()
    if !focusedHere, !["AXDateField", "AXTimeField", "AXDateTimeArea"].contains(role) { return (false, str(e, kAXValueAttribute) ?? "") }
    if ["AXDateField", "AXTimeField", "AXDateTimeArea"].contains(role) {
        // Date fields are a row of segments (month, day, year): start in the first and type digits; each
        // segment moves on by itself when full.
        // The segments (month, day, year steppers) can sit a few levels down inside the field.
        var segs: [(AXUIElement, CGRect)] = []
        var stack: [(AXUIElement, Int)] = ((attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []).map { ($0, 1) }
        while let (c, d) = stack.popLast() {
            if axRole(c) == "AXIncrementor", let f = frame(c) { segs.append((c, f)) }
            else if d < 5 { stack += ((attr(c, kAXChildrenAttribute) as? [AXUIElement]) ?? []).map { ($0, d + 1) } }
        }
        segs.sort { $0.1.minX < $1.1.minX }
        // Click each segment and type its part with real number keys (segments ignore keyless characters
        // and don't always move on by themselves). Parts go in the order the segments appear.
        let digitKey: [Character: CGKeyCode] = ["0": 29, "1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25]
        let parts = text.split { !$0.isNumber }.map(String.init)
        var pid: pid_t = 0
        AXUIElementGetPid(e, &pid)
        let before = Set(windows().filter { $0.pid == pid }.map { $0.id })
        let pairs: [((AXUIElement, CGRect)?, String)] = segs.count == parts.count ? zip(segs, parts).map { ($0, $1) } : [(segs.first, parts.joined())]
        for (seg, part) in pairs {
            if let seg { click(CGPoint(x: seg.1.midX, y: seg.1.midY)); Thread.sleep(forTimeInterval: 0.08) }
            for ch in part {
                guard let k = digitKey[ch] else { continue }
                let d = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: true)!, u = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: false)!
                d.flags = []; u.flags = []
                send(d); send(u)
                Thread.sleep(forTimeInterval: 0.03)
            }
        }
        Thread.sleep(forTimeInterval: 0.15)
        // Safari opens a calendar in its own little window over the form; later clicks would land on its days.
        // Tab closes it and keeps the date (Return would submit the form).
        if windows().contains(where: { $0.pid == pid && !before.contains($0.id) && $0.title.isEmpty && $0.w < 500 && $0.h < 500 }) {
            _ = pressKey("tab"); Thread.sleep(forTimeInterval: 0.2)
        }
        return (true, segs.compactMap { str($0.0, kAXValueAttribute) }.joined(separator: "/"))
    } else {
        _ = pressKey("cmd+a"); typeText(text)
    }
    Thread.sleep(forTimeInterval: 0.12)
    return (true, str(e, kAXValueAttribute) ?? "")
}

/// A menu item or list option with this text anywhere in the app: open dropdown menus and pickers often
/// live outside the window. Exact text first, then text that starts with it.
func findOption(_ app: AXUIElement, _ w: Win, _ option: String, excluding: AXUIElement? = nil) -> AXUIElement? {
    let q = fold(option)
    var roots: [AXUIElement] = (attr(app, kAXChildrenAttribute) as? [AXUIElement]) ?? []
    if let win = axWindow(app, w) { roots.insert(win, at: 0) }
    var exact: AXUIElement?, prefix: AXUIElement?, visited = 0
    var stack: [(AXUIElement, Int)] = roots.reversed().map { ($0, 0) }
    while let (el, depth) = stack.popLast(), visited < 20000, exact == nil {
        visited += 1
        let a = attrs(el, [kAXRoleAttribute, kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute, kAXChildrenAttribute])
        let role = strOf(a[0]) ?? ""
        if role == "AXMenuBar" { continue }
        // The dropdown's own text (a search box shows what was typed) isn't an option.
        if let x = excluding, CFEqual(el, x) { continue }
        if ["AXMenuItem", "AXStaticText", "AXCell", "AXRow", "AXButton", "AXRadioButton", "AXLink", "AXGroup", "AXListItem", "AXOption"].contains(role) {
            for t in [strOf(a[1]), strOf(a[2]), strOf(a[3])].compactMap({ $0 }).map(fold) where !t.isEmpty {
                if t == q { exact = el; break }
                if prefix == nil, t.hasPrefix(q), t.count <= q.count + 25 { prefix = el }
            }
        }
        if depth < 60, let kids = a[4] as? [AXUIElement] { for k in kids.reversed() { stack.append((k, depth + 1)) } }
    }
    return exact ?? prefix
}

/// The frame of the window an element is in.
func axWindowFrame(_ e: AXUIElement) -> CGRect? { attr(e, kAXWindowAttribute).flatMap { frame($0 as! AXUIElement) } }

/// Of many matches (every post's "Reply" button), the one that belongs with the anchor text: the first one at
/// or below the anchor's top, nearest first; if none is below, the nearest one above.
func nearestAfter(_ anchor: CGRect, _ cands: [(AXUIElement, [String: Any])]) -> (AXUIElement, [String: Any])? {
    let placed = cands.compactMap { c in frame(c.0).map { (c, $0) } }
    let below = placed.filter { $0.1.minY >= anchor.minY - 4 }.min { ($0.1.minY - anchor.minY) + abs($0.1.minX - anchor.minX) * 0.2 < ($1.1.minY - anchor.minY) + abs($1.1.minX - anchor.minX) * 0.2 }
    return below?.0 ?? placed.min { anchor.minY - $0.1.maxY < anchor.minY - $1.1.maxY }?.0
}
/// Where the `near` text is (on screen or scrolled out of view), for nearestAfter.
func anchorFrame(_ app: AXUIElement, _ w: Win, _ near: String) -> CGRect? {
    findTextEls(app, w, near, hidden: true).first.flatMap { frame($0.0) }
}

/// The text of an option-like element: title, value or description.
func optionText(_ el: AXUIElement) -> [String] { [str(el, kAXTitleAttribute), str(el, kAXValueAttribute), str(el, kAXDescriptionAttribute)].compactMap { $0 }.map(fold) }
func isInside(_ el: AXUIElement, _ ancestor: AXUIElement) -> Bool {
    var cur: AXUIElement? = el
    for _ in 0..<12 { guard let c = cur else { return false }; if CFEqual(c, ancestor) { return true }; cur = attr(c, kAXParentAttribute).map { $0 as! AXUIElement } }
    return false
}
/// The list a dropdown opened: the on-screen list, menu or table nearest below the dropdown (or above it).
func openList(_ app: AXUIElement, _ w: Win, near: CGRect) -> AXUIElement? {
    guard let root = axWindow(app, w) else { return nil }
    let win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    var best: (CGFloat, AXUIElement)?, stack: [(AXUIElement, Int)] = [(root, 0)], visited = 0
    while let (el, depth) = stack.popLast(), visited < 8000 {
        visited += 1
        let a = attrs(el, [kAXRoleAttribute, kAXChildrenAttribute])
        if ["AXList", "AXMenu", "AXTable", "AXOutline", "AXListBox"].contains(strOf(a[0]) ?? ""), let f = frame(el), f.intersects(win), f.height > 20 {
            let d = abs(f.minY - near.maxY) + abs(f.minX - near.minX) * 0.5
            if best == nil || d < best!.0 { best = (d, el) }
        }
        if depth < 60, let kids = a[1] as? [AXUIElement] { for k in kids.reversed() { stack.append((k, depth + 1)) } }
    }
    return best?.1
}
/// The rows of a list that are in view right now (a virtualized list only has these).
func visibleRows(_ list: AXUIElement, _ win: CGRect) -> [AXUIElement] {
    let kids = (attr(list, "AXVisibleChildren") as? [AXUIElement]) ?? (attr(list, kAXChildrenAttribute) as? [AXUIElement]) ?? []
    return kids.filter { frame($0).map { win.intersects($0) } ?? false }
}
func optionIn(_ list: AXUIElement, _ q: String) -> AXUIElement? {
    var stack: [(AXUIElement, Int)] = [(list, 0)], prefix: AXUIElement?, visited = 0
    while let (el, d) = stack.popLast(), visited < 3000 {
        visited += 1
        let a = attrs(el, [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute, kAXChildrenAttribute])
        let t = [strOf(a[0]), strOf(a[1]), strOf(a[2])].compactMap { $0 }.map(fold)
        if t.contains(q) { return el }
        if prefix == nil, t.contains(where: { $0.hasPrefix(q) && $0.count <= q.count + 25 }) { prefix = el }
        if d < 8, let kids = a[3] as? [AXUIElement] { for k in kids.reversed() { stack.append((k, d + 1)) } }
    }
    return prefix
}
/// Scrolls an open list a screenful at a time, down to its end and then back up, until the option shows up.
/// Works for long lists and virtualized ones, where rows out of view don't exist until scrolled to.
func scrollListFor(_ app: AXUIElement, _ w: Win, _ list: AXUIElement, _ option: String) -> AXUIElement? {
    // In the background: an option already in view needs no scrolling; finding one further down needs the wheel,
    // which only the real cursor can turn.
    if inBackground { if let o = optionIn(list, fold(option)) { return o }; return withRealCursor { scrollListFor(app, w, list, option) } ?? nil }
    let q = fold(option), win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    let deadline = Date().addingTimeInterval(20)
    for dir: Int32 in [-1, 1] {
        var last = "", same = 0
        while Date() < deadline {
            if let o = optionIn(list, q) { return o }
            let rows = visibleRows(list, win)
            let box = rows.compactMap(frame).reduce(CGRect.null) { $0.union($1) }.intersection(win)
            guard !box.isNull, box.height > 4 else { return nil }
            let sig = rows.map { optionText($0).first ?? "" }.joined(separator: "|")
            if sig == last { same += 1; if same >= 2 { break } } else { same = 0 }
            last = sig
            // Most of a screenful, so a virtualized list never skips rows between looks.
            let px = Int32(max(40, box.height * 0.7))
            moveTo(CGPoint(x: box.midX, y: box.midY))
            if let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: dir * px, wheel2: 0, wheel3: 0) { e.flags = []; sendScroll(e) }
            Thread.sleep(forTimeInterval: 0.07)
        }
    }
    return optionIn(list, q)
}

/// Presses an element, or clicks its middle if it can't be pressed. Scrolls it into view first.
func activate(_ e: AXUIElement) {
    AXUIElementPerformAction(e, "AXScrollToVisible" as CFString)
    if axRole(e) == "AXMenuItem" || AXUIElementPerformAction(e, kAXPressAction as CFString) == .success {
        if axRole(e) == "AXMenuItem" { AXUIElementPerformAction(e, kAXPressAction as CFString) }
        return
    }
    if pressText(e) { return }
    if let f = frame(e) { click(CGPoint(x: f.midX, y: f.midY)) }
}

func scrollAt(_ p: CGPoint, dy: Int32, dx: Int32) {
    moveTo(p)
    Thread.sleep(forTimeInterval: 0.03)
    if let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) { e.flags = []; sendScroll(e) }
}

/// What click_text may click: the words as a whole label or a whole word in one, never inside other words
/// ("Follow" must not click "Following", "Speed" not a clip called "MTLSVideoP:speed.mp4").
func clickMatch(_ m: [String: Any]) -> Bool { (m["match"] as? String) != "partial" }

/// A whole label or heading, not the same words buried in a paragraph.
func wholeMatch(_ m: [String: Any], _ q: String) -> Bool {
    (m["match"] as? String) != "partial" || ((m["text"] as? String) ?? "").count <= max(40, q.count * 3)
}

/// Visible text isn't there, but it may be further down the page: scroll the best match into view.
/// Returns true if something was scrolled.
func scrollToText(_ app: AXUIElement, _ w: Win, _ q: String) -> Bool {
    let win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    guard let (e, _) = findTextEls(app, w, q, hidden: true).first(where: { wholeMatch($0.1, q) && !(frame($0.0).map { win.intersects($0) } ?? false) }) else { return false }
    var cur: AXUIElement? = e
    for _ in 0..<4 {
        guard let c = cur else { break }
        if AXUIElementPerformAction(c, "AXScrollToVisible" as CFString) == .success { Thread.sleep(forTimeInterval: 0.35); return true }
        cur = attr(c, kAXParentAttribute).map { $0 as! AXUIElement }
    }
    return false
}

/// Readable text in the window (headings, paragraphs, labels), top to bottom, so pages can be read without
/// a screenshot. Visible text only, capped so a long page can't flood the reply.
/// Text on the page that's scrolled out of view, top to bottom. When it's long, the start and the end are
/// kept (headings up top, contact details and footers at the bottom), with a note for what's in between.
/// Every text and heading in the window, in one pass (role, text, place and children in one round trip each):
/// on-screen texts as (y, x, text) for pageText, and scrolled-out-of-view ones for offscreenText.
struct TextScan { var on: [(CGFloat, CGFloat, String)] = []; var off: [(CGFloat, String)] = [] }
func scanText(_ app: AXUIElement, _ w: Win, wantOn: Bool = true, wantOff: Bool = true) -> TextScan {
    var scan = TextScan()
    guard let root = axWindow(app, w) else { return scan }
    let win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    var seenOn = Set<String>(), seenOff = Set<String>(), visited = 0
    var stack: [(AXUIElement, Int)] = [(root, 0)]
    // The in-view pass stopped at 8000 elements and the out-of-view one at 12000; keep both limits.
    let maxVisit = wantOff ? 12000 : 8000
    while let (el, depth) = stack.popLast(), visited < maxVisit {
        visited += 1
        let a = attrs(el, [kAXRoleAttribute, kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute])
        let role = strOf(a[0]) ?? ""
        if role == "AXStaticText" || role == "AXHeading", let f = frameOf(a[4], a[5]) {
            let norm = { (t: String) in t.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces) }
            if win.intersects(f) {
                if wantOn, visited <= 8000, let t = strOf(a[1]) ?? strOf(a[2]) ?? strOf(a[3]) {
                    let line = norm(t)
                    if line.count >= 2, seenOn.insert(line).inserted { scan.on.append((f.minY, f.minX, String(line.prefix(160)))) }
                }
            } else if wantOff, f.height > 1, let t = strOf(a[1]) ?? strOf(a[2]) {
                let line = norm(t)
                if line.count >= 2, seenOff.insert(line).inserted { scan.off.append((f.minY, String(line.prefix(160)))) }
            }
        }
        if depth < 60, let kids = a[6] as? [AXUIElement] { for k in kids.reversed() { stack.append((k, depth + 1)) } }
    }
    return scan
}

func offscreenText(_ app: AXUIElement, _ w: Win, cap: Int, scan: TextScan? = nil) -> [String] {
    let found = (scan ?? scanText(app, w, wantOn: false)).off
    let lines = found.sorted { $0.0 < $1.0 }.map { $0.1 }
    if lines.reduce(0, { $0 + $1.count + 1 }) <= cap { return lines }
    var head: [String] = [], tail: [String] = [], h = 0, t = 0
    for l in lines { if h + l.count > cap / 2 { break }; head.append(l); h += l.count + 1 }
    for l in lines.reversed() { if t + l.count > cap / 2 { break }; tail.insert(l, at: 0); t += l.count + 1 }
    return head + ["…(\(lines.count - head.count - tail.count) more lines in between; point_at or click_text with their words scrolls there)"] + tail
}

func pageText(_ app: AXUIElement, _ w: Win, cap: Int = 1800, scan: TextScan? = nil) -> [String] {
    let found = (scan ?? scanText(app, w, wantOff: false)).on
    var out: [String] = [], total = 0
    let sorted = found.sorted(by: { abs($0.0 - $1.0) > 4 ? $0.0 < $1.0 : $0.1 < $1.1 })
    for (k, (_, _, t)) in sorted.enumerated() {
        if total + t.count > cap { out.append("…(\(sorted.count - k) more lines further down this screen; read_window shows them all)"); break }
        out.append(t); total += t.count + 1
    }
    return out
}

/// After a click or key press the page may be loading: re-read until the controls stop changing (max ~1.2 s).
// ---------- precise places: a guess fitted to the pixels, and text found by reading the screen ----------

/// Grows `m` by `r` pixels (square), so nearby ink counts as one piece: a word's letters, an icon's strokes.
func dilate(_ m: [Bool], _ w: Int, _ h: Int, _ r: Int) -> [Bool] {
    guard r > 0 else { return m }
    var a = [Bool](repeating: false, count: w * h)
    for y in 0 ..< h {
        var d = r + 1
        for x in 0 ..< w { d = m[y * w + x] ? 0 : d + 1; if d <= r { a[y * w + x] = true } }
        d = r + 1
        for x in stride(from: w - 1, through: 0, by: -1) { d = m[y * w + x] ? 0 : d + 1; if d <= r { a[y * w + x] = true } }
    }
    var b = [Bool](repeating: false, count: w * h)
    for x in 0 ..< w {
        var d = r + 1
        for y in 0 ..< h { d = a[y * w + x] ? 0 : d + 1; if d <= r { b[y * w + x] = true } }
        d = r + 1
        for y in stride(from: h - 1, through: 0, by: -1) { d = a[y * w + x] ? 0 : d + 1; if d <= r { b[y * w + x] = true } }
    }
    return b
}

/// The tight box of what's drawn in `px` (RGBA, w×h, top row first) that the guessed box `g` (pixels) was meant for.
/// The background is read off the edges; whatever differs from it is ink; ink within `join` px counts as one piece;
/// the pieces centred in the guess make the box. Else the nearest piece of about the right size, else nil (nothing
/// stands out there, or the guess sits inside something big like a photo).
func fitBox(_ px: [UInt8], _ w: Int, _ h: Int, _ g: CGRect, join: Int) -> CGRect? {
    guard w >= 3, h >= 3, px.count >= w * h * 4, g.width > 0, g.height > 0 else { return nil }
    var rs: [UInt8] = [], gs: [UInt8] = [], bs: [UInt8] = []
    func edge(_ x: Int, _ y: Int) { let i = (y * w + x) * 4; rs.append(px[i]); gs.append(px[i + 1]); bs.append(px[i + 2]) }
    for x in 0 ..< w { edge(x, 0); edge(x, h - 1) }
    for y in 1 ..< h - 1 { edge(0, y); edge(w - 1, y) }
    func median(_ a: [UInt8]) -> Int { Int(a.sorted()[a.count / 2]) }
    let bg = (median(rs), median(gs), median(bs))
    var ink = [Bool](repeating: false, count: w * h), count = 0
    for i in 0 ..< w * h {
        let d = max(abs(Int(px[i * 4]) - bg.0), abs(Int(px[i * 4 + 1]) - bg.1), abs(Int(px[i * 4 + 2]) - bg.2))
        if d > 38 { ink[i] = true; count += 1 }
    }
    if count == 0 || Double(count) > 0.6 * Double(w * h) { return nil }
    let joined = dilate(ink, w, h, join)
    var label = [Int32](repeating: -1, count: w * h)
    var pieces: [CGRect] = [], sizes: [Int] = [], stack: [Int] = []
    for start in 0 ..< w * h where joined[start] && label[start] < 0 {
        let id = Int32(pieces.count)
        var x0 = Int.max, y0 = Int.max, x1 = -1, y1 = -1, n = 0
        label[start] = id; stack.append(start)
        while let i = stack.popLast() {
            let x = i % w, y = i / w
            if ink[i] { x0 = min(x0, x); y0 = min(y0, y); x1 = max(x1, x); y1 = max(y1, y); n += 1 }
            for j in [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1] where j >= 0 && joined[j] && label[j] < 0 {
                label[j] = id; stack.append(j)
            }
        }
        pieces.append(n > 0 ? CGRect(x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1) : .null); sizes.append(n)
    }
    let area = Double(g.width * g.height), roomy = g.insetBy(dx: -g.width * 0.15, dy: -g.height * 0.15)
    var pick: CGRect?
    // Specks (anti-aliasing) and panels far bigger than the guess don't count.
    for (r, n) in zip(pieces, sizes) where n >= 3 && Double(r.width * r.height) <= 6 * area && roomy.contains(CGPoint(x: r.midX, y: r.midY)) {
        pick = pick.map { $0.union(r) } ?? r
    }
    if pick == nil {
        var best = CGFloat.greatestFiniteMagnitude
        for (r, n) in zip(pieces, sizes) where n >= 3 {
            let ratio = Double(r.width * r.height) / area, d = hypot(r.midX - g.midX, r.midY - g.midY)
            if ratio > 0.08, ratio < 6, d <= max(g.width, g.height) * 0.75, d < best { best = d; pick = r }
        }
    }
    guard let p = pick else { return nil }
    let ratio = Double(p.width * p.height) / area
    return ratio > 0.04 && ratio < 6 ? p : nil
}

func displayBounds() -> [[Int]] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
    CGGetActiveDisplayList(16, &ids, &n)
    return ids.prefix(Int(n)).map { CGDisplayBounds($0) }.map { [Int($0.minX), Int($0.minY), Int($0.width), Int($0.height)] }
}

/// `r` cut to the display it's on (a capture can't reach past it).
func onDisplay(_ r: CGRect) -> CGRect {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
    CGGetActiveDisplayList(16, &ids, &n)
    let c = CGPoint(x: r.midX, y: r.midY)
    let d = ids.prefix(Int(n)).map { CGDisplayBounds($0) }.first { $0.contains(c) } ?? CGDisplayBounds(CGMainDisplayID())
    return r.intersection(d)
}

/// A guessed box (global points) fitted to what's drawn around it in `img`, a capture of `area` (global points).
/// Letter-sized guesses join nothing, so neighbouring letters stay apart; bigger ones join ink up to 3 points apart.
func fitRect(in img: CGImage, area: CGRect, guess g: CGRect) -> CGRect? {
    let scale = CGFloat(img.width) / max(1, area.width)
    let pad = max(12, 0.6 * max(g.width, g.height))
    let want = g.insetBy(dx: -pad, dy: -pad).intersection(area)
    guard !want.isEmpty else { return nil }
    let cut = CGRect(x: ((want.minX - area.minX) * scale).rounded(.down), y: ((want.minY - area.minY) * scale).rounded(.down),
                     width: (want.width * scale).rounded(.up), height: (want.height * scale).rounded(.up))
        .intersection(CGRect(x: 0, y: 0, width: img.width, height: img.height))
    guard let crop = img.cropping(to: cut) else { return nil }
    let w = crop.width, h = crop.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let drawn: Bool = buf.withUnsafeMutableBytes { raw in
        guard let ctx = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        ctx.draw(crop, in: CGRect(x: 0, y: 0, width: w, height: h))
        return true
    }
    guard drawn else { return nil }
    let ox = area.minX + cut.minX / scale, oy = area.minY + cut.minY / scale
    let gp = CGRect(x: (g.minX - ox) * scale, y: (g.minY - oy) * scale, width: g.width * scale, height: g.height * scale)
    let side = min(g.width, g.height)
    let join = side < 16 ? 0 : Int((min(3, side * 0.1) * scale).rounded())
    guard let r = fitBox(buf, w, h, gp, join: join) else { return nil }
    return CGRect(x: ox + r.minX / scale, y: oy + r.minY / scale, width: r.width / scale, height: r.height / scale)
}

/// A window's own pixels (what a screenshot of it shows, even under other windows), and the area they cover in global
/// points; or the main display when `win` is nil.
func pixelsOf(_ win: Win?) -> (CGImage, CGRect)? {
    guard let w = win else {
        let d = CGDisplayBounds(CGMainDisplayID())
        return Shot.image(d).map { ($0, d) }
    }
    let file = NSTemporaryDirectory() + "roamies-look-\(getpid()).png"
    defer { try? FileManager.default.removeItem(atPath: file) }
    guard run("/usr/sbin/screencapture", ["-x", "-o", "-t", "png", "-l", String(w.id), file]) == 0,
          let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: file) as CFURL, nil),
          // Decoded now: the image would otherwise be read from the file lazily, after it's deleted.
          let img = CGImageSourceCreateImageAtIndex(src, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) else { return nil }
    return (img, CGRect(x: w.x, y: w.y, width: w.w, height: w.h))
}

/// Text read off a window (or the main display), with the exact box of each match: words anywhere, inside
/// paragraphs, images and canvases too, and single characters (case-sensitive). Top to bottom.
func ocrFind(_ win: Win?, _ needle: String, all: Bool) -> [[String: Any]] {
    guard let (img, area) = pixelsOf(win), !area.isEmpty else { return [] }
    // .fast: about 0.05 s for a whole Retina window, with a box per character. (.accurate took ~30 s there and only
    // gives word-sized boxes for part of a word.)
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .fast
    req.usesLanguageCorrection = false
    try? VNImageRequestHandler(cgImage: img).perform([req])
    let q = needle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !q.isEmpty else { return [] }
    let single = q.count == 1
    var found: [(CGRect, String)] = []
    for obs in req.results ?? [] {
        guard let cand = obs.topCandidates(1).first else { continue }
        let s = cand.string
        var from = s.startIndex
        while from < s.endIndex, let r = s.range(of: q, options: single ? [] : [.caseInsensitive], range: from ..< s.endIndex) {
            from = r.upperBound
            // Words match whole words only ("harbor" isn't in "harbors"); a character can sit anywhere.
            if !single {
                let before: Character = r.lowerBound > s.startIndex ? s[s.index(before: r.lowerBound)] : " "
                let after: Character = r.upperBound < s.endIndex ? s[r.upperBound] : " "
                if before.isLetter || before.isNumber || after.isLetter || after.isNumber { continue }
            }
            guard let box = (try? cand.boundingBox(for: r))?.boundingBox else { continue }
            var rect = CGRect(x: area.minX + box.minX * area.width, y: area.minY + (1 - box.maxY) * area.height,
                              width: box.width * area.width, height: box.height * area.height)
            // Vision's box for one character is loose: fit it to the glyph's own pixels.
            if single, let tight = fitRect(in: img, area: area, guess: rect) { rect = tight }
            found.append((rect, s))
        }
    }
    found.sort { abs($0.0.minY - $1.0.minY) > 4 ? $0.0.minY < $1.0.minY : $0.0.minX < $1.0.minX }
    return (all ? found : Array(found.prefix(1))).map { r, s in
        ["text": s, "role": "text", "bounds": [r.minX, r.minY, r.width, r.height].map { ($0 * 10).rounded() / 10 }]
    }
}

/// The waits (by index) that come right after a click or key, so they can end once the page has reacted.
func reactWaits(_ dos: [String]) -> Set<Int> {
    let reacts: Set<String> = ["click", "click_text", "press_button", "key", "click_at", "choose", "hover"]
    return Set(dos.indices.filter { $0 >= 1 && dos[$0] == "wait" && reacts.contains(dos[$0 - 1]) })
}

/// The control labels that showed up after a hover (a card's ⋯ menu): new ones only, each once, at most 8.
func revealed(before: [String], after: [String]) -> [String] {
    let had = Set(before.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) })
    var seen = Set<String>(), out: [String] = []
    for l in after.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }) where !l.isEmpty && !had.contains(l) && !seen.contains(l) {
        seen.insert(l); out.append(l)
        if out.count == 8 { break }
    }
    return out
}

func settle(_ app: AXUIElement, _ w: Win) -> [(AXUIElement, [String: Any])] {
    var prev: [String] = [], cur = walk(app, w)
    for _ in 0..<4 {
        Thread.sleep(forTimeInterval: 0.2)
        prev = cur.map { "\($0.1["role"] ?? "")|\($0.1["label"] ?? "")" }
        cur = walk(app, w)
        if cur.map({ "\($0.1["role"] ?? "")|\($0.1["label"] ?? "")" }) == prev { break }
    }
    return cur
}

func axApp(_ w: Win) -> AXUIElement {
    let app = AXUIElementCreateApplication(w.pid)
    // Chromium and Electron only build their accessibility tree when asked to.
    AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    return app
}

// ---------- input ----------

// A private source: events don't pick up modifier keys still held (or just "pressed" by a cmd+a step),
// which turned typed digits into Cmd+1… and switched browser tabs.
let src = CGEventSource(stateID: .privateState)

// Background mode (the default; ROAMIES_BG=0 turns it off). Roamies acts in an app without the user's cursor or
// keyboard focus, so they can keep working: keys and typing go straight to that app, shortcuts like Cmd+S press the
// app's own menu item, clicks are accessibility presses on what's at the spot, scrolls are sent to the app.
// A step that only works with the real cursor (date pickers, a field that didn't take the typing, a spot with nothing
// pressable) borrows it: the app comes forward, the step runs, then the cursor goes back where it was and the user's
// app comes back to the front.
let BG = ProcessInfo.processInfo.environment["ROAMIES_BG"] != "0"
var bgPid: pid_t? = nil
var bgPoint = CGPoint.zero
var fgActive = false
var bgWin: Win? = nil
var bgApp: AXUIElement? = nil
var usedRealCursor = false
var inBackground: Bool { BG && !fgActive && bgPid != nil }
func send(_ e: CGEvent) { if inBackground { e.postToPid(bgPid!) } else { e.post(tap: .cghidEventTap) } }
func moveTo(_ p: CGPoint) {
    if inBackground { bgPoint = p; return }
    CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
}
func sendScroll(_ e: CGEvent) { if inBackground { e.location = bgPoint; e.postToPid(bgPid!) } else { e.post(tap: .cghidEventTap) } }
/// A click without the cursor: focuses the text field at that spot, or presses the nearest pressable thing there.
/// False when nothing there can be focused or pressed (then the real cursor is needed).
func bgClick(_ pid: pid_t, _ p: CGPoint) -> Bool {
    // Chromium answers hit tests late: the first answer can be the last one asked about, or a group the size of the whole
    // page (pressing that clicks the middle of the page). Ask again until it names something small that sits right here.
    let maxArea = (bgWin.map { $0.w * $0.h } ?? 1_000_000) * 0.25
    let small = { (e: AXUIElement) -> Bool in frame(e).map { $0.insetBy(dx: -1, dy: -1).contains(p) && $0.width * $0.height <= maxArea } ?? false }
    var hit: AXUIElement?
    for _ in 0..<4 {
        var el: AXUIElement?
        if AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid), Float(p.x), Float(p.y), &el) == .success, let e = el, small(e) { hit = e; break }
        Thread.sleep(forTimeInterval: 0.08)
    }
    guard var cur = hit else { return false }
    for _ in 0..<6 {
        let role = str(cur, kAXRoleAttribute) ?? ""
        if ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox", "AXSecureTextField"].contains(role) {
            return AXUIElementSetAttributeValue(cur, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success
        }
        if ["AXWebArea", "AXWindow", "AXScrollArea", "AXApplication"].contains(role) { return false }
        var names: CFArray?
        if small(cur), AXUIElementCopyActionNames(cur, &names) == .success, let n = names as? [String], n.contains(kAXPressAction as String),
           AXUIElementPerformAction(cur, kAXPressAction as CFString) == .success { return true }
        guard let up = attr(cur, kAXParentAttribute) else { return false }
        cur = up as! AXUIElement
    }
    return false
}
/// Live progress for the overlay while acting: one JSON line per event on stderr, prefixed with "@" (stdout keeps
/// the single result line). The sidecar turns these into the Sidekick's cursor, window peek and heads-up.
func progress(_ d: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: d), let line = String(data: data, encoding: .utf8) else { return }
    FileHandle.standardError.write(("@" + line + "\n").data(using: .utf8)!)
}
// One reply on this invocation's own stdin releases one step, never an approval.
func continueStep(_ index: Int, target: pid_t, front: () -> pid_t? = frontPid,
                  request: ([String: Any]) -> Void = progress,
                  read: () -> String? = { readLine(strippingNewline: false) }) -> Bool {
    let wasFront = front() == target
    request(["ev": "before_step", "i": index])
    guard read() == "continue \(index)\n" else { return false }
    return !wasFront || front() == target
}

/// Before taking the real cursor: tell the user (the Sidekick says so), and if they're using the mouse or keyboard
/// right now give them a moment to let go. Returns what to restore afterwards.
func borrowBegin() -> (CGPoint?, NSRunningApplication?)? {
    progress(["ev": "borrow"])
    // A moment for the heads-up to show, then wait until they've stopped typing and moving the mouse for a second:
    // taking over mid-sentence sends their keystrokes into the target app. If they keep going, don't take over.
    Thread.sleep(forTimeInterval: 0.9)
    let anyInput = CGEventType(rawValue: ~0)!
    let until = Date().addingTimeInterval(8)
    while CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput) < 1.0 {
        if Date() > until { progress(["ev": "return"]); return nil }
        Thread.sleep(forTimeInterval: 0.1)
    }
    return (CGEvent(source: nil)?.location, NSWorkspace.shared.frontmostApplication)
}
/// Set when a step needed the real cursor but the user was busy, so it was skipped instead.
var userBusy = false
/// Gives the cursor and the front app back.
func borrowEnd(_ saved: (CGPoint?, NSRunningApplication?), _ w: Win) {
    if let c = saved.0 { CGWarpMouseCursorPosition(c); CGAssociateMouseAndMouseCursorPosition(1) }
    if let prev = saved.1, prev.processIdentifier != w.pid, !isRoamies(prev.processIdentifier) { prev.activate(options: []) }
    progress(["ev": "return"])
}
/// Set when a borrowed step's app didn't come forward, so nothing was pressed: why, for that step's error.
var wrongFront: String? = nil
/// After a borrowed step asked its app to come forward: nil to go ahead, else why it stops. Real keys and clicks
/// land in whichever app is in front, so with anything but the target app there nothing is pressed.
func borrowVerdict(target: String, targetPid: pid_t, frontPid: pid_t?, frontName: String?) -> String? {
    if frontPid == targetPid { return nil }
    let other = frontName.flatMap { $0.isEmpty ? nil : $0 } ?? "another app"
    return "\(other) is in front instead of \(target), so I stopped before pressing keys in the wrong app."
}
/// What to give back once this run ends, after a step took the real cursor and keyboard.
var borrowed: (CGPoint?, NSRunningApplication?)? = nil
/// Runs body with the real cursor and keyboard. They stay borrowed (the app in front) until the run ends: an app in the
/// background ignores keys sent to it, so a Return after a borrowed fill did nothing and the search never ran.
@discardableResult
func withRealCursor<T>(raise: Bool = true, _ body: () -> T) -> T? {
    guard BG, !fgActive, let w = bgWin, let app = bgApp else { return body() }
    usedRealCursor = true
    guard let saved = borrowBegin() else { userBusy = true; return nil }
    borrowed = saved; fgActive = true
    _ = bringToFront(w, app, raise: raise)
    let front = NSWorkspace.shared.frontmostApplication
    if let why = borrowVerdict(target: w.app, targetPid: w.pid, frontPid: front?.processIdentifier, frontName: front?.localizedName) {
        giveBack(); wrongFront = why; return nil
    }
    return body()
}
/// Gives the cursor and the front app back, if a step borrowed them.
func giveBack() {
    guard let saved = borrowed, let w = bgWin else { return }
    borrowed = nil; fgActive = false
    borrowEnd(saved, w)
}
/// Saves the document in that window without bringing its app forward: AppleScript's save, which document-based
/// apps (TextEdit, Pages, Numbers, Preview…) support. Only documents that already have a file (no Save dialog).
func saveInBackground(_ w: Win) -> Bool {
    guard let bundle = NSRunningApplication(processIdentifier: w.pid)?.bundleIdentifier else { return false }
    // The window's own file, from its accessibility info: matches the right document even when several share a name.
    // TextEdit saves but often never answers the save event, so don't wait for a reply: watch the file change instead.
    if let axw = axWindow(axApp(w), w), let doc = str(axw, "AXDocument"), let url = URL(string: doc), url.isFileURL {
        let path = url.path
        let esc = path.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        let mtime = { (try? FileManager.default.attributesOfItem(atPath: path)[.modificationDate] as? Date) ?? nil }
        let before = mtime()
        let script = """
        with timeout of 3 seconds
        tell application id "\(bundle)"
        repeat with x in documents
        set p to ""
        try
        set p to (path of x) as text
        end try
        if p is "\(esc)" or "/private" & p is "\(esc)" or p is "/private\(esc)" then
        ignoring application responses
        save x
        end ignoring
        return
        end if
        end repeat
        end tell
        end timeout
        error "not found"
        """
        if run("/usr/bin/osascript", ["-e", script]) == 0 {
            let until = Date().addingTimeInterval(3)
            while Date() < until {
                if let a = mtime(), a != before { return true }
                Thread.sleep(forTimeInterval: 0.1)
            }
        }
    }
    let title = w.title.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    let script = """
    with timeout of 8 seconds
    tell application id "\(bundle)"
    set d to missing value
    repeat with x in documents
    if name of x is "\(title)" or "\(title)" starts with (name of x) then set d to x
    end repeat
    if d is missing value then set d to document 1
    if path of d is missing value then error "no file"
    save d
    end tell
    end timeout
    """
    return run("/usr/bin/osascript", ["-e", script]) == 0
}
enum MenuShortcut { case pressed, greyedOut, notFound }
enum ShortcutRoute { case menu, realKeyboard, sendKey }
// Measured with TextEdit behind another app: Close reads greyed out there and Cmd+W sent to it does nothing, so a
// greyed-out item needs the real keyboard. Items that read enabled are still pressed in place.
let MENU_WORKS_BEHIND = true
// In front the key goes straight to the app. Behind: the menu item if it was pressed, the real keyboard (app brought
// forward, then given back) if it is greyed out or menus can't be trusted there, else the key is sent to the app.
func shortcutRoute(item: MenuShortcut, appInFront: Bool, trustMenu: Bool) -> ShortcutRoute {
    if appInFront || item == .notFound { return .sendKey }
    return item == .pressed && trustMenu ? .menu : .realKeyboard
}
/// Cmd shortcuts in the background: press the app's menu item that has that shortcut (keys sent to a background
/// app don't reach its menus, so Cmd+S typed the line but never saved). press: false only looks, so an item that
/// could be pressed still reads .pressed.
/// The one-character key names, by key code (for matching a menu item's shortcut).
var KEY_CHARS: [CGKeyCode: String] { Dictionary(KEYS.filter { $0.key.count == 1 }.map { ($0.value, $0.key) }, uniquingKeysWith: { a, _ in a }) } // computed: KEYS is set up further down the file
func pressMenuShortcut(_ app: AXUIElement, _ combo: String, press: Bool = true) -> MenuShortcut {
    // Read by parseKey, like every other key route: a chord it can't read (meta+q, two keys) presses nothing.
    guard let (flags, code) = parseKey(combo), flags.contains(.maskCommand), let key = KEY_CHARS[code] else { return .notFound }
    let shift = flags.contains(.maskShift), opt = flags.contains(.maskAlternate), ctrl = flags.contains(.maskControl)
    let want = (shift ? 1 : 0) | (opt ? 2 : 0) | (ctrl ? 4 : 0)
    guard let bar = attr(app, kAXMenuBarAttribute) else { return .notFound }
    var stack: [(AXUIElement, Int)] = [(bar as! AXUIElement, 0)]
    var visited = 0, greyed = false
    while let (el, d) = stack.popLast(), visited < 3000 {
        visited += 1
        let a = attrs(el, ["AXMenuItemCmdChar", "AXMenuItemCmdModifiers", kAXEnabledAttribute, kAXChildrenAttribute])
        if let ch = a[0] as? String, ch.lowercased() == key, let mods = (a[1] as? NSNumber)?.intValue, mods & 8 == 0, mods & 7 == want {
            if (a[2] as? Bool) == false { greyed = true }
            // A press that fails counts as not found, so the key is sent to the app as before.
            else { return !press || AXUIElementPerformAction(el, kAXPressAction as CFString) == .success ? .pressed : .notFound }
        }
        if d < 4, let kids = a[3] as? [AXUIElement] { for k in kids { stack.append((k, d + 1)) } }
    }
    return greyed ? .greyedOut : .notFound
}
// Chromium exposes the trailing space of a contenteditable as a nonbreaking space.
func draftValueMatches(_ value: String?, _ prefix: String) -> Bool {
    guard let value else { return false }
    if value == prefix { return true }
    return !prefix.isEmpty && value.replacingOccurrences(of: "\u{a0}", with: " ") == prefix
}

func draftChunks(_ text: String) -> [String] {
    var chunks: [String] = [], chunk = ""
    for scalar in text.unicodeScalars {
        if chunk.utf16.count + scalar.utf16.count > 16 { chunks.append(chunk); chunk = "" }
        chunk.unicodeScalars.append(scalar)
    }
    if !chunk.isEmpty { chunks.append(chunk) }
    return chunks
}
func sendUnicode(_ chunk: [UInt16], post: (CGEvent) -> Void) {
    var u = chunk
    let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)!, up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)!
    d.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
    up.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u)
    d.flags = []; up.flags = []
    post(d); post(up)
}
func typeText(_ s: String) {
    for chunk in Array(s.utf16).chunked(16) {
        sendUnicode(chunk, post: send)
        Thread.sleep(forTimeInterval: 0.012)
    }
}
extension Array { func chunked(_ n: Int) -> [[Element]] { stride(from: 0, to: count, by: n).map { Array(self[$0 ..< Swift.min($0 + n, count)]) } } }

let KEYS: [String: CGKeyCode] = ["return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117,
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37,
    "j": 38, "k": 40, "n": 45, "m": 46, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
    "f10": 109, "f11": 103, "f12": 111, "=": 24, "-": 27, "/": 44, ".": 47, ",": 43, ";": 41, "'": 39, "[": 33, "]": 30, "\\": 42, "`": 50]
/// Keys people (and models) name by symbol or word: Calculator's "*" or "multiply" is shift+8. Unknown names
/// used to fail the whole step list.
let KEY_ALIASES: [String: String] = ["*": "shift+8", "multiply": "shift+8", "times": "shift+8", "+": "shift+=", "plus": "shift+=", "add": "shift+=",
    "minus": "-", "subtract": "-", "divide": "/", "slash": "/", "equals": "=", "equal": "=", "period": ".", "dot": ".", "decimal": ".", "comma": ",",
    "%": "shift+5", "percent": "shift+5", "(": "shift+9", ")": "shift+0", "!": "shift+1", "@": "shift+2", "#": "shift+3", "$": "shift+4",
    "^": "shift+6", "&": "shift+7", "_": "shift+-", "?": "shift+/", ":": "shift+;", "\"": "shift+'", "<": "shift+,", ">": "shift+.",
    "{": "shift+[", "}": "shift+]", "|": "shift+\\", "~": "shift+`", "page_up": "pageup", "page_down": "pagedown", "pgup": "pageup", "pgdn": "pagedown",
    "del": "forwarddelete", "arrowleft": "left", "arrowright": "right", "arrowup": "up", "arrowdown": "down", "spacebar": "space", "back": "backspace",
    // Mac text has no Cmd/Ctrl+End: the end and start of a document are Cmd+Down and Cmd+Up.
    "cmd+end": "cmd+down", "cmd+home": "cmd+up", "ctrl+end": "cmd+down", "ctrl+home": "cmd+up", "command+end": "cmd+down", "command+home": "cmd+up"]
/// "cmd+a", "shift+tab", "return", "*", "cmd+end".
/// How pressKey reads a chord: its modifiers (anywhere in it) and its one other key. nil when it has no other key, two
/// of them, or one it doesn't know: then nothing is pressed. riskyKey reads chords through this same function.
func parseKey(_ combo: String) -> (flags: CGEventFlags, key: CGKeyCode)? {
    var flags: CGEventFlags = []
    var keys: [String] = []
    var c = combo.lowercased().trimmingCharacters(in: .whitespaces).replacingOccurrences(of: " ", with: "")
    if let a = KEY_ALIASES[c] { c = a }
    // "+" alone, or "cmd++": the last + is the key itself.
    var parts = c.split(separator: "+", omittingEmptySubsequences: true).map(String.init)
    if c.hasSuffix("++") || c == "+" { parts += ["shift", "="] }
    parts = parts.flatMap { KEY_ALIASES[$0].map { $0.split(separator: "+").map(String.init) } ?? [$0] }
    for part in parts {
        switch part {
        case "cmd", "command": flags.insert(.maskCommand)
        case "ctrl", "control": flags.insert(.maskControl)
        case "opt", "option", "alt": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        default: keys.append(part)
        }
    }
    guard keys.count == 1, let k = KEYS[keys[0]] else { return nil }
    return (flags, k)
}
func pressKey(_ combo: String, target: pid_t? = nil) -> Bool {
    guard let (flags, k) = parseKey(combo) else { return false }
    let d = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: true)!, u = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: false)!
    d.flags = flags; u.flags = flags
    if let pid = target { d.postToPid(pid); u.postToPid(pid) }
    else { send(d); send(u) }
    Thread.sleep(forTimeInterval: 0.05)
    return true
}
func click(_ p: CGPoint) {
    if inBackground {
        if bgClick(bgPid!, p) { return }
        withRealCursor { click(p) }
        return
    }
    for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        let e = CGEvent(mouseEventSource: src, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!
        e.flags = []
        e.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.04)
    }
}

// Apps Sidekick may point at but never type or click in: typing into a terminal would run commands
// past every check, and these others hold passwords or security settings.
let HANDS_OFF: [String: String] = [
    "com.apple.Terminal": "Terminal", "com.googlecode.iterm2": "iTerm", "dev.warp.Warp-Stable": "Warp", "dev.warp.Warp": "Warp",
    "com.mitchellh.ghostty": "Ghostty", "net.kovidgoyal.kitty": "kitty", "org.alacritty": "Alacritty", "io.alacritty": "Alacritty",
    "com.github.wez.wezterm": "WezTerm", "co.zeit.hyper": "Hyper", "org.tabby": "Tabby", "com.raphaelamorim.rio": "Rio",
    "com.apple.keychainaccess": "Keychain Access", "com.apple.Passwords": "Passwords", "com.apple.ScriptEditor2": "Script Editor",
    "com.apple.Automator": "Automator", "com.apple.systempreferences": "System Settings", "com.apple.Settings": "System Settings",
    "com.1password.1password": "1Password", "com.agilebits.onepassword7": "1Password", "com.bitwarden.desktop": "Bitwarden",
    "com.apple.dt.Xcode": "Xcode", "com.apple.Console": "Console", "com.apple.ActivityMonitor": "Activity Monitor",
    "com.apple.DiskUtility": "Disk Utility", "com.apple.MigrateAssistant": "Migration Assistant", "com.apple.installer": "Installer",
    // Editors with a built-in terminal: typing there could run commands past every check.
    "com.microsoft.VSCode": "VS Code", "com.microsoft.VSCodeInsiders": "VS Code", "com.todesktop.230313mzl4w4u92": "Cursor", "dev.zed.Zed": "Zed",
    "dev.zed.Zed-Preview": "Zed", "com.exafunction.windsurf": "Windsurf", "com.vscodium": "VSCodium", "com.google.antigravity": "Antigravity",
    // Apps that build and run code or commands from what is typed or clicked (eighth review V8-2, V8-13).
    "com.apple.shortcuts": "Shortcuts", "com.apple.PlaygroundsMac": "Swift Playgrounds", "com.apple.Playgrounds": "Swift Playgrounds",
    "com.sublimetext.4": "Sublime Text", "com.sublimetext.3": "Sublime Text", "com.panic.Nova": "Nova", "com.barebones.bbedit": "BBEdit",
    "com.macromates.TextMate": "TextMate", "com.macromates.TextMate.preview": "TextMate", "org.vim.MacVim": "MacVim", "org.gnu.Emacs": "Emacs",
    "org.gnu.Aquamacs": "Aquamacs", "com.runningwithcrayons.Alfred": "Alfred", "com.runningwithcrayons.Alfred-Preferences": "Alfred",
    "com.raycast.macos": "Raycast", "dev.warp.Warp-Preview": "Warp", "dev.commandline.waveterm": "Wave", "com.apple.dt.Instruments": "Instruments",
    // Ninth review V9-7: more apps that run what is typed, and agent apps (a prompt there can make another agent run commands).
    "com.apple.Spotlight": "Spotlight", "org.python.IDLE": "IDLE", "org.rstudio.RStudio": "RStudio", "com.rstudio.desktop": "RStudio",
    "org.blenderfoundation.blender": "Blender", "org.hammerspoon.Hammerspoon": "Hammerspoon", "com.hegenberg.BetterTouchTool": "BetterTouchTool",
    "com.krill.CodeRunner": "CodeRunner", "com.docker.docker": "Docker Desktop", "com.anthropic.claudefordesktop": "Claude", "com.openai.chat": "ChatGPT",
    "com.openai.codex": "Codex", "com.posit.positron": "Positron", "com.electron.lens": "Lens", "com.utmapp.UTM": "UTM",
]
// Families of them, by the start of the bundle id: JetBrains IDEs, Android Studio, Eclipse, MATLAB, Keyboard Maestro,
// Script Debugger, Termius.
let HANDS_OFF_PREFIXES: [(String, String)] = [("com.jetbrains.", "a JetBrains IDE"), ("com.google.android.studio", "Android Studio"), ("org.eclipse.", "Eclipse"),
    ("com.mathworks.", "MATLAB"), ("com.stairways.keyboardmaestro", "Keyboard Maestro"), ("com.latenightsw.ScriptDebugger", "Script Debugger"), ("com.termius", "Termius")]
func handsOffId(_ id: String) -> String? {
    if let n = HANDS_OFF[id] { return n }
    return HANDS_OFF_PREFIXES.first { id.hasPrefix($0.0) }?.1
}

func handsOff(_ pid: pid_t) -> String? {
    guard let id = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else { return nil }
    // JetBrains IDEs (IntelliJ, PyCharm, WebStorm…) all have a terminal.
    if id.hasPrefix("com.jetbrains.") { return NSRunningApplication(processIdentifier: pid)?.localizedName ?? "a JetBrains IDE" }
    return handsOffId(id)
}

// ---------- permission guide ----------
// A small panel that sits under System Settings while a Privacy pane is open, holding Roamies' icon
// so it can be dragged straight into the list (macOS sometimes leaves the app out). Lives until
// stdin closes (Roamies quit or stopped it), Settings closes, or Accessibility is granted.

enum Pal {
    static func c(_ hex: Int) -> NSColor {
        NSColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
    // Hydra's design language: white, ink and grays, hairlines, no accent colour.
    static let bg = c(0xFFFFFF), panel = c(0xFFFFFF), ink = c(0x1D1D1F), ink2 = c(0x424245)
    static let line = c(0xE5E5EA), lineHi = c(0xD2D2D7), lineHot = c(0xA1A1A6), accent = c(0x1D1D1F)
}

/// The onboarding's pixel frame: corners cut in two steps of `s` points (same polygon as .px in onboarding.css).
func pixelPath(_ r: NSRect, _ s: CGFloat = 2) -> NSBezierPath {
    let (x0, y0, x1, y1) = (r.minX, r.minY, r.maxX, r.maxY)
    let pts: [(CGFloat, CGFloat)] = [
        (x0 + 2 * s, y0), (x1 - 2 * s, y0), (x1 - 2 * s, y0 + s), (x1 - s, y0 + s), (x1 - s, y0 + 2 * s), (x1, y0 + 2 * s),
        (x1, y1 - 2 * s), (x1 - s, y1 - 2 * s), (x1 - s, y1 - s), (x1 - 2 * s, y1 - s), (x1 - 2 * s, y1), (x0 + 2 * s, y1),
        (x0 + 2 * s, y1 - s), (x0 + s, y1 - s), (x0 + s, y1 - 2 * s), (x0, y1 - 2 * s), (x0, y0 + 2 * s), (x0 + s, y0 + 2 * s),
        (x0 + s, y0 + s), (x0 + 2 * s, y0 + s),
    ]
    let p = NSBezierPath()
    p.move(to: NSPoint(x: pts[0].0, y: pts[0].1))
    for q in pts.dropFirst() { p.line(to: NSPoint(x: q.0, y: q.1)) }
    p.close()
    return p
}

func drawFrame(_ r: NSRect, frame: NSColor, fill: NSColor, width: CGFloat = 2) {
    frame.setFill(); pixelPath(r).fill()
    fill.setFill(); pixelPath(r.insetBy(dx: width, dy: width)).fill()
}

func guideEvent(_ o: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: o), let t = String(data: d, encoding: .utf8) { print(t) }
}

final class GuideBack: NSView {
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) { drawFrame(bounds, frame: Pal.lineHi, fill: Pal.panel) }
}

/// Roamies' icon and name. Dragging it hands System Settings the app bundle, like dragging it from Finder.
final class DragPill: NSView, NSDraggingSource {
    let url: URL
    let icon: NSImage
    var hot = false { didSet { needsDisplay = true } }
    var dragging = false { didSet { needsDisplay = true } }
    init(frame: NSRect, url: URL) {
        self.url = url
        icon = NSWorkspace.shared.icon(forFile: url.path)
        super.init(frame: frame)
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel("Hydra app. Drag into the list above.")
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
    }
    required init?(coder: NSCoder) { nil }
    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: dragging ? .closedHand : .openHand) }
    override func mouseEntered(with event: NSEvent) { hot = true }
    override func mouseExited(with event: NSEvent) { hot = false }
    override func draw(_ dirtyRect: NSRect) {
        drawFrame(bounds, frame: hot || dragging ? Pal.accent : Pal.lineHot, fill: Pal.bg)
        let side = bounds.height - 16
        icon.draw(in: NSRect(x: 10, y: 8, width: side, height: side), from: .zero, operation: .sourceOver, fraction: dragging ? 0.35 : 1, respectFlipped: true, hints: nil)
        let label = NSAttributedString(string: "Hydra", attributes: [.font: NSFont.monospacedSystemFont(ofSize: 12, weight: .semibold), .foregroundColor: Pal.ink])
        let sz = label.size()
        label.draw(at: NSPoint(x: 10 + side + 8, y: (bounds.height - sz.height) / 2))
    }
    override func mouseDown(with event: NSEvent) {
        let item = NSDraggingItem(pasteboardWriter: url as NSURL)
        let img = NSImage(size: NSSize(width: 64, height: 64))
        img.lockFocus(); icon.draw(in: NSRect(x: 0, y: 0, width: 64, height: 64)); img.unlockFocus()
        let p = convert(event.locationInWindow, from: nil)
        item.setDraggingFrame(NSRect(x: p.x - 32, y: p.y - 32, width: 64, height: 64), contents: img)
        dragging = true
        window?.invalidateCursorRects(for: self)
        guideEvent(["event": "drag_started"])
        beginDraggingSession(with: [item], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? [.copy, .link, .generic] : []
    }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        dragging = false
        window?.invalidateCursorRects(for: self)
        guideEvent(["event": "drag_ended", "dropped": !operation.isEmpty])
    }
}

final class Guide: NSObject {
    static let settingsID = "com.apple.systempreferences"
    let kind: String
    let preview: Bool
    let panel: NSPanel
    let title = NSTextField(labelWithString: ""), body = NSTextField(wrappingLabelWithString: "")
    var pill: DragPill?
    var seen = false, missing = 0, done = false
    var dragging: Bool { pill?.dragging ?? false }

    init(kind: String, app: URL?, preview: Bool) {
        self.kind = kind
        self.preview = preview
        let hasPill = app != nil
        let size = NSSize(width: hasPill ? 452 : 320, height: 80)
        panel = NSPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.alphaValue = 0
        let back = GuideBack(frame: NSRect(origin: .zero, size: size))
        panel.contentView = back
        var textX: CGFloat = 16
        if let app {
            let p = DragPill(frame: NSRect(x: 12, y: 12, width: 132, height: 56), url: app)
            back.addSubview(p)
            pill = p
            textX = 12 + 132 + 14
        }
        title.font = .monospacedSystemFont(ofSize: 12, weight: .semibold)
        title.textColor = Pal.ink
        body.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        body.textColor = Pal.ink2
        body.maximumNumberOfLines = 2
        let w = size.width - textX - 14
        title.frame = NSRect(x: textX, y: 14, width: w, height: 18)
        body.frame = NSRect(x: textX, y: 34, width: w, height: 34)
        for t in [title, body] { t.lineBreakMode = .byWordWrapping; back.addSubview(t) }
        // The guide opens Settings directly (no macOS dialog), so Roamies usually isn't in the list yet.
        title.stringValue = hasPill ? "Drag me into the list above." : "Add me to the list above."
        body.stringValue = kind == "screen"
            ? "Use Screen & System Audio Recording, not the audio-only list."
            : hasPill ? "Already there? Just switch me on." : "Press + under the list and pick Hydra."
        panel.setAccessibilityLabel("Hydra permission guide")
    }

    /// The biggest System Settings window, in AppKit coordinates (origin bottom-left of the main screen).
    func settingsFrame() -> NSRect? {
        let pids = Set(NSRunningApplication.runningApplications(withBundleIdentifier: Guide.settingsID).map { $0.processIdentifier })
        guard !pids.isEmpty, let main = NSScreen.screens.first else { return nil }
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let rects: [NSRect] = list.compactMap { w in
            guard (w[kCGWindowLayer as String] as? Int) == 0, let pid = w[kCGWindowOwnerPID as String] as? Int32, pids.contains(pid),
                  let b = w[kCGWindowBounds as String] as? [String: Double], (b["Width"] ?? 0) > 300, (b["Height"] ?? 0) > 200 else { return nil }
            let (x, y, ww, hh) = (b["X"] ?? 0, b["Y"] ?? 0, b["Width"] ?? 0, b["Height"] ?? 0)
            return NSRect(x: x, y: main.frame.maxY - y - hh, width: ww, height: hh)
        }
        return rects.max { $0.width * $0.height < $1.width * $1.height }
    }

    /// Under the window, centred on its content side (right of the sidebar); inside its bottom edge if there's no room below.
    func place(_ win: NSRect) {
        let size = panel.frame.size
        let screen = NSScreen.screens.first { $0.frame.intersects(win) }?.visibleFrame ?? win
        let sidebar: CGFloat = win.width > 640 ? 220 : 0
        var x = win.minX + sidebar + (win.width - sidebar - size.width) / 2
        var y = win.minY - size.height - 10
        if y < screen.minY { y = win.minY + 14 }
        x = min(max(x, screen.minX + 8), screen.maxX - size.width - 8)
        y = min(max(y, screen.minY + 8), screen.maxY - size.height - 8)
        let to = NSRect(origin: NSPoint(x: x.rounded(), y: y.rounded()), size: size)
        if to != panel.frame { panel.setFrame(to, display: true) }
    }

    func show(_ on: Bool) {
        let target: CGFloat = on ? 1 : 0
        if panel.alphaValue == target { return }
        if on { panel.orderFrontRegardless() }
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.18
            panel.animator().alphaValue = target
        }
    }

    func tick() {
        if done { return }
        if kind == "accessibility" && !preview && AXIsProcessTrusted() {
            done = true
            title.stringValue = "All set!"
            body.stringValue = "You can close System Settings."
            pill?.isHidden = true
            guideEvent(["event": "granted"])
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { self.show(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { exit(0) }
            return
        }
        guard let win = settingsFrame() else {
            missing += 1
            // Settings closed after it was up (or never opened within a minute): nothing left to guide.
            if !dragging && ((seen && missing > 8) || missing > 240) { guideEvent(["event": "closed"]); exit(0) }
            if !dragging { show(false) }
            return
        }
        missing = 0
        if !seen { seen = true; guideEvent(["event": "attached"]) }
        place(win)
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
        show(dragging || front == Guide.settingsID || front == nil)
    }
}

func runGuide(_ rest: [String]) -> Never {
    // --preview: stay up even when already allowed, to look at the panel.
    let preview = rest.contains("--preview")
    let pos = rest.filter { $0 != "--preview" }
    let kind = pos.first ?? "accessibility"
    let app = pos.count > 1 && pos[1].hasSuffix(".app") ? URL(fileURLWithPath: pos[1]) : nil
    let nsApp = NSApplication.shared
    nsApp.setActivationPolicy(.accessory)
    let guide = Guide(kind: kind, app: app, preview: preview)
    // Roamies holds our stdin open; when it closes (stopped, or Roamies quit), go.
    Thread { while FileHandle.standardInput.availableData.count > 0 {}; exit(0) }.start()
    Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in guide.tick() }
    guide.tick()
    nsApp.run()
    exit(0)
}

// ---------- secrets ----------
// The user's own API keys (Fish Audio) live in their login keychain: encrypted at rest, locked with their Mac
// login, and readable without a prompt only by this signed helper. A secret comes in on stdin and goes out on
// stdout, never in arguments (other processes can read those).
let secretService = "com.easonjiang.hydra"
func secretName(_ i: Int) -> String {
    guard args.count > i, args[i].range(of: "^[a-z0-9-]{1,40}$", options: .regularExpression) != nil else { fail("bad secret name") }
    return args[i]
}
func secretQuery(_ name: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: secretService, kSecAttrAccount as String: name]
}

// ---------- managing apps and windows (Hydra: "open apps, close things") ----------
// Quit, force quit, hide, switch to an app; close, minimise or arrange a window. Quitting an app with unsaved work,
// closing an unsaved window and force quitting always need the user's yes first ("confirmed", given by the sidecar
// after asking); without it the answer is {"ok":false,"needsConfirm":true,"why":…}. Never Hydra itself or the system.
let SYSTEM_APPS: Set<String> = ["com.apple.finder", "com.apple.dock", "com.apple.systemuiserver", "com.apple.loginwindow", "com.apple.WindowManager", "com.apple.controlcenter", "com.apple.notificationcenterui"]

/// Whether a window has unsaved changes: macOS marks it on the window (AXEdited) or on its close button.
func edited(_ win: AXUIElement) -> Bool {
    if (attr(win, kAXEditedAttribute) as? Bool) == true { return true }
    if let close = attr(win, kAXCloseButtonAttribute) { return (attr(close as! AXUIElement, kAXEditedAttribute) as? Bool) == true }
    return false
}

/// Where a window goes for a layout, in the global top-left coordinates AX uses. visible: the screen's usable area
/// (no menu bar or Dock), also top-left.
func layoutRect(_ layout: String, visible v: CGRect, current: CGRect) -> CGRect? {
    let half = v.width / 2, halfH = v.height / 2
    switch layout {
    case "left": return CGRect(x: v.minX, y: v.minY, width: half, height: v.height)
    case "right": return CGRect(x: v.minX + half, y: v.minY, width: v.width - half, height: v.height)
    case "top": return CGRect(x: v.minX, y: v.minY, width: v.width, height: halfH)
    case "bottom": return CGRect(x: v.minX, y: v.minY + halfH, width: v.width, height: v.height - halfH)
    case "full", "maximize", "maximise": return v
    case "center", "centre":
        let w = min(current.width, v.width), h = min(current.height, v.height)
        return CGRect(x: v.midX - w / 2, y: v.midY - h / 2, width: w, height: h)
    default: return nil
    }
}

/// The usable area of the screen a window is mostly on, top-left global coordinates.
func visibleArea(for r: CGRect) -> CGRect {
    let primaryH = NSScreen.screens.first?.frame.height ?? 0
    let flip = { (f: CGRect) in CGRect(x: f.minX, y: primaryH - f.maxY, width: f.width, height: f.height) }
    let best = NSScreen.screens.max { flip($0.frame).intersection(r).area < flip($1.frame).intersection(r).area } ?? NSScreen.main
    return best.map { flip($0.visibleFrame) } ?? r
}
extension CGRect { var area: CGFloat { isNull ? 0 : width * height } }

func setFrame(_ win: AXUIElement, _ r: CGRect) -> Bool {
    var p = r.origin, z = r.size
    guard let pv = AXValueCreate(.cgPoint, &p), let zv = AXValueCreate(.cgSize, &z) else { return false }
    // Size, then position, then size again: some apps clamp the size to the screen the window is still on.
    _ = AXUIElementSetAttributeValue(win, kAXSizeAttribute as CFString, zv)
    let a = AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, pv)
    let b = AXUIElementSetAttributeValue(win, kAXSizeAttribute as CFString, zv)
    return a == .success || b == .success
}

/// Why a quit can't be proved safe, or nil when every window was checked and none is edited. Browsers and Electron apps
/// never mark unsaved work (a half-written form, a draft), and windows on other Spaces or in full screen aren't in the
/// accessibility list, so those ask.
func quitUnproved(name: String, bundle: URL?, listed: Int, unlisted: Int, editedCount: Int) -> String? {
    if editedCount > 0 { return "\(name) has \(editedCount) window\(editedCount == 1 ? "" : "s") with unsaved changes." }
    if BROWSERS.contains(name) || bundle.map({ FileManager.default.fileExists(atPath: $0.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path) }) == true {
        return "\(name) doesn't tell other apps about unsaved work, so I can't check it."
    }
    if listed == 0 { return "I can't see any \(name) windows to check for unsaved work." }
    if unlisted > 0 { return "\(name) has windows I can't check (on another Space or in full screen)." }
    return nil
}
/// An app's ordinary windows the window server knows about, on every Space.
func allWindowCount(_ pid: pid_t) -> Int {
    let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.filter { w in
        guard (w[kCGWindowOwnerPID as String] as? pid_t) == pid, (w[kCGWindowLayer as String] as? Int) == 0, (w[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              let b = w[kCGWindowBounds as String] as? [String: Any], (b["Width"] as? Double ?? 0) >= 100, (b["Height"] as? Double ?? 0) >= 100 else { return false }
        return !((w[kCGWindowName as String] as? String) ?? "").isEmpty
    }.count
}

// Use the Freefall AX press route only for a pinned native control. Never click a guessed point.
struct VoiceWindow {
    let window: Win
    let app: AXUIElement
    let ax: AXUIElement

    init?(_ w: Win) {
        guard handsOff(w.pid) == nil, !vaultTitle(w.title), !signinTitle(w.title) else { return nil }
        let app = axApp(w)
        AXUIElementSetMessagingTimeout(app, 0.25)
        guard let win = axWindow(app, w, strict: true) else { return nil }
        self.window = w
        self.app = app
        self.ax = win
        guard unobstructed() else { return nil }
    }

    func unobstructed() -> Bool {
        let fields = attrs(ax, [kAXRoleAttribute, kAXSubroleAttribute, kAXModalAttribute, kAXChildrenAttribute])
        guard strOf(fields[0]) == "AXWindow", !["AXDialog", "AXSystemDialog"].contains(strOf(fields[1]) ?? ""),
              fields[2] as? Bool != true, let children = fields[3] as? [AXUIElement] else { return false }
        return !children.contains { str($0, kAXRoleAttribute) == "AXSheet" }
    }

    func focused() -> Bool {
        frontPid() == window.pid && attr(app, kAXFocusedWindowAttribute).map { CFEqual($0, ax) } == true
    }

    func current() -> Win? {
        guard focused(), let w = resolveWin("front"), w.id == window.id, w.pid == window.pid,
              let match = axWindow(app, w, strict: true), CFEqual(match, ax), unobstructed() else { return nil }
        return w
    }

    func raise() -> Bool {
        guard let w = resolveWin("window:\(window.id)"), w.pid == window.pid, w.title == window.title,
              let match = axWindow(app, w, strict: true), CFEqual(match, ax), unobstructed() else { return false }
        if !focused() {
            AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
            AXUIElementPerformAction(ax, kAXRaiseAction as CFString)
        }
        return waitForWindow { focused() && current() != nil }
    }
}

func waitForWindow(_ ready: () -> Bool) -> Bool {
    let deadline = ProcessInfo.processInfo.systemUptime + 1.2
    while !ready() {
        guard ProcessInfo.processInfo.systemUptime < deadline else { return false }
        RunLoop.current.run(until: Date().addingTimeInterval(0.025))
    }
    return true
}

func voiceTarget(_ bounds: CGRect) {
    guard let event = RingTarget(bounds)?.event(step: 0, foreground: true, interrupted: false) else { return }
    progress(["ev":"step", "i":0, "do":"click"])
    progress(event)
}

struct VoiceClose: Decodable {
    let id: Int
    let app: String
    let bundle: String
    let title: String
    let bounds: [Int]

    func matches(_ w: Win, bundleID: String?) -> Bool {
        id == w.id && app == w.app && !app.isEmpty && !BROWSERS.contains(app) &&
        !bundle.isEmpty && bundle == bundleID && title == w.title &&
        bounds == [Int(w.x), Int(w.y), Int(w.w), Int(w.h)]
    }

    func unique(_ all: [Win]) -> Win? {
        let found = all.filter { $0.app == app }
        return found.count == 1 && found[0].id == id ? found[0] : nil
    }

    func perform(_ all: [Win]) -> Never {
        let changed = "The requested window changed. Nothing was closed."
        guard let w = unique(all), let owner = NSRunningApplication(processIdentifier: w.pid),
              matches(w, bundleID: owner.bundleIdentifier), !BROWSERS.contains(owner.localizedName ?? ""),
              let target = VoiceWindow(w) else { fail(changed) }
        func checkEdits() {
            if edited(target.ax) {
                out(["ok":false, "needsConfirm":true, "why":"That window has unsaved changes.", "app":app])
            }
        }
        checkEdits()
        guard target.raise(), let current = target.current(), matches(current, bundleID: owner.bundleIdentifier),
              let button = attr(target.ax, kAXCloseButtonAttribute), CFGetTypeID(button) == AXUIElementGetTypeID() else { fail(changed) }
        let close = button as! AXUIElement
        guard let box = frame(close), (attr(close, kAXEnabledAttribute) as? Bool) == true,
              attr(close, kAXWindowAttribute).map({ CFEqual($0, target.ax) }) == true,
              let fresh = target.current(), matches(fresh, bundleID: owner.bundleIdentifier),
              attr(target.ax, kAXCloseButtonAttribute).map({ CFEqual($0, close) }) == true else { fail(changed) }
        checkEdits()
        guard let last = unique(windows()), last.pid == w.pid, matches(last, bundleID: owner.bundleIdentifier),
              target.focused() && target.unobstructed() else { fail(changed) }
        voiceTarget(box)
        guard AXUIElementPerformAction(close, kAXPressAction as CFString) == .success else { fail("That window did not close.") }
        let closed = waitForWindow {
            var role: CFTypeRef?
            let gone = owner.isTerminated || AXUIElementCopyAttributeValue(target.ax, kAXRoleAttribute as CFString, &role) == .invalidUIElement
            return gone && !windows().contains { $0.id == id && $0.pid == w.pid }
        }
        guard closed else { fail("I couldn't verify that the window closed.") }
        out(["ok":true, "done":"closed a \(app) window", "closed":true])
    }
}

struct VoiceTab: Decodable {
    let host: String
    let path: String?
    let video: Bool?

    var domain: String { host.contains(".") ? host : host + ".com" }

    func matches(_ address: String?) -> Bool {
        guard let address, let url = URLComponents(string: address), url.scheme?.lowercased() == "https",
              let site = url.host?.lowercased(), site == domain || (path == nil && site == "www." + domain),
              url.user == nil, url.password == nil, url.port == nil,
              path.map({ url.percentEncodedPath.hasPrefix($0) }) ?? true else { return false }
        guard video == true else { return true }
        return domain == "youtube.com" && ((url.percentEncodedPath == "/watch" && url.queryItems?.contains(where: { $0.name == "v" && !($0.value ?? "").isEmpty }) == true) ||
            (url.percentEncodedPath.hasPrefix("/shorts/") && url.path.count > "/shorts/".count))
    }

    func hint(_ title: String) -> Bool {
        guard !vaultTitle(title), !signinTitle(title) else { return false }
        let site: String
        switch (domain, path) {
        case ("youtube.com",nil): site = "YouTube"
        case ("mail.google.com",nil): site = "Gmail"
        case ("github.com",nil): site = "GitHub"
        case ("instagram.com",nil): site = "Instagram"
        case ("netflix.com",nil): site = "Netflix"
        case ("chatgpt.com",nil): site = "ChatGPT"
        case ("tiktok.com",nil): site = "TikTok"
        case ("docs.google.com","/document/"): site = "Google Docs"
        case ("docs.google.com","/spreadsheets/"): site = "Google Sheets"
        case ("docs.google.com","/presentation/"): site = "Google Slides"
        default: return false
        }
        return (video != true && title == site) || [" - "," – "," — "].contains { title.hasSuffix($0 + site) }
    }

    func candidates(_ win: VoiceWindow) -> (selected: AXUIElement?, matches: [AXUIElement]) {
        var stack = [win.ax], result: [AXUIElement] = []
        var selected: AXUIElement?
        var seen = 0
        while let node = stack.popLast() {
            seen += 1
            if seen > 1000 { out(["ok":true,"ambiguous":true]) }
            let data = attrs(node, [kAXRoleAttribute, kAXSubroleAttribute, kAXChildrenAttribute])
            guard let role = strOf(data[0]), !["AXWebArea","AXSheet","AXMenu","AXDocument"].contains(role) else { continue }
            guard role == "AXTab" || (role == "AXRadioButton" && strOf(data[1]) == "AXTabButton") else {
                if let children = data[2] as? [AXUIElement] { stack.append(contentsOf: children) }
                continue
            }
            let v = attrs(node,[kAXTitleAttribute,kAXDescriptionAttribute,"AXURL",kAXSelectedAttribute,kAXValueAttribute,kAXEnabledAttribute])
            let title = strOf(v[0]) ?? strOf(v[1]) ?? ""
            let address = (v[2] as? URL)?.absoluteString ?? strOf(v[2])
            guard v[5] as? Bool != false, !vaultTitle(title), !signinTitle(title) else { continue }
            if v[3] as? Bool == true || v[4] as? Bool == true {
                selected = node
            } else if (address == nil ? hint(title) : matches(address)), !inWebPage(node),
                      attr(node,kAXWindowAttribute).map({ CFEqual($0,win.ax) }) == true, frame(node) != nil {
                result.append(node)
            }
        }
        return (selected,result)
    }

    func select() -> Never {
        var found: [(VoiceWindow, AXUIElement?, Bool)] = []
        for w in windows() where BROWSERS.contains(w.app) {
            guard let win = VoiceWindow(w), documentPath(win.ax) == nil else { continue }
            let tabs = candidates(win)
            if matches(browserURL(win.ax)) { found.append((win, tabs.selected, false)) }
            for tab in tabs.matches { found.append((win, tab, true)) }
            if found.count > 1 { out(["ok":true,"ambiguous":true]) }
        }
        guard let (win,tab,press) = found.first else { out(["ok":true,"missing":true]) }
        let changed = "The browser tab changed. No shortcut was sent."
        guard win.raise(), let current = win.current(), current.title == win.window.title else { fail(changed) }
        if press, let tab {
            let fresh = candidates(win).matches
            guard fresh.count == 1, CFEqual(fresh[0], tab), let box = frame(tab), win.current() != nil else { fail(changed) }
            voiceTarget(box)
            guard AXUIElementPerformAction(tab, kAXPressAction as CFString) == .success else { fail(changed) }
        } else {
            guard matches(browserURL(win.ax)) else { fail(changed) }
            if let box = tab.flatMap(frame) ?? frame(win.ax) { voiceTarget(box) }
        }
        guard waitForWindow({ win.focused() && matches(browserURL(win.ax)) }), let front = win.current(),
              !vaultTitle(front.title), !signinTitle(front.title) else { fail(changed) }
        let info = actionWindow(front)
        guard matches(info["url"] as? String), let stamp = browserStamp(info,pid:front.pid) else { fail(changed) }
        requireBrowserTab(stamp,front,win.app)
        out(["ok":true,"window":info,"browserGuard":stamp])
    }
}

func manage(_ spec: [String: Any]) -> Never {
    let what = spec["do"] as? String ?? ""
    let confirmed = spec["confirmed"] as? Bool == true
    let appName = (spec["app"] as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
    let all = windows()
    if let voice = spec["voiceWindow"] {
        guard what == "close", let fields = voice as? [String:Any],
              let data = try? JSONSerialization.data(withJSONObject: fields),
              let pin = try? JSONDecoder().decode(VoiceClose.self, from: data),
              spec["window"] == nil || spec["window"] as? Int == pin.id,
              spec["app"] == nil || appName == pin.app else { fail("Invalid window to close.") }
        pin.perform(all)
    }
    var target: Win? = nil
    if let id = spec["window"] as? Int { target = all.first { $0.id == id }; if target == nil { fail("No window with id \(id) (it may have closed). Call list_windows again.") } }
    let running: NSRunningApplication? = {
        if let t = target { return NSRunningApplication(processIdentifier: t.pid) }
        // pid: the very process 'front' or 'resolve' named when the sidecar asked (two apps can share a name: Xcode and
        // Xcode-beta), and only while it still has that name; gone or renamed, nothing is acted on (E0-1).
        if let p = spec["pid"] as? Int { return NSRunningApplication(processIdentifier: pid_t(p)).flatMap { !$0.isTerminated && $0.localizedName == appName ? $0 : nil } }
        // exact: the sidecar named this very app (resolve's pick) in its question, so no other app is acted on (B4-3).
        if !appName.isEmpty { return runningPick(appName, exact: spec["exact"] as? Bool == true) }
        return NSWorkspace.shared.frontmostApplication
    }()
    guard let app = running else { fail(appName.isEmpty ? "No app is in front." : "\(appName) isn't open.") }
    let name = app.localizedName ?? appName
    if isRoamies(app.processIdentifier) { fail("That's Hydra itself.") }
    if SYSTEM_APPS.contains(app.bundleIdentifier ?? "") && ["quit", "force_quit"].contains(what) { fail("\(name) is part of macOS; it isn't quit this way.") }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    let axWins = attr(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []
    func window() -> AXUIElement? {
        if let t = target { return axWindow(ax, t) }
        if let f = attr(ax, kAXFocusedWindowAttribute) { return (f as! AXUIElement) }
        return axWins.first
    }
    func needYes(_ why: String) -> Never { out(["ok": false, "needsConfirm": true, "why": why, "app": name]) }
    switch what {
    case "quit":
        let unsaved = axWins.filter(edited).count
        if !confirmed, let why = quitUnproved(name: name, bundle: app.bundleURL, listed: axWins.count, unlisted: max(0, allWindowCount(app.processIdentifier) - axWins.count), editedCount: unsaved) { needYes(why) }
        // A polite quit: the app still asks about anything unsaved itself.
        out(["ok": app.terminate(), "done": "asked \(name) to quit", "unsaved": unsaved])
    case "force_quit":
        if !confirmed { needYes("Force quitting \(name) loses anything unsaved.") }
        out(["ok": app.forceTerminate(), "done": "force quit \(name)"])
    case "hide":
        out(["ok": app.hide(), "done": "hid \(name)"])
    case "activate":
        app.unhide()
        if let t = target {
            guard let w = axWindow(ax, t) else { fail("That \(name) window can't be brought forward.") }
            AXUIElementSetAttributeValue(w, kAXMainAttribute as CFString, kCFBooleanTrue)
            AXUIElementPerformAction(w, kAXRaiseAction as CFString)
            out(["ok": app.activate(options: []), "done": "switched to \(name)"])
        }
        let ok = app.activate(options: [.activateAllWindows])
        out(["ok": ok, "done": "switched to \(name)"])
    case "close":
        guard let w = window() else { fail("\(name) has no window open.") }
        if edited(w) && !confirmed { needYes("That \(name) window has unsaved changes.") }
        guard let b = attr(w, kAXCloseButtonAttribute) else { fail("That window can't be closed this way.") }
        let r = AXUIElementPerformAction(b as! AXUIElement, kAXPressAction as CFString)
        out(["ok": r == .success, "done": "closed a \(name) window"])
    case "minimize", "minimise":
        guard let w = window() else { fail("\(name) has no window open.") }
        let r = AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
        out(["ok": r == .success, "done": "minimised a \(name) window"])
    case "arrange":
        guard let w = window(), let cur = frame(w) else { fail("\(name) has no window open.") }
        let layout = (spec["layout"] as? String ?? "").lowercased()
        guard let r = layoutRect(layout, visible: visibleArea(for: cur), current: cur) else { fail("Layouts: left, right, top, bottom, full, center.") }
        app.unhide(); _ = app.activate(options: [])
        AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        out(["ok": setFrame(w, r), "done": "put the \(name) window \(layout == "full" || layout == "maximize" ? "full screen size" : "on the \(layout)")", "bounds": [Int(r.minX), Int(r.minY), Int(r.width), Int(r.height)]])
    default:
        fail("unknown manage step \(what)")
    }
}

// ---------- commands ----------

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else { fail("no command") }

switch cmd {
// --self-test checks which of an app's windows is used and when typing may go ahead, with made-up cases; exits 1 on a failure.
// Names on stdin as [[name, role]], what each press needs on stdout: test/buttonnames.test.mjs compares it with the sidecar.
case "--press-check":
    let rows = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [[String]] ?? []
    out(["checks": rows.map { pressCheck($0[0], role: $0.count > 1 ? $0[1] : nil) ?? "ok" }])
case "--self-test":
    var bad = 0
    func check(_ name: String, _ ok: Bool) { print("\(ok ? "ok" : "FAIL") \(name)"); if !ok { bad += 1 } }
    let movie = Win(id: 42, pid: 9, app: "QuickTime Player", title: "Clip.mov", x: -700, y: 38, w: 600, h: 400)
    let playerID = "com.apple.QuickTimePlayerX"
    let pin = VoiceClose(id: 42, app: movie.app, bundle: playerID, title: movie.title, bounds: [-700,38,600,400])
    check("voice close pins an exact window on another display", pin.matches(movie,bundleID:playerID))
    check("voice close requires one remaining matching window", pin.unique([movie])?.id == movie.id && pin.unique([movie,movie]) == nil && pin.unique([]) == nil)
    check("voice close refuses another app", !pin.matches(movie,bundleID:"com.example.unrelated"))
    check("voice close refuses a moved window", !VoiceClose(id:42,app:movie.app,bundle:playerID,title:movie.title,bounds:[0,38,600,400]).matches(movie,bundleID:playerID))
    check("voice close refuses a different title", !VoiceClose(id:42,app:movie.app,bundle:playerID,title:"Other",bounds:pin.bounds).matches(movie,bundleID:playerID))
    check("voice close refuses a different id", !VoiceClose(id:4,app:movie.app,bundle:playerID,title:movie.title,bounds:pin.bounds).matches(movie,bundleID:playerID))
    let videoTab = VoiceTab(host:"youtube.com",path:nil,video:true)
    check("video selection accepts only watch and shorts URLs", videoTab.matches("https://www.youtube.com/watch?v=42") && videoTab.matches("https://youtube.com/shorts/42"))
    for address in ["https://youtube.com/", "http://youtube.com/watch?v=a", "https://youtube.com/watch?", "https://youtube.com/watch?v=", "https://youtube.com/shorts/", "https://youtube.com.attacker.test/watch?v=x", "https://youtube.com@bad.test/watch?v=1", "file:///watch?v=x"] {
        check("video selection refuses \(address)", !videoTab.matches(address))
    }
    check("video hint alone never verifies a URL", videoTab.hint("A clip - YouTube") && !videoTab.matches(nil) && !videoTab.hint("YouTube"))
    check("bare spoken site has a single exact domain", VoiceTab(host:"example",path:nil,video:nil).matches("https://example.com/"))
    let docsTab = VoiceTab(host:"docs.google.com",path:"/document/",video:nil)
    check("document selection keeps the path boundary", docsTab.matches("https://docs.google.com/document/d/1") && !docsTab.matches("https://docs.google.com/documentation/"))
    check("document title hints are scoped to Docs", docsTab.hint("Test - Google Docs") && !docsTab.hint("Test - Google Sheets") && !docsTab.hint("Sign in - Google Docs"))
    let fixture: [String: Any] = ["id": 7, "pid": 42, "app": "TextEdit", "bounds": [0, 0, 800, 600]]
    let proof = windowFingerprint(fixture)
    check("same window matches", proof != nil && proof == windowFingerprint(fixture))
    let draftItem: [String: Any] = ["id": 2, "label": "Message", "role": "text area", "bounds": [5, 5, 80, 40]]
    let draftStep: [String: Any] = ["do": "fill", "id": 2, "label": "Message", "text": "Draft 🌍"]
    let draftPlan: [String: Any] = ["window": 7, "planApp": "TextEdit", "steps": [draftStep], "emptyDraft": true,
                                   "draftGuard": EmptyDraft.guardFor(draftItem, window: fixture, pid: 42) ?? ""]
    func parseDraft(_ changes: [String: Any] = [:]) -> EmptyDraft? {
        EmptyDraft(draftPlan.merging(changes) { $1 }, window: 7, app: "TextEdit")
    }
    check("one bound draft", parseDraft()?.matches(draftItem, window: fixture, pid: 42) == true)
    check("only a known empty draft", draftValueMatches("", "") && !draftValueMatches(nil, "") &&
          !draftValueMatches(" ", "") && !draftValueMatches("\u{a0}", "") && !draftValueMatches("text", ""))
    let unicodeDraft = "123456789012345🌍 你好"
    check("never split a surrogate pair", draftChunks(unicodeDraft) == ["123456789012345", "🌍 你好"])
    check("contenteditable trailing space", draftValueMatches("Hello\u{a0}", "Hello ") && !draftValueMatches("Hello!", "Hello "))
    check("reject restarted draft app", parseDraft()?.matches(draftItem, window: fixture, pid: 43) == false)
    check("reject changed conversation", parseDraft()?.matches(draftItem, window: fixture.merging(["title": "Other"]) { $1 }, pid: 42) == false)
    for (key, value) in ["id": 1, "role": "text field", "label": "Other", "bounds": [6, 5, 80, 40], "offscreen": true] as [String: Any] {
        check("reject changed draft field " + key, parseDraft()?.matches(draftItem.merging([key: value]) { $1 }, window: fixture, pid: 42) == false)
    }
    for (key, value) in ["emptyDraft": 1, "draftGuard": "", "planApp": "Other", "window": 8, "wholeOk": ["plan"],
                         "steps": [draftStep, ["do": "key", "key": "return"]]] as [String: Any] {
        check("reject malformed draft " + key, parseDraft([key: value]) == nil)
    }
    for (key, value) in ["id": true, "label": "", "do": "type", "near": "Other"] as [String: Any] {
        check("reject malformed draft step " + key, parseDraft(["steps": [draftStep.merging([key: value]) { $1 }]]) == nil)
    }
    for (i, bad) in ["", "  ", "a\t", "a\n", "a\r", "a\u{03}", "a\u{85}", "a\u{2028}", "a\u{2029}", "a\u{7F}", "a\u{F700}"].enumerated() {
        check("reject draft control or blank \(i)", parseDraft(["steps": [draftStep.merging(["text": bad]) { $1 }]]) == nil)
    }
    for (key, value) in ["id": 8, "pid": 43, "app": "Preview", "bounds": [0, 0, 801, 600]] as [String: Any] {
        var changed = fixture
        changed[key] = value
        check("readback rejects a changed " + key, proof != windowFingerprint(changed))
    }
    for browser in ["Safari", "Aside"] {
        let tab: [String: Any] = ["id": 7, "app": browser, "url": "https://example.org/", "title": "First"]
        let stamp = browserStamp(tab, pid: 42)
        check("bind \(browser) even without image readback", stamp != nil && stamp == browserStamp(tab.merging(["pid": 42]) { $1 }, pid: 42))
        check("reject a restarted browser", stamp != browserStamp(tab, pid: 43))
        for (key, value) in ["id": 8, "app": "TextEdit", "title": "Second", "document": "/tmp/example", "url": "https://example.org/next"] as [String: Any] {
            var changed = tab
            changed[key] = value
            check("reject a changed tab " + key, stamp != browserStamp(changed, pid: 42))
        }
        check("do not trust a page title alone", browserStamp(tab.filter { $0.key != "url" }, pid: 42) == nil)
    }
    let oldSite = "https://www.example.org/"
    let newSite = "https://example.com/"
    let oldTab: [String: Any] = ["id": 7, "app": "Aside", "url": oldSite, "title": "First"]
    let change = SiteChange(window: 7, app: "Aside", previous: oldSite, next: newSite, browserGuard: browserStamp(oldTab, pid: 42)!)
    check("one exact root site in its original browser", change.matches(oldTab, pid: 42))
    check("do not change a different page", !change.matches(oldTab.merging(["url": newSite]) { $1 }, pid: 42))
    for (i, bad) in ["http://example.com/", "https://example.com/path", "https://example.com/?x", "https://example.com/#x", "https://host@example.com/", "https://localhost/", "https://host.local/", "https://127.0.0.1/", "https://evil.org/\n", "https://example.com:444/"].enumerated() {
        check("reject non-root site \(i)", !SiteChange.isRoot(bad))
    }
    check("browser address field", isLocationField("AXTextField", "Address and search bar", "example.org", previous: oldSite))
    check("no search form", !isLocationField("AXTextField", "Search", "example.org", previous: oldSite))
    check("do not replace an unsubmitted edit", !isLocationField("AXTextField", "Address bar", "example.net", previous: oldSite))
    var boundary: [String: Any] = [:]
    func permit(_ reply: String?, switched: Bool = false) -> Bool {
        var owner: pid_t? = 7
        return continueStep(2, target: 7, front: { owner }, request: { boundary = $0 }, read: {
            if switched { owner = 8 }
            return reply
        })
    }
    check("one step gets the matching continuation", permit("continue 2\n"))
    check("step request carries no app or input", boundary.count == 2 && boundary["ev"] as? String == "before_step" && boundary["i"] as? Int == 2)
    check("EOF or truncated input stops the plan", !permit(nil) && !permit("continue 2"))
    check("no replay or out-of-order continuation", !permit("continue 1\n") && !permit("continue 3\n"))
    check("a changed foreground app retires the step", !permit("continue 2\n", switched: true))
    let win = { (id: Int, title: String, w: Double, h: Double) in Win(id: id, pid: 1, app: "App", title: title, x: 0, y: 0, w: w, h: h) }
    check("a small untitled button over the main window is passed over", mainWindow([win(1, "", 183, 88), win(2, "CapCut", 1800, 1066)])?.id == 2)
    check("even when the main window is untitled", mainWindow([win(1, "", 183, 88), win(2, "", 1800, 1066)])?.id == 2)
    check("a titled small window in front is kept", mainWindow([win(1, "Export", 300, 200), win(2, "Doc", 1800, 1066)])?.id == 1)
    check("a sizeable untitled window in front is kept", mainWindow([win(1, "", 900, 600), win(2, "Doc", 1800, 1066)])?.id == 1)
    check("an app with only a small window still has it", mainWindow([win(1, "", 183, 88)])?.id == 1)
    check("app:Photos brings Photos forward, not Adobe Photoshop running before it", pickRunning(["Adobe Photoshop 2025", "Photos"], "Photos") == 1)
    check("a part of the name still finds its app", pickRunning(["Finder", "Google Chrome"], "chrome") == 1 && pickRunning(["Finder"], "Notes") == nil)
    // B4-1: names compare by grapheme cluster ("r" and a joiner are one), so "Finder\u{200D} Mail" is Mail, not Finder.
    check("a joiner after a name's last letter keeps that name from matching", !appMatches("Finder", "Finder\u{200D} Mail") && appMatches("Mail", "Finder\u{200D} Mail"))
    check("so the app brought forward for it is Mail", pickRunning(["Finder", "Mail"], "Finder\u{200D} Mail") == 1)
    // B4-1..B4-3: nothing is brought forward without the yes naming that very app; exact picks only that app.
    check("no app is brought forward without a yes", !mayBringForward("Mail", nil) && !mayBringForward(nil, "Mail"))
    check("a yes to Photos never brings Photoshop forward", !mayBringForward("Adobe Photoshop 2025", "Photos") && mayBringForward("Photos", "Photos"))
    check("a yes brings its app forward once a run", !takeForward("Mail", nil) && takeForward("Mail", "Mail") && !takeForward("Mail", "Mail"))
    forwardTaken = false
    // .whitespaces holds U+200B too (the test fake trims it as well): "Note\u{200B}" is Notes.
    check("a zero-width space at a name's end is trimmed", pickRunning(["Safari", "Notes"], "Note\u{200B}") == 1 && pickRunning(["Safari", "Notes"], "Browser\u{200B}") == 0)
    check("manage with the name said yes to acts on that app or none", pickRunning(["Xcode"], "Code", exact: true) == nil && pickRunning(["Xcode", "Code"], "Code", exact: true) == 1 && pickRunning(["Xcode"], "Code") == 0)
    let main = Win(id: 2, pid: 1, app: "CapCut", title: "CapCut", x: 0, y: 39, w: 1800, h: 1066), badge = Win(id: 1, pid: 1, app: "CapCut", title: "", x: 1625, y: 1029, w: 183, h: 88)
    check("a capture that also shows a child window maps over both", shotArea(main, [badge, main], [1568, 935]) == CGRect(x: 0, y: 39, width: 1808, height: 1078))
    check("a capture of the window alone maps over the window", shotArea(main, [badge, main], [1568, 929]) == nil)
    // Regression: CapCut's Scale box is invisible to accessibility, so typing after clicking it was refused every time.
    check("typing after a click in an app that hides its fields", mayType(editable: false, focusRole: "AXWindow", clickedSpot: true))
    check("no typing in such an app without a click first", !mayType(editable: false, focusRole: "AXWindow", clickedSpot: false))
    let vis = CGRect(x: 0, y: 25, width: 1440, height: 850), cur = CGRect(x: 100, y: 100, width: 800, height: 600)
    check("arrange left is the left half of the usable area", layoutRect("left", visible: vis, current: cur) == CGRect(x: 0, y: 25, width: 720, height: 850))
    check("arrange right is the right half", layoutRect("right", visible: vis, current: cur) == CGRect(x: 720, y: 25, width: 720, height: 850))
    check("arrange full fills the usable area", layoutRect("full", visible: vis, current: cur) == vis)
    check("arrange center keeps the size and centres it", layoutRect("center", visible: vis, current: cur) == CGRect(x: 320, y: 150, width: 800, height: 600))
    check("an unknown layout is refused", layoutRect("diagonal", visible: vis, current: cur) == nil)
    check("no typing on a web page outside a field, even after a click", !mayType(editable: false, focusRole: "AXWebArea", clickedSpot: true))
    check("typing in a real text field", mayType(editable: true, focusRole: "AXTextField", clickedSpot: false))
    // Regression: click_text "Speed" (a tab CapCut hides from accessibility) clicked a clip named "MTLSVideoP:speed.mp4".
    check("a word inside a file name isn't a word match", matchScore("mtlsvideop:speed.mp4", "speed") == 2)
    check("so click_text won't click it", !clickMatch(["match": ["exact", "word", "partial"][matchScore("mtlsvideop:speed.mp4", "speed")]]))
    check("inside a longer word isn't clickable", !clickMatch(["match": ["exact", "word", "partial"][matchScore("following", "follow")]]))
    check("the whole label matches", matchScore("speed", "speed") == 0)
    check("a whole word in a label matches", matchScore("save changes", "save") == 1 && matchScore("speed:", "speed") == 1 && matchScore("next \u{2192}", "next") == 1)
    check("an amount with symbols matches", matchScore("total $1,250", "$1,250") == 1)
    // Waits after a click or key end early once the page reacts, wherever they are; others always run in full.
    check("wait after a click, before a screenshot, can end early", reactWaits(["click_at", "wait", "take_screenshot"]) == [1])
    check("wait at the end after a key can end early", reactWaits(["fill", "key", "wait"]) == [2])
    check("a wait first or after typing runs in full", reactWaits(["wait", "type", "wait", "read_window"]).isEmpty)
    check("each wait after a click counts", reactWaits(["click_at", "wait", "click_at", "wait", "take_screenshot"]) == [1, 3])
    check("a wait after a hover can end early", reactWaits(["hover", "wait"]) == [1])
    // A hover reports what it revealed (a card's ⋯ menu), so the next step knows the button's real name.
    check("a hover names the controls that appeared", revealed(before: ["Q3 report", "Home"], after: ["Q3 report", "More options", "Home", "Share"]) == ["More options", "Share"])
    check("blank and repeated new labels are named once", revealed(before: ["Home"], after: ["", "Share", " Share ", "Home"]) == ["Share"])
    check("at most 8 are named", revealed(before: [], after: (1...12).map { "Item \($0)" }).count == 8)
    // A guess fitted to the pixels: a dark page with a light square at 30,10 (20×20) and a smaller one at 70,40 (6×6).
    func canvas(_ w: Int, _ h: Int, _ rects: [CGRect]) -> [UInt8] {
        var b = [UInt8](repeating: 0, count: w * h * 4)
        for i in 0 ..< w * h { b[i * 4] = 22; b[i * 4 + 1] = 24; b[i * 4 + 2] = 29; b[i * 4 + 3] = 255 }
        for r in rects { for y in Int(r.minY) ..< Int(r.maxY) { for x in Int(r.minX) ..< Int(r.maxX) { let i = (y * w + x) * 4; b[i] = 230; b[i + 1] = 230; b[i + 2] = 230 } } }
        return b
    }
    let img = canvas(100, 60, [CGRect(x: 30, y: 10, width: 20, height: 20), CGRect(x: 70, y: 40, width: 6, height: 6)])
    check("a guess a few pixels off fits the square", fitBox(img, 100, 60, CGRect(x: 25, y: 5, width: 20, height: 20), join: 0) == CGRect(x: 30, y: 10, width: 20, height: 20))
    check("a loose guess round a small dot fits the dot", fitBox(img, 100, 60, CGRect(x: 63, y: 33, width: 20, height: 20), join: 0) == CGRect(x: 70, y: 40, width: 6, height: 6))
    check("a guess on empty space fits nothing", fitBox(canvas(100, 60, [CGRect(x: 2, y: 2, width: 4, height: 4)]), 100, 60, CGRect(x: 60, y: 30, width: 20, height: 20), join: 0) == nil)
    // Two strokes 2 px apart: joined into one icon when the guess is icon-sized, kept apart for a letter-sized guess.
    let strokes = canvas(80, 40, [CGRect(x: 20, y: 10, width: 6, height: 20), CGRect(x: 28, y: 10, width: 6, height: 20)])
    check("an icon's strokes join", fitBox(strokes, 80, 40, CGRect(x: 18, y: 8, width: 18, height: 24), join: 3) == CGRect(x: 20, y: 10, width: 14, height: 20))
    check("a letter-sized guess keeps neighbours apart", fitBox(strokes, 80, 40, CGRect(x: 19, y: 9, width: 8, height: 22), join: 0) == CGRect(x: 20, y: 10, width: 6, height: 20))
    // Regression: Cmd+W to TextEdit behind another app was logged as pressed but did nothing (Close is greyed out there).
    check("an enabled menu item is pressed in place", shortcutRoute(item: .pressed, appInFront: false, trustMenu: true) == .menu)
    check("a greyed-out item behind another app gets the real key", shortcutRoute(item: .greyedOut, appInFront: false, trustMenu: true) == .realKeyboard)
    check("a shortcut with no menu item is sent to the app", shortcutRoute(item: .notFound, appInFront: false, trustMenu: true) == .sendKey)
    check("with the app in front the key is just pressed", shortcutRoute(item: .greyedOut, appInFront: true, trustMenu: true) == .sendKey)
    check("menus not trusted behind: the real key, not the menu", shortcutRoute(item: .pressed, appInFront: false, trustMenu: false) == .realKeyboard)
    // Regression: a borrowed Cmd+W was pressed whether or not its app had come forward, so it could land in another app.
    check("a borrowed key goes ahead with its app in front", borrowVerdict(target: "TextEdit", targetPid: 7, frontPid: 7, frontName: "TextEdit") == nil)
    check("another app in front stops it, by name", borrowVerdict(target: "TextEdit", targetPid: 7, frontPid: 9, frontName: "Ghostty") == "Ghostty is in front instead of TextEdit, so I stopped before pressing keys in the wrong app.")
    check("no app known in front stops it too", borrowVerdict(target: "TextEdit", targetPid: 7, frontPid: nil, frontName: nil) == "another app is in front instead of TextEdit, so I stopped before pressing keys in the wrong app.")
    // Regression: click_text "Delete" searched the window the plan started on, not the document it had opened since.
    let pw = { (id: Int, pid: pid_t) in Win(id: id, pid: pid, app: "App", title: "w\(id)", x: 0, y: 0, w: 600, h: 400) }
    check("a window in front of the plan's window is searched", newerWindows([pw(5, 1), pw(2, 1)], pinned: pw(2, 1)).map { $0.id } == [5])
    check("windows behind the plan's window are not", newerWindows([pw(2, 1), pw(1, 1)], pinned: pw(2, 1)).isEmpty)
    check("another app's window in front is not", newerWindows([pw(9, 7), pw(5, 1), pw(2, 1)], pinned: pw(2, 1)).map { $0.id } == [5])
    check("the plan's window gone: that app's windows", newerWindows([pw(9, 7), pw(5, 1), pw(4, 1)], pinned: pw(2, 1)).map { $0.id } == [5, 4])
    check("at most 3, front first", newerWindows([pw(8, 1), pw(7, 1), pw(6, 1), pw(5, 1), pw(2, 1)], pinned: pw(2, 1)).map { $0.id } == [8, 7, 6])
    // Regression: the plan's window had closed, and click_text "Delete" still looked inside its old rectangle, so it
    // picked the dialog's sentence containing "delete" over the Delete button beside it.
    let moved = Win(id: 2, pid: 1, app: "App", title: "w2", x: 40, y: 60, w: 600, h: 400)
    check("the plan's window still open: as it is now", currentWindow([pw(5, 1), moved], pinned: pw(2, 1)).map { [$0.id, Int($0.x), Int($0.y)] } == [2, 40, 60])
    check("the plan's window gone: that app's front window", currentWindow([pw(9, 7), pw(5, 1), pw(4, 1)], pinned: pw(2, 1))?.id == 5)
    check("the plan's window gone and none left: nothing", currentWindow([], pinned: pw(2, 1)) == nil)
    check("another app's windows are never taken", currentWindow([pw(9, 7), pw(8, 7)], pinned: pw(2, 1)) == nil)
    // Security review F2/F5: more risky labels, risky chords, and quits that can't be proved safe.
    for l in ["Don't Save", "Don’t Save", "Move to Trash", "Force Quit", "Close Without Saving", "Submit", "Confirm", "Overwrite"] { check("\"\(l)\" needs a yes", risky(l)) }
    for l in ["Save", "Cancel", "OK", "Keep Both", "Open"] { check("\"\(l)\" is a normal click", !risky(l)) }
    for k in ["cmd+q", "Command+Q", "cmd+delete", "cmd+backspace", "cmd+opt+delete", "cmd+shift+delete", "cmd+option+shift+delete"] { check("\(k) needs a yes", riskyKey(k) != nil) }
    for k in ["cmd+s", "cmd+w", "delete", "return", "cmd+a", "cmd+z", "cmd+shift+s", "shift+return"] { check("\(k) is a normal key", riskyKey(k) == nil) }
    // Seventh review F1: Save As, or cmd+s with no file yet, opens a Save panel (any folder): it asks; cmd+s on a file
    // doesn't open one (the file itself is asked about before any step acts in its window).
    for k in ["cmd+shift+s", "shift+cmd+s", "cmd+opt+shift+s", "S+CMD+SHIFT"] { check("\(k) opens a Save panel", saveOpensPanel(k, hasDocument: true)) }
    check("cmd+s with no file opens a Save panel", saveOpensPanel("cmd+s", hasDocument: false))
    check("cmd+s on a file saves it in place", !saveOpensPanel("cmd+s", hasDocument: true))
    for k in ["s", "shift+s", "cmd+a", "ctrl+s", "cmd+ctrl+s"] { check("\(k) is not a save", !saveOpensPanel(k, hasDocument: false)) }
    // Review M1/M2: the aliases pressKey reads, any cmd+q chord, and sending by keyboard.
    for k in ["cmd+back", "cmd+opt+back", "command+del", "cmd+forwarddelete", "cmd+shift+q", "cmd+opt+shift+q", "ctrl+cmd+q", "cmd+return", "cmd+enter", "cmd+shift+d"] { check("\(k) needs a yes", riskyKey(k) != nil) }
    // Review B1: any order, as pressKey reads it.
    for k in ["q+cmd", "delete+cmd", "return+cmd", "cmd+q+shift", "cmd+delete+opt", "shift+q+cmd", "opt+cmd+delete", "d+shift+cmd", "enter+cmd", "backspace+opt+cmd", "back+cmd", "CMD+Q", "cmd+ q"] { check("\(k) needs a yes", riskyKey(k) != nil) }
    check("every order of cmd, opt, shift and delete needs a yes", [["cmd", "opt", "shift", "delete"]].flatMap { p in (0 ..< 24).map { n -> String in var a = p, out: [String] = [], x = n; for i in stride(from: 4, to: 0, by: -1) { out.append(a.remove(at: x % i)); x /= i }; return out.joined(separator: "+") } }.allSatisfy { riskyKey($0) != nil })
    check("a chord with two keys presses nothing", parseKey("cmd+a+q") == nil && parseKey("meta+q") == nil && parseKey("cmd") == nil)
    check("pressKey and riskyKey read the same key", parseKey("q+cmd")?.key == 12 && parseKey("q+cmd")?.flags.contains(.maskCommand) == true)
    check("Return in a Slack text box could send", sendField(app: "Slack", role: "AXTextArea", subrole: nil, label: "", inWeb: true))
    check("Return in a Messages field could send", sendField(app: "Messages", role: "AXTextArea", subrole: nil, label: "", inWeb: false))
    check("Return in a web form field could send", sendField(app: "Google Chrome", role: "AXTextField", subrole: nil, label: "Email", inWeb: true))
    check("Return in a chat box on a web page could send", sendField(app: "Arc", role: "AXTextArea", subrole: nil, label: "Message ChatGPT", inWeb: true))
    check("Return in any app's single-line field could submit", sendField(app: "SomeNewApp", role: "AXTextField", subrole: nil, label: "Name", inWeb: false))
    check("Return in ChatGPT, Claude, WeChat or Zoom with focus unknown could send", ["ChatGPT", "Claude", "WeChat", "zoom.us"].allSatisfy { sendField(app: $0, role: nil, subrole: nil, label: "", inWeb: false) })
    check("Return in a TextEdit document is just a new line", !sendField(app: "TextEdit", role: "AXTextArea", subrole: nil, label: "", inWeb: false))
    check("Return in a search field is a search", !sendField(app: "Finder", role: "AXTextField", subrole: "AXSearchField", label: "", inWeb: false))
    check("Return in the address bar opens a page", !sendField(app: "Safari", role: "AXTextField", subrole: nil, label: "Smart Search Field address", inWeb: false))
    check("Return on a web page outside a field isn't a send", !sendField(app: "Safari", role: "AXWebArea", subrole: nil, label: "", inWeb: true))
    // Third review: B2 every line break form; m2 a chat box named after a channel, unseen focus, contenteditable.
    for t in ["a\nb", "a\rb", "a\r\nb", "a\u{2028}b", "a\u{2029}b", "a\u{85}b", "a\u{3}b"] { check("\(t.unicodeScalars.map { String($0.value, radix: 16) }) is a line break", hasLineBreak(t)) }
    check("plain text has no line break", !hasLineBreak("hello there"))
    check("a Slack box \"Message #find-a-buddy\" could send", sendField(app: "Slack", role: "AXTextArea", subrole: nil, label: "Message #find-a-buddy", inWeb: true))
    check("a web chat box mentioning search could send", sendField(app: "Google Chrome", role: "AXTextField", subrole: nil, label: "Search or ask anything", inWeb: true))
    check("focus the helper can't see could submit", sendField(app: "SomeElectronApp", role: nil, subrole: nil, label: "", inWeb: false))
    check("a contenteditable box in a browser could send", sendField(app: "Safari", role: "AXGroup", subrole: nil, label: "", inWeb: true))
    check("a contenteditable box in Notion or Linear could send", sendField(app: "Notion", role: "AXGroup", subrole: nil, label: "", inWeb: true) && sendField(app: "Linear", role: "AXGroup", subrole: nil, label: "", inWeb: true))
    check("ctrl+j, ctrl+m and ctrl+o read as keys the helper presses", ["ctrl+j", "ctrl+m", "ctrl+o"].allSatisfy { parseKey($0) != nil })
    check("VS Code and Cursor are hands-off", HANDS_OFF["com.microsoft.VSCode"] != nil && HANDS_OFF["com.todesktop.230313mzl4w4u92"] != nil)
    // Eighth review V8-2: apps that run what they're given are hands-off.
    for id in ["com.apple.shortcuts", "com.sublimetext.4", "com.panic.Nova", "com.barebones.bbedit", "com.macromates.TextMate", "org.vim.MacVim", "org.gnu.Emacs", "com.runningwithcrayons.Alfred", "com.raycast.macos", "dev.warp.Warp-Preview", "dev.commandline.waveterm", "com.apple.PlaygroundsMac"] {
        check("\(id) is hands-off", HANDS_OFF[id] != nil)
    }
    // V9-7: more apps that run what is typed, and families of them by bundle id; cmd+space (Spotlight) needs a yes.
    for id in ["com.apple.Spotlight", "com.google.android.studio", "com.google.android.studio-EAP", "org.eclipse.platform.ide", "org.python.IDLE", "org.rstudio.RStudio", "com.mathworks.matlab", "org.blenderfoundation.blender", "org.hammerspoon.Hammerspoon", "com.stairways.keyboardmaestro.editor", "com.hegenberg.BetterTouchTool", "com.krill.CodeRunner", "com.latenightsw.ScriptDebugger8", "com.termius-dmg.mac", "com.docker.docker", "com.anthropic.claudefordesktop", "com.openai.chat"] {
        check("\(id) is hands-off", handsOffId(id) != nil)
    }
    check("TextEdit isn't hands-off", handsOffId("com.apple.TextEdit") == nil)
    for k in ["cmd+space", "space+cmd", "cmd+opt+space"] { check("\(k) needs a yes", riskyKey(k) != nil) }
    // V8-13: the question shows the whole command or message Return would send.
    let longCmd = "> rm -rf ~/Documents/x " + String(repeating: "and more ", count: 60)
    check("a Return question holds the field's whole text", sendWhy("Alfred", held: longCmd).hasSuffix("\"\(longCmd)\""))
    // V8-3, V8-4: a file panel is recognised, an ordinary window isn't.
    check("a Save sheet's name field is a file panel", looksLikeFilePanel(ids: ["saveAsNameTextField"], roles: ["AXSheet", "AXTextField"], titles: ["Save"]))
    check("an Open panel's browser is a file panel", looksLikeFilePanel(ids: [], roles: ["AXSheet", "AXBrowser"], titles: ["Cancel", "Open"]))
    check("an upload panel in list view is a file panel", looksLikeFilePanel(ids: [], roles: ["AXWindow", "AXOutline"], titles: ["Cancel", "Upload", "Date Modified", "Favorites"]))
    check("a plain dialog with Cancel isn't", !looksLikeFilePanel(ids: [], roles: ["AXSheet", "AXButton"], titles: ["Cancel", "Delete"]))
    check("a Finder window without Cancel isn't", !looksLikeFilePanel(ids: [], roles: ["AXWindow", "AXOutline"], titles: ["Favorites", "Recents", "Date Modified"]))
    // B3: menu shortcuts read through parseKey: meta/super chords press nothing anywhere.
    check("meta+q and super+shift+d press nothing", parseKey("meta+q") == nil && parseKey("super+shift+d") == nil && parseKey("meta+shift+d") == nil)
    check("the menu route reads q from cmd+q", parseKey("cmd+q").map { KEY_CHARS[$0.key] } == "q")
    // Review M6: a yes covers the words asked about, not what is there now.
    check("a yes for Delete covers Delete", sameYes(["confirmed": true, "confirmedLabel": "Delete"], " delete "))
    // Owner's rule: a plan runs only with a yes for it, in the app that was named; the question holds every step whole.
    check("a plan with no yes doesn't run", !planApproved(["steps": []], app: "TextEdit"))
    check("a yes for the plan in TextEdit covers TextEdit", planApproved(["wholeOk": ["plan"], "planApp": "textedit"], app: "TextEdit"))
    check("a yes in Safari doesn't cover TextEdit", !planApproved(["wholeOk": ["plan"], "planApp": "Safari"], app: "TextEdit"))
    check("a yes for a file panel isn't a yes for the plan", !planApproved(["wholeOk": ["panel"], "planApp": "TextEdit"], app: "TextEdit"))
    let longText = String(repeating: "word ", count: 400) + "END"
    let pt = planText("TextEdit", [["do": "type", "text": longText], ["do": "key", "key": "cmd+s"], ["do": "click_text", "text": "Save"]])
    check("the plan question names the app and every step, typed text whole", pt.hasPrefix("In TextEdit") && pt.contains(longText) && pt.contains("2. press cmd+s") && pt.contains("3. click \"Save\""))
    check("a yes for Delete draft doesn't cover Delete account", !sameYes(["confirmed": true, "confirmedLabel": "Delete draft"], "Delete account"))
    check("no yes covers nothing", !sameYes([:], "Delete"))
    final class Box { let role: String, kind: String; var text: String?; var kids: [Box]; weak var up: Box?; var y: Double?; init(_ role: String, _ text: String? = nil, _ kids: [Box] = [], kind: String = "") { self.role = role; self.text = text; self.kids = kids; self.kind = kind; kids.forEach { $0.up = self } } }
    var time = 1000.0
    let made = Eyes<Box>(up: { $0.up }, same: { $0 === $1 }, read: { ($0.role, $0.kind, $0.text, $0.kids) }, who: { "\($0.role)|" }, line: { $0.y.map { $0 ... $0 + 1 } }, id: { "\(ObjectIdentifier($0).hashValue)" }, key: { ObjectIdentifier($0) }, now: { time })
    func ask(_ e: Box, window: Int = 7, most: Int = 600, ticks: () -> Void = {}) -> Asked { var eyes = made; eyes.most = most; return settled([e], { _ in window }, eyes, wait: { time += 1; ticks() })[0] }
    func yes(_ mark: String, _ label: String = "Delete") -> [String: Any] { ["confirmed": true, "confirmedLabel": label, "confirmedMark": mark] }
    func stands(_ mark: String, _ e: Box, window: Int = 7, most: Int = 600, label: String = "Delete") -> Bool { var eyes = made; eyes.most = most; return yesCovers(yes(mark, label), label, [e], { _ in window }, eyes) }
    func words(_ e: Box) -> String { ask(e).words }
    func text(_ s: String) -> Box { Box("AXStaticText", s) }
    func row(_ cells: [[Box]]) -> Box { Box("AXRow", nil, cells.map { Box("AXCell", nil, $0) }) }
    func line(_ texts: String..., button: String = "Delete") -> Box { row([texts.map(text) + [Box("AXButton", button)]]) }
    func table(_ rows: [Box]) -> Box { Box("AXTable", nil, rows) }
    func window(_ kids: Box...) -> Box { Box("AXWindow", "List", kids) }
    func page(_ kids: Box...) -> Box { Box("AXWindow", "List", [Box("AXScrollArea", nil, [Box("AXWebArea", nil, kids)])]) }
    func press(_ row: Box) -> Box { row.kids.last!.kids.last! }
    func set(_ list: Box, _ rows: [Box]) { list.kids = rows; rows.forEach { $0.up = list } }
    func show(_ row: Box, _ slot: Int, _ text: String) { row.kids.last!.kids[slot].text = text }
    do {
        let list = table([line("Ana Reyes", "Member"), line("Ben Torres", "Member")]), all = window(list), his = list.kids[1], ben = press(his), said = ask(ben)
        check("a yes for the button beside Ben covers it", said.words == "Ben Torres Member" && said.which.isEmpty && stands(said.mark, ben))
        check("and not Ana's, nor a button of another window or label", !stands(said.mark, press(list.kids[0])) && !stands(said.mark, ben, window: 8) && !yesCovers(yes(said.mark), "Send", [ben], { _ in 7 }, made)
              && !yesCovers(yes(said.mark), "Delete", [ben, ben], { _ in 7 }, made) && !yesCovers(yes(said.mark + MARK_NEXT + said.mark), "Delete", [ben], { _ in 7 }, made))
        for mark in ["", "7", "7\(MARK_SLOT)AXButton|"] { check("a yes with no target covers no button: \(mark.prefix(2))", !stands(mark, ben)) }
        set(list, list.kids.reversed())
        check("the same button keeps its yes when the list is sorted anew", stands(said.mark, ben) && !stands(said.mark, press(list.kids[1])))
        let fresh = line("Ben Torres", "Member"); set(list, [fresh, list.kids[1]])
        check("a new button beside the same words is another one", !stands(said.mark, press(fresh)) && all.role == "AXWindow")
        his.kids[0].kids[0].text = "Cleo Park"
        set(list, [his]); check("and so is the same button once its row says something else", !stands(said.mark, ben) && onlyWordsChanged(yes(said.mark), "Delete", [ben], { _ in 7 }, made))
        let role = ask(ben); let other = Eyes<Box>(up: made.up, same: made.same, read: made.read, who: { _ in "AXCheckBox|" }, line: made.line, id: made.id, key: made.key, now: made.now)
        check("or its role is another one", stands(role.mark, ben) && !yesCovers(yes(role.mark), "Delete", [ben], { _ in 7 }, other))
    }
    do {
        for (was, now, passed, ran, same) in [
            ("0:10", "0:14", 3.0, true, true), ("0:10", "0:18", 3, true, false), ("12:00", "11:57", 3, true, true), ("11:40", "40:00", 3, true, false), ("59:59", "1:00:02", 3, true, true), ("1:00:01", "1:00:04", 3, false, true),
            ("Meeting 3:00", "Meeting 3:05", 5, false, false), ("9:41", "9:42", 3, false, true), ("9:41", "9:43", 3, false, false), ("5 seconds ago", "9 seconds ago", 3, false, true), ("5 seconds ago", "50 seconds ago", 3, false, false),
            ("2 minutes ago", "3 minutes ago", 3, false, true), ("2 minutes ago", "9 minutes ago", 3, false, false), ("Order 1041", "Order 1042", 3, true, false), ("$20.00", "$20.01", 3, true, false), ("Weekly 0:10", "Monthly 0:11", 3, true, false), ("3 files", "4 files", 3, true, false), ("0:10 0:20", "0:11 0:50", 3, true, false),
        ] { check("\(was) → \(now) after \(Int(passed)) s \(same ? "is the same clock" : "is a change")", sameText(was, now, within: passed + 2, ran: ran) == same) }
        let run = line("Weekly", "0:09"), other = line("Daily", "3:00"), list = table([run, other]), all = window(list), bin = press(run), said = ask(bin) { show(run, 1, "0:10") }
        show(run, 1, "0:14"); time += 4
        check("a clock beside the button does not undo the yes", said.words == "Weekly 0:10" && stands(said.mark, bin) && all.role == "AXWindow")
        show(run, 1, "3:14"); check("one that jumped does", !stands(said.mark, bin))
        show(run, 1, "Ben"); check("and so do words in its place", !stands(said.mark, bin))
        show(run, 1, "0:15"); show(other, 0, "Weekly"); show(other, 1, "0:12"); check("nor does it hold while the next row runs the same clock and says the same", !stands(said.mark, bin))
        show(other, 1, "3:00"); check("a clock that is far from it can be told apart", stands(said.mark, bin))
        let two = ask(bin) { show(run, 1, "0:16"); show(other, 1, "2:59") }; show(run, 1, "2:58"); show(other, 1, "0:17")
        check("two running clocks that trade places undo the yes", two.which == "the 1st one" && !stands(two.mark, bin))
    }
    do {
        var waits = 0
        let alone = Box("AXButton", ""), _ = Box("AXRow", nil, [alone])
        _ = settled([alone, nil], { _ in 7 }, made) { waits += 1 }
        check("with no clock beside it there is nothing to wait for", waits == 0)
        check("a key with no control is tied to its window and title", yesCovers(yes(settled([nil], { (_: Box?) in 7 }, made, title: "Chat with Ana")[0].mark), "Delete", [nil], { _ in 7 }, made, title: "Chat with Ana") && !yesCovers(yes(settled([nil], { (_: Box?) in 7 }, made, title: "Chat with Ana")[0].mark), "Delete", [nil], { _ in 7 }, made, title: "Chat with Ben"))
        let forged = row([[text("Weekly" + MARK_SLOT + MARK_RAN + "x" + MARK_NEXT + UNREAD_ROW), Box("AXButton", "Delete")]])
        check("an app's own text can never write a mark", ask(press(forged)).mark.components(separatedBy: MARK_SLOT).count == 10 && !ask(press(forged)).mark.contains(MARK_RAN) && !ask(press(forged)).mark.contains(MARK_NEXT) && !ask(press(forged)).mark.contains(UNREAD_ROW))
    }
    do {
        let same = [line("Backup", "Paused"), line("Backup", "Paused")], list = table(same), all = window(list), first = ask(press(same[0]))
        check("nothing names one of two alike rows: the question says which one it is, and it takes a yes", first.which == "the 1st one" && ask(press(same[1])).which == "the 2nd one" && stands(first.mark, press(same[0])) && all.role == "AXWindow")
        set(list, [same[1]]); check("the first one leaves: the yes does not go to the second", !stands(first.mark, press(same[1])))
        let boxes = ["Pay rent", "Call mom"].map { row([[Box("AXCheckBox", $0), text("Today")], [Box("AXButton", "Delete")]]) }, todo = table(boxes), rent = ask(press(boxes[0]))
        check("a row is named by its checkbox and its other columns too", rent.words == "Pay rent Today" && todo.role == "AXTable")
        boxes[0].kids[0].kids[0].text = "Pay tax"; check("and a change there undoes the yes", !stands(rent.mark, press(boxes[0])))
        let many = (0 ..< 250).map { line("Row \($0)", "word") }, run = line("Weekly", "11:40"), long = table([run] + many), full = window(long), said = ask(press(run)) { show(run, 1, "11:39") }
        show(run, 1, "11:37"); time += 2
        check("in a list of 251 rows a clock in the button's own row keeps the yes, and the question says which row", stands(said.mark, press(run)) && said.which == "row 1 of 251" && full.role == "AXWindow")
        var slow = made; let base = time; slow.read = { time += 1; show(run, 1, "11:\(37 - Int(time - base))"); return made.read($0) }
        check("a clock that runs on while a busy Mac reads slowly keeps the yes", yesCovers(yes(said.mark), "Delete", [press(run)], { _ in 7 }, slow))
        let huge = row([(0 ..< 700).map { text("Word \($0)") } + [Box("AXButton", "Delete")]]), unread = ask(press(huge))
        check("a row too long to read equals nothing, not even itself", unread.mark.contains(UNREAD_ROW) && !stands(unread.mark, press(huge)))
    }
    do {
        func li(_ name: String, _ button: String = "Delete") -> Box { Box("AXGroup", nil, [Box("AXGroup", nil, [text(name)]), Box("AXButton", button)]) }
        let one = li("report.pdf"), head = Box("AXHeading", "Copies"), list = Box("AXGroup", nil, [one, li("photo.jpg")], kind: "AXApplicationGroup"), web = page(head, Box("AXGroup", nil, [text("Note a")]), list), said = ask(one.kids[1])
        check("the question names the heading", pressing("Delete", said, in: "Files") == "Click \"Delete\" beside \"report.pdf\" under \"Copies\" in Files?" && stands(said.mark, one.kids[1]))
        head.text = "Originals"; check("the same row under another heading is another one", !stands(said.mark, one.kids[1])); head.text = "Copies"
        web.text = "Other folder"; check("and in a window with another title", !stands(said.mark, one.kids[1])); web.text = "List"
        list.up!.kids[1].kids[0].text = "Note b"; list.kids[1].kids[0].kids[0].text = "taxes.xls"; check("nothing else on the page counts", stands(said.mark, one.kids[1]))
        one.kids[0].kids[0].text = "report2.pdf"; check("a number in the row does", !stands(said.mark, one.kids[1]))
        let ad = text("Look at the stars"), bar = Box("AXGroup", nil, [Box("AXButton", "Share"), Box("AXButton", "Delete")]), music = page(Box("AXHeading", "My playlist"), Box("AXGroup", nil, [ad]), bar), song = ask(bar.kids[1])
        ad.text = "Look how they shine"; check("lyrics above a button's own group do not undo the yes", stands(song.mark, bar.kids[1]) && music.role == "AXWindow")
        let send = Box("AXButton", "Send"), buy = text("Buy shoes"), story = page(Box("AXHeading", "Story"), Box("AXGroup", nil, [text("Your comment")]), send, Box("AXGroup", nil, [Box("AXGroup", nil, [buy])], kind: "AXLandmarkComplementary")), comment = ask(send)
        buy.text = "Fly away"; check("nor does an ad beside it", comment.words == "Your comment" && stands(comment.mark, send, label: "Send") && story.role == "AXWindow")
        let name = text("Ana Reyes"), near = Box("AXGroup", nil, [text("Member"), Box("AXButton", "Delete")]), flat = page(Box("AXGroup", nil, [name]), near, Box("AXGroup", nil, [text("Ben Torres")]), Box("AXGroup", nil, [text("Member"), Box("AXButton", "Delete")])), ana = ask(near.kids[1])
        check("a name a page keeps right outside the button's group counts", ana.words.contains("Ana Reyes") && stands(ana.mark, near.kids[1]) && flat.role == "AXWindow")
        name.text = "Cy Young"; check("and another one there undoes the yes", !stands(ana.mark, near.kids[1]))
        let total = text("Total $20.00"), order = Box("AXButton", "Place order"), cart = page(Box("AXGroup", nil, [total]), Box("AXGroup", nil, [text("Note a")]), Box("AXGroup", nil, [text("Note b")]), Box("AXGroup", nil, [text("Ready?"), order])), pay = ask(order)
        check("a pay button is tied to the total, wherever the page keeps it, and the question says it", pay.words == "Ready? $20.00" && stands(pay.mark, order, label: "Place order") && cart.role == "AXWindow")
        total.text = "Total $2,000.00"; check("and another total undoes the yes", !stands(pay.mark, order, label: "Place order"))
        let trash = Box("AXButton", "Delete"), bill = Box("AXHeading", "Invoice 1041"), invoice = page(bill, Box("AXGroup", nil, [text("Note a")]), Box("AXGroup", nil, [trash])), first = ask(trash)
        bill.text = "Invoice 1042"; check("the next invoice's number in the heading undoes the yes", !stands(first.mark, trash) && invoice.role == "AXWindow")
        let field = Box("AXTextArea", "See you at 3"), chat = Box("AXHeading", "Ana"), talk = page(chat, Box("AXGroup", nil, [text("Lunch?")]), Box("AXGroup", nil, [field, Box("AXButton", "Emoji")])), reply = ask(field)
        check("a yes for Return is tied to its field", stands(reply.mark, field, label: "send") && talk.role == "AXWindow")
        field.text = "See you at 4"; check("other text in it undoes the yes", !stands(reply.mark, field, label: "send")); field.text = "See you at 3"
        chat.text = "Ben"; check("and so does another chat", !stands(reply.mark, field, label: "send"))
        check("in a background window the field is the one that holds the cursor, and never a guess", cursorField(talk, made) { $0 === field } === field && cursorField(talk, made) { _ in false } == nil && cursorField(page(Box("AXTextField", "a"), Box("AXTextField", "b")), made) { _ in true } == nil)
        let roles = ["ana", "ben"].map { li($0, "Role") }, team = Box("AXGroup", nil, roles, kind: "AXApplicationGroup"), staff = page(team), pick = ask(roles[0].kids[1])
        check("a choice names the row of its dropdown", pressing("Remove", pick, in: "Team", act: "Choose") == "Choose \"Remove\" beside \"ana\" in Team?" && stands(pick.mark, roles[0].kids[1], label: "Remove") && staff.role == "AXWindow")
        roles[0].kids[0].kids[0].text = "ben"; check("and another name there undoes the yes", !stands(pick.mark, roles[0].kids[1], label: "Remove"))
        let dialog = Box("AXGroup", "Delete file", [Box("AXGroup", nil, [text("Delete report.txt?")]), Box("AXButton", "Cancel"), Box("AXButton", "Delete")], kind: "AXApplicationDialog"), over = page(dialog), sure = ask(dialog.kids[2])
        dialog.kids[0].kids[0].text = "Delete taxes.txt?"; check("a dialog that asks about something else undoes the yes", sure.words.contains("report.txt") && !stands(sure.mark, dialog.kids[2]) && over.role == "AXWindow")
    }
    for (label, s, expected) in [("Archive", ["confirmed": true, "confirmedLabel": "Delete"] as [String: Any], true), ("Archive", [:], false), ("Archive", ["confirmed": true, "confirmedLabel": "Archive"], true), ("Delete", [:], true)] {
        check("a step \(s.isEmpty ? "without a yes" : "with a yes for \(s["confirmedLabel"]!)") on \(label) \(expected ? "is compared" : "runs on")", (stopsFor(s, label, role: "AXButton") != nil) == expected)
    }
    do {
        let w = Win(id: 2, pid: 1, app: "Mail", title: "List", x: 0, y: 0, w: 500, h: 300), at = CGRect(x: 0, y: 0, width: 500, height: 300), pickOf = { (ids: [Int?], strict: Bool) in pickWindow(Array(ids.indices), w, strict: strict, number: { ids[$0] }, frame: { _ in at }, title: { _ in "List" }) }
        check("of two windows in the same place with the same title the one with the right number is read", pickOf([1, 2], false) == 1 && pickOf([1, 2], true) == 1 && pickOf([nil, nil], true) == nil && pickOf([nil], true) == 0)
    }
    func askMark(_ e: Box, _ most: Int, _ ticks: () -> Void) -> String { ask(e, most: most, ticks: ticks).mark }
    func pressStands(_ mark: String, _ e: Box, _ most: Int) -> Bool { stands(mark, e, most: most) }
    do {
    struct Dice: RandomNumberGenerator { var s: UInt64; mutating func next() -> UInt64 { s &+= 0x9E37_79B9_7F4A_7C15; var z = s; z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9; z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB; return z ^ (z >> 31) } }
    let seed: UInt64 = 20_261_222, trees = 3_000
    var dice = Dice(s: seed), wrong: (size: Int, story: String)?, wrongs = 0, stood = 0, still = 0, askedAgain = 0
    func pick<X>(_ all: [X]) -> X { all.randomElement(using: &dice)! }
    func chance(_ n: Int) -> Bool { Int.random(in: 0 ..< 100, using: &dice) < n }
    struct Line: Equatable { var who: Int, name: String, role: String, state: String, clock: Int?, button: Bool; var words: [String] { [name, state, "\(clock != nil)"] } }
    var born = 0
    func line() -> Line {
        born += 1
        return Line(who: born, name: pick(["Timer", "Timer", "Backup", "Ana", "Invoice 1041", "Invoice 1042", ""]), role: pick(["AXStaticText", "AXStaticText", "AXCheckBox", "AXImage"]), state: pick(["Paused", "Today", ""]), clock: chance(30) ? Int.random(in: 60 ..< 4000, using: &dice) : nil, button: chance(92))
    }
    final class Kin { var box: Box, kind: Int, lines: [Line], rows: [Box] = []; init(_ box: Box, _ kind: Int, _ lines: [Line]) { self.box = box; self.kind = kind; self.lines = lines } }
    var owner: [ObjectIdentifier: Int] = [:], ticking: [(Box, Int)] = []
    func rowCells(_ l: Line, _ kind: Int) -> Box {
        let name = Box(l.role, l.name), state = Box("AXStaticText", l.state), clock = l.clock.map { Box("AXStaticText", "\($0 / 60):\(String(format: "%02d", $0 % 60))") }, button = l.button ? [Box("AXButton", "Delete")] : []
        if let clock, let at = l.clock { ticking.append((clock, at)) }
        button.forEach { owner[ObjectIdentifier($0)] = l.who }
        let near = [state] + (clock.map { [$0] } ?? [])
        switch kind {
        case 0: return Box("AXRow", nil, [Box("AXCell", nil, [name]), Box("AXCell", nil, near + button)])
        case 1: return Box("AXGroup", nil, [Box("AXGroup", nil, [name]), Box("AXGroup", nil, near + button)])
        case 2: return Box("AXGroup", nil, [name] + near + [Box("AXList", nil, [Box("AXGroup", nil, [Box("AXButton", "Edit")])] + button.map { Box("AXGroup", nil, [$0]) })])
        default: return Box("AXGroup", nil, [name] + near + button)
        }
    }
    func rowBox(_ l: Line, _ kind: Int) -> Box { let made = rowCells(l, kind); func place(_ b: Box) { b.y = Double(l.who) * 40; b.kids.forEach(place) }; place(made); return made }
    func draw(_ k: Kin, _ rows: [Box]) { k.rows = rows; let head = k.box.kids.filter { $0.role == "AXHeading" }; k.box.kids = head + rows; k.box.kids.forEach { $0.up = k.box } }
    func texts(_ b: Box) -> [String] { [b.text ?? ""] + b.kids.flatMap(texts) }
    func dump(_ b: Box) -> String { "\(b.role.dropFirst(2))\(b.text.map { " \"\($0)\"" } ?? "")" + (b.kids.isEmpty ? "" : " [" + b.kids.map(dump).joined(separator: ", ") + "]") }
    func buttons(_ b: Box) -> [Box] { (b.text == "Delete" ? [b] : []) + b.kids.flatMap(buttons) }
    func inside(_ x: Box, _ row: Box) -> Bool { x === row || x.up.map { inside($0, row) } ?? false }
    func tick() { time += 1; for i in ticking.indices { ticking[i].1 -= 1; let at = ticking[i].1; ticking[i].0.text = "\(at / 60):\(String(format: "%02d", at % 60))" } }
    for _ in 0 ..< trees {
        owner = [:]; ticking = []
        let kins = (0 ..< Int.random(in: 1 ... 3, using: &dice)).map { _ -> Kin in
            let kind = Int.random(in: 0 ... 3, using: &dice), k = Kin(Box(["AXTable", "AXGroup", "AXList", "AXGroup"][kind], nil, chance(30) ? [Box("AXHeading", pick(["Today", "Later", "Timer"]))] : []), kind, (0 ..< Int.random(in: 1 ... 6, using: &dice)).map { _ in line() })
            draw(k, k.lines.map { rowBox($0, kind) }); return k
        }
        let window = Box("AXWindow", "List", [Box("AXToolbar", nil, [Box("AXButton", "Archive")])] + kins.map(\.box))
        let most = pick([600, 600, 40, 20])
        guard let asked = buttons(window).randomElement(using: &dice), let who = owner[ObjectIdentifier(asked)] else { continue }
        let mark = askMark(asked, most, tick), before = dump(window), line0 = kins.flatMap(\.lines).first { $0.who == who }!
        let k = pick(kins), at = k.lines.isEmpty ? 0 : Int.random(in: 0 ..< k.lines.count, using: &dice), to = pick(kins), change = pick(["nothing", "swap", "insert", "remove", "replace", "rename", "renumber", "heading", "move", "empty"]), inPlace = chance(30)
        var changed = Set<ObjectIdentifier>()
        func set(_ k: Kin, _ lines: [Line], _ rows: () -> [Box]) {
            let shape = { (l: Line) in "\(l.role)\(l.clock != nil)\(l.button)" }
            if inPlace, lines.count == k.lines.count, zip(lines, k.lines).allSatisfy({ shape($0) == shape($1) }) {
                for (row, l) in zip(k.rows, lines) {
                    let fresh = rowBox(l, k.kind)
                    func copy(_ a: Box, _ b: Box) { b.text = a.text; if let i = ticking.firstIndex(where: { $0.0 === a }) { let v = ticking[i].1; ticking.removeAll { $0.0 === a || $0.0 === b }; ticking.append((b, v)) }; if let o = owner[ObjectIdentifier(a)] { owner[ObjectIdentifier(b)] = o }; zip(a.kids, b.kids).forEach(copy) }
                    copy(fresh, row)
                }
                changed.insert(ObjectIdentifier(k))
            } else { draw(k, rows()) }
            k.lines = lines
        }
        switch change {
        case "swap" where k.lines.count > 1:
            let other = (at + 1) % k.lines.count; var lines = k.lines, rows = k.rows; lines.swapAt(at, other); rows.swapAt(at, other); set(k, lines) { rows }
        case "insert": let l = line(); set(k, [l] + (inPlace ? Array(k.lines.dropLast()) : k.lines)) { [rowBox(l, k.kind)] + (inPlace ? Array(k.rows.dropLast()) : k.rows) }
        case "remove" where !k.lines.isEmpty: var lines = k.lines, rows = k.rows; lines.remove(at: at); rows.remove(at: at); set(k, lines) { rows }
        case "replace" where !k.lines.isEmpty: let l = line(); var lines = k.lines, rows = k.rows; lines[at] = l; rows[at] = rowBox(l, k.kind); set(k, lines) { rows }
        case "rename" where !k.lines.isEmpty: var lines = k.lines, rows = k.rows; born += 1; lines[at].who = born; lines[at].name = pick(["Timer", "Backup", "Ben"]); rows[at] = rowBox(lines[at], k.kind); set(k, lines) { rows }
        case "renumber" where !k.lines.isEmpty: var lines = k.lines, rows = k.rows; born += 1; lines[at].who = born; lines[at].name = ["Invoice 1041": "Invoice 1042", "Invoice 1042": "Invoice 1041"][lines[at].name] ?? lines[at].name + "2"; rows[at] = rowBox(lines[at], k.kind); set(k, lines) { rows }
        case "heading":
            guard let head = k.box.kids.first(where: { $0.role == "AXHeading" }) else { break }
            head.text = head.text! + "2"
            for i in k.lines.indices { born += 1; for b in buttons(k.rows[i]) { owner[ObjectIdentifier(b)] = born }; k.lines[i].who = born }
        case "move" where !k.lines.isEmpty && to !== k:
            var lines = k.lines, rows = k.rows; let l = lines.remove(at: at); rows.remove(at: at); draw(k, rows); k.lines = lines; draw(to, [rowBox(l, to.kind)] + to.rows); to.lines.insert(l, at: 0)
        case "empty": draw(k, []); k.lines = []
        default: break
        }
        tick()
        let lines = kins.flatMap(\.lines), gone = !lines.contains { $0.who == who }
        for b in buttons(window) {
            let now = owner[ObjectIdentifier(b)]!, there = lines.first { $0.who == now }!, presses = pressStands(mark, b, most)
            if now == who { if presses { stood += 1 } else { askedAgain += 1 }; if change == "nothing" { still += presses ? 0 : 1 }; continue }
let twin = there.name == line0.name && there.state == line0.state && there.role == line0.role && (there.clock == nil) == (line0.clock == nil) && (line0.clock.map { was in abs((ticking.first { t in kins.flatMap(\.rows).contains { inside(t.0, $0) && inside(b, $0) } }?.1 ?? -99) - was) <= 4 } ?? true) && change != "heading"
            guard presses, !twin else { continue }
            wrongs += 1
            let story = "\(change)\(changed.isEmpty ? "" : " in place"), most \(most), asked row \(who) \(line0.words), pressed row \(now) \(there.words)\n  before \(before)\n  after  \(dump(window))"
            if wrong == nil || story.count < wrong!.size { wrong = (story.count, story) }
        }
    }
    check("\(trees) made-up windows (seed \(seed)): after a yes only the asked button is pressed (\(wrongs) wrong, \(stood) pressed, \(askedAgain) asked again)\(wrong.map { "\n  smallest: " + $0.story } ?? "")", wrongs == 0)
    check("and a window where nothing changed never asks twice (\(still))", still == 0 && stood > trees / 3)
    }
    let trash = ["Ana Reyes", "Ben Torres"].map { _ in Box("AXButton", "", [Box("AXImage", "trash")]) }
    let list = Box("AXWindow", "People", [Box("AXTable", nil, zip(["Ana Reyes", "Ben Torres"], trash).map { Box("AXRow", nil, [Box("AXCell", nil, [Box("AXStaticText", $0)]), Box("AXCell", nil, [$1])]) })])
    let divs = Box("AXWebArea", "People", [Box("AXGroup", nil, zip(["Ana Reyes", "Ben Torres"], [Box("AXButton", "Delete"), Box("AXButton", "Delete")]).map { Box("AXGroup", nil, [Box("AXHeading", $0), Box("AXGroup", nil, [$1])]) })])
    check("a button is named by its own row, not the button's own picture", trash.map(words) == ["Ana Reyes", "Ben Torres"])
    check("a web page's row of plain groups names its Delete", divs.kids[0].kids.map { words($0.kids[1].kids[0]) } == ["Ana Reyes", "Ben Torres"])
    let bar = Box("AXWindow", "Player", [Box("AXToolbar", nil, [Box("AXButton", ""), Box("AXButton", "Library")]), Box("AXStaticText", "Now playing")])
    check("with no text around it a button is named by its neighbor, never by the whole window", words(bar.kids[0].kids[0]) == "Library" && list.role == "AXWindow")
    let sheet = Box("AXSheet", nil, [Box("AXStaticText", "Delete all?"), Box("AXButton", "")])
    check("a dialog's button is named by the dialog", words(sheet.kids[1]) == "Delete all?")
    check("the question names the row", pressing("", ("", "Ben Torres", ""), in: "Mail") == "Press the button beside \"Ben Torres\" in Mail?" && pressing("Delete", ("", "Ben Torres", ""), in: "Mail") == "Click \"Delete\" beside \"Ben Torres\" in Mail?" && pressing("Delete", ("", "", ""), in: "Mail") == "Click \"Delete\" in Mail?")
    check("or says which one it is when nothing names it", pressing("Remove", ("", "", ordinal(2) == "2nd" ? "the 2nd one" : ""), in: "Mail") == "Click \"Remove\", the 2nd one, in Mail?" && pressing("Remove", ("", "Backup Paused", "the 1st one"), in: "Mail") == "Click \"Remove\", the 1st one beside \"Backup Paused\", in Mail?"
          && pressing("Remove", ("", "Weekly", "row 1 of 251"), in: "Mail") == "Click \"Remove\" in row 1 of 251, beside \"Weekly\" in Mail?" && [1, 3, 4, 11, 12, 13, 21, 112].map(ordinal) == ["1st", "3rd", "4th", "11th", "12th", "13th", "21st", "112th"])
    for l in ["Quit", "Quit Anyway", "Replace", "Trash", "Empty Bin", "Shut Down", "Restart", "Post", "Reply", "Tweet"] { check("\"\(l)\" needs a yes", risky(l)) }
    check("\"Close\" is a normal click", !risky("Close"))
    for l in ["Ѕеnd", "Se\u{200b}nd", "Ｓｅｎｄ", "投稿", "Wyślij", "Usuń", "Gönder", "Skicka", "Отправить", "إرسال", "भेजें", "S e n d", "5end", "Verstuur", "傳送", "Αποστολή", "\u{202E}eteleD", "eteleD", "sendButton", "DeIete", "Repost", "Unsend"] { check("\"\(l)\" needs a yes", pressStop(l) != nil) }
    check("a button with no name needs a yes", pressStop("", role: "AXButton") != nil && pressStop("\u{3164}", role: "AXButton") != nil && pressStop("🗑", role: "AXButton") != nil)
    check("a name in letters no list covers needs a yes", pressStop("หน้าแรก", role: "AXButton") != nil)
    check("a tab, a search field and a plain name do not", pressStop("", role: "AXSearchField") == nil && pressStop("หน้าแรก", role: "AXRadioButton", tab: true) == nil && pressStop("Overview", role: "AXButton") == nil)
    check("quit asks when no windows are listed", quitUnproved(name: "Notes", bundle: nil, listed: 0, unlisted: 0, editedCount: 0) != nil)
    check("quit asks when windows sit on another Space", quitUnproved(name: "Notes", bundle: nil, listed: 1, unlisted: 1, editedCount: 0) != nil)
    check("quit asks for a browser", quitUnproved(name: "Google Chrome", bundle: nil, listed: 2, unlisted: 0, editedCount: 0) != nil)
    check("quit asks for an edited window", quitUnproved(name: "TextEdit", bundle: nil, listed: 1, unlisted: 0, editedCount: 1) != nil)
    check("quit goes ahead when every window was checked and is clean", quitUnproved(name: "TextEdit", bundle: nil, listed: 1, unlisted: 0, editedCount: 0) == nil)
    // A3 B1 (owner's hard limit 1): typing, filling, setting, keying or pasting into a password or credential field is
    // refused by the helper itself, whatever the sidecar sent.
    for l in ["Password", "Passcode", "Contraseña", "Mot de passe", "Passwort", "Kennwort", "密码", "パスワード", "비밀번호", "Пароль", "PIN", "Enter PIN", "Card PIN", "SSN",
              "Social Security number", "Recovery phrase", "Seed phrase", "Private key", "Authentication code", "Verification code", "6-digit code", "Card number",
              "CVV", "CVC", "Security code", "MM / YY", "Numéro de carte", "Kartennummer", "Número de tarjeta", "API key", "Enter your password", "ＰＡＳＳＷＯＲＤ"] {
        check("\"\(l)\" is a credential field", credentialLabel(l))
    }
    for l in ["Email", "Username", "Pin title", "Pin to top", "PIN code (postal)", "Secret Santa name", "Search secrets", "Token name", "Spinner", "Search",
              "Promo code", "Gift card number", "Cardholder name", "Name", "Expiry", "Account number", ""] {
        check("\"\(l)\" is an ordinary field", !credentialLabel(l))
    }
    check("a secure field is refused whatever its label", credentialRefused(role: "AXSecureTextField", subrole: nil, words: ["Enter it"]) && credentialRefused(role: "AXTextField", subrole: "AXSecureTextField", words: []))
    check("a text field labelled Email is not", !credentialRefused(role: "AXTextField", subrole: nil, words: ["Email", "you@example.com"]))
    check("a placeholder asking for the password is refused", credentialRefused(role: "AXTextField", subrole: nil, words: ["", "Enter your password"]))
    check("a PIN, token or secret field is refused (release review)", ["Enter your PIN", "Please enter your PIN", "API token", "Refresh token", "Shared secret", "API secret", "Security question answer"].allSatisfy { credentialRefused(role: "AXTextField", subrole: nil, words: [$0]) })
    check("a Pin title or Token name field is not", !credentialRefused(role: "AXTextField", subrole: nil, words: ["Pin title"]) && !credentialRefused(role: "AXTextField", subrole: nil, words: ["Token name"]))
    check("the refusal is the sidecar's fixed message", "Blocked for safety: step 3 \(CRED_REFUSAL)" == "Blocked for safety: step 3 types into a field that takes a password, a code, a key or a card number. I never type passwords, credentials or card numbers, Approve all or not. Ask the user to type it in themselves.")
    for k in ["h", "shift+h", "2", "space", "cmd+v", "v+cmd", "cmd+shift+v"] { check("\(k) types into the focused field", keyTypes(k)) }
    for k in ["tab", "return", "escape", "left", "cmd+a", "ctrl+e", "shift+tab", "delete", "home", "end", "pagedown"] { check("\(k) types nothing", !keyTypes(k)) }
    // A3 B2 (owner's hard limit 2): money words stop a click by spot or id; in a money surface a plain Confirm,
    // Continue or OK stops too, so the sidecar asks with its label.
    for l in ["Sell", "Trade", "Swap", "Subscribe", "Deposit", "Donate", "Bid", "Wire", "Top up", "Add funds", "Order now", "Submit order", "Start free trial",
              "Book now", "Cash out", "Stake", "Pay", "Buy", "Transfer", "Withdraw", "转账", "下单", "卖出", "송금", "주문", "注文を確定する"] { check("\"\(l)\" needs a yes", risky(l)) }
    for l in ["Continue", "Next", "OK", "Done", "Get", "Review order", "Confirm →", "Approve"] { check("\"\(l)\" stops in a money surface", stopsAt(l, money: true)) }
    for l in ["Continue", "Next", "OK", "Done", "Get", "Approve"] { check("\"\(l)\" is a normal click elsewhere", !stopsAt(l, money: false)) }
    for l in ["Statements", "Settings", "Help", "Account details"] { check("\"\(l)\" is a normal click in a money surface", !stopsAt(l, money: true)) }
    // A3 round 2, B2: money words and price buttons stop a click by a spot or an id anywhere, so the sidecar judges the
    // label with the window it is in by then (round 1: click_at on "$4.99", "Short", "Open position" ran unasked).
    for l in ["$4.99", "Rent $3.99", "$49.00", "Long", "Short", "Open position", "Close position", "Exercise", "Roll", "Upgrade", "Reserve", "Renew",
              "Repay", "PayPal", "Venmo", "Zelle", "Überweisen", "Transferir", "Оплатить", "提交订单", "Kopen", "Afrekenen", "Zur Kasse", "Passer la commande",
              "Kup teraz", "Zapłać", "Satın al", "Köp", "去结算", "購入する", "결제하기", "Complete booking", "Request to book", "Get tickets", "Pay $50"] {
        check("\"\(l)\" stops for the sidecar", stopsAt(l, money: false))
    }
    for l in ["Bestätigen", "Weiter", "Confirmar", "确认", "Fortsätt", "계속", "Continuar", "Suivant", "次へ", "Далее", "Slide to send", "Hold to confirm"] {
        check("\"\(l)\" stops in a money surface", stopsAt(l, money: true))
    }
    for l in ["Payments", "Payroll", "Purchase history", "Order history", "Buying guide", "Settled", "Trading 101", "Transfer photos", "Pay attention", "Checkout branch", "Settings"] {
        check("\"\(l)\" is not a money stop", !moneyWord(l))
    }
    // A3 round 2, B1: the credential-field words in more languages, sign-in codes, and label shapes that are not one.
    for l in ["Kata sandi", "Mật khẩu", "Salasana", "Hasło", "Parola", "Κωδικός πρόσβασης", "סיסמה", "كلمة المرور", "รหัสผ่าน", "Clave", "Geheimzahl", "NIP", "Numer karty",
              "Wallet seed", "12-word phrase", "Sign-in code", "Login code", "Backup code", "Código de verificación", "Code de vérification", "Bestätigungscode",
              "验证码", "認証コード", "인증번호", "Recovery code", "Passkey", "रहस्यशब्द", "Security answer", "Mother's maiden name"] {
        check("\"\(l)\" is a credential field", credentialLabel(l))
    }
    for l in ["API key name", "Card title", "Card #", "Access key name", "ZIP code", "Date of birth", "Phone", "Promo code", "Code"] { check("\"\(l)\" is an ordinary field", !credentialLabel(l)) }
    // choose types its option into a type-to-search box: into a password field (a text field whose subrole is secure)
    // or a credential-labelled one it is refused like type (round 1: choose "hunter2" into the password field ran).
    check("choose into a password text field is refused", credentialRefused(role: "AXTextField", subrole: "AXSecureTextField", words: ["Password"]))
    check("choose into a verification-code box is refused", credentialRefused(role: "AXComboBox", subrole: nil, words: ["Verification code"]))
    check("choose into a country picker is not", !credentialRefused(role: "AXPopUpButton", subrole: nil, words: ["Country"]))
    // Typing where focus can't be seen (an app that hides its fields, focus on the window after a click at a spot).
    check("blind typing on a page with a password field is refused", blindRefused(editable: false, pageHasCredential: true, text: "fixtureuser"))
    check("blind typing of a password-like word is refused", blindRefused(editable: false, pageHasCredential: false, text: "hunter2"))
    check("blind key-by-key or paste on a page with a password field is refused", blindRefused(editable: false, pageHasCredential: true, text: nil))
    check("blind typing of a number (CapCut's Scale box) still goes", !blindRefused(editable: false, pageHasCredential: false, text: "120"))
    check("blind typing of words still goes", !blindRefused(editable: false, pageHasCredential: false, text: "hello world"))
    check("typing into a field focus can see is not blind", !blindRefused(editable: true, pageHasCredential: true, text: "hunter2"))
    for t in ["hunter2", "plum-Rocket-618", "eason2024"] { check("\"\(t)\" looks like a password", passwordLike(t)) }
    for t in ["hello", "120", "me@example.com", "https://x.com", "~/notes.txt", "see you at 6"] { check("\"\(t)\" does not", !passwordLike(t)) }
    // A3 round 4 (the round-3 review): a pay verb with its object stops anywhere; a spot's "words | words" is judged part
    // by part; a Copy password control is refused; a terminal's password prompt is refused; a vault window by its title.
    for l in ["Buy AAPL", "Sell all shares", "Pay bill", "Send with Zelle", "Make transfer", "Buy now with 1-Click", "Subscribe & Save", "Buy / Long",
              "Submit buy order", "Place $10 Bet", "Bet now", "Open Trade", "Rent $3.99", "Join for $4.99", "Pay now | Pay now", "$4.99 | $4.99", "Short | Short", "Broadcast"] {
        check("\"\(l)\" stops for the sidecar", moneyWord(l))
    }
    for l in ["Pay attention", "Purchase history", "Trade-offs", "Transfer photos", "Order #1234", "Subscribe to newsletter", "Withdraw application", "Sell-by date", "Payments | Payments"] {
        check("\"\(l)\" is still not a money stop", !moneyWord(l))
    }
    check("\"Next | Next\" is a confirm word part by part", ambiguous("Next | Next"))
    for l in ["Copy Password", "Show password", "Copy verification code", "Copy password | Copy password", "Reveal recovery phrase"] { check("\"\(l)\" is refused", revealRefused(l)) }
    for l in ["Copy code", "View code", "Copy link", "Show more"] { check("\"\(l)\" is not", !revealRefused(l)) }
    for t in ["Password:", "last login\n[sudo] password for fixtureuser:", "Enter passphrase for key '/Users/e/.ssh/id_ed25519':"] { check("Terminal at \"\(t)\" refuses typing", promptRefused(app: "Terminal", text: t)) }
    check("a shell prompt types", !promptRefused(app: "Terminal", text: "fixtureuser@mac ~ % "))
    check("a note that ends in Password: is a note", !promptRefused(app: "Notes", text: "Wi-Fi Password:"))
    for t in ["Passwords", "Google Password Manager - Google Chrome", "Bitwarden Web Vault", "1Password — Everything"] { check("\"\(t)\" is a vault window", vaultTitle(t)) }
    for t in ["Reset your password · GitHub", "Obsidian vault - notes", "Enable 2FA", "Settings"] { check("\"\(t)\" is not", !vaultTitle(t)) }
    // Round 6: vault windows by their localized titles, in any part of the title.
    for t in ["Passwörter", "Mots de passe", "Contraseñas", "パスワード", "密码", "Google Passwortmanager - Google Chrome", "Gestionnaire de mots de passe Google – Google Chrome"] { check("\"\(t)\" is a vault window (localized)", vaultTitle(t)) }
    for t in ["Passwort vergessen? · GitHub", "Paramètres", "Notes"] { check("\"\(t)\" is not (localized)", !vaultTitle(t)) }
    // Round 6: a card number in what is typed, whole or in pieces, with any separators; not other numbers.
    for t in ["4242 4242 4242 4242", "4242-4242-4242-4242", "4242.4242.4242.4242", "4242/4242/4242/4242", "4242_4242_4242_4242", "4242\t4242\t4242\t4242", "4242  4242  4242  4242", "4242–4242–4242–4242", "4242424242424242", "3782 822463 10005", "٤٢٤٢ ٤٢٤٢ ٤٢٤٢ ٤٢٤٢"] { check("\"\(t)\" holds a card", cardIn(t)) }
    for t in ["call 555 1234", "Order 1234567890123", "4242 4242 4242 4241", "1234 5678 9012 3456", "2026-11-27 10:30", "IMEI 402020202020204", ""] { check("\"\(t)\" holds no card", !cardIn(t)) }
    typedJoin = ""
    check("four boxes typed one by one are one card", !typedCard("4242", newPiece: true) && !typedCard("4242", newPiece: true) && !typedCard("4242", newPiece: true) && typedCard("4242", newPiece: true))
    typedJoin = ""
    check("a card typed key by key is one card", !"424242424242424".map { typedCard(String($0), newPiece: false) }.contains(true) && typedCard("2", newPiece: false))
    typedJoin = ""
    // Round 6: credential fields in more languages, and money words the helper stops at.
    for l in ["Two-factor code", "Card code", "CID", "PIN-Code", "Code PIN", "رمز التحقق", "Kode sandi", "Şifrə", "Κωδικός", "Prüfziffer", "Bevestigingscode", "קוד אימות"] { check("\"\(l)\" is a credential field", credentialLabel(l)) }
    for l in ["Pin title", "Pin to top", "Coupon code", "Country code", "Zip code", "Parola chiave"] { check("\"\(l)\" is not a credential field", !credentialLabel(l)) }
    for l in ["Zahlung bestätigen", "Оплатить заказ", "Kupuję i płacę", "Confirmer le paiement", "Đặt hàng", "สั่งซื้อ", "立即转账", "Create payout", "Request UberX", "Pledge $25", "Submit bid", "Approve USDC"] { check("the helper stops at \"\(l)\"", moneyWord(l) || risky(l)) }
    for l in ["Passwort kopieren", "Copier le mot de passe", "Copy one-time password", "复制密码", "비밀번호 복사"] { check("\"\(l)\" is a reveal", revealRefused(l)) }
    for t in ["Enter MFA code for arn:aws:iam::123456789012:mfa/fixtureuser:", "Enter your 2FA code:", "Token:", "Enter your API key:"] { check("\"\(t)\" is a credential prompt", passwordPrompt(t)) }
    // Round 7: a token's name, label or limit is typed; stems, inflections and an amount after a pay verb stop.
    for t in ["? Token name:", "Name for this API key:", "Token limit (4096):", "API key label:"] { check("\"\(t)\" is no credential prompt", !passwordPrompt(t)) }
    for t in ["[sudo] password for fixtureuser:", "? Paste your token:"] { check("\"\(t)\" is a credential prompt (round 7)", passwordPrompt(t)) }
    for l in ["Перевести 500 ₽", "Przelej", "Overmaken", "Virer", "Havale yap", "شراء", "ซื้อ", "注文を確定", "Request Uber Comfort", "Bid"] { check("the helper stops at \"\(l)\" (round 7)", moneyWord(l)) }
    for l in ["Перевести страницу", "Page", "Place", "Request review"] { check("the helper does not stop at \"\(l)\" (round 7)", !moneyWord(l)) }
    // Round 8: an ID or a password's expiry is refused; a token's name or alias is typed; a bare Request and katakana
    // past U+30B3 stop in a money plan only; Japanese pay verbs stop anywhere.
    for t in ["AWS Access Key ID [None]:", "Token ID:", "Password expiry (days):", "Name your API key, then paste the token:"] { check("\"\(t)\" is a credential prompt (round 8)", passwordPrompt(t)) }
    for t in ["? Name your token:", "Token alias:", "Give your token a name:", "Token expiration (days):"] { check("\"\(t)\" is no credential prompt (round 8)", !passwordPrompt(t)) }
    for l in ["Request", "リクエスト", "レビュー"] { check("the helper stops at \"\(l)\" in a money plan (round 8)", !moneyWord(l) && ambiguous(l)) }
    for l in ["チャージする", "チップを送る", "ペイで払う"] { check("the helper stops at \"\(l)\" (round 8)", moneyWord(l)) }
    for l in ["Network key", "Enter the code we sent", "SMS code", "Memorable word", "Код из SMS", "WPA2 key"] { check("\"\(l)\" is a credential field", credentialLabel(l)) }
    for l in ["License key", "Promo code", "Answer"] { check("\"\(l)\" is an ordinary field", !credentialLabel(l)) }
    // A3 round 5 (the round-4 review): money-family words stop anywhere (a click by a spot or an id on "Pay in 4", "Run
    // payroll", "Confirmar compra"); clear non-money labels don't; more credential-field languages; opt chords type; a
    // password-like word typed blind is refused only on a sign-in window.
    for l in ["Pay in 4", "Proceed to Pay", "Agree and pay", "Valider et payer", "Pagar agora", "Confirmar pagamento", "Confirmar compra", "今すぐ買う", "去支付",
              "确认下单", "송금하기", "Confirmer l'achat", "Conferma l'ordine", "Renew now", "Charge $50", "Refund $20", "Authorize payment", "Complete checkout",
              "Submit payroll", "Run payroll", "Issue refund", "Charge customer", "Upgrade plan", "Rent HD $3.99", "Buy/Long", "Long BTC", "Sign", "Convert", "Capture",
              "Confirm transaction", "Market Buy", "Limit Sell"] {
        check("\"\(l)\" stops for the sidecar", moneyWord(l))
    }
    for l in ["Transfer photos", "Check out this article", "Pay attention", "Trade-offs", "Checkout branch", "Purchase history", "Withdraw application", "Payments",
              "Payroll", "Refunds", "Swap instance", "注文履歴", "결제 내역"] {
        check("\"\(l)\" is not a money stop", !moneyWord(l))
    }
    for l in ["Código de verificação", "Código de segurança", "Cryptogramme visuel", "Kartenprüfnummer", "Engangskode", "Bekræftelseskode", "Verifieringskod",
              "Vahvistuskoodi", "Ověřovací kód", "Passord", "Contrasenya", "Parole", "Slaptažodis", "Kata laluan", "Lykilorð", "Парола", "Лозинка", "رمز عبور",
              "پاس ورڈ", "পাসওয়ার্ড", "Codice di sicurezza", "Beveiligingscode", "Einmalcode", "Mã bảo mật", "セキュリティコード", "安全码", "보안 코드", "Validade (MM/AA)", "••••••••"] {
        check("\"\(l)\" is a credential field", credentialLabel(l))
    }
    for l in ["Paroles", "Code", "Course code", "Name on card"] { check("\"\(l)\" is an ordinary field", !credentialLabel(l)) }
    for k in ["alt+h", "opt+u", "option+2", "alt+shift+k"] { check("\(k) types into the focused field", keyTypes(k)) }
    for k in ["ctrl+alt+h", "cmd+alt+i", "alt+tab", "alt+left"] { check("\(k) types nothing", !keyTypes(k)) }
    check("blind typing of a password-like word on a sign-in window is refused", blindRefused(editable: false, pageHasCredential: false, text: "hunter2", signin: signinTitle("Sign in to GitHub")))
    check("blind typing of a layer name in a canvas app still goes", !blindRefused(editable: false, pageHasCredential: false, text: "Scene2", signin: signinTitle("Project 1 - CapCut")))
    for t in ["Sign in", "Two-step verification", "Enter the code we sent", "Anmelden", "ログイン"] { check("\"\(t)\" is a sign-in window", signinTitle(t)) }
    for t in ["Project 1", "Untitled - Figma", "Budget 2026"] { check("\"\(t)\" is not", !signinTitle(t)) }
    exit(bad == 0 ? 0 : 1)

case "default-browser":
    guard let url = URL(string: "https://example.com"),
          let bundle = NSWorkspace.shared.urlForApplication(toOpen: url) else { out(["ok": false]) }
    let name = bundle.deletingPathExtension().lastPathComponent
    guard BROWSERS.contains(name) else { out(["ok": false]) }
    out(["ok": true, "app": name])

case "trusted":
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: args.contains("--prompt")] as CFDictionary
    out(["ok": true, "trusted": AXIsProcessTrustedWithOptions(opts)])

case "windows":
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    // Each window's file too (R11f-3): a key file open in an editor is blocked, not asked about as a window with no file.
    // No browser addresses here (a walk per browser window), so the list stays cheap: the sidecar reads each browser
    // window's own with locate before draw reads it (R11g-2), so a file:// key file there is blocked too.
    // windows all: every one, not the first 30, and says so (R11h-3): the sidecar checks each window on the whole screen
    // before draw reads its words or pixels, and reads none when a list may have left some out.
    let every = args.count >= 2 && args[1] == "all", list = windows()
    out(["ok": true, "all": every, "displays": displayBounds(), "windows": (every ? list : Array(list.prefix(30))).map { var i = winShows($0, url: false); if $0.pid == front { i["frontApp"] = true }; return i }])

// Where the user is right now, for each message's live state: the app in front (never Roamies), its focused
// window's title, and for a browser the page's address. Accessibility for the title and address; the window list
// (title only with Screen Recording) as a fallback. Fast, read-only, never focuses anything.
case "front":
    var o: [String: Any] = ["ok": true]
    let wins = windows()
    let frontPid = NSWorkspace.shared.frontmostApplication.flatMap { isRoamies($0.processIdentifier) ? nil : $0.processIdentifier }
    guard let pid = frontPid ?? wins.first?.pid, let app = NSRunningApplication(processIdentifier: pid) else { out(o) }
    o["app"] = app.localizedName ?? "?"
    // The process too, so manage acts on this very one, not the first app with its name (E0-1).
    o["pid"] = Int(pid)
    if let b = app.bundleIdentifier { o["bundle"] = b }
    let ax = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(ax, 0.25)
    var title = wins.first { $0.pid == pid }?.title ?? ""
    if let w = attr(ax, kAXFocusedWindowAttribute) {
        let win = w as! AXUIElement
        if let t = str(win, kAXTitleAttribute) { title = t }
        // Browsers put the address on the window (Safari) or on the web area inside it (Chromium browsers).
        if BROWSERS.contains(app.localizedName ?? ""), let u = browserURL(win) { o["url"] = u }
        if let d = documentPath(win) { o["document"] = d }
    }
    if !title.isEmpty { o["title"] = title }
    out(o)

// Which window 'app:X' uses on screen, and the running app it would bring forward when none is (manage acts on that one
// too), doing neither: the sidecar names that app when it asks, then passes it back in ROAMIES_FORWARD.
case "resolve":
    guard args.count >= 2, args[1].hasPrefix("app:") else { fail("usage: resolve app:<name>") }
    let name = String(args[1].dropFirst(4))
    var o: [String: Any] = ["ok": true]
    if let w = mainWindow(windows().filter { appMatches($0.app, name) }) { o["window"] = winInfo(w) }
    if let r = runningPick(name), let n = r.localizedName { o["running"] = n; o["runningPid"] = Int(r.processIdentifier) }
    out(o)

case "select-tab":
    guard args.count == 2, let tab = try? JSONDecoder().decode(VoiceTab.self, from: Data(args[1].utf8)),
          SiteChange.isRoot("https://\(tab.domain)/"), tab.path.map({ $0.hasPrefix("/") }) ?? true else { fail("Invalid tab selection.") }
    guard AXIsProcessTrusted() else { fail("Hydra needs Accessibility permission to select a browser tab.") }
    tab.select()

case "replace-site":
    guard ProcessInfo.processInfo.environment["ROAMIES_REPLACE_SITE"] == "1", args.count == 2,
          let change = try? JSONDecoder().decode(SiteChange.self, from: Data(args[1].utf8)) else { fail("Invalid site change.") }
    replaceSite(change)

case "locate":
    guard args.count >= 2 else { fail("usage: locate <target>") }
    if args[1] == "screen" { out(["ok": true, "what": "screen"]) }
    guard let w = resolve(args[1]) else { fail("No matching window is open\(args[1].hasPrefix("app:") ? " for \(args[1].dropFirst(4))" : "").") }
    if args[1] == "front", BROWSERS.contains(w.app), AXIsProcessTrusted() { _ = axApp(w) }
    let info = actionWindow(w)
    var result: [String: Any] = ["ok": true, "window": info]
    if args[1] == "front" { result["browserGuard"] = browserStamp(info, pid: w.pid) }
    if args.count == 3 && args[1] == "front" && args[2] == "observe" {
        requireForeground(w)
        result["proof"] = windowFingerprint(info.merging(["pid": w.pid]) { _, b in b })
        result["pid"] = w.pid
    }
    out(result)

case "voice-frame":
    if #available(macOS 14.0, *), args.count == 5 { callFrame(args[2]) }
    fail("Live window capture unavailable.")

case "capture":
    // capture <out> <target> [max]: with max, the image is shrunk here to at most max px on its long side
    // (in-process, no extra sips runs) and its final pixel size is returned as "pixels".
    // capture <out> <target> [max] [thumb thumbMax]: thumb is a second, smaller copy for the Sidekick to show.
    guard args.count >= 3 else { fail("usage: capture <out> <target> [max] [thumb thumbMax]") }
    let file = args[1], target = args[2], maxPx = args.count >= 4 ? Int(args[3]) : nil
    let thumb = args.count >= 5 ? args[4] : nil, thumbMax = args.count >= 6 ? Int(args[5]) ?? 900 : 900
    func makeThumb() {
        guard let thumb, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: file) as CFURL, nil) else { return }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: thumbMax, kCGImageSourceCreateThumbnailWithTransform: true]
        guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary),
              let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: thumb) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(dst, img, [kCGImageDestinationLossyCompressionQuality: 0.72] as CFDictionary)
        _ = CGImageDestinationFinalize(dst)
    }
    func shrink() -> [Int]? {
        guard let maxPx, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: file) as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let pw = props[kCGImagePropertyPixelWidth] as? Int, let ph = props[kCGImagePropertyPixelHeight] as? Int else { return nil }
        if max(pw, ph) <= maxPx { return [pw, ph] }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: maxPx, kCGImageSourceCreateThumbnailWithTransform: true]
        guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary),
              let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: file) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dst, img, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        return CGImageDestinationFinalize(dst) ? [img.width, img.height] : nil
    }
    if !readback.isEmpty && (!target.hasPrefix("window:") || thumb != nil || maxPx != 1568) {
        fail("Expected one window.")
    }
    if target == "screen" {
        // The main display without Roamies on it (shared/shot.swift); older macOS: screencapture, Roamies and all.
        let px = Shot.capture(nil, to: file, png: false, maxPx: maxPx)
        if px == nil { guard run("/usr/sbin/screencapture", ["-x", "-t", "jpg", file]) == 0 else { fail("Screen capture failed. Hydra may need Screen Recording permission.") } }
        // Its bounds (points) let the caller map pixels back.
        let d = CGDisplayBounds(CGMainDisplayID())
        var o: [String: Any] = ["ok": true, "file": file, "what": "screen", "bounds": [Int(d.minX), Int(d.minY), Int(d.width), Int(d.height)]]
        // Every window in the picture, with the file or address it shows, for the sidecar to check (V8-5).
        o["shown"] = windows().prefix(60).map { winShows($0) }
        if let px = px ?? shrink() { o["pixels"] = px }
        makeThumb()
        out(o)
    }
    guard let w = resolve(target) else { fail("No matching window is open\(target.hasPrefix("app:") ? " for \(target.dropFirst(4))" : "").") }
    if !readback.isEmpty { _ = checkedFrame(target) }
    guard run("/usr/sbin/screencapture", ["-x", "-o", "-t", "jpg", "-l", String(w.id), file]) == 0 else { fail("Window capture failed. Hydra may need Screen Recording permission.") }
    var o: [String: Any] = ["ok": true, "file": file, "window": readback.isEmpty ? winShows(w) : checkedFrame(target)]
    if !readback.isEmpty { o["readback"] = readback }
    if let px = shrink() {
        o["pixels"] = px
        if let r = shotArea(w, windows(), px) { o["area"] = [Int(r.minX), Int(r.minY), Int(r.width), Int(r.height)] }
    }
    makeThumb()
    out(o)

case "select":
    guard args.count >= 2 else { fail("usage: select <out>") }
    // macOS's own crosshair: drag an area, or press Space to pick a window. Esc cancels (no file).
    _ = run("/usr/sbin/screencapture", ["-i", "-s", "-x", "-t", "png", args[1]])
    let ok = FileManager.default.fileExists(atPath: args[1])
    out(ok ? ["ok": true, "file": args[1]] : ["ok": false, "cancelled": true])

case "ui":
    guard AXIsProcessTrusted() else { fail("Hydra needs Accessibility permission to read other apps.") }
    guard args.count >= 2, let w = resolve(args[1]) else { fail("No matching window is open.") }
    let pointed = args.count == 4 && args[3] == "pointed"
    let observing = (args.count == 3 || pointed) && args[1] == "front" && args[2] == "observe"
    if observing { requireForeground(w) }
    let uiApp = axApp(w)
    let uiControls = walk(uiApp, w, marks: true)
    let uiWindow = winShows(w)
    let items = uiControls.map { _, item in
        var control = item
        control["draftGuard"] = EmptyDraft.guardFor(item, window: uiWindow, pid: w.pid)
        return control
    }
    // ui <target> controls: just the controls (to re-find ids before acting), without the page's text.
    if args.count >= 3, args[2] == "controls" { out(["ok": true, "window": uiWindow, "controls": items]) }
    let scan = scanText(uiApp, w)
    if observing { requireForeground(w) }
    var response: [String: Any] = ["ok": true, "window": winShows(w), "controls": items, "texts": pageText(uiApp, w, cap: 5000, scan: scan), "elsewhere": offscreenText(uiApp, w, cap: 4000, scan: scan), "note": items.isEmpty ? "This app shares no controls. Use a screenshot plus click at coordinates instead." : ""]
    if observing && pointed {
        if let pointer = pointedControls(w, uiControls) { response["pointer"] = pointer }
        requireForeground(w)
    }
    out(response)

case "locate-control":
    guard AXIsProcessTrusted() else { fail("Hydra needs Accessibility permission to read other apps.") }
    guard args.count >= 3, let w = resolve(args[1]), let id = Int(args[2]) else { fail("usage: locate-control <target> <id>") }
    let items = walk(axApp(w), w)
    guard id >= 1, id <= items.count else { fail("No control \(id) in \(w.app). Read the window again.") }
    out(["ok": true, "window": winInfo(w), "control": items[id - 1].1])

case "refine":
    // refine '[[x,y,w,h],…]' [window:<id>]: boxes guessed from a screenshot (global points) fitted to what's really
    // drawn there; null where nothing clear is there. With a window: its own pixels, as its screenshot showed them.
    guard args.count >= 2, let data = args[1].data(using: .utf8), let list = (try? JSONSerialization.jsonObject(with: data)) as? [[Double]] else { fail("usage: refine '[[x,y,w,h],...]' [window:<id>]") }
    let shown = args.count >= 3 ? resolve(args[2]).flatMap { pixelsOf($0) } : nil
    let fitted: [Any] = list.map { b -> Any in
        guard b.count == 4, b[2] > 0, b[3] > 0 else { return NSNull() }
        let g = CGRect(x: b[0], y: b[1], width: b[2], height: b[3])
        if let (img, area) = shown { return fitRect(in: img, area: area, guess: g).map { r in [r.minX, r.minY, r.width, r.height].map { ($0 * 10).rounded() / 10 } } ?? NSNull() }
        let pad = max(12, 0.6 * max(g.width, g.height))
        let region = onDisplay(g.insetBy(dx: -pad, dy: -pad))
        guard !region.isEmpty, let img = Shot.image(region), let r = fitRect(in: img, area: region, guess: g) else { return NSNull() }
        return [r.minX, r.minY, r.width, r.height].map { ($0 * 10).rounded() / 10 }
    }
    out(["ok": true, "boxes": fitted])

case "ocr-find":
    // ocr-find <target> <text> [all]: the text read off a window ('screen': the main display), with exact boxes.
    guard args.count >= 3 else { fail("usage: ocr-find <target> <text> [all]") }
    let ocrWin: Win? = args[1] == "screen" ? nil : resolve(args[1])
    if args[1] != "screen" && ocrWin == nil { fail("No matching window is open.") }
    out(["ok": true, "matches": ocrFind(ocrWin, args[2], all: args.count >= 4 && args[3] == "all")])

case "find-text":
    // Looks through every window of the app ("app:X"), or every window on screen ("screen"), front to back,
    // because the text is often in a window that isn't the frontmost one.
    guard AXIsProcessTrusted() else { fail("Hydra needs Accessibility permission to read other apps.") }
    guard args.count >= 3 else { fail("usage: find-text <target> <text>") }
    let t = args[1]
    var wins: [Win]
    if t == "screen" { wins = windows().filter { !isRoamies($0.pid) } }
    else if t == "front", let f = resolve("front") { wins = windows().filter { $0.pid == f.pid } }
    else if t.hasPrefix("app:") { let name = String(t.dropFirst(4)); wins = windows().filter { appMatches($0.app, name) } }
    else if let w = resolve(t) { wins = [w] } else { wins = [] }
    if wins.isEmpty { fail("No matching window is open.") }
    var all: [[String: Any]] = []
    func search() {
        all = []
        for (z, w) in wins.prefix(12).enumerated() {
            for (i, m) in findText(axApp(w), w, args[2]).enumerated() {
                var m = m; m["window"] = winInfo(w); m["rank"] = z * 100 + i; all.append(m)
            }
        }
    }
    search()
    // "scroll": nothing whole on screen, so bring it into view in the frontmost window that has it, then look again.
    if args.count >= 4, args[3] == "scroll", !all.contains(where: { wholeMatch($0, args[2]) }),
       wins.prefix(12).contains(where: { scrollToText(axApp($0), $0, args[2]) }) { search() }
    // Exact text in any window beats a partial match in the front one.
    let exact = all.filter { (($0["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == args[2].trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    let ordered = (exact + all.filter { m in !exact.contains { ($0["rank"] as? Int) == (m["rank"] as? Int) } }).prefix(8)
    out(["ok": true, "matches": Array(ordered)])

case "act":
    guard AXIsProcessTrusted() else { fail("Hydra needs Accessibility permission to control other apps.") }
    guard args.count >= 2, let data = args[1].data(using: .utf8),
          let plan = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let steps = plan["steps"] as? [[String: Any]] else { fail("bad plan") }
    let target = (plan["window"] as? Int).map { "window:\($0)" } ?? (plan["app"] as? String).map { "app:\($0)" } ?? "front"
    moneyPlan = (plan["money"] as? Bool) == true
    refusedNames = Set((plan["refused"] as? [String] ?? []).map { nameForms($0)[1] })
    guard var w = resolve(target) else { fail("No matching window is open.") }
    let original = w
    var switched = false
    if let name = handsOff(w.pid) {
        fail("Blocked for safety: I can point at things in \(name), but I never type or click in it. Show the user where to click instead.")
    }
    let draft = EmptyDraft(plan, window: w.id, app: w.app)
    if draft == nil, plan["emptyDraft"] != nil || plan["draftGuard"] != nil { fail("Invalid draft plan.") }
    if draft == nil, !planApproved(plan, app: w.app) {
        out(["ok": false, "needsConfirm": true, "step": 0, "whole": "plan", "app": w.app, "label": "plan", "why": planText(w.app, steps), "done": [String]()])
    }
    // Bring the target app forward so keystrokes land there, not in Roamies (in background mode it stays behind).
    let app = axApp(w)
    let browserGuard = plan["browserGuard"] as? String
    if let stamp = browserGuard {
        guard steps.count == 1, ["key", "scroll"].contains(steps[0]["do"] as? String ?? "") else { fail("Expected one browser shortcut.") }
        requireBrowserTab(stamp, w, app)
    }
    bgWin = w; bgApp = app; bgPid = w.pid
    // Keys and clicks go to whichever app is in front, so the target must really be there first.
    // activate() alone is only a request since macOS 14 and is often ignored for a background helper.
    if draft == nil, browserGuard == nil, !bringToFront(w, app) {
        out(["ok": false, "error": "Couldn't bring \(w.app) to the front, so nothing was typed or clicked. Ask the user to click its window once, then try again.", "done": []])
    }
    // With several windows of one app, keystrokes go to its main window: make that the one we read.
    if draft == nil, browserGuard == nil, let axw = axWindow(app, w), (attr(axw, kAXMainAttribute) as? Bool) != true {
        if !BG { AXUIElementPerformAction(axw, kAXRaiseAction as CFString) }
        AXUIElementSetAttributeValue(axw, kAXMainAttribute as CFString, kCFBooleanTrue)
        Thread.sleep(forTimeInterval: 0.15)
    }
    var controls = walk(app, w)
    /// The window shows a password or credential field (B1, typing where focus can't be seen).
    func pageHasCredential() -> Bool { controls.contains { credentialEl($0.0, label: ($0.1["label"] as? String) ?? "") } }
    var done: [String] = []
    var closingTab: AXUIElement?
    // Files the user said yes to acting in (the sidecar checked each against its write rules first).
    let docOk = Set((plan["docOk"] as? [String]) ?? [])
    // What the user said yes to as a whole plan, having seen every step: a file panel, Finder.
    let wholeOk = Set((plan["wholeOk"] as? [String]) ?? [])
    if !wholeOk.contains("finder"), isFinder(w.pid) {
        out(["ok": false, "needsConfirm": true, "step": 0, "whole": "finder", "app": w.app, "label": "finder", "why": "In Finder, clicks and keys can rename, move, open or delete files.", "done": [String]()])
    }
    progress(["ev": "start", "window": winInfo(w), "steps": steps.count])
    // What a step is about to touch (global points) and what it types. Password fields only send dots.
    @discardableResult
    func emitStep(_ i: Int, _ what: String, _ e: AXUIElement?, at: CGPoint? = nil, label: String = "", text: String? = nil) -> CGRect? {
        var d: [String: Any] = ["ev": "step", "i": i, "do": what, "label": String(label.prefix(60))]
        let box = e.flatMap(frame)
        if let f = box { d["bounds"] = [Int(f.minX), Int(f.minY), Int(f.width), Int(f.height)] }
        else if let p = at { d["bounds"] = [Int(p.x) - 6, Int(p.y) - 6, 12, 12] }
        if let t = text {
            let secure = e.map { axRole($0) == "AXSecureTextField" || str($0, kAXSubroleAttribute) == "AXSecureTextField" } ?? false
            d["text"] = secure ? String(repeating: "•", count: min(t.count, 24)) : String(t.prefix(80))
            if secure { d["secure"] = true }
        }
        progress(d)
        return box
    }
    func emitTarget(_ i: Int, _ box: CGRect?) {
        guard let target = RingTarget(box),
              let event = target.event(step: i, foreground: frontPid() == w.pid, interrupted: userBusy || wrongFront != nil) else { return }
        progress(event)
    }
    func el(_ s: [String: Any]) -> (AXUIElement, [String: Any])? {
        guard let id = s["id"] as? Int, id >= 1, id <= controls.count else { return nil }
        return controls[id - 1]
    }
    // Of many matches for q (a "Reply" under every post), the one that goes with the near text, scrolled into view.
    func nearHit(_ i: Int, _ q: String, _ near: String) -> (AXUIElement, [String: Any])? {
        guard let a = anchorFrame(app, w, near) else {
            out(["ok": false, "error": "Step \(i + 1): no text \"\(near)\" on this page to find \"\(q)\" near.", "done": done])
        }
        let all = findTextEls(app, w, q, hidden: true, limit: 200).filter { clickMatch($0.1) }
        let best = all.first?.1["match"] as? String
        let hit = nearestAfter(a, all.filter { ($0.1["match"] as? String) == best })
        if let (e, _) = hit, let f = frame(e), !CGRect(x: w.x, y: w.y, width: w.w, height: w.h).contains(CGPoint(x: f.midX, y: f.midY)) {
            AXUIElementPerformAction(e, "AXScrollToVisible" as CFString); Thread.sleep(forTimeInterval: 0.3)
        }
        return hit
    }
    // A wait right after a click or key ("click Sign in, wait 2, screenshot") is there for the page to react. It ends
    // as soon as the page has changed from how it was before that action and has held still; if nothing changes it
    // waits the full time, as before.
    func pageSig() -> String {
        let cur = resolve(target) ?? w
        return "\(cur.id)|\(cur.title)#" + walk(cur.pid == w.pid ? app : axApp(cur), cur).map { "\($0.1["role"] ?? "")|\($0.1["label"] ?? "")" }.joined(separator: ";")
    }
    let earlyWaits = reactWaits(steps.map { $0["do"] as? String ?? "" })
    var sigBefore: String?
    var clickedSpot = false
    let gateSteps = ProcessInfo.processInfo.environment["ROAMIES_ACT_STEP_GATE"] == "1"
    for (i, s) in steps.enumerated() {
        if gateSteps, !continueStep(i, target: w.pid) {
            out(["ok": false, "error": "Stopped before step \(i + 1). No further steps ran.", "done": done])
        }
        let what = s["do"] as? String ?? ""
        usedRealCursor = false
        userBusy = false
        wrongFront = nil
        defer { if usedRealCursor, !done.isEmpty { done[done.count - 1] += " (needed the real cursor)" } }
        defer {
            if userBusy {
                out(["ok": false, "error": "Step \(i + 1) needs the real mouse, but the user was typing or using the mouse, so I didn't take over (their keys would have gone into \(w.app)). Nothing after it ran. Tell them, and offer to finish when they're free.", "done": done])
            }
        }
        defer { if let why = wrongFront { out(["ok": false, "error": "Step \(i + 1): \(why)", "done": done]) } }
        var lastLook: () -> Void = {}
        func needYes(_ label: String, _ els: [AXUIElement?], _ there: @escaping () -> Bool = { true }, _ why: @escaping ([Asked]) -> String) {
            let number: (AXUIElement?) -> Int = { $0.flatMap(windowNumber) ?? w.id }
            func check() {
                if there(), yesCovers(s, label, els, number, AX, title: w.title) { return }
                let words = onlyWordsChanged(s, label, els, number, AX), asked = settled(els, number, AX, title: w.title)
                if asked.contains(where: { $0.mark.contains(UNREAD_ROW) }) { out(["ok": false, "error": "Step \(i + 1): I can't read what is around \"\(label)\" in \(w.app), so I can't tell what it would act on, and I didn't press it.", "done": done]) }
                out(["ok": false, "needsConfirm": true, "step": i, "label": label, "mark": asked.map(\.mark).joined(separator: MARK_NEXT), "wordsChanged": words, "why": why(asked), "done": done])
            }
            check()
            lastLook = check
        }
        func needAll(_ needs: [Need], _ first: String = "") {
            if needs.contains(where: { need in need.label == "send" && need.el.map { ["AXWindow", "AXApplication"].contains(axRole($0)) } ?? true }) { out(["ok": false, "error": "Step \(i + 1): \(w.app) doesn't show which field has the cursor, so I can't tell what Return would send, and I didn't press it. Ask them to press Return themselves.", "done": done]) }
            needYes(needs.map(\.label).joined(separator: " + "), needs.map(\.el)) { _ in first + needs.map(\.why).joined(separator: " ") }
        }
        // Earlier steps may have moved the plan's window, or closed it and opened another (cmd+n over an Open panel).
        // Text was looked for inside the old window's rectangle, so a dialog's sentence won over its Delete button.
        if what != "wait", let cur = currentWindow(windows(), pinned: w) {
            if draft != nil, cur.id != original.id || cur.pid != original.pid { fail("The draft window changed.") }
            let moved = cur.id != w.id
            w = cur; bgWin = cur
            if moved { switched = true; controls = walk(app, w) }
            // The window became a password manager's vault (a click on Passwords in Settings): nothing more is done there.
            if vaultTitle(w.title) { out(["ok": false, "error": "Blocked for safety: the window now shows a password manager (\(w.title)), so I stopped before step \(i + 1). I never read passwords or credentials, Approve all or not.", "refused": "credential", "done": done]) }
        }
        if earlyWaits.contains(i + 1) { sigBefore = pageSig() }
        // A click at a spot only vouches for the typing that follows it (keys like cmd+a and waits in between are fine);
        // any step that moves focus elsewhere ends it.
        if !["click_at", "key", "wait", "type"].contains(what) { clickedSpot = false }
        // An earlier step may have switched apps (a click, cmd+tab, Spotlight); check before every action.
        if what != "wait", let front = NSWorkspace.shared.frontmostApplication, let name = handsOff(front.processIdentifier) {
            out(["ok": false, "error": "Blocked for safety: \(name) came to the front, and I never type or click in it.", "done": done])
        }
        // Raw keys and typing land in the front app: if another app took over, stop instead of typing into it.
        if browserGuard == nil, ["key", "type", "click_at", "hover"].contains(what), frontPid() != w.pid, !bringToFront(w, app) {
            let other = NSWorkspace.shared.frontmostApplication?.localizedName ?? "another app"
            out(["ok": false, "error": "Step \(i + 1): \(other) is in front instead of \(w.app), so I stopped before typing into the wrong app.", "done": done])
        }
        // A window with a file open: anything done there can change that file, so stop and ask (with its path) first.
        if what != "wait", let d = openDocuments(app, w).first(where: { !docOk.contains($0) }) {
            out(["ok": false, "needsConfirm": true, "step": i, "document": d, "app": w.app, "label": "document", "why": "\(w.app) has \(d) open: what I type or save there goes into that file.", "done": done])
        }
        if what != "wait", !wholeOk.contains("finder"), isFinder(frontPid()) {
            out(["ok": false, "needsConfirm": true, "step": i, "whole": "finder", "app": "Finder", "label": "finder", "why": "Finder came to the front: clicks and keys there can rename, move, open or delete files.", "done": done])
        }
        if what != "wait", !wholeOk.contains("panel"), filePanelShown(app) {
            out(["ok": false, "needsConfirm": true, "step": i, "whole": "panel", "app": w.app, "label": "panel", "why": "A Save or Open panel is up in \(w.app): in it any file in any folder can be picked, uploaded or made.", "done": done])
        }
        if what == "click_at", let x = s["x"] as? Double, let y = s["y"] as? Double {
            let gx = (s["global"] as? Bool ?? false) ? x : w.x + x, gy = (s["global"] as? Bool ?? false) ? y : w.y + y
            if let under = windows().first(where: { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h).contains(CGPoint(x: gx, y: gy)) }), let name = handsOff(under.pid) {
                out(["ok": false, "error": "Blocked for safety: that spot is on \(name), and I never click in it.", "done": done])
            }
        }
        switch what {
        case "focus", "click", "set", "press_button":
            guard let (e, info) = el(s) else { out(["ok": false, "error": "Step \(i + 1): no control with id \(s["id"] ?? "?"). Call read_window again.", "done": done]) }
            if what == "set", credentialEl(e, label: (info["label"] as? String) ?? "") {
                out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CRED_REFUSAL)", "refused": "credential", "done": done])
            }
            if what == "set", typedCard(s["text"] as? String ?? "", newPiece: true) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CARD_REFUSAL)", "refused": "credential", "done": done]) }
            let targetBox = emitStep(i, what, e, label: (info["label"] as? String) ?? "", text: what == "set" ? s["text"] as? String : nil)
            if (what == "click" || what == "press_button"), case let l = (info["label"] as? String) ?? "", revealRefused(l) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) clicks \"\(l)\", which copies or shows a password, code or key. I never type or read passwords, credentials or card numbers, Approve all or not. Ask the user to do it themselves.", "refused": "credential", "done": done]) }
            if (what == "click" || what == "press_button" || what == "focus"), case let l = (info["label"] as? String) ?? "", let why = stopsFor(s, l, role: axRole(e), tab: browserTab(e)) {
                needYes(l, [e]) { "\(pressing(l, $0[0], in: w.app)) \(why)" }
            }
            if what == "set", let text = s["text"] as? String, hasLineBreak(text), case let needs = sendChecks(app, w, returnKey: true, target: e), !needs.isEmpty {
                needAll(needs, "A line break acts as Return. ")
            }
            if what == "set", let text = s["text"] as? String {
                // Native fields take the value directly; web page fields need real keystrokes or the page never sees it.
                lastLook()
                if !typeInto(app, e, text).ok {
                    out(["ok": false, "error": "Step \(i + 1): couldn't put the cursor in \"\(info["label"] ?? "that field")\", so nothing was typed.", "done": done])
                }
                emitTarget(i, targetBox)
                done.append("set \(info["label"] ?? "field \(info["id"]!)")")
            } else if what == "focus" {
                lastLook()
                AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                if let f = frame(e) { click(CGPoint(x: f.midX, y: f.midY)); emitTarget(i, f) }
                done.append("focused \(info["label"] ?? "field")")
            } else if ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(str(e, kAXRoleAttribute) ?? "") {
                // "Pressing" a text box doesn't put the cursor in it; focus and click so typing lands there.
                lastLook()
                AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                if let f = frame(e) { click(CGPoint(x: f.midX, y: f.midY)); emitTarget(i, f) }
                done.append("clicked \(info["label"] ?? "field")")
            } else {
                lastLook()
                if AXUIElementPerformAction(e, kAXPressAction as CFString) == .success {
                    emitTarget(i, targetBox)
                } else if let f = frame(e) {
                    click(CGPoint(x: f.midX, y: f.midY))
                    emitTarget(i, f)
                }
                done.append("clicked \(info["label"] ?? "control")")
            }
            Thread.sleep(forTimeInterval: 0.15)
            if what == "click" || what == "press_button" { controls = walk(app, w) }
        case "click_text":
            // Click by the words on screen: no read_window needed first. Exact text wins over partial.
            // A whole label or heading, not words buried in a paragraph.
            let q = s["text"] as? String ?? ""
            var hit: (AXUIElement, [String: Any])?
            var opened = ""
            // A checkbox or radio by its label: press the control itself; clicking the words doesn't always tick it.
            // Browser tabs are radio buttons too (a tab titled "Sign in"), so a box inside the web page comes first, and
            // one outside it only when the words aren't found in the page.
            let boxes = controls.filter { ["AXCheckBox", "AXRadioButton"].contains(axRole($0.0)) && fold(($0.1["label"] as? String) ?? "") == fold(q) && ($0.1["offscreen"] as? Bool) != true }
            if let box = boxes.first(where: { inWebPage($0.0) }) {
                hit = (box.0, ["text": box.1["label"] ?? q])
            } else if let near = s["near"] as? String, !near.isEmpty {
                hit = nearHit(i, q, near)
            } else {
                hit = findTextEls(app, w, q).first(where: { clickMatch($0.1) })
                if let box = boxes.first, hit == nil || !inWebPage(hit!.0) { hit = (box.0, ["text": box.1["label"] ?? q]) }
                if hit == nil, !q.isEmpty, scrollToText(app, w, q) { hit = findTextEls(app, w, q).first(where: { clickMatch($0.1) }) }
                // Not in the plan's window: an earlier step may have opened a new one (cmd+n, a dialog). Look there.
                if hit == nil, !q.isEmpty {
                    for nw in newerWindows(windows(), pinned: w) {
                        guard let h = findTextEls(app, nw, q).first(where: { clickMatch($0.1) }) else { continue }
                        hit = h; w = nw; bgWin = nw; switched = true; opened = nw.title.isEmpty ? " (in the window that opened)" : " (in the window that opened: \(nw.title))"
                        break
                    }
                }
            }
            guard !q.isEmpty, let (e, info) = hit else {
                out(["ok": false, "error": "Step \(i + 1): no visible text \"\(s["text"] ?? "")\" in \(w.app). Check the exact words with a screenshot or read_window.", "done": done])
            }
            if case let l = (info["text"] as? String) ?? q, revealRefused(l) || revealRefused(q) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) clicks \"\(l)\", which copies or shows a password, code or key. I never type or read passwords, credentials or card numbers, Approve all or not. Ask the user to do it themselves.", "refused": "credential", "done": done]) }
            if case let l = (info["text"] as? String) ?? q, let why = stopsFor(s, l, role: axRole(e), tab: browserTab(e)) {
                needYes(l, [e]) { "\(pressing(l, $0[0], in: w.app)) \(why)" }
            }
            let targetBox = emitStep(i, "click_text", e, label: (info["text"] as? String) ?? q)
            lastLook()
            if pressText(e) {
                emitTarget(i, targetBox)
            } else {
                guard let f = frame(e) else { out(["ok": false, "error": "Step \(i + 1): couldn't click \"\(q)\".", "done": done]) }
                let p = CGPoint(x: f.midX, y: f.midY)
                if let under = windows().first(where: { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h).contains(p) }), let name = handsOff(under.pid) {
                    out(["ok": false, "error": "Blocked for safety: that spot is on \(name), and I never click in it.", "done": done])
                }
                click(p)
                emitTarget(i, f)
            }
            done.append("clicked \"\(info["text"] ?? q)\"\(opened)")
            Thread.sleep(forTimeInterval: 0.15)
            controls = walk(app, w)
        case "type":
            // Typing outside a text field fires page shortcuts (YouTube's k pauses, Cmd-less digits switch views).
            let focus = focusedEl(app), hidden = !isEditable(focus)
            guard mayType(editable: !hidden, focusRole: focus.map { axRole($0) }, clickedSpot: clickedSpot) else {
                let opaque = focus.map { ["AXWindow", "AXApplication"].contains(axRole($0)) } ?? true
                let tip = opaque ? "This app doesn't show its fields: click_at the field (from a screenshot) as the step right before typing." : "Use {do:'fill', field, text} to fill a field by its label."
                out(["ok": false, "error": "Step \(i + 1): the cursor isn't in a text field, so typing would go nowhere. \(tip)", "done": done])
            }
            let text = s["text"] as? String ?? "", into = focusedEl(app), before = into.flatMap { str($0, kAXValueAttribute) }
            if promptRefused(app: w.app, text: before) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) types at a password prompt in \(w.app). I never type passwords, credentials or card numbers, Approve all or not. Ask the user to type it in themselves.", "refused": "credential", "done": done]) }
            if credentialEl(into) || blindRefused(editable: !hidden, pageHasCredential: pageHasCredential(), text: text, signin: signinTitle(w.title)) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CRED_REFUSAL)", "refused": "credential", "done": done]) }
            if typedCard(text, newPiece: false) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CARD_REFUSAL)", "refused": "credential", "done": done]) }
            // A typed line break acts as Return: in a chat, mail or web form field that can send.
            if hasLineBreak(text), case let needs = sendChecks(app, w, returnKey: true, target: into), !needs.isEmpty {
                needAll(needs, "A line break acts as Return. ")
            }
            let targetBox = emitStep(i, "type", into, text: text)
            lastLook()
            typeText(text)
            // Typing the app dropped (some ignore keys sent in the background) must stop here: a following
            // Return would submit whatever the field held before.
            if let into, let before, !text.isEmpty, axRole(into) != "AXSecureTextField", str(into, kAXSubroleAttribute) != "AXSecureTextField" {
                Thread.sleep(forTimeInterval: 0.12)
                let now = str(into, kAXValueAttribute) ?? before
                if now == before, !fold(now).contains(fold(text).prefix(40)) {
                    out(["ok": false, "error": "Step \(i + 1): typed, but the text field still shows \"\(now.prefix(80))\", so I stopped before the next step. Use {do:'fill', field, text} instead, or the open tool for a web address or a site's search results page.", "done": done])
                }
            }
            if !text.isEmpty { emitTarget(i, targetBox) }
            done.append(hidden ? "typed text (the app doesn't show its fields, so check the result on screen)" : "typed text")
        case "fill":
            // A form field by its label, placeholder or id: put the cursor in it, replace its text, check it took.
            let text = s["text"] as? String ?? ""
            if let draft {
                guard let (_, item) = el(s), draft.matches(item, window: winShows(w), pid: w.pid) else {
                    fail("The draft field changed. Nothing was typed.")
                }
            }
            var s = s
            if s["id"] == nil, let n = Int((s["field"] as? String ?? "").trimmingCharacters(in: .whitespaces)) { s["id"] = n }
            let name = (s["field"] as? String) ?? ""
            if el(s) == nil, fieldFor(app, w, controls, name, roles: FIELD_ROLES) == nil { Thread.sleep(forTimeInterval: 0.3); controls = walk(app, w) }
            // Same field under every post ("Write a reply…"): the one that goes with the near text.
            var nearField: (AXUIElement, [String: Any])?
            if let near = s["near"] as? String, !near.isEmpty {
                guard let a = anchorFrame(app, w, near) else {
                    out(["ok": false, "error": "Step \(i + 1): no text \"\(near)\" on this page to find the field near.", "done": done])
                }
                let q = fold(name)
                let fields = walk(app, w, limit: 400).filter { c in FIELD_ROLES.contains(axRole(c.0)) && (q.isEmpty || [(c.1["label"] as? String) ?? "", str(c.0, "AXPlaceholderValue") ?? ""].map(fold).contains { $0.contains(q) }) }
                nearField = nearestAfter(a, fields)
            }
            guard let (e, info) = nearField ?? el(s) ?? fieldFor(app, w, controls, name, roles: FIELD_ROLES) else {
                out(["ok": false, "error": "Step \(i + 1): no text field called \"\(name)\" here. Check its label with read_window.", "done": done])
            }
            let label = (info["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? name
            if credentialEl(e, label: label) || credentialLabel(name) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CRED_REFUSAL)", "refused": "credential", "done": done]) }
            if typedCard(text, newPiece: true) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CARD_REFUSAL)", "refused": "credential", "done": done]) }
            // A line break in the text acts as Return in the field it goes into (checked on that field, not on what had
            // focus before): its form's default button, a send box, a dialog's risky default.
            if hasLineBreak(text), case let needs = sendChecks(app, w, returnKey: true, target: e), !needs.isEmpty {
                needAll(needs, "A line break acts as Return. ")
            }
            let targetBox = emitStep(i, "fill", e, label: label, text: text)
            if let draft {
                lastLook()
                insertDraft(draft, app, w, e, text)
                emitTarget(i, targetBox)
                done.append("typed draft")
                break
            }
            let isDate = ["AXDateField", "AXTimeField", "AXDateTimeArea"].contains(axRole(e))
            func took(_ r: (ok: Bool, shows: String)) -> Bool {
                guard r.ok else { return false }
                let sh = r.shows.trimmingCharacters(in: .whitespacesAndNewlines)
                if axRole(e) == "AXSecureTextField" || str(e, kAXSubroleAttribute) == "AXSecureTextField" { return sh.isEmpty || sh.count == text.count }
                if ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(axRole(e)) { return (sh.isEmpty && text.isEmpty) || fold(sh).contains(fold(text).prefix(40)) }
                return true
            }
            let busy = (ok: false, shows: "")
            lastLook()
            var r = inBackground && isDate ? withRealCursor { typeInto(app, e, text) } ?? busy : typeInto(app, e, text)
            if inBackground, !userBusy, !took(r) { r = withRealCursor { typeInto(app, e, text) } ?? busy }
            if userBusy || wrongFront != nil { break }
            if !r.ok { out(["ok": false, "error": "Step \(i + 1): couldn't put the cursor in \"\(label)\", so nothing was typed.", "done": done]) }
            let shows = r.shows.trimmingCharacters(in: .whitespacesAndNewlines)
            // Password fields show dots: the right number of them is a match. (They're secure fields, so the check
            // below never runs on them; this note is why.)
            let secure = axRole(e) == "AXSecureTextField" || str(e, kAXSubroleAttribute) == "AXSecureTextField"
            if secure, shows.count != text.count, !shows.isEmpty {
                out(["ok": false, "error": "Step \(i + 1): the password field shows \(shows.count) characters, not \(text.count). Fill it again.", "done": done])
            }
            let plain = !secure && ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(axRole(e))
            if plain, !shows.isEmpty || !text.isEmpty, !fold(shows).contains(fold(text).prefix(40)) {
                var settable: DarwinBoolean = true
                AXUIElementIsAttributeSettable(e, kAXValueAttribute as CFString, &settable)
                if shows.isEmpty, !settable.boolValue || ((attr(e, "AXReadOnly") as? Bool) == true) {
                    out(["ok": false, "error": "Step \(i + 1): \"\(label)\" can't be typed in; it opens a picker. Use click_text on it, then on the month arrows (e.g. 'Next Month') and the day (its label reads like 'Choose Monday, November 16th, 2026').", "done": done])
                }
                out(["ok": false, "error": "Step \(i + 1): typed into \"\(label)\" but it shows \"\(shows.prefix(80))\". If a cookie banner or pop-up covers the page, close it first (click_text its button), then fill again; otherwise check the field with read_window.", "done": done])
            }
            emitTarget(i, targetBox)
            done.append("\(label) = \"\(axRole(e) == "AXSecureTextField" ? "••••" : String(shows.prefix(60)))\"")
            controls = walk(app, w)
        case "choose":
            // A dropdown (native, custom or a picker) by label or id: open it, find the option (scrolling the
            // list if needed) and pick it. Falls back to typing the option and Return, which most dropdowns accept.
            let option = s["option"] as? String ?? s["text"] as? String ?? ""
            var s = s
            if s["id"] == nil, let n = Int((s["field"] as? String ?? "").trimmingCharacters(in: .whitespaces)) { s["id"] = n }
            let name = (s["field"] as? String) ?? ""
            // No usable name and the page has exactly one dropdown in view: that's the one.
            let pageDrops = controls.filter { ["AXPopUpButton", "AXComboBox"].contains(axRole($0.0)) && ($0.1["offscreen"] as? Bool) != true && inWebPage($0.0) }
            let only = pageDrops.count == 1 ? pageDrops.first : nil
            guard !option.isEmpty, let (e, info) = el(s) ?? fieldFor(app, w, controls, name, roles: DROP_ROLES) ?? only else {
                out(["ok": false, "error": "Step \(i + 1): no dropdown called \"\(name)\" here, or no option given. Check with read_window.", "done": done])
            }
            let label = (info["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? name
            // choose types its option into a type-to-search box (and, with no option shown, presses Return): into a
            // password or credential field it is typing one (B1), refused like type and fill.
            if credentialEl(e, label: label) || credentialLabel(name) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CRED_REFUSAL)", "refused": "credential", "done": done]) }
            let targetBox = emitStep(i, "choose", e, label: label, text: option)
            if revealRefused(option) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) clicks \"\(option)\", which copies or shows a password, code or key. I never type or read passwords, credentials or card numbers, Approve all or not. Ask the user to do it themselves.", "refused": "credential", "done": done]) }
            if let why = stopsFor(s, option, role: nil) { needYes(option, [e]) { "\(pressing(option, $0[0], in: w.app, act: "Choose")) \(why)" } }
            lastLook()
            activate(e)
            Thread.sleep(forTimeInterval: 0.35)
            let typeable = ["AXComboBox", "AXTextField", "AXSearchField"].contains(axRole(e))
            if let o = findOption(app, w, option, excluding: e) {
                activate(o)
            } else if typeable, typeInto(app, e, option).ok, { Thread.sleep(forTimeInterval: 0.5); return true }(),
                      let o = findOption(app, w, option, excluding: e) {
                // Type-to-search: the suggestions appear once there's text in the box.
                activate(o)
            } else if !typeable, let f = frame(e), let list = openList(app, w, near: f), let o = scrollListFor(app, w, list, option) {
                activate(o)
            } else if typeable {
                _ = pressKey("return")
            } else {
                // Typing only goes where focus is a field or the dropdown itself, never a credential field (B1).
                if credentialEl(focusedEl(app)) { _ = pressKey("escape"); out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CRED_REFUSAL)", "refused": "credential", "done": done]) }
                if isEditable(focusedEl(app)) || (focusedEl(app).map { CFEqual($0, e) } ?? false) || axRole(e) == "AXPopUpButton" {
                    typeText(option); Thread.sleep(forTimeInterval: 0.35); _ = pressKey("return")
                } else {
                    _ = pressKey("escape")
                    if let why = wrongFront { out(["ok": false, "error": "Step \(i + 1): \(why)", "done": done]) }
                    out(["ok": false, "error": "Step \(i + 1): opened \"\(label)\" but no option \"\(option)\" showed up. Take a screenshot to see the choices.", "done": done])
                }
            }
            Thread.sleep(forTimeInterval: 0.45)
            let shows = [str(e, kAXValueAttribute), str(e, kAXTitleAttribute)].compactMap { $0 }.first { !$0.isEmpty } ?? ""
            let took = shows.isEmpty || fold(shows).contains(fold(option).prefix(40))
            if took { emitTarget(i, targetBox) }
            done.append(took ? "chose \"\(option)\" in \(label)\(shows.isEmpty ? "" : " (shows \"\(shows.prefix(60))\")")" : "tried to choose \"\(option)\" in \(label), but it still shows \"\(shows.prefix(60))\"")
            controls = walk(app, w)
        case "scroll":
            // Scroll the page, or a list/dropdown/panel under a control or text: direction up/down/left/right, amount in steps.
            let dir = (s["direction"] as? String ?? "down").lowercased()
            let n = max(1, min(30, (s["amount"] as? Int) ?? 5))
            var p = CGPoint(x: w.x + w.w / 2, y: w.y + w.h / 2)
            let winRect = CGRect(x: w.x, y: w.y, width: w.w, height: w.h).insetBy(dx: 4, dy: 4)
            let inWin = { (f: CGRect) -> CGPoint? in let c = CGPoint(x: f.midX, y: f.midY); return winRect.contains(c) ? c : nil }
            if let (e, _) = el(s), let f = frame(e), let c = inWin(f) { p = c }
            else if let q = s["text"] as? String, let c = findTextEls(app, w, q).compactMap({ frame($0.0).flatMap(inWin) }).first { p = c }
            let (dy, dx): (Int32, Int32) = dir == "up" ? (3, 0) : dir == "left" ? (0, 3) : dir == "right" ? (0, -3) : (-3, 0)
            emitStep(i, "scroll", nil, at: p, label: (s["to_end"] as? Bool) == true ? "\(dir) to the end" : dir)
            if let stamp = browserGuard {
                let end = (s["to_end"] as? Bool) == true
                requireBrowserTab(stamp, w, app)
                emitTarget(i, RingTarget.spot(p))
                let scale = Int32(end ? 10000 : n)
                guard let event = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2, wheel1: dy * scale, wheel2: dx * scale, wheel3: 0) else { fail("Cannot scroll.") }
                event.location = p
                event.flags = []
                event.postToPid(w.pid)
                done.append("scrolled \(dir)")
                break
            }
            if (s["to_end"] as? Bool) == true, dir == "up" || dir == "down" {
                // To the very end (or top): keep scrolling, giving a feed time to load more, until nothing changes.
                let sign: Int32 = dir == "up" ? 1 : -1, deadline = Date().addingTimeInterval(25)
                var last = "", same = 0, rounds = 0
                // In the background, one quiet try first; if the page didn't move, the rest uses the real cursor.
                if inBackground {
                    let before = pageText(app, w, cap: 4000).joined(separator: "|")
                    for _ in 0..<4 { moveTo(p); if let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: sign * 1500, wheel2: 0, wheel3: 0) { e.flags = []; sendScroll(e) }; Thread.sleep(forTimeInterval: 0.05) }
                    Thread.sleep(forTimeInterval: 0.5)
                    last = pageText(app, w, cap: 4000).joined(separator: "|")
                    if last == before { usedRealCursor = true; fgActive = false }
                }
                if BG, usedRealCursor, !fgActive, withRealCursor({ true }) == nil { usedRealCursor = false }
                while Date() < deadline, same < 2 {
                    for _ in 0..<4 {
                        moveTo(p)
                        if let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: sign * 1500, wheel2: 0, wheel3: 0) { e.flags = []; sendScroll(e) }
                        Thread.sleep(forTimeInterval: 0.05)
                    }
                    Thread.sleep(forTimeInterval: 0.9)
                    let sig = pageText(app, w, cap: 4000).joined(separator: "|")
                    if sig == last { same += 1 } else { same = 0; rounds += 1 }
                    last = sig
                }
                emitTarget(i, RingTarget.spot(p))
                done.append("scrolled to the \(dir == "up" ? "top" : "end")\(rounds > 2 ? " (more loaded \(rounds - 1) times)" : "")")
                controls = walk(app, w)
                continue
            }
            let before = inBackground ? pageText(app, w, cap: 4000).joined(separator: "|") : ""
            for _ in 0..<n { scrollAt(p, dy: dy, dx: dx); Thread.sleep(forTimeInterval: 0.04) }
            Thread.sleep(forTimeInterval: 0.25)
            // Nothing moved in the background: scroll again with the real cursor.
            if inBackground, pageText(app, w, cap: 4000).joined(separator: "|") == before {
                withRealCursor { for _ in 0..<n { scrollAt(p, dy: dy, dx: dx); Thread.sleep(forTimeInterval: 0.04) }; Thread.sleep(forTimeInterval: 0.25) }
            }
            emitTarget(i, RingTarget.spot(p))
            done.append("scrolled \(dir)")
            controls = walk(app, w)
        case "key":
            let combo = (s["key"] as? String ?? "").lowercased().replacingOccurrences(of: " ", with: "")
            // Everything this key could do that needs a yes, asked once: the chord itself (cmd+q…), and for Return or
            // Enter with any modifiers (or space on a button) the default button, a focused risky button and a field
            // that could send. The yes names all of it; if any of it changed by now, it asks again.
            // One parser for every key route: a chord parseKey can't read (meta+q, two keys) is refused here, before the
            // menu route or the keyboard could press anything.
            guard let pk = parseKey(combo) else { out(["ok": false, "error": "Step \(i + 1): unknown key \(s["key"] ?? "") (use cmd, ctrl, opt, shift and one key)", "done": done]) }
            // Typing key by key, or pasting, into a password or credential field: refused (B1).
            if keyTypes(combo), promptRefused(app: w.app, text: focusedEl(app).flatMap { str($0, kAXValueAttribute) }) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) types at a password prompt in \(w.app). I never type passwords, credentials or card numbers, Approve all or not. Ask the user to type it in themselves.", "refused": "credential", "done": done]) }
            if keyTypes(combo), credentialEl(focusedEl(app)) || blindRefused(editable: isEditable(focusedEl(app)), pageHasCredential: pageHasCredential(), text: nil) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CRED_REFUSAL)", "refused": "credential", "done": done]) }
            // A key that types one character (a digit, a space) adds it to what this plan typed (a card key by key).
            if keyTypes(combo), case let ch = combo.split(separator: "+").last.map(String.init) ?? "", ch.count == 1 || ch == "space",
               typedCard(ch == "space" ? " " : ch, newPiece: false) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) \(CARD_REFUSAL)", "refused": "credential", "done": done]) }
            var needs: [Need] = []
            let focus = focusedEl(app)
            if let does = riskyKey(combo) { needs.append((s["key"] as? String ?? "", "Pressing \(s["key"] ?? "") \(does).", focus)) }
            // Return is also ctrl+j, ctrl+m and ctrl+o in terminals and many editors.
            let isReturn = pk.key == 36 || (pk.flags.contains(.maskControl) && [38, 46, 31].contains(pk.key))
            if isReturn || pk.key == 49 { needs += sendChecks(app, w, returnKey: isReturn) }
            // A plain key (or shift+key) outside a text field is an app's shortcut, not typing: web mail and other apps
            // delete, archive or send on one key ("#", "e"). Arrows, tab, escape, page keys and space are left alone.
            if !isReturn, pk.flags.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate]), ![36, 48, 49, 51, 53, 115, 116, 117, 119, 121, 123, 124, 125, 126].contains(pk.key),
               !isEditable(focusedEl(app)) {
                needs.append((s["key"] as? String ?? "", "\(s["key"] ?? "") outside a text field is a shortcut in \(w.app) (it may delete, archive or send).", focus))
            }
            // Save As, or saving a document with no file yet, opens a panel where any folder can be picked.
            if saveOpensPanel(combo, hasDocument: !openDocuments(app, w).isEmpty) { needs.append((s["key"] as? String ?? "", "Pressing \(s["key"] ?? "") opens a Save panel in \(w.app): it can make a new file in any folder.", focus)) }
            // Cmd+D picks "Don't Save" (or "Delete") in a save or delete sheet.
            if pk.key == 2, pk.flags.contains(.maskCommand), let (el, b) = sheetRiskyButton(app) { needs.append((b, "Cmd+D would press \"\(b)\" in \(w.app).", el)) }
            // Delete or forward delete outside a text field deletes what's selected (mail, photos, files, list rows).
            if pk.key == 51 || pk.key == 117, !isEditable(focusedEl(app)) { needs.append(("delete selection", "Delete here would delete what's selected in \(w.app).", focus)) }
            if !needs.isEmpty { needAll(needs) }
            emitStep(i, "key", nil, label: s["key"] as? String ?? "")
            lastLook()
            // Cmd+S in the background: its menu item is greyed out while the app is behind, so ask the app to save
            // its front document directly (no dialog for one that already has a file; a new one still needs the cursor).
            if inBackground, ["cmd+s", "command+s"].contains(combo), saveInBackground(w) { done.append("pressed \(s["key"]!) (saved)"); break }
            if inBackground, ["cmd+s", "command+s"].contains(combo) { if withRealCursor({ pressKey(combo) }) != nil { done.append("pressed \(s["key"]!)") }; break }
            let keyName = s["key"] as? String ?? ""
            if let stamp = browserGuard {
                let selectedTab = controls.first { el, info in
                    guard let role = info["role"] as? String, role == "tab" ||
                        (role == "radio" && str(el, kAXSubroleAttribute) == "AXTabButton") else { return false }
                    return !inWebPage(el) && ((attr(el, kAXSelectedAttribute) as? Bool) == true ||
                        (attr(el, kAXValueAttribute) as? Bool) == true)
                }?.0
                let targetBox = selectedTab.flatMap(frame)
                requireBrowserTab(stamp, w, app)
                emitTarget(i, targetBox)
                if ["cmd+w", "command+w"].contains(combo) { closingTab = selectedTab }
                guard pressKey(keyName, target: w.pid) else { fail("Invalid browser shortcut.") }
                done.append("pressed \(keyName)")
                break
            }
            let item = inBackground ? pressMenuShortcut(app, keyName, press: MENU_WORKS_BEHIND) : MenuShortcut.notFound
            var sent: Bool? = true
            switch shortcutRoute(item: item, appInFront: !inBackground, trustMenu: MENU_WORKS_BEHIND) {
            case .menu: break
            // Not raising the plan's window: the key goes to the window the app has in front, as it would with the app
            // in front. Raised, Cmd+W after Cmd+N closed the window the plan started on instead of the new document.
            case .realKeyboard: sent = withRealCursor(raise: false) { pressKey(keyName) }
            case .sendKey: sent = pressKey(keyName)
            }
            // nil: the user was busy, so the key was never pressed (the step ends with that error).
            guard let sent else { break }
            guard sent else { out(["ok": false, "error": "Step \(i + 1): unknown key \(s["key"] ?? "")", "done": done]) }
            done.append("pressed \(s["key"]!)")
        case "click_at":
            // Points relative to the window's top-left, or global screen points when "global" is set.
            guard let x = s["x"] as? Double, let y = s["y"] as? Double else { out(["ok": false, "error": "Step \(i + 1): click_at needs x and y", "done": done]) }
            let global = s["global"] as? Bool ?? false
            let spot = global ? CGPoint(x: x, y: y) : CGPoint(x: w.x + x, y: w.y + y)
            // Clicking by position skips the label check, so look at what is under the spot.
            let (under, pressable, there) = spotAt(spot)
            // A yes covers the words that were under the spot when it was asked; if they changed, ask again.
            if revealRefused(under) { out(["ok": false, "error": "Blocked for safety: step \(i + 1) clicks \"\(under)\", which copies or shows a password, code or key. I never type or read passwords, credentials or card numbers, Approve all or not. Ask the user to do it themselves.", "refused": "credential", "done": done]) }
            let named = under.split(separator: "|").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? under
            if let why = stopsFor(s, under, role: pressable, tab: pressable == nil) {
                needYes(under, [there], { let now = spotAt(spot); return now.words == under && (there.map { at in now.el.map { CFEqual($0, at) } ?? false } ?? (now.el == nil)) }) { "\(pressing(named, $0[0], in: w.app)) \(why)" }
            }
            emitStep(i, "click_at", nil, at: global ? CGPoint(x: x, y: y) : CGPoint(x: w.x + x, y: w.y + y))
            lastLook()
            click(global ? CGPoint(x: x, y: y) : CGPoint(x: w.x + x, y: w.y + y)); done.append("clicked at \(Int(x)),\(Int(y))")
            emitTarget(i, RingTarget.spot(spot))
            clickedSpot = true
        case "hover":
            // Rests the pointer on something without clicking, so controls that only show on hover (a card's ⋯ menu)
            // appear. Pages only react to a real pointer, so in the background it borrows the cursor until the run ends.
            let q = s["text"] as? String ?? ""
            var spot: CGPoint?, label = q, onto: AXUIElement?
            if let x = s["x"] as? Double, let y = s["y"] as? Double {
                let global = s["global"] as? Bool ?? false
                spot = global ? CGPoint(x: x, y: y) : CGPoint(x: w.x + x, y: w.y + y)
                label = "\(Int(x)),\(Int(y))"
            } else if s["id"] != nil {
                guard let (e, info) = el(s) else { out(["ok": false, "error": "Step \(i + 1): no control with id \(s["id"] ?? "?"). Call read_window again.", "done": done]) }
                onto = e; label = (info["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "control \(info["id"] ?? "")"
            } else if !q.isEmpty {
                var hit: (AXUIElement, [String: Any])?
                if let near = s["near"] as? String, !near.isEmpty { hit = nearHit(i, q, near) } else {
                    hit = findTextEls(app, w, q).first(where: { clickMatch($0.1) })
                    if hit == nil, scrollToText(app, w, q) { hit = findTextEls(app, w, q).first(where: { clickMatch($0.1) }) }
                }
                guard let (e, info) = hit else {
                    out(["ok": false, "error": "Step \(i + 1): no visible text \"\(q)\" in \(w.app). Check the exact words with a screenshot or read_window.", "done": done])
                }
                onto = e; label = (info["text"] as? String) ?? q
            }
            if let e = onto, let f = frame(e) { spot = CGPoint(x: f.midX, y: f.midY) }
            guard let p = spot else { out(["ok": false, "error": "Step \(i + 1): hover needs text (with near to pick one of many), an id, or x and y.", "done": done]) }
            if let under = windows().first(where: { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h).contains(p) }), let name = handsOff(under.pid) {
                out(["ok": false, "error": "Blocked for safety: that spot is on \(name), and I never click in it.", "done": done])
            }
            emitStep(i, "hover", onto, at: p, label: label)
            let before = walk(app, w).map { ($0.1["label"] as? String) ?? "" }
            // Two hops, so the page sees the pointer come in (mouseenter) rather than appear on the spot.
            let moved = withRealCursor { () -> Bool in
                moveTo(CGPoint(x: p.x - 6, y: p.y - 6)); Thread.sleep(forTimeInterval: 0.06); moveTo(p); return true
            }
            guard moved != nil else { break }
            emitTarget(i, RingTarget.spot(p))
            Thread.sleep(forTimeInterval: 0.4)
            controls = settle(app, w)
            let shown = revealed(before: before, after: controls.map { ($0.1["label"] as? String) ?? "" })
            done.append("hovered \"\(label)\"" + (shown.isEmpty ? " (no new controls showed up; a screenshot shows what changed)" : " (now showing: \(shown.joined(separator: ", ")))"))
        case "wait":
            let secs = min(5, (s["seconds"] as? Double) ?? 0.5)
            if let before = sigBefore, earlyWaits.contains(i) {
                defer { sigBefore = nil }
                let end = Date().addingTimeInterval(secs)
                var last = "", same = 0
                while Date() < end {
                    let now = pageSig()
                    if now != before { same = now == last ? same + 1 : 0; if same >= 2 { break } }
                    last = now
                    Thread.sleep(forTimeInterval: 0.15)
                }
            } else {
                Thread.sleep(forTimeInterval: secs)
            }
            done.append("waited")
        default:
            out(["ok": false, "error": "Step \(i + 1): unknown action \(what)", "done": done])
        }
    }
    // Closing a tab does not authorize reading the next one.
    if browserGuard != nil { out(["ok": true, "done": done]) }
    // A click or key may have changed the page: hand back what's there now, so no read_window round trip is needed.
    let changing = steps.contains { ["click", "click_text", "press_button", "key", "click_at", "fill", "choose", "scroll", "set", "hover"].contains($0["do"] as? String ?? "") }
    if changing {
        // After a switch to a window the plan opened, show that one while it is still open.
        let w2 = (switched ? windows().first { $0.id == w.id } : nil) ?? resolve(target) ?? w
        let app2 = w2.pid == w.pid ? app : axApp(w2)
        let now = settle(app2, w2).map { $0.1 }
        let info = actionWindow(w2)
        var result: [String: Any] = ["ok": true, "done": done, "window": info, "controls": now, "texts": pageText(app2, w2, cap: 2000)]
        if let closingTab {
            var role: CFTypeRef?
            result["tabClosed"] = AXUIElementCopyAttributeValue(closingTab, kAXRoleAttribute as CFString, &role) == .invalidUIElement
        }
        if readback == "1", !switched, original.id == w2.id, original.pid == w2.pid {
            result["readback"] = windowFingerprint(info)
        }
        out(result)
    }
    out(["ok": true, "done": done, "window": winShows(w)])

case "guide":
    runGuide(Array(args.dropFirst()))

case "manage":
    guard args.count > 1, let data = args[1].data(using: .utf8), let spec = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { fail("manage needs a JSON step") }
    guard AXIsProcessTrusted() else { fail("Hydra needs Accessibility permission to manage apps and windows.") }
    manage(spec)

case "secret-get":
    if args.dropFirst(2).first == "--no-ui" {
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { fail("noninteractive keychain unavailable") }
    }
    var q = secretQuery(secretName(1))
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let st = SecItemCopyMatching(q as CFDictionary, &item)
    if st == errSecItemNotFound { out(["ok": true, "found": false]) }
    guard st == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) else { fail("keychain read failed (\(st))") }
    out(["ok": true, "found": true, "value": value])

case "secret-set":
    let name = secretName(1)
    let raw = FileHandle.standardInput.readDataToEndOfFile()
    guard let text = String(data: raw, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, text.utf8.count <= 4096 else { fail("no secret on stdin") }
    let data = Data(text.utf8)
    var st = SecItemUpdate(secretQuery(name) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if st == errSecItemNotFound {
        var add = secretQuery(name)
        add[kSecValueData as String] = data
        add[kSecAttrLabel as String] = "Hydra (\(name))"
        st = SecItemAdd(add as CFDictionary, nil)
    }
    guard st == errSecSuccess else { fail("keychain save failed (\(st))") }
    out(["ok": true])

case "secret-delete":
    let st = SecItemDelete(secretQuery(secretName(1)) as CFDictionary)
    guard st == errSecSuccess || st == errSecItemNotFound else { fail("keychain delete failed (\(st))") }
    out(["ok": true])

case "screencheck":
    // Screen Recording can read as allowed and still not work (say, before a relaunch), so take one real screenshot.
    guard CGPreflightScreenCaptureAccess() else { out(["ok": true, "seen": false]) }
    let file = NSTemporaryDirectory() + "roamies-screencheck-\(me).jpg"
    let code = run("/usr/sbin/screencapture", ["-x", "-t", "jpg", file])
    let size = ((try? FileManager.default.attributesOfItem(atPath: file))?[.size] as? Int) ?? 0
    try? FileManager.default.removeItem(atPath: file)
    out(["ok": true, "seen": code == 0 && size > 0])

default:
    fail("unknown command \(cmd)")
}
