import AppKit

Thread { while readLine() != nil {}; exit(0) }.start()
NSApplication.shared.setActivationPolicy(.accessory)
PassQuitOn.install()
DispatchQueue.main.async { print("helper is up"); fflush(stdout) }
NSApplication.shared.run()
