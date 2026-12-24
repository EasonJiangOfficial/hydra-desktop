import AppKit

/// Hydra's helpers live inside Hydra.app, so macOS knows them by Hydra's own name and id. A quit meant for Hydra (an Apple event, log out) can
/// reach a helper instead. It passes the quit on to the app itself and stays until that ends it: gone sooner, the app would start it again.
final class PassQuitOn: NSObject, NSApplicationDelegate {
    private static let shared = PassQuitOn()
    /// Before NSApplication.run().
    static func install() { NSApplication.shared.delegate = shared }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let app = Bundle.main.bundleURL.resolvingSymlinksInPath(), main = Bundle.main.infoDictionary?["CFBundleExecutable"] as? String
        guard let id = Bundle.main.bundleIdentifier, let main else { return .terminateNow }
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: id).filter {
            $0.processIdentifier != getpid() && $0.executableURL?.lastPathComponent == main && $0.bundleURL?.resolvingSymlinksInPath() == app
        }
        guard apps.filter({ $0.terminate() }).count > 0 else { return .terminateNow }
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) { exit(0) }
        return .terminateLater
    }
}
