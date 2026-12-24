import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// The controls that make Hydra ask less ("Send without asking", "Approve everything" and their confirm button) are the person's own hand
// only. Everything this helper presses, clicks or keys goes through the checks here, whatever it was asked to do and by whatever name.

let BY_HAND = "Nothing was pressed: only the person turns that on or off, by hand. Tell them where it is."
let BY_HAND_BLIND = "Nothing was pressed: I can't see what is there, and this page has settings only the person changes. Ask them to do it by hand."
/// What the web page says of such a control in its accessible description.
let BY_HAND_MARK = "only by hand"
let ASKS_LESS = try! NSRegularExpression(pattern: #"without\s+asking|approve\s+(?:everything|all\b)"#, options: [.caseInsensitive])
let HYDRA_HOSTS: Set<String> = ["hydra-olive-one.vercel.app"]

struct HandEyes<T> { var role: (T) -> String, name: (T) -> [String], note: (T) -> [String], up: (T) -> T?, kids: (T) -> [T] }
let HAND = HandEyes<AXUIElement>(role: axRole, name: { e in
    // What a field holds is the person's own text, never its name.
    (["AXStaticText", "AXHeading"].contains(axRole(e)) ? [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute] : [kAXTitleAttribute, kAXDescriptionAttribute]).compactMap { str(e, $0) }
}, note: { e in
    // Safari's engine and Chromium's both give an accessible description only as custom content, an archive of labels and values.
    [str(e, kAXHelpAttribute), str(e, kAXDescriptionAttribute), (attr(e, "AXCustomContent") as? Data).map { String(decoding: $0, as: UTF8.self) }].compactMap { $0 }
}, up: { attr($0, kAXParentAttribute).map { $0 as! AXUIElement } }, kids: { attr($0, kAXChildrenAttribute) as? [AXUIElement] ?? [] })
let WHOLE_PAGE: Set<String> = ["AXWebArea", "AXWindow", "AXScrollArea", "AXApplication", "AXSheet"]

/// Is this control, what it sits in, or what a press in its middle would reach, one of those?
func byHand<T>(_ e: T, _ eyes: HandEyes<T>) -> Bool {
    func says(_ x: T, words: Bool) -> Bool {
        eyes.note(x).contains { $0.range(of: BY_HAND_MARK, options: .caseInsensitive) != nil } || words && eyes.name(x).contains { $0.count <= 120 && hits(ASKS_LESS, $0) }
    }
    if WHOLE_PAGE.contains(eyes.role(e)) { return false }
    var cur = e
    for step in 0 ..< 6 {
        // The words of what it sits in count while that is one control ("Send without asking" as the text of a switch).
        if says(cur, words: step == 0 || !["AXGroup", "AXList", "AXTable", "AXRow", "AXCell"].contains(eyes.role(cur))) { return true }
        guard let up = eyes.up(cur), !WHOLE_PAGE.contains(eyes.role(up)) else { break }
        cur = up
    }
    var queue = eyes.kids(e).map { ($0, 1) }, seen = 0
    while !queue.isEmpty, seen < 40 {
        let (x, deep) = queue.removeFirst()
        seen += 1
        if says(x, words: true) { return true }
        if deep < 4 { queue += eyes.kids(x).map { ($0, deep + 1) } }
    }
    return false
}
/// The page those controls live on.
func byHandPage(_ url: String) -> Bool {
    guard let u = URLComponents(string: url), let host = u.host?.lowercased() else { return false }
    return HYDRA_HOSTS.contains(host) && u.path.lowercased().hasPrefix("/settings")
}
func isHydra(_ pid: pid_t) -> Bool { NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.easonjiang.hydra" }
/// Does this app show that page in front? Hydra's own window that doesn't say where it is counts as it.
func showsByHandPage(_ pid: pid_t) -> Bool {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.5)
    guard let win = attr(app, kAXFocusedWindowAttribute) ?? attr(app, kAXMainWindowAttribute), let url = browserURL(win as! AXUIElement) else { return isHydra(pid) }
    return byHandPage(url)
}
/// nil: go on. On that page a control that can't be read, or only the window itself, is refused too.
func byHandWhy<T>(_ e: T?, _ eyes: HandEyes<T>, page: () -> Bool) -> String? {
    if let e, byHand(e, eyes) { return BY_HAND }
    let blind = e.map { ["AXWindow", "AXApplication"].contains(eyes.role($0)) } ?? true
    return blind && page() ? BY_HAND_BLIND : nil
}
func handStop(_ why: String?) { if let why { out(["ok": false, "error": why, "refused": "by hand", "done": [String]()]) } }

/// Every press through accessibility.
@discardableResult func axPress(_ e: AXUIElement) -> AXError {
    if byHand(e, HAND) { handStop(BY_HAND) }
    return AXUIElementPerformAction(e, kAXPressAction as CFString)
}
/// Before a click at a spot: what is under it, in whichever app's window that is.
func whyAtSpot(_ p: CGPoint, _ pid: pid_t?) -> String? {
    let under = pid ?? topPid(p), root = under.map(AXUIElementCreateApplication) ?? AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(root, 1)
    var hit: AXUIElement?
    let there = AXUIElementCopyElementAtPosition(root, Float(p.x), Float(p.y), &hit) == .success ? hit : nil
    return byHandWhy(there, HAND) { under.map(showsByHandPage) ?? false }
}
func handAtSpot(_ p: CGPoint, in pid: pid_t? = nil) { handStop(whyAtSpot(p, pid)) }
/// The app whose window is on top at a spot, Hydra's own windows too.
func topPid(_ p: CGPoint) -> pid_t? {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.first { w in
        guard (w[kCGWindowLayer as String] as? Int) == 0, (w[kCGWindowAlpha as String] as? Double ?? 1) > 0, let b = w[kCGWindowBounds as String] as? [String: Double] else { return false }
        return CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0).contains(p)
    }?[kCGWindowOwnerPID as String] as? pid_t
}
/// Return, Enter, Space and the arrows press or move what has the focus.
let PRESSING_KEYS: Set<CGKeyCode> = [36, 76, 49, 123, 124, 125, 126]
/// Before such a key: what has the focus in the app it goes to.
func whyAtFocus(_ pid: pid_t) -> String? {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 1)
    return byHandWhy(focusedEl(app), HAND) { showsByHandPage(pid) }
}
func handAtFocus(_ pid: pid_t?) { if let pid = pid ?? frontPid() { handStop(whyAtFocus(pid)) } }
