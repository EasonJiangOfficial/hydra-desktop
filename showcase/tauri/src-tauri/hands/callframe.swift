import AppKit
import ScreenCaptureKit

@available(macOS 14.0, *)
func callFrame(_ target: String) -> Never {
    guard !readback.isEmpty, args.count == 5, args[4] == "observe",
          let w = resolveWin(target), target == "window:\(w.id)" else { fail("No active window.") }
    _ = checkedFrame(target)
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, _ in
        guard let win = content?.windows.first(where: { $0.windowID == w.id && $0.owningApplication?.processID == w.pid }),
              win.frame.width > 0, win.frame.height > 0 else { fail("Window unavailable.") }
        let filter = SCContentFilter(desktopIndependentWindow: win)
        let config = SCStreamConfiguration()
        let scale = min(1.0, 1280.0 / max(win.frame.width, win.frame.height))
        config.width = max(1, Int((win.frame.width * scale).rounded()))
        config.height = max(1, Int((win.frame.height * scale).rounded()))
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, _ in
            guard let image, let bytes = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else {
                fail("Window capture unavailable.")
            }
            DispatchQueue.main.async {
                out(["ok":true, "window":checkedFrame(target), "readback":readback,
                     "jpeg":bytes.base64EncodedString(), "pixels":[image.width,image.height]])
            }
        }
    }
    dispatchMain()
}
