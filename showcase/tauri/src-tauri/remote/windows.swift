// The on-screen windows (id, pid, bundle id, app, title, bounds, the front window's document or address), read every
// 100 ms and sent only when they change. The sidecar decides what is hidden (safety.mjs): this helper holds no list.
import AppKit
import ApplicationServices

enum Windows {
    static var bundles: [pid_t: String] = [:]
    static func bundle(_ pid: pid_t) -> String {
        if let b = bundles[pid] { return b }
        let b = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
        bundles[pid] = b
        return b
    }

    /// The front app's focused window: its file (AXDocument) or, in a browser, its address.
    static func front() throws -> (pid: pid_t, doc: String) {
        guard let app = NSWorkspace.shared.frontmostApplication else { throw Hit.MetadataError.unavailable }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        var document = ""
        if let window = try Hit.readOptional(ax, kAXFocusedWindowAttribute, allowUnsupported: false) {
            guard CFGetTypeID(window) == AXUIElementGetTypeID() else { throw Hit.MetadataError.unavailable }
            if let raw = try Hit.readOptional(window as! AXUIElement, kAXDocumentAttribute) {
                guard let value = raw as? String else { throw Hit.MetadataError.unavailable }
                document = String(value.prefix(500))
            }
        }
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else { throw Hit.MetadataError.unavailable }
        return (app.processIdentifier, document)
    }

    /// skip: our own windows (the pill), never classified and never a shield.
    static func list(skip: Set<Int>) -> [[String: Any]]? {
        guard let raw = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
              let fr = try? front() else { return nil }
        var out: [[String: Any]] = [], seenFront = false
        for w in raw {
            let owner = w[kCGWindowOwnerName as String] as? String ?? ""
            if owner == "Window Server" || (w[kCGWindowAlpha as String] as? Double ?? 1) <= 0 { continue }
            guard let id = w[kCGWindowNumber as String] as? Int else { return nil }
            if skip.contains(id) { continue }
            guard let rawPID = w[kCGWindowOwnerPID as String] as? Int, let pid = pid_t(exactly: rawPID), pid > 0,
                  let bd = w[kCGWindowBounds as String] as? NSDictionary, let b = CGRect(dictionaryRepresentation: bd),
                  [b.minX, b.minY, b.width, b.height].allSatisfy(\.isFinite) else { return nil }
            if b.width < 1 || b.height < 1 { continue }
            // The Dock's and WindowManager's own windows (Mission Control, App Exposé, Stage Manager, Launchpad) draw
            // thumbnails of other windows away from their frames: sent as overlays, never classified or a key target.
            if owner == "Dock" || owner == "WindowManager" {
                out.append(["id": id, "pid": Int(pid), "app": owner, "overlay": true, "bounds": [b.minX, b.minY, b.width, b.height].map { Double($0) }, "layer": w[kCGWindowLayer as String] as? Int ?? 0])
                continue
            }
            let identifier = bundle(pid)
            guard !owner.isEmpty || !identifier.isEmpty else { return nil }
            var item: [String: Any] = ["id": id, "pid": Int(pid), "bundle": identifier, "app": owner, "title": w[kCGWindowName as String] as? String ?? "",
                                       "bounds": [b.minX, b.minY, b.width, b.height].map { Double($0) }, "layer": w[kCGWindowLayer as String] as? Int ?? 0]
            // The front app's first normal window is its focused one (the list is front to back).
            if !seenFront, fr.pid == pid, (item["layer"] as? Int) == 0 {
                seenFront = true
                item["front"] = true
                if !fr.doc.isEmpty { if fr.doc.hasPrefix("file:") { item["document"] = URL(string: fr.doc)?.path ?? fr.doc } else { item["url"] = fr.doc } }
            }
            out.append(item)
        }
        if !seenFront { markFront(&out, pid: fr.pid) }
        return out
    }

    /// The front app has no normal window (a password manager's floating Quick Access panel, say): its first window,
    /// at any layer, is the front one, so no key goes to it from the phone.
    static func markFront(_ out: inout [[String: Any]], pid: pid_t) {
        if let i = out.firstIndex(where: { ($0["pid"] as? Int) == Int(pid) }) { out[i]["front"] = true }
    }

    static func matchingWindow(_ list: [[String: Any]], pid: pid_t, frame: [Double]) -> Int? {
        let ids = list.compactMap { row -> Int? in
            guard row["pid"] as? Int == Int(pid), row["layer"] as? Int == 0, row["overlay"] as? Bool != true,
                  row["bounds"] as? [Double] == frame else { return nil }
            return row["id"] as? Int
        }
        return ids.count == 1 ? ids.first : nil
    }

    /// The only observed layout change is WindowServer confirming the original window's prior AX translation.
    static func confirmsMove(_ before: [[String: Any]], _ after: [[String: Any]], id: Int, pid: pid_t,
                             from: [Double], to: [Double]) -> Bool {
        guard before.count == after.count, from.count == 4, to.count == 4,
              from != to, from.suffix(2) == to.suffix(2) else { return false }
        var found = false
        for (old, current) in zip(before, after) {
            if old["id"] as? Int == id {
                guard !found, current["id"] as? Int == id,
                      old["pid"] as? Int == Int(pid), old["layer"] as? Int == 0, old["overlay"] as? Bool != true,
                      old["bounds"] as? [Double] == from, current["bounds"] as? [Double] == to else { return false }
                var translated = old
                translated["bounds"] = to
                guard NSDictionary(dictionary: translated).isEqual(to: current) else { return false }
                found = true
            } else if !NSDictionary(dictionary: old).isEqual(to: current) {
                return false
            }
        }
        return found
    }

    /// A list's identity, to send only on a change.
    static func key(_ l: [[String: Any]]) -> String {
        (try? JSONSerialization.data(withJSONObject: l, options: [.sortedKeys])).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
}
