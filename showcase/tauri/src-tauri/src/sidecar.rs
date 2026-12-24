// The Node sidecar (the agent): finding Node, starting it and reading its messages.

use super::*;
use std::io::{BufRead, BufReader};
use std::sync::atomic::AtomicU32;

fn find_node() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("ROAMIES_NODE") {
        return Some(PathBuf::from(p));
    }
    // The Node.js shipped inside the app (bundle.externalBin), so users don't need Node installed. Named roamies-node:
    // a .deb installs it as /usr/bin/roamies-node, and /usr/bin/node belongs to the nodejs package (#67).
    if let Some(p) = helper_binary("roamies-node") {
        return Some(p);
    }
    // GUI apps don't get the shell's PATH on macOS, so check the usual installs too.
    let exe = if cfg!(windows) { "node.exe" } else { "node" };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    for d in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "C:\\Program Files\\nodejs"] {
        dirs.push(PathBuf::from(d));
    }
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
}

fn sidecar_script(app: &AppHandle) -> Option<PathBuf> {
    let bundled = app.path().resource_dir().map(|d| d.join("sidecar").join("sidekick.mjs"));
    match bundled {
        Ok(p) if p.is_file() => Some(p),
        #[cfg(debug_assertions)]
        _ => Some(PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../sidecar/sidekick.mjs"))),
        #[cfg(not(debug_assertions))]
        _ => None,
    }
}

// Set once the app is quitting: the sidecar then exits on purpose and must not be restarted.
pub(crate) static QUITTING: AtomicBool = AtomicBool::new(false);
// Bumped per spawn, so a process replaced by a manual restart doesn't trigger an automatic one.
static GENERATION: AtomicUsize = AtomicUsize::new(0);
static CRASHES: Mutex<Vec<Instant>> = Mutex::new(Vec::new());
/// The process id of the sidecar that runs now, 0 when none does.
static RUNNING: AtomicU32 = AtomicU32::new(0);
/// How long quitting waits for the sidecar's last saves. All of Hydra is gone 3 seconds after Quit.
const LAST_SAVES: Duration = Duration::from_millis(2200);
const BACKOFF_SECS: [u64; 3] = [1, 3, 10];

pub(crate) fn spawn_sidecar(app: &AppHandle) {
    let Some(node) = find_node() else {
        fallback_menu(app, "Hydra is missing a part; reinstall it");
        return;
    };
    let Some(script) = sidecar_script(app) else {
        fallback_menu(app, "Hydra is missing a part; reinstall it");
        return;
    };
    let stderr = log_stdio("sidekick.log");
    let mut cmd = Command::new(node);
    hide_console(&mut cmd);
    cmd.arg(&script)
        .env("ROAMIES_VERSION", app.package_info().version.to_string())
        .env("ROAMIES_HANDS", helper_binary("roamies-hands").map(|p| p.to_string_lossy().into_owned()).unwrap_or_default())
        .env("ROAMIES_REMOTE", helper_binary("roamies-remote").map(|p| p.to_string_lossy().into_owned()).unwrap_or_default())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr);
    // Linux: "x11" or "wayland", for what the sidecar offers and how it words things (platform.mjs).
    // Windows: which program owns the tray icon, so the sidecar can show it next to the clock (wintray.mjs).
    #[cfg(windows)]
    cmd.env("ROAMIES_EXE", std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default());
    #[cfg(target_os = "linux")]
    cmd.env("ROAMIES_SESSION", crate::linux::session().name()).env("ROAMIES_LAUNCH", crate::linux::launch_command());
    if let Some(dir) = script.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(target_os = "macos")]
    if GENERATION.load(Ordering::SeqCst) != 0 {
        cmd.env("HYDRA_SILENT_KEYCHAIN", "1");
    }
    own_group(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            fallback_menu(app, &format!("Hydra failed to start: {e}"));
            return;
        }
    };
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    *app.state::<Sidecar>().0.lock().unwrap() = child.stdin.take();
    #[cfg(target_os = "macos")]
    ring_cursor::reset(app);
    #[cfg(target_os = "macos")]
    hydra::desktop_settings::resync(app);
    let stdout = child.stdout.take().expect("piped stdout");
    let pid = child.id();
    RUNNING.store(pid, Ordering::SeqCst);
    let app = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || {
                if GENERATION.load(Ordering::SeqCst) == generation {
                    handle_sidecar(&app2, msg);
                }
            });
        }
        end_orphans(pid, child.wait().ok());
        let _ = RUNNING.compare_exchange(pid, 0, Ordering::SeqCst, Ordering::SeqCst);
        {
            let sidecar = app.state::<Sidecar>();
            let mut stdin = sidecar.0.lock().unwrap();
            // A retired process must not clear the writer already installed by its replacement.
            if GENERATION.load(Ordering::SeqCst) == generation {
                *stdin = None;
            }
        }
        if QUITTING.load(Ordering::SeqCst) || GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || {
                if GENERATION.load(Ordering::SeqCst) == generation {
                    ring_cursor::reset(&app2);
                    hydra::desktop_settings::push(&app2, &json!({ "kind": "settings_restarting" }));
                }
            });
        }
        let attempt = {
            let mut crashes = CRASHES.lock().unwrap();
            crashes.retain(|t| t.elapsed() < Duration::from_secs(300));
            crashes.push(Instant::now());
            crashes.len()
        };
        let app2 = app.clone();
        if attempt > BACKOFF_SECS.len() {
            let _ = app.run_on_main_thread(move || fallback_menu(&app2, "Hydra stopped"));
            return;
        }
        thread::sleep(Duration::from_secs(BACKOFF_SECS[attempt - 1]));
        if QUITTING.load(Ordering::SeqCst) || GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let _ = app.run_on_main_thread(move || spawn_sidecar(&app2));
    });
}

/// Quitting: the sidecar hears it (tell), its input ends, and it has LAST_SAVES to go by itself. Then it is ended.
pub(crate) fn finish(app: &AppHandle, tell: bool) {
    let app = app.clone();
    // A sidecar that hangs doesn't read either: writing to it must not hold up the quit.
    finish_with(&RUNNING, LAST_SAVES, move || {
        if tell {
            to_sidecar(&app, &json!({ "type": "app_quit" }));
        }
        app.state::<Sidecar>().0.lock().unwrap().take();
    });
}

fn finish_with(running: &AtomicU32, limit: Duration, farewell: impl FnOnce() + Send + 'static) {
    let end = Instant::now() + limit;
    thread::spawn(farewell);
    while running.load(Ordering::SeqCst) != 0 && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    #[cfg(unix)]
    match running.load(Ordering::SeqCst) {
        0 => {}
        pid => {
            let whole = if cfg!(target_os = "macos") { format!("-{pid}") } else { pid.to_string() };
            let _ = Command::new("/bin/kill").args(["-KILL", "--", &whole]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }
}

// macOS: the sidecar leads its own process group, so if it's killed outright (force quit, out of memory) the Claude
// Code it started goes too; on any normal exit Node ends it itself. Not Linux: apps opened there with xdg-open or gio
// can land in the group, and must outlive a sidecar crash.
#[cfg(target_os = "macos")]
fn own_group(cmd: &mut Command) {
    std::os::unix::process::CommandExt::process_group(cmd, 0);
}
#[cfg(not(target_os = "macos"))]
fn own_group(_: &mut Command) {}

fn end_orphans(pid: u32, status: Option<std::process::ExitStatus>) {
    #[cfg(target_os = "macos")]
    if status.and_then(|s| std::os::unix::process::ExitStatusExt::signal(&s)).is_some() {
        let _ = Command::new("/bin/kill").args(["-TERM", "--", &format!("-{pid}")]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (pid, status);
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    // A stand-in sidecar starts a long child (like Claude Code), then is killed outright: the child must not outlive it.
    #[test]
    fn a_sidecar_killed_outright_takes_its_children_with_it() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 60 & echo $!; kill -KILL $$"]).stdout(Stdio::piped());
        own_group(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let orphan: u32 = line.trim().parse().unwrap();
        end_orphans(child.id(), child.wait().ok());
        let alive = || Command::new("/bin/kill").args(["-0", &orphan.to_string()]).stderr(Stdio::null()).status().unwrap().success();
        let end = Instant::now() + Duration::from_secs(3);
        while alive() && Instant::now() < end {
            thread::sleep(Duration::from_millis(50));
        }
        assert!(!alive(), "the sidecar's child was left running");
    }

    #[test]
    fn a_normal_exit_leaves_the_group_alone() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 60 & echo $!"]).stdout(Stdio::piped());
        own_group(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let kid = line.trim().to_string();
        end_orphans(child.id(), child.wait().ok());
        let alive = Command::new("/bin/kill").args(["-0", &kid]).status().unwrap().success();
        let _ = Command::new("/bin/kill").args(["-KILL", &kid]).status();
        assert!(alive, "only a sidecar killed by a signal has its group ended");
    }

    #[test]
    fn a_sidecar_that_hangs_is_ended_and_one_that_goes_by_itself_is_not_waited_for() {
        for (script, hangs) in [("trap '' TERM; sleep 60 & wait; sleep 60", true), ("cat >/dev/null", false)] {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", script]).stdin(Stdio::piped());
            own_group(&mut cmd);
            let mut child = cmd.spawn().unwrap();
            let (stdin, pid) = (child.stdin.take(), child.id());
            let running = std::sync::Arc::new(AtomicU32::new(pid));
            let seen = running.clone();
            let gone = thread::spawn(move || {
                let _ = child.wait();
                seen.store(0, Ordering::SeqCst);
            });
            let start = Instant::now();
            finish_with(&running, Duration::from_millis(600), move || drop(stdin));
            gone.join().unwrap();
            assert_eq!(start.elapsed() >= Duration::from_millis(600), hangs, "{script}");
            assert!(start.elapsed() < Duration::from_secs(3), "{script}");
        }
    }
}
