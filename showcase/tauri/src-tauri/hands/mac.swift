import AppKit
import ApplicationServices
import CoreAudio
import CoreWLAN
import Foundation

// The only place Hydra writes the Mac's own sound, screen and network settings, and only from the voice's own tools: something the
// owner just asked for (owner, 2026-12-22: "voice should be able to change everything"). Talking, listening and waking never come here
// (test/macsound.test.mjs).

// ---------- sound ----------

private func address(_ sel: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ el: UInt32 = kAudioObjectPropertyElementMain) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: sel, mScope: scope, mElement: el)
}
private func audio<T: BitwiseCopyable>(_ obj: AudioObjectID, _ a: AudioObjectPropertyAddress, _ zero: T) -> T? {
    var a = a, v = zero, size = UInt32(MemoryLayout<T>.size)
    guard AudioObjectHasProperty(obj, &a) else { return nil }
    return withUnsafeMutableBytes(of: &v) { AudioObjectGetPropertyData(obj, &a, 0, nil, &size, $0.baseAddress!) } == noErr ? v : nil
}
private func setAudio<T: BitwiseCopyable>(_ obj: AudioObjectID, _ a: AudioObjectPropertyAddress, _ value: T) -> Bool {
    var a = a, v = value, can: DarwinBoolean = false
    guard AudioObjectHasProperty(obj, &a), AudioObjectIsPropertySettable(obj, &a, &can) == noErr, can.boolValue else { return false }
    return withUnsafeBytes(of: &v) { AudioObjectSetPropertyData(obj, &a, 0, nil, UInt32(MemoryLayout<T>.size), $0.baseAddress!) } == noErr
}
private func audioList(_ obj: AudioObjectID, _ a: AudioObjectPropertyAddress) -> [AudioObjectID] {
    var a = a, size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(obj, &a, 0, nil, &size) == noErr, size > 0 else { return [] }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    return AudioObjectGetPropertyData(obj, &a, 0, nil, &size, &ids) == noErr ? ids : []
}
private func audioName(_ id: AudioObjectID) -> String {
    var a = address(kAudioObjectPropertyName), size = UInt32(MemoryLayout<CFString?>.size)
    var name: Unmanaged<CFString>?
    return AudioObjectGetPropertyData(id, &a, 0, nil, &size, &name) == noErr ? name?.takeRetainedValue() as String? ?? "" : ""
}

struct Sound {
    let output: Bool
    private var scope: AudioObjectPropertyScope { output ? kAudioDevicePropertyScopeOutput : kAudioDevicePropertyScopeInput }
    private var chosen: AudioObjectPropertyAddress { address(output ? kAudioHardwarePropertyDefaultOutputDevice : kAudioHardwarePropertyDefaultInputDevice) }
    private let system = AudioObjectID(kAudioObjectSystemObject)
    var device: AudioObjectID { audio(system, chosen, AudioObjectID(0)) ?? 0 }
    var name: String { audioName(device) }
    /// The devices a person can pick, as the Sound settings list them.
    var devices: [(id: AudioObjectID, name: String)] {
        audioList(system, address(kAudioHardwarePropertyDevices)).filter { id in
            !audioList(id, address(kAudioDevicePropertyStreams, scope)).isEmpty
                && audio(id, address(output ? kAudioDevicePropertyDeviceCanBeDefaultDevice : kAudioDevicePropertyDeviceCanBeDefaultDevice, scope), UInt32(1)) != 0
                && audio(id, address(kAudioDevicePropertyIsHidden), UInt32(0)) != 1
        }.map { ($0, audioName($0)) }
    }
    /// The level the menu bar shows. Some devices (most HDMI screens) have none.
    private static let level = AudioObjectPropertySelector(0x766D7663) // 'vmvc', kAudioHardwareServiceDeviceProperty_VirtualMainVolume
    var volume: Int? {
        if let v = audio(device, address(Self.level, scope), Float32(0)) ?? audio(device, address(kAudioDevicePropertyVolumeScalar, scope), Float32(0)) { return Int((v * 100).rounded()) }
        let sides = [UInt32(1), 2].compactMap { audio(device, address(kAudioDevicePropertyVolumeScalar, scope, $0), Float32(0)) }
        return sides.isEmpty ? nil : Int((sides.reduce(0, +) / Float32(sides.count) * 100).rounded())
    }
    func setVolume(_ percent: Int) -> Bool {
        let v = Float32(max(0, min(100, percent))) / 100
        if setAudio(device, address(Self.level, scope), v) || setAudio(device, address(kAudioDevicePropertyVolumeScalar, scope), v) { return true }
        return [UInt32(1), 2].map { setAudio(device, address(kAudioDevicePropertyVolumeScalar, scope, $0), v) }.contains(true)
    }
    var muted: Bool? { audio(device, address(kAudioDevicePropertyMute, scope), UInt32(0)).map { $0 != 0 } }
    func setMuted(_ on: Bool) -> Bool { setAudio(device, address(kAudioDevicePropertyMute, scope), UInt32(on ? 1 : 0)) }
    func choose(_ id: AudioObjectID) -> Bool { setAudio(system, chosen, id) }
    /// Whether any app but Hydra is sending sound out now (macOS 14.2 and later; nil: this Mac doesn't say).
    static var playing: Bool? {
        guard #available(macOS 14.2, *) else { return nil }
        let all = audioList(AudioObjectID(kAudioObjectSystemObject), address(kAudioHardwarePropertyProcessObjectList))
        guard !all.isEmpty else { return nil }
        return all.contains { p in
            guard audio(p, address(kAudioProcessPropertyIsRunningOutput), UInt32(0)) == 1, let pid = audio(p, address(kAudioProcessPropertyPID), pid_t(0)) else { return false }
            return !isRoamies(pid) && !ofHydra(pid)
        }
    }
    /// A helper of Hydra's, by the app its file lives in.
    private static func ofHydra(_ pid: pid_t) -> Bool {
        var path = [CChar](repeating: 0, count: 4096)
        guard proc_pidpath(pid, &path, 4096) > 0 else { return false }
        return String(cString: path).contains("/Hydra.app/")
    }
}

// ---------- screen and network ----------

private func symbol<T>(_ framework: String, _ name: String, _ type: T.Type) -> T? {
    guard let h = dlopen("/System/Library/PrivateFrameworks/\(framework).framework/\(framework)", RTLD_LAZY), let f = dlsym(h, name) else { return nil }
    return unsafeBitCast(f, to: type)
}
enum Screen {
    private static let builtin: CGDirectDisplayID? = {
        var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
        CGGetActiveDisplayList(16, &ids, &n)
        return ids.prefix(Int(n)).first { CGDisplayIsBuiltin($0) != 0 }
    }()
    /// The built-in screen's. macOS gives no reading for most other screens.
    static var brightness: Int? {
        guard let id = builtin, let read = symbol("DisplayServices", "DisplayServicesGetBrightness", (@convention(c) (UInt32, UnsafeMutablePointer<Float>) -> Int32).self) else { return nil }
        var v: Float = 0
        return read(id, &v) == 0 ? Int((v * 100).rounded()) : nil
    }
    static func setBrightness(_ percent: Int) -> Bool {
        guard let id = builtin, let write = symbol("DisplayServices", "DisplayServicesSetBrightness", (@convention(c) (UInt32, Float) -> Int32).self) else { return false }
        return write(id, Float(max(0, min(100, percent))) / 100) == 0
    }
    static var dark: Bool? { symbol("SkyLight", "SLSGetAppearanceThemeLegacy", (@convention(c) () -> Int32).self).map { $0() == 1 } }
    static func setDark(_ on: Bool) -> Bool {
        guard let write = symbol("SkyLight", "SLSSetAppearanceThemeLegacy", (@convention(c) (Int32) -> Void).self) else { return false }
        write(on ? 1 : 0)
        return true
    }
}

// ---------- one command for all of them ----------

private func plainName(_ s: String) -> String { s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil).filter { $0.isLetter || $0.isNumber } }
/// The one that is named, else the only one whose name holds those words.
private func pick<T>(_ list: [T], _ name: (T) -> String, _ want: String) -> T? {
    let w = plainName(want)
    guard !w.isEmpty else { return nil }
    if let same = list.first(where: { plainName(name($0)) == w }) { return same }
    let part = list.filter { plainName(name($0)).contains(w) || !plainName(name($0)).isEmpty && w.contains(plainName(name($0))) }
    return part.count == 1 ? part[0] : nil
}

private func macNow() -> [String: Any] {
    let out = Sound(output: true), mic = Sound(output: false), wifi = CWWiFiClient.shared().interface()
    var o: [String: Any] = ["output": out.name, "outputs": out.devices.map(\.name), "input": mic.name, "inputs": mic.devices.map(\.name)]
    o["volume"] = out.volume; o["muted"] = out.muted; o["microphone"] = mic.volume; o["microphone_muted"] = mic.muted
    o["brightness"] = Screen.brightness; o["dark_mode"] = Screen.dark; o["wifi"] = wifi?.powerOn(); o["playing"] = Sound.playing
    return o
}

/// A reading and the same one back from JSON, where true arrives as 1.
func sameReading(_ a: Any, _ b: Any) -> Bool {
    if let a = a as? NSNumber, let b = b as? NSNumber { return a == b }
    return a as? String != nil && a as? String == b as? String
}

/// {"get":true} reads them all. {"set":"volume","value":40} changes one and says what the Mac shows afterwards.
/// seen: the reading the caller judged a raise by. When it no longer holds, nothing is written.
func mac(_ spec: [String: Any]) -> Never {
    guard let what = spec["set"] as? String else { out(["ok": true, "now": macNow()]) }
    let before = macNow(), value = spec["value"]
    if let seen = spec["seen"], !(seen is NSNull), let was = before[what], !sameReading(was, seen) { fail("It changed in the meantime: it is \(was) now. Nothing was done.") }
    let sound = Sound(output: !["microphone", "microphone_muted", "input"].contains(what))
    func number() -> Int { guard let n = value as? NSNumber else { fail("\(what) needs a number from 0 to 100.") }; return max(0, min(100, n.intValue)) }
    func on() -> Bool { guard let b = value as? Bool else { fail("\(what) needs true or false.") }; return b }
    var wrote = false, reached: () -> Bool = { true }
    switch what {
    case "volume", "microphone":
        let n = number()
        wrote = sound.setVolume(n); reached = { abs((sound.volume ?? -99) - n) <= 4 }
    case "muted", "microphone_muted":
        let b = on()
        wrote = sound.setMuted(b); reached = { sound.muted == b }
    case "output", "input":
        let list = sound.devices, want = value as? String ?? ""
        guard let d = pick(list, { $0.name }, want) else { fail("There is no one device called \(want). There are: \(list.map(\.name).joined(separator: ", ")).") }
        wrote = sound.choose(d.id); reached = { sound.device == d.id }
    case "brightness":
        let n = number()
        wrote = Screen.setBrightness(n); reached = { abs((Screen.brightness ?? -99) - n) <= 4 }
    case "dark_mode":
        let b = on()
        wrote = Screen.setDark(b); reached = { Screen.dark == b }
    case "wifi":
        let b = on(), wifi = CWWiFiClient.shared().interface()
        do { try wifi?.setPower(b); wrote = wifi != nil } catch { fail("macOS did not let Hydra change Wi-Fi: \(error.localizedDescription)") }
        reached = { wifi?.powerOn() == b }
    default: fail("unknown setting \(what)")
    }
    guard wrote else { fail(["volume", "muted", "microphone", "microphone_muted"].contains(what) ? "\(sound.name) has no \(what.replacingOccurrences(of: "_", with: " ")) the Mac can set." : "This Mac can't set \(what.replacingOccurrences(of: "_", with: " ")) here.") }
    let ok = settles(1.5, reached), now = macNow()
    guard ok else { fail("\(what) was asked for but the Mac still shows \(now[what] ?? "nothing").") }
    var o: [String: Any] = ["ok": true, "now": now]
    o["was"] = before[what]; o["is"] = now[what]
    out(o)
}

/// The keyboard's own media keys: the app that played last answers them. They toggle, so what is heard now is checked before and after.
func media(_ name: String) -> Never {
    guard let key = ["play": 16, "pause": 16, "next": 17, "previous": 18][name] else { fail("play, pause, next or previous.") }
    let playing = Sound.playing
    if name == "pause", playing == false { out(["ok": true, "done": "nothing was playing, so nothing was pressed"]) }
    for down in [true, false] {
        let e = NSEvent.otherEvent(with: .systemDefined, location: .zero, modifierFlags: NSEvent.ModifierFlags(rawValue: down ? 0xA00 : 0xB00), timestamp: 0,
                                   windowNumber: 0, context: nil, subtype: 8, data1: (key << 16) | ((down ? 0xA : 0xB) << 8), data2: -1)
        e?.cgEvent?.post(tap: .cghidEventTap)
    }
    // An app can hold the speakers open without a sound, so "playing" before a play says nothing.
    guard name == "pause" && playing == true || name == "play" && playing == false else { out(["ok": true, "done": "pressed the \(name) key; macOS doesn't say what plays now"]) }
    let changed = settles(3, { Sound.playing == (name == "play") })
    out(["ok": true, "done": changed ? (name == "play" ? "sound is playing now" : "it is quiet now") : "pressed the \(name) key, but \(name == "play" ? "nothing is heard yet" : "something is still making sound")"])
}

// ---------- the right side of the menu bar: Control Center and what lives there ----------

private struct Extra { let el: AXUIElement, name: String, id: String }
private func barOwners() -> [NSRunningApplication] { NSWorkspace.shared.runningApplications.filter { ["com.apple.MenuBarAgent", "com.apple.controlcenter"].contains($0.bundleIdentifier ?? "") } }
private func kids(_ el: AXUIElement) -> [AXUIElement] { attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
private func label(_ el: AXUIElement) -> String {
    for name in [kAXDescriptionAttribute, kAXTitleAttribute, "AXAttributedDescription"] { if let s = strOf(attr(el, name)), !s.isEmpty { return s } }
    if let title = attr(el, kAXTitleUIElementAttribute) { return str(title as! AXUIElement, kAXValueAttribute) ?? "" }
    return ""
}
private func extras() -> [Extra] {
    var found: [Extra] = []
    for app in barOwners() {
        let root = AXUIElementCreateApplication(app.processIdentifier)
        var stack = [root] + [attr(root, "AXExtrasMenuBar")].compactMap { $0 as! AXUIElement? }, seen = 0
        while let el = stack.popLast(), seen < 400 {
            seen += 1
            // Each screen has its own copy of the bar: the first one stands for them all.
            if axRole(el) == "AXMenuBarItem", let id = str(el, "AXIdentifier"), id.hasPrefix("com.apple.menuextra.") { if !found.contains(where: { "com.apple.menuextra.\($0.id)" == id }) { found.append(Extra(el: el, name: label(el), id: String(id.dropFirst(20)))) }; continue }
            stack.append(contentsOf: kids(el))
        }
    }
    return found
}
private struct Control { let el: AXUIElement, name: String, id: String, role: String, value: String }
/// What the open panel offers: its switches, buttons and sliders.
private func panelControls() -> [Control] {
    var found: [Control] = []
    for app in barOwners() {
        let root = AXUIElementCreateApplication(app.processIdentifier)
        for win in axWindows(root) {
            var stack = [win], seen = 0
            while let el = stack.popLast(), seen < 600 {
                seen += 1
                let role = axRole(el), id = str(el, "AXIdentifier") ?? ""
                if id.hasPrefix("com.apple.menuextra.") { continue }
                if ["AXCheckBox", "AXButton", "AXSlider", "AXPopUpButton", "AXDisclosureTriangle", "AXMenuItem", "AXRadioButton"].contains(role) {
                    let name = label(el), v = attr(el, kAXValueAttribute)
                    if !name.isEmpty || !id.isEmpty { found.append(Control(el: el, name: name.isEmpty ? id.components(separatedBy: "-").last ?? id : name, id: id, role: String(role.dropFirst(2)), value: (v as? NSNumber).map { "\($0)" } ?? strOf(v) ?? "")) }
                }
                stack.append(contentsOf: kids(el).reversed())
            }
        }
    }
    return found
}
private func shown(_ c: [Control]) -> [[String: String]] { c.prefix(60).map { ["name": String($0.name.prefix(80)), "kind": $0.role, "value": $0.value] } }

/// {"open":"Control Center","press":["Focus","Do Not Disturb"]}: opens one item of the menu bar, presses inside it by name, reads what it
/// shows then, and closes it. Without open: the names of the items.
func menuBar(_ spec: [String: Any]) -> Never {
    let all = extras()
    guard let want = spec["open"] as? String else { out(["ok": true, "items": all.map { ["name": $0.name, "id": $0.id] }]) }
    guard let item = pick(all, { $0.id }, want) ?? pick(all, { $0.name }, want) else { fail("There is no \(want) in the menu bar. There are: \(all.map(\.name).joined(separator: ", ")).") }
    func close() { if !panelControls().isEmpty { AXUIElementPerformAction(item.el, kAXPressAction as CFString); _ = settles(0.6, { panelControls().isEmpty }) } }
    if panelControls().isEmpty {
        AXUIElementPerformAction(item.el, kAXPressAction as CFString)
        guard settles(2, { !panelControls().isEmpty }) else { fail("\(item.name) did not open.") }
    }
    var did: [String] = []
    for name in spec["press"] as? [String] ?? [] {
        var now: [Control] = [], hit: Control?
        _ = settles(1.5, { now = panelControls(); hit = pick(now, { $0.name }, name) ?? pick(now, { $0.id }, name); return hit != nil })
        guard let c = hit else { let names = now.map(\.name); close(); fail("\(did.isEmpty ? "" : "Pressed \(did.joined(separator: ", ")). ")There is no \(name) there. There are: \(names.prefix(40).joined(separator: ", ")).") }
        let was = shown(now)
        // A tile's small arrow opens its page; pressing the tile itself is a switch.
        if name != (spec["press"] as? [String])?.last, let more = actionNames(c.el).first(where: { $0.lowercased().contains("detail") }) { AXUIElementPerformAction(c.el, more as CFString) }
        else { AXUIElementPerformAction(c.el, kAXPressAction as CFString) }
        did.append(c.name)
        _ = settles(1.2, { shown(panelControls()) != was })
    }
    let now = shown(panelControls())
    close()
    out(["ok": true, "opened": item.name, "pressed": did, "controls": now])
}
private func actionNames(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    return AXUIElementCopyActionNames(el, &names) == .success ? names as? [String] ?? [] : []
}

// ---------- System Settings ----------

/// The pages this macOS has, by the names it shows for them.
private func panes() -> [(id: String, name: String)] {
    let dir = URL(fileURLWithPath: "/System/Library/ExtensionKit/Extensions")
    let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
    return files.compactMap { url in
        guard let b = Bundle(url: url), let id = b.bundleIdentifier, let ex = b.infoDictionary?["EXAppExtensionAttributes"] as? [String: Any],
              (ex["EXExtensionPointIdentifier"] as? String)?.contains("Settings.extension.ui") == true else { return nil }
        let own = (b.localizedInfoDictionary?["CFBundleDisplayName"] ?? b.infoDictionary?["CFBundleDisplayName"] ?? b.infoDictionary?["CFBundleName"]) as? String ?? ""
        // Some call themselves "FocusSettingsExtension": then the id's own word ("Focus-Settings") is the name.
        let word = id.components(separatedBy: ".").first { $0.hasSuffix("-Settings") }.map { $0.dropLast(9).replacingOccurrences(of: "-", with: " ") }
        return (id, own.contains("Extension") || own.isEmpty ? word ?? own.replacingOccurrences(of: "SettingsExtension", with: "").replacingOccurrences(of: "Extension", with: "") : own)
    }.sorted { $0.name < $1.name }
}
/// {"pane":"Displays"} opens that page of System Settings and waits until it shows.
func settingsPage(_ spec: [String: Any]) -> Never {
    let all = panes()
    guard let want = spec["pane"] as? String else { out(["ok": true, "panes": all.map(\.name)]) }
    guard let page = pick(all, { $0.name }, want), let url = URL(string: "x-apple.systempreferences:\(page.id)") else { fail("System Settings has no one page called \(want). There are: \(all.map(\.name).joined(separator: ", ")).") }
    guard NSWorkspace.shared.open(url) else { fail("System Settings did not open.") }
    let up = settles(5, { NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.systempreferences" && windows().contains { $0.pid == NSWorkspace.shared.frontmostApplication?.processIdentifier } })
    guard up else { fail("System Settings is still opening.") }
    out(["ok": true, "done": "System Settings shows \(page.name)"])
}
