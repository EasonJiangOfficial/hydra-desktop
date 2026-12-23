import Foundation

/// The microphone opens only for the app. Any other start (a terminal, a script, a wrong option) ends here, before a key or the mic is watched.
enum Launch {
    /// What src/voice.rs gives the helper, each with its value. --chord is always there.
    static let options: Set<String> = ["--chord", "--model", "--sounds", "--test-audio"]

    /// nil when it may run, else why not.
    static func refusal(args: [String], parent: String?, piped: Bool) -> String? {
        var i = 1, chord = false
        while i < args.count {
            guard options.contains(args[i]), i + 1 < args.count, !args[i + 1].hasPrefix("--") else { return "it doesn't know \(args[i])" }
            chord = chord || args[i] == "--chord"
            i += 2
        }
        guard chord else { return "the talk keys are missing" }
        guard piped else { return "nothing is connected to it" }
        let name = parent.map { ($0 as NSString).lastPathComponent } ?? ""
        return name == "roamies" ? nil : "the app didn't start it"
    }

    static func refusal() -> String? {
        var path = [CChar](repeating: 0, count: 4096), info = stat()
        let known = proc_pidpath(getppid(), &path, UInt32(path.count)) > 0
        return refusal(args: CommandLine.arguments, parent: known ? String(cString: path) : nil, piped: fstat(STDIN_FILENO, &info) == 0 && info.st_mode & S_IFMT == S_IFIFO)
    }

    static func test() -> Int32 {
        let app = "/Applications/Hydra.app/Contents/MacOS/roamies", good = ["voice", "--chord", "ctrl,alt", "--sounds", "/x/sounds"]
        var bad = 0
        func check(_ name: String, _ ok: Bool) { print("\(ok ? "ok" : "FAIL") \(name)"); if !ok { bad += 1 } }
        check("the app starts it", refusal(args: good, parent: app, piped: true) == nil)
        check("a chord with no keys is still the app", refusal(args: ["voice", "--chord", ""], parent: app, piped: true) == nil)
        check("--help", refusal(args: ["voice", "--help"], parent: app, piped: true) != nil)
        check("an unknown option after good ones", refusal(args: good + ["--loud"], parent: app, piped: true) != nil)
        check("nothing at all", refusal(args: ["voice"], parent: app, piped: true) != nil)
        check("a chord with nothing after it", refusal(args: ["voice", "--chord"], parent: app, piped: true) != nil)
        for other in ["/bin/zsh", "/opt/homebrew/bin/node", "/x/roamies-node", "/x/not-roamies"] { check("started by \(other)", refusal(args: good, parent: other, piped: true) != nil) }
        check("a parent nobody can name", refusal(args: good, parent: nil, piped: true) != nil)
        check("no pipe", refusal(args: good, parent: app, piped: false) != nil)
        return bad == 0 ? 0 : 1
    }
}
