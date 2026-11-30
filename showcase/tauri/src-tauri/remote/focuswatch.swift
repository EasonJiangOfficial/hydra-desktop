import AppKit
import ApplicationServices

/// Required focus subscriptions run on their own run loop so a blocked AX read or an encode completion cannot
/// postpone closing the sample fence. Main owns registration and cleanup.
final class CaptureFocusWatch {
    struct Owner: Hashable {
        let pid: pid_t
        let launched: Date

        init?(_ app: NSRunningApplication?) {
            guard let app, !app.isTerminated, let launched = app.launchDate else { return nil }
            self.pid = app.processIdentifier
            self.launched = launched
        }
    }

    private final class Callback {
        let fence: CaptureSampleFence
        let changed: () -> Void

        init(fence: CaptureSampleFence, changed: @escaping () -> Void) {
            self.fence = fence
            self.changed = changed
        }

        func invalidate() {
            fence.invalidateFocus()
            DispatchQueue.main.async(execute: changed)
        }
    }

    private let callback: Callback
    private var loop: CFRunLoop?
    private var owners = Set<Owner>()
    private var observers: [AXObserver] = []
    private var stopped = false

    init(fence: CaptureSampleFence, changed: @escaping () -> Void) {
        let callback = Callback(fence: fence, changed: changed)
        self.callback = callback
        Thread.detachNewThread { [weak self] in
            let loop = CFRunLoopGetCurrent()!
            let keepAlive = Port()
            RunLoop.current.add(keepAlive, forMode: .default)
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.stopped else { CFRunLoopStop(loop); return }
                self.loop = loop
                changed()
            }
            withExtendedLifetime(callback) { CFRunLoopRun() }
            callback.fence.invalidateFocus()
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.stopped else { return }
                self.loop = nil
                self.unwatch()
                changed()
            }
        }
    }

    /// A new registration always requires a new AX read. The caller's just-read state predates observation.
    func covers(_ targets: Set<Owner>) -> Bool {
        guard !stopped, let loop, !targets.isEmpty else { return false }
        if owners == targets { return true }
        unwatch()
        var added: [AXObserver] = []
        let context = Unmanaged.passUnretained(callback).toOpaque()
        for target in targets {
            var candidate: AXObserver?
            guard AXObserverCreate(target.pid, { _, _, _, info in
                guard let info else { return }
                Unmanaged<Callback>.fromOpaque(info).takeUnretainedValue().invalidate()
            }, &candidate) == .success, let candidate else { return false }
            let app = AXUIElementCreateApplication(target.pid)
            for notification in [kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification] {
                guard AXObserverAddNotification(candidate, app, notification as CFString, context) == .success else {
                    return false
                }
            }
            guard Owner(NSRunningApplication(processIdentifier: target.pid)) == target else { return false }
            added.append(candidate)
        }
        owners = targets
        observers = added
        for observer in observers {
            CFRunLoopAddSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode)
        }
        DispatchQueue.main.async(execute: callback.changed)
        return false
    }

    func unwatch() {
        guard !observers.isEmpty else { return }
        callback.fence.invalidateFocus()
        if let loop {
            for observer in observers {
                CFRunLoopRemoveSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode)
            }
        }
        observers.removeAll()
        owners.removeAll()
    }

    func stop() {
        stopped = true
        unwatch()
        if let loop { CFRunLoopStop(loop) }
        loop = nil
    }
}
