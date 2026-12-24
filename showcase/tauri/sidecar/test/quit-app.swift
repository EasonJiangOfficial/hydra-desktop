import AppKit

// The smallest app like Hydra (quit-native.test.mjs): it starts the helper beside it, and again whenever that ends, until it is told to quit.
var quitting = false, input: Pipe?
func say(_ line: String) { print(line); fflush(stdout) }
func start() {
    let helper = Process(), pipe = Pipe()
    helper.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("helper")
    helper.standardInput = pipe
    helper.terminationHandler = { _ in DispatchQueue.main.async { if !quitting { say("helper started again"); start() } } }
    input = pipe
    try! helper.run()
}
final class Quits: NSObject, NSApplicationDelegate {
    func applicationWillTerminate(_ notification: Notification) { quitting = true; say("app quits") }
}
let quits = Quits()
NSApplication.shared.delegate = quits
NSApplication.shared.setActivationPolicy(.prohibited)
start()
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { exit(3) }
NSApplication.shared.run()
