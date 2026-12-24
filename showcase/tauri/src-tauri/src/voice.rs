// Voice helper (macOS: Apple speech; Windows: Parakeet on the PC) and the global shortcuts.

use super::*;
use std::cell::RefCell;
use std::io::{BufRead, BufReader, Write};
use std::process::Child;
use std::sync::atomic::AtomicU32;
#[cfg(target_os = "macos")]
use std::{collections::HashMap, sync::{Arc, mpsc}};

#[cfg(target_os = "macos")]
#[derive(Default)]
struct PermissionChannel {
    supported: Option<bool>,
    pending: HashMap<u32, mpsc::SyncSender<Value>>,
}

#[cfg(target_os = "macos")]
static PERMISSION_REQUEST: AtomicU32 = AtomicU32::new(0);

pub(crate) struct VoiceWorker {
    child: Child,
    #[cfg(target_os = "macos")]
    area: voice_area::VoiceArea,
    #[cfg(target_os = "macos")]
    permissions: Arc<Mutex<PermissionChannel>>,
    #[cfg(target_os = "macos")]
    epoch: usize,
}

/// Id of the registered show/hide hotkey, read by the hotkey event handler.
static SUMMON_ID: AtomicU32 = AtomicU32::new(0);
/// Id of the registered "ask about an area" hotkey.
static SNAP_ID: AtomicU32 = AtomicU32::new(0);
static LIST_ID: AtomicU32 = AtomicU32::new(0);
/// Id of the Esc hotkey, held only while the Roamie is on screen (0 when it isn't).
static ESC_ID: AtomicU32 = AtomicU32::new(0);

thread_local! {
    // The hotkey manager must live on the main thread; it also owns the current show/hide hotkey.
    static HOTKEYS: RefCell<Option<(global_hotkey::GlobalHotKeyManager, [Option<global_hotkey::hotkey::HotKey>; 3])>> = const { RefCell::new(None) };
    // The overlays that have the Roamie (or its card, or its ask field) on screen right now.
    static ESC_UP: RefCell<std::collections::HashSet<String>> = RefCell::new(std::collections::HashSet::new());
}

/// How the voice helper last ended on its own, and how many times it has, for diagnostics.
static VOICE_EXIT: std::sync::Mutex<Option<(Value, u32)>> = std::sync::Mutex::new(None);

pub(crate) fn last_voice_exit() -> Value {
    VOICE_EXIT.lock().ok().and_then(|e| e.clone()).map(|(how, times)| json!({ "last": how, "times": times })).unwrap_or(Value::Null)
}

pub(crate) fn voice_binary() -> Option<PathBuf> {
    helper_binary("roamies-voice")
}

pub(crate) fn start_voice(app: &AppHandle) {
    if sidecar::QUITTING.load(Ordering::SeqCst) {
        return;
    }
    let state = app.state::<Voice>();
    state.3.store(true, Ordering::Relaxed);
    if state.0.lock().unwrap().is_some() {
        return;
    }
    let Some(bin) = voice_binary() else {
        eprintln!("voice helper not found next to the app binary");
        return;
    };
    let chord = app.state::<TalkChord>().0.lock().unwrap().join(",");
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "macos")]
    let area = match voice_area::VoiceArea::new() {
        Ok(area) => area,
        Err(e) => { eprintln!("voice helper temporary directory failed: {e}"); return; }
    };
    // Foundation's NSTemporaryDirectory follows this setting, including on older bundled helpers.
    #[cfg(target_os = "macos")]
    cmd.env("TMPDIR", area.path());
    cmd.arg("--chord").arg(chord);
    if let Some(dir) = app.state::<VoiceModel>().0.lock().unwrap().clone() {
        cmd.arg("--model").arg(dir);
    }
    // Microsoft's ONNX Runtime, bundled as a resource (fetch-onnxruntime.sh); the helper loads it at run time.
    #[cfg(any(windows, target_os = "linux"))]
    if let Ok(dir) = app.path().resource_dir() {
        cmd.arg("--ort").arg(dir.join(if cfg!(windows) { "onnxruntime.dll" } else { "libonnxruntime.so" }));
    }
    // Hydra's cues (voice/cue.swift): the overlay's rendered chimes, bundled as a resource (tauri.macos.conf.json).
    #[cfg(target_os = "macos")]
    if let Ok(dir) = app.path().resource_dir() {
        cmd.arg("--sounds").arg(dir.join("sounds"));
    }
    // Debug builds: ROAMIES_TEST_AUDIO=<wav> stands in for the microphone, to test talking with no mic (CI, Docker).
    #[cfg(debug_assertions)]
    if let Some(wav) = std::env::var_os("ROAMIES_TEST_AUDIO") {
        cmd.arg("--test-audio").arg(wav);
    }
    let mut child = match hide_console(&mut cmd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(log_stdio("sidekick-voice.log")).spawn() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("voice helper failed to start: {e}");
            return;
        }
    };
    let stdout = child.stdout.take().expect("piped stdout");
    let pid = child.id();
    let epoch = state.2.advance();
    #[cfg(target_os = "macos")]
    let permissions = Arc::new(Mutex::new(PermissionChannel::default()));
    *state.0.lock().unwrap() = Some(VoiceWorker {
        child,
        #[cfg(target_os = "macos")]
        area,
        #[cfg(target_os = "macos")]
        permissions: permissions.clone(),
        #[cfg(target_os = "macos")]
        epoch,
    });
    let app = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
            #[cfg(target_os = "macos")]
            if msg.get("type").and_then(Value::as_str) == Some("ready") {
                permissions.lock().unwrap().supported = Some(msg.get("permissionStatus").and_then(Value::as_bool) == Some(true));
            }
            #[cfg(target_os = "macos")]
            if msg.get("type").and_then(Value::as_str) == Some("permission_status") {
                if app.state::<Voice>().2.owns(epoch) {
                    let request = msg.get("request").and_then(Value::as_u64).and_then(|id| u32::try_from(id).ok());
                    if let Some(reply) = request.and_then(|id| permissions.lock().unwrap().pending.remove(&id)) {
                        let _ = reply.send(msg.get("status").cloned().unwrap_or(Value::Null));
                    }
                }
                continue;
            }
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || {
                if app2.state::<Voice>().2.owns(epoch) { handle_voice(&app2, msg); }
            });
        }
        #[cfg(target_os = "macos")]
        permissions.lock().unwrap().pending.clear();
        // Exited: anything it was drawing is gone, so the page draws the sidekick again.
        {
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || {
                if app2.state::<Voice>().2.owns(epoch) {
                    #[cfg(target_os = "macos")]
                    ring_cursor::reset(&app2);
                    to_sidekick_buddy(&app2, &json!({ "state": "gone" }));
                }
            });
        }
        // If it is still the wanted helper, it died on its own: retry a few times.
        let state = app.state::<Voice>();
        let ours = {
            let mut slot = state.0.lock().unwrap();
            let ours = state.2.owns(epoch) && slot.as_ref().map(|worker| worker.child.id()) == Some(pid);
            if ours {
                if let Some(mut c) = slot.take() {
                    if let Ok(status) = c.child.wait() {
                        let how = exit_info(status);
                        eprintln!("voice helper exited: {how}");
                        if let Ok(mut e) = VOICE_EXIT.lock() {
                            let times = e.as_ref().map_or(0, |(_, n)| *n) + 1;
                            *e = Some((how, times));
                        }
                    }
                }
            }
            ours
        };
        if ours && state.1.fetch_add(1, Ordering::Relaxed) < 3 {
            thread::sleep(Duration::from_secs(1));
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || {
                if app2.state::<Voice>().2.owns(epoch) { start_voice(&app2); }
            });
        }
    });
}

pub(crate) fn stop_voice(app: &AppHandle) {
    app.state::<Voice>().3.store(false, Ordering::Relaxed);
    retire_voice(app);
    to_overlays(app, &json!({ "kind": "voice", "type": "state", "state": "idle" }));
}

fn retire_voice(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    ring_cursor::reset(app);
    let state = app.state::<Voice>();
    state.2.advance();
    let child = state.0.lock().unwrap().take();
    if let Some(mut c) = child {
        #[cfg(target_os = "macos")]
        c.permissions.lock().unwrap().pending.clear();
        let _ = c.child.kill();
        let _ = c.child.wait();
    }
}

/// Quitting: the helper goes now, and start_voice starts no other. A helper that holds the lock ends when its input does.
pub(crate) fn finish(app: &AppHandle) {
    let state = app.state::<Voice>();
    state.3.store(false, Ordering::Relaxed);
    state.2.advance();
    let worker = state.0.try_lock().ok().and_then(|mut slot| slot.take());
    if let Some(mut worker) = worker {
        let _ = worker.child.kill();
        let _ = worker.child.wait();
    }
}

/// A replacement pairing needs a fresh audio process, including for helpers that predate reset acknowledgments.
pub(crate) fn reset_voice_pairing(app: &AppHandle, reset: &str) {
    let wanted = app.state::<Voice>().3.load(Ordering::Relaxed);
    retire_voice(app);
    to_sidekick_buddy(app, &json!({ "state": "gone" }));
    to_sidecar(app, &json!({ "type": "voice_take_reset", "reset": reset }));
    if wanted { start_voice(app); }
}

pub(crate) fn to_voice(app: &AppHandle, msg: &Value) {
    if let Some(child) = app.state::<Voice>().0.lock().unwrap().as_mut() {
        if let Some(stdin) = child.child.stdin.as_mut() {
            let _ = writeln!(stdin, "{msg}");
        }
    }
}

/// The app plays one of Hydra's sounds itself: the helper's clap detector must not hear it as claps.
#[cfg(target_os = "macos")]
pub(crate) struct OwnSound<'a>(&'a AppHandle);
#[cfg(target_os = "macos")]
static OWN_SOUNDS: AtomicU32 = AtomicU32::new(0);

#[cfg(target_os = "macos")]
impl<'a> OwnSound<'a> {
    pub(crate) fn start(app: &'a AppHandle) -> Self {
        OWN_SOUNDS.fetch_add(1, Ordering::SeqCst);
        to_voice(app, &json!({ "cmd": "own_sound", "on": true }));
        Self(app)
    }
}

#[cfg(target_os = "macos")]
impl Drop for OwnSound<'_> {
    fn drop(&mut self) {
        if OWN_SOUNDS.fetch_sub(1, Ordering::SeqCst) == 1 {
            to_voice(self.0, &json!({ "cmd": "own_sound", "on": false }));
        }
    }
}

/// A helper that starts in the middle of one of those sounds hears about it before it hears the room.
#[cfg(target_os = "macos")]
pub(crate) fn tell_own_sound(app: &AppHandle) {
    if OWN_SOUNDS.load(Ordering::SeqCst) > 0 {
        to_voice(app, &json!({ "cmd": "own_sound", "on": true }));
    }
}

/// Permission checks must use the worker consuming the audio. A separate
/// utility process can get a different effective macOS privacy identity.
#[cfg(target_os = "macos")]
pub(crate) fn live_permissions(app: &AppHandle, request_kind: Option<&str>) -> Option<Value> {
    let state = app.state::<Voice>();
    let request = PERMISSION_REQUEST.fetch_add(1, Ordering::Relaxed);
    let (permissions, receiver, epoch) = {
        let mut slot = state.0.lock().unwrap();
        let Some(worker) = slot.as_mut() else {
            return state.3.load(Ordering::Relaxed).then_some(Value::Null);
        };
        let Some(stdin) = worker.child.stdin.as_mut() else { return Some(Value::Null); };
        let permissions = worker.permissions.clone();
        let (sender, receiver) = mpsc::sync_channel(1);
        {
            let mut channel = permissions.lock().unwrap();
            match channel.supported {
                Some(true) => { channel.pending.insert(request, sender); }
                Some(false) => return None, // An older worker never answers this command.
                None => return Some(Value::Null), // The worker has yet to announce its capabilities.
            }
        }
        let msg = json!({ "cmd": "permission_status", "request": request, "prompt": request_kind });
        if writeln!(stdin, "{msg}").is_err() {
            permissions.lock().unwrap().pending.remove(&request);
            return Some(Value::Null);
        }
        (permissions, receiver, worker.epoch)
    };
    let wait = Duration::from_secs(if request_kind.is_some() { 120 } else { 1 });
    let status = receiver.recv_timeout(wait).unwrap_or(Value::Null);
    permissions.lock().unwrap().pending.remove(&request);
    Some(if state.2.owns(epoch) { status } else { Value::Null })
}

#[cfg(target_os = "macos")]
pub(crate) fn notification_cue(app: &AppHandle) -> bool {
    let state = app.state::<Voice>();
    let mut slot = state.0.lock().unwrap();
    slot.as_mut().and_then(|worker| worker.child.stdin.as_mut())
        .is_some_and(|stdin| writeln!(stdin, r#"{{"cmd":"cue","name":"notify"}}"#).is_ok())
}

/// Tell the voice helper to drop a talk-chord press that turned out to be the show/hide shortcut.
fn cancel_voice(app: &AppHandle) {
    to_voice(app, &json!({ "cmd": "cancel" }));
}

/// Show/hide shortcut (default ⌃⌥S): brings the sidekick forward, or sends it away if it's out.
/// Must run on the main thread.
pub(crate) fn init_hotkeys(app: &AppHandle) {
    use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
    match GlobalHotKeyManager::new() {
        Ok(m) => HOTKEYS.with(|h| *h.borrow_mut() = Some((m, [None, None, None]))),
        Err(e) => return eprintln!("hotkeys unavailable: {e}"),
    }
    let app = app.clone();
    GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
        if e.state() != HotKeyState::Pressed {
            return;
        }
        let summon = e.id() == SUMMON_ID.load(Ordering::Relaxed);
        let snap = e.id() == SNAP_ID.load(Ordering::Relaxed);
        let list = e.id() == LIST_ID.load(Ordering::Relaxed);
        let esc = e.id() != 0 && e.id() == ESC_ID.load(Ordering::Relaxed);
        if esc {
            // The panel has the keyboard: Esc closes it, as it would without this hotkey.
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || {
                let panel = app2.get_webview_window(PANEL_LABEL).filter(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false));
                if panel.is_some() {
                    hide_panel(&app2, "esc");
                } else {
                    to_overlays(&app2, &json!({ "kind": "esc" }));
                }
            });
            return;
        }
        if !summon && !snap && !list {
            return;
        }
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            // Both shortcuts share modifiers with the talk chord; that press wasn't a request to talk.
            cancel_voice(&app2);
            if summon {
                to_overlays(&app2, &json!({ "kind": "summon" }));
            } else if list {
                to_sidecar(&app2, &json!({ "type": "show_list" }));
            } else {
                to_sidecar(&app2, &json!({ "type": "snap" }));
            }
        });
    }));
}

/// Swaps one global shortcut (0 = show/hide, 1 = ask about an area, 2 = show the list). On failure (bad format, or
/// another app owns it) the old one stays.
pub(crate) fn set_hotkey(slot: usize, accel: &str) -> Result<(), String> {
    use global_hotkey::hotkey::HotKey;
    let new: HotKey = accel.parse().map_err(|e| format!("{e}"))?;
    let id_slot = [&SUMMON_ID, &SNAP_ID, &LIST_ID][slot];
    HOTKEYS.with(|h| {
        let mut h = h.borrow_mut();
        let Some((manager, keys)) = h.as_mut() else { return Err("hotkeys unavailable".to_string()) };
        let current = keys[slot];
        if current.map(|c| c.id()) == Some(new.id()) {
            return Ok(());
        }
        if keys.iter().enumerate().any(|(i, k)| i != slot && k.map(|c| c.id()) == Some(new.id())) {
            return Err("already used by the other Hydra shortcut".to_string());
        }
        if let Some(old) = current {
            let _ = manager.unregister(old);
        }
        match manager.register(new) {
            Ok(()) => {
                keys[slot] = Some(new);
                id_slot.store(new.id(), Ordering::Relaxed);
                Ok(())
            }
            Err(e) => {
                if let Some(old) = current {
                    let _ = manager.register(old);
                }
                Err(format!("{e}"))
            }
        }
    })
}

/// Esc stops the Roamie's answer, or sends it away when it's idle (overlay host.js decides which). Global, so it
/// works without clicking the Roamie first; that means other apps don't get Esc meanwhile, so it's held only
/// while some overlay has the Roamie on screen. Must run on the main thread.
pub(crate) fn set_esc(app: &AppHandle, label: &str, on: bool) {
    use global_hotkey::hotkey::{Code, HotKey};
    let any = ESC_UP.with(|up| {
        let mut up = up.borrow_mut();
        if on {
            up.insert(label.to_owned());
        } else {
            up.remove(label);
        }
        // An overlay that closed (its screen went away) can't say it's done.
        up.retain(|l| app.get_webview_window(l).is_some());
        !up.is_empty()
    });
    HOTKEYS.with(|h| {
        let mut h = h.borrow_mut();
        let Some((manager, _)) = h.as_mut() else { return };
        let key = HotKey::new(None, Code::Escape);
        let held = ESC_ID.load(Ordering::Relaxed) != 0;
        if any && !held {
            match manager.register(key) {
                Ok(()) => ESC_ID.store(key.id(), Ordering::Relaxed),
                Err(e) => eprintln!("esc hotkey: {e}"),
            }
        } else if !any && held {
            let _ = manager.unregister(key);
            ESC_ID.store(0, Ordering::Relaxed);
            // global-hotkey's X11 backend queues the ungrab without sending it, so Esc stayed grabbed from every app
            // until the next registration grabbed it again (#67). Registering anything sends the queue: a combo no one
            // presses (it stays registered, so later calls only send the queue and report it's already there).
            #[cfg(target_os = "linux")]
            {
                use global_hotkey::hotkey::Modifiers;
                let _ = manager.register(HotKey::new(Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT | Modifiers::SUPER), Code::F12));
            }
        }
    });
}

/// Hydra's own voice through the voice helper (W5 contract 6): the sidecar's speech messages as the helper's commands.
/// A chunk of 16-bit mono PCM (base64) plays; stop, pause and volume go along; a mark (an ask's question, after its
/// last chunk) comes back as `played` once everything before it has played. Anything else is not for the helper.
pub(crate) fn play_cmd(msg: &Value) -> Option<Value> {
    if msg.get("stop").and_then(Value::as_bool) == Some(true) {
        if let Some(playback) = msg.get("playback") {
            let id = playback.as_str().filter(|id| (1..=64).contains(&id.len()))?;
            return Some(json!({ "cmd": "play_stop", "id": id }));
        }
        return Some(json!({ "cmd": "play_stop" }));
    }
    if let Some(on) = msg.get("paused").and_then(Value::as_bool) { return Some(json!({ "cmd": "play_pause", "on": on })); }
    if let Some(v) = msg.get("volume").and_then(Value::as_f64) {
        let mut out = json!({ "cmd": "play_volume", "v": v.clamp(0.0, 1.0) });
        if let Some(cue) = msg.get("cueVolume").and_then(Value::as_f64) {
            out["cueV"] = json!(cue.clamp(0.0, 1.0));
        }
        return Some(out);
    }
    let id = msg.get("id").and_then(Value::as_str).filter(|i| (1..=64).contains(&i.len()))?;
    if let Some(mark) = msg.get("mark").and_then(Value::as_str).filter(|m| (1..=64).contains(&m.len())) {
        return Some(json!({ "cmd": "play_mark", "id": id, "mark": mark }));
    }
    let pcm = msg.get("pcm").and_then(Value::as_str).filter(|p| !p.is_empty() && p.len() <= 16_000_000)?;
    let rate = msg.get("rate").and_then(Value::as_f64).filter(|r| (8000.0..=96000.0).contains(r)).unwrap_or(44100.0);
    let mut out = json!({ "cmd": "play", "id": id, "pcm": pcm, "rate": rate });
    if let Some(echo) = msg.get("nameEcho").and_then(Value::as_bool) {
        out["nameEcho"] = json!(echo);
    }
    Some(out)
}

/// The orb's spectrum from the helper (24 bands, 0..1) for the Hydra window: cleaned, or None.
pub(crate) fn bands_push(msg: &Value) -> Option<Value> {
    let b = msg.get("b").and_then(Value::as_array)?;
    if b.len() != 24 { return None; }
    let v: Option<Vec<f64>> = b.iter().map(|x| x.as_f64().map(|f| (f.clamp(0.0, 1.0) * 1000.0).round() / 1000.0)).collect();
    Some(json!({ "bands": v? }))
}

fn handle_voice(app: &AppHandle, msg: Value) {
    #[cfg(target_os = "macos")]
    if msg["type"] == "ring_cursor" { return ring_cursor::acknowledge(app, &msg); }
    let mut ui = msg.clone();
    ui["kind"] = json!("voice");
    if msg.get("type").and_then(Value::as_str) == Some("buddy") {
        to_sidekick_buddy(app, &msg);
        return;
    }
    // A click in another app while a drawing is up (see watch_clicks); not one on Roamies' own cards.
    if msg.get("type").and_then(Value::as_str) == Some("click") {
        if !crate::OVERLAY_HOT.load(Ordering::Relaxed) {
            to_sidecar(app, &json!({ "type": "user_click", "x": msg.get("x"), "y": msg.get("y"), "role": msg.get("role"), "app": msg.get("app"), "acts": msg.get("acts") }));
        }
        return;
    }
    if msg.get("type").and_then(Value::as_str) == Some("ready") {
        app.state::<Voice>().1.store(0, Ordering::Relaxed);
        // A started (or restarted) helper doesn't know the picked mic yet: the sidecar sends it again.
        to_sidecar(app, &json!({ "type": "voice_ready" }));
        return;
    }
    // Windows: the pen trail while circling something (voice-win/src/ink.rs); the overlays draw it, also during setup.
    if msg.get("type").and_then(Value::as_str) == Some("ink") {
        to_overlays(app, &ui);
        return;
    }
    let kind = msg.get("type").and_then(Value::as_str);
    let onboarding = ONBOARDING.load(Ordering::Relaxed);
    // The sidecar validates and routes transcript and take data for both the guide and ordinary overlays.
    if voice_epoch::setup_only(onboarding, kind) {
        to_onboarding(app, &ui);
        return;
    }
    match kind {
        Some("emergency_stop") => to_sidecar(app, &json!({ "type": "menu", "id": "stop", "via": "esc" })),
        Some("live_sound") => to_sidecar(app, &json!({ "type": "voice_sound", "pcm": msg.get("pcm") })),
        Some("live_sound_held") => to_sidecar(app, &json!({ "type": "voice_sound_held", "on": msg.get("on") })),
        Some("manual_input") => to_sidecar(app, &json!({ "type": "voice_manual_input" })),
        Some("take_started") => to_sidecar(app, &json!({ "type": "voice_take_started", "take": msg.get("take"), "capturedAt": msg.get("capturedAt"), "nativeApproval": msg.get("nativeApproval"), "onboarding": onboarding })),
        Some("state") => {
            // mode: what opened a take (hold, handsfree, wake): a phrase take while Hydra thinks adds to the turn.
            // ask: the take an ask opened (listen via ask), so only that one is closed when the ask ends.
            to_sidecar(app, &json!({ "type": "voice_state", "state": msg.get("state"), "mode": msg.get("mode"), "ask": msg.get("ask"), "via": msg.get("via"), "playback": msg.get("playback"), "capture": msg.get("capture"), "capturedAt": msg.get("capturedAt"), "chatApproval": msg.get("chatApproval"), "take": msg.get("take"), "wave": msg.get("wave"), "cancelled": msg.get("cancelled"), "onboarding": onboarding }));
        }
        Some("chat_listen_unavailable") => to_sidecar(app, &json!({ "type": "voice_chat_listen_unavailable", "capture": msg.get("capture") })),
        // The orb's spectrum (W5 contract 5), straight to the Hydra window (at most 30 a second, from the helper).
        Some("bands") => { if let Some(p) = bands_push(&msg) { hydra::push(app, &p); } }
        // An ask's question has played to its end (its mark): only then does its take open (principle 1).
        Some("played") => to_sidecar(app, &json!({ "type": "voice_played", "id": msg.get("id").cloned().unwrap_or(Value::Null), "mark": msg.get("mark").cloned().unwrap_or(Value::Null) })),
        // The helper couldn't play Hydra's voice: the overlay plays it again.
        Some("play_failed") => to_sidecar(app, &json!({ "type": "voice_play_failed", "why": msg.get("why").cloned().unwrap_or(Value::Null) })),
        Some("level") => to_overlays(app, &ui),
        // The words as they're recognised, for the Hydra window's orb card too (bridge v3: heard).
        Some("partial") => {
            to_sidecar(app, &json!({ "type": "voice_partial", "text": msg.get("text"), "take": msg.get("take"), "paused": msg.get("paused"), "request": msg.get("request"), "onboarding": onboarding }));
        }
        Some("final") => {
            if onboarding { to_voice(app, &json!({ "cmd": "handoff" })); }
            // area: the part of the screen marked with the pen while talking (a PNG, its rect and the strokes).
            let area = msg.get("area");
            #[cfg(target_os = "macos")]
            let area = area.filter(|area| {
                let state = app.state::<Voice>();
                let worker = state.0.lock().unwrap();
                area.get("file").and_then(Value::as_str).zip(worker.as_ref())
                    .is_some_and(|(file, worker)| worker.area.owns_image(std::path::Path::new(file)))
            });
            to_sidecar(app, &json!({ "type": "voice", "text": msg.get("text"), "area": area, "ms": msg.get("ms"), "quiet": msg.get("quiet"), "via": msg.get("via"), "take": msg.get("take"), "onboarding": onboarding }));
        }
        Some("error") => {
            let mut m = msg.clone();
            m["type"] = json!("voice_error");
            to_sidecar(app, &m);
        }
        // The speech language the helper settled on: its engine, and whether Apple's servers do the recognising.
        Some("lang") => {
            let mut m = msg.clone();
            m["type"] = json!("voice_lang");
            to_sidecar(app, &m);
        }
        // Hydra's sleep and wake: a double clap while it sleeps, or the sleep word while it listens.
        Some("clap") => to_sidecar(app, &json!({ "type": "agent_power", "on": true, "from": "clap" })),
        // The wake phrase while it sleeps: it wakes, and the take the phrase opened goes on (W5 contract 4).
        Some("phrase_wake") => to_sidecar(app, &json!({ "type": "agent_power", "on": true, "from": "phrase" })),
        // A take a clap, the key phrase or talking over Hydra started: it counts as talking (the 5-minute timer).
        // No echo cancellation on this Mac: barge-in is off for this session (the panel says why).
        Some("barge_unavailable") => to_sidecar(app, &json!({ "type": "voice_barge_unavailable" })),
        Some("barge_available") => to_sidecar(app, &json!({ "type": "voice_barge_available" })),
        Some("trigger") => to_sidecar(app, &json!({ "type": "voice_trigger", "via": msg.get("via").cloned().unwrap_or(Value::Null) })),
        Some("hush") => to_sidecar(app, &json!({ "type": "voice_hush", "on": msg.get("on"), "playback": msg.get("playback") })),
        Some("sleep_word") => to_sidecar(app, &json!({ "type": "agent_power", "on": false, "from": "sleep_word" })),
        // "Clap twice" heard the owner's claps (or not), and the live clap level for the panel.
        Some("clap_calibrated") | Some("clap_level") => {
            let mut m = msg.clone();
            m["type"] = json!(format!("voice_{}", msg.get("type").and_then(Value::as_str).unwrap_or("")));
            to_sidecar(app, &m);
        }
        // The mic list, for the panel's picker.
        Some("mics") => {
            let mut m = msg.clone();
            m["type"] = json!("voice_mics");
            to_sidecar(app, &m);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hydras_voice_goes_to_the_helper() {
        assert_eq!(play_cmd(&json!({ "kind": "speech", "id": "s1", "pcm": "AAAB", "rate": 22050 })), Some(json!({ "cmd": "play", "id": "s1", "pcm": "AAAB", "rate": 22050.0 })));
        for echo in [true, false] {
            assert_eq!(
                play_cmd(&json!({ "kind": "speech", "id": "s1", "pcm": "AAAB", "nameEcho": echo })),
                Some(json!({ "cmd": "play", "id": "s1", "pcm": "AAAB", "rate": 44100.0, "nameEcho": echo })),
            );
        }
        let invalid = play_cmd(&json!({ "kind": "speech", "id": "s1", "pcm": "AAAB", "nameEcho": "true" })).unwrap();
        assert!(!invalid.as_object().unwrap().contains_key("nameEcho"));
        assert_eq!(play_cmd(&json!({ "kind": "speech", "id": "s1", "pcm": "AAAB" })).unwrap()["rate"], json!(44100.0), "Fish's rate by default");
        assert_eq!(play_cmd(&json!({ "kind": "speech", "stop": true })), Some(json!({ "cmd": "play_stop" })));
        assert_eq!(play_cmd(&json!({ "kind": "speech", "stop": true, "playback": "owned" })), Some(json!({ "cmd": "play_stop", "id": "owned" })));
        assert_eq!(play_cmd(&json!({ "kind": "speech", "stop": true, "playback": "" })), None);
        assert_eq!(play_cmd(&json!({ "paused": true })), Some(json!({ "cmd": "play_pause", "on": true })));
        assert_eq!(play_cmd(&json!({ "volume": 3.0 })), Some(json!({ "cmd": "play_volume", "v": 1.0 })));
        assert_eq!(play_cmd(&json!({ "volume": 0.0, "cueVolume": 0.37 })),
            Some(json!({ "cmd": "play_volume", "v": 0.0, "cueV": 0.37 })));
        assert_eq!(play_cmd(&json!({ "kind": "speech", "id": "s1", "end": true })), None, "the end needs nothing");
        assert_eq!(play_cmd(&json!({ "kind": "speech", "id": "s1", "mark": "s1q1" })), Some(json!({ "cmd": "play_mark", "id": "s1", "mark": "s1q1" })), "an ask's mark");
        assert_eq!(play_cmd(&json!({ "kind": "speech", "id": "s1", "mark": "" })), None, "an empty mark is nothing");
        assert_eq!(play_cmd(&json!({ "kind": "speech", "id": "s1", "feel": "happy", "at": 3 })), None);
        assert_eq!(play_cmd(&json!({ "kind": "speech", "id": "s1", "pcm": "AAAB", "rate": 1.0 })).unwrap()["rate"], json!(44100.0), "a rate out of range");
    }
    #[test]
    fn the_spectrum_is_24_bands_between_0_and_1() {
        let b: Vec<f64> = (0..24).map(|i| i as f64 / 10.0 - 0.5).collect();
        let p = bands_push(&json!({ "type": "bands", "b": b })).unwrap();
        let out = p["bands"].as_array().unwrap();
        assert_eq!(out.len(), 24);
        assert!(out.iter().all(|v| (0.0..=1.0).contains(&v.as_f64().unwrap())));
        assert_eq!(bands_push(&json!({ "b": [0.1, 0.2] })), None, "only 24");
        assert_eq!(bands_push(&json!({ "b": vec![json!("x"); 24] })), None);
    }
}
