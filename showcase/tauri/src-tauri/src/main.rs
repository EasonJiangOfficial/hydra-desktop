// Hydra Desktop (a modified version of Roamies by Ken Kai, AGPL-3.0). The main window is the Hydra web app
// (hydra.rs); the Hydra Agent lives on screen in one transparent, always-on-top, click-through webview per
// monitor; a Node sidecar (gg-agent) is the brain and owns the menu bar menu, settings and logins.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod agent_menu;
#[cfg(target_os = "macos")]
mod app_sounds;
#[cfg(target_os = "macos")]
mod fullscreen;
mod hydra;
#[cfg(target_os = "macos")]
mod notify;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod ring_cursor;
mod sidecar;
#[cfg(target_os = "macos")]
mod snapshot;
mod startup;
mod tap;
mod voice;
#[cfg(target_os = "macos")]
mod voice_area;
mod voice_epoch;

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;
use std::{thread, time::Duration};

use serde_json::{json, Value};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

use sidecar::spawn_sidecar;
use voice::{init_hotkeys, set_esc, set_hotkey, start_voice, stop_voice, to_voice, voice_binary};

static GENERATION: AtomicUsize = AtomicUsize::new(0);
/// The startup sound (owner, 2026-11-26: "there should be an audio when hydra starts up along with the loading
/// animation"): once per app launch, with the launch logo. LAUNCHED is set just before the sidecar starts; the first
/// startup cue inside startup::WINDOW plays, and any cue after the first (a helper, voice or sidecar restart) or past
/// the window is dropped. Every launch counts, Open at Login and the setup guide's relaunch included.
static LAUNCHED: OnceLock<Instant> = OnceLock::new();
static STARTUP_CUE_DONE: AtomicBool = AtomicBool::new(false);

/// The overlay window the sidekick lives in. It moves to whichever screen the cursor is on.
static SIDEKICK_OVERLAY: Mutex<Option<String>> = Mutex::new(None);
/// The setup guide is open: voice events go to it (for the "try it" test) instead of the agent.
static ONBOARDING: AtomicBool = AtomicBool::new(false);
const ONBOARDING_LABEL: &str = "onboarding";
const PANEL_LABEL: &str = "panel";
/// When the panel last hid because it lost focus: a click on the icon that caused it mustn't reopen it.
static PANEL_BLURRED: Mutex<Option<Instant>> = Mutex::new(None);
/// Counts opens, so a close that's still playing its animation can tell it was opened again and stay up.
static PANEL_GEN: AtomicUsize = AtomicUsize::new(0);
/// The close animation is playing (the window is still on screen, but on its way out).
static PANEL_CLOSING: AtomicBool = AtomicBool::new(false);
/// How long the panel's close animation runs (panel.css: --shut).
const PANEL_SHUT_MS: u64 = 150;
/// The panel sits above the icon (a taskbar at the bottom), so it opens from its bottom edge.
static PANEL_FROM_BOTTOM: AtomicBool = AtomicBool::new(false);

fn panel_open_js() -> String {
    format!("window.__panelOpen&&__panelOpen({})", PANEL_FROM_BOTTOM.load(Ordering::SeqCst))
}

struct Sidecar(Mutex<Option<ChildStdin>>);
struct Roster(Mutex<Vec<String>>);
/// The voice helper and how many times it has died on its own since it was last wanted.
struct Voice(Mutex<Option<voice::VoiceWorker>>, AtomicUsize, voice_epoch::VoiceEpoch, AtomicBool);
/// Talk chord passed to the voice helper, e.g. ["control", "option"].
struct TalkChord(Mutex<Vec<String>>);
/// Windows: the downloaded speech model's folder (the sidecar owns the download and says where it is).
struct VoiceModel(Mutex<Option<String>>);
/// macOS: the "drag me into the list" panel the hands helper shows under System Settings.
struct PermGuide(Mutex<Option<Child>>);

/// Windows: helpers are console programs, so without this each one opens a console window.
fn hide_console(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}


/// The voice helper is drawing the cursor-form sidekick (buddy.swift), so the page needs far fewer cursor updates.
static BUDDY_ON: AtomicBool = AtomicBool::new(false);
/// An overlay has the keyboard (an input bubble, or the field beside the cursor, which rides with the cursor).
static TYPING: AtomicBool = AtomicBool::new(false);
/// A drawing is waiting for the user to click a marked control: the cursor loop watches the left button meanwhile.
static INK_WAIT: AtomicBool = AtomicBool::new(false);
/// The orb is being dragged out of the Hydra window (bridge detach with dragging, docs/BRIDGE.md): the cursor loop
/// watches the left button and drops it where it is let go.
static ORB_DRAG: Mutex<OrbDrag> = Mutex::new(OrbDrag { id: 0, active: false, display: None, drop_target: OrbDropTarget::MainWindow });

struct OrbDrag {
    id: usize,
    active: bool,
    display: Option<(String, tauri::Monitor)>,
    drop_target: OrbDropTarget,
}

enum OrbDropTarget {
    MainWindow,
    Dock([f64; 4]),
    None,
}

impl OrbDropTarget {
    fn from_bridge(app: &AppHandle, dock: Option<&Value>) -> Self {
        // At present the web rect and native global cursor both use macOS points.
        let Some(dock) = dock.filter(|_| cfg!(target_os = "macos")) else {
            return Self::MainWindow;
        };
        let Some(rect) = dock.as_array().and_then(|values| {
            values.iter().map(Value::as_f64).collect::<Option<Vec<_>>>()
        }) else {
            return Self::None;
        };
        let [x, y, dx, dy, w, h, dpr] = rect.as_slice() else {
            return Self::None;
        };
        let Some(scale) = app.get_webview_window(hydra::MAIN_LABEL).and_then(|w| w.scale_factor().ok()) else {
            return Self::None;
        };
        // WKWebView screen coordinates are points. DOM lengths and client offsets include page zoom.
        let zoom = dpr / scale;
        if !zoom.is_finite() || zoom <= 0. || w * zoom > 256. || h * zoom > 256. {
            return Self::None;
        }
        Self::Dock([x + dx * zoom, y + dy * zoom, w * zoom, h * zoom])
    }

    fn matches(&self, point: (f64, f64)) -> bool {
        match self {
            Self::MainWindow => true,
            Self::Dock([x, y, w, h]) => inside(point, (*x, *y), (*w, *h)),
            Self::None => false,
        }
    }
}

fn orb_drag_id() -> Option<usize> {
    let drag = ORB_DRAG.lock().unwrap();
    drag.active.then_some(drag.id)
}
/// The type-to-ask pair as tap.rs bits (0: none, as on Wayland): a quick tap of it opens the text field by the cursor.
static WRITE_CHORD: AtomicU8 = AtomicU8::new(0);
/// The cursor is over something clickable in an overlay (a card, its buttons): a click there is on Roamies, not the app below.
pub(crate) static OVERLAY_HOT: AtomicBool = AtomicBool::new(false);

fn is_overlay(label: &str) -> bool {
    label.starts_with("overlay-")
}

fn to_sidecar(app: &AppHandle, msg: &Value) {
    if let Some(stdin) = app.state::<Sidecar>().0.lock().unwrap().as_mut() {
        let _ = writeln!(stdin, "{msg}");
    }
}

fn to_overlays(app: &AppHandle, msg: &Value) {
    if let Some([x, y, w, h]) = point_target(msg) {
        // A drawing: go to the screen the marked thing is on, even if the cursor is elsewhere.
        move_sidekick_to(app, x + w / 2.0, y + h / 2.0);
    } else if starts_interaction(msg) {
        follow_cursor(app);
    }
    if shows_answer(msg) {
        to_voice(app, &json!({ "cmd": "handoff" }));
    }
    let js = format!("window.__roamieHost&&__roamieHost({msg})");
    for (label, w) in app.webview_windows() {
        if is_overlay(&label) {
            let _ = w.eval(&js);
        }
    }
}

fn to_panel(app: &AppHandle, msg: &Value) {
    if let Some(w) = app.get_webview_window(PANEL_LABEL) {
        let _ = w.eval(format!("window.__panel&&__panel({msg})"));
    }
}

fn to_onboarding(app: &AppHandle, msg: &Value) {
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.eval(format!("window.__onboard&&__onboard({msg})"));
    }
}

// ---------- commands called by the page ----------

/// The Roamie came on screen in this overlay (on), or left it: Esc is held only meanwhile.
#[tauri::command]
fn esc_watch(app: AppHandle, window: WebviewWindow, on: bool) {
    let label = window.label().to_owned();
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || set_esc(&app2, &label, on));
}

/// A drawing's step waits for a click (on), or stopped waiting: the cursor loop reports left-button presses meanwhile.
#[tauri::command]
fn ink_wait(on: bool) {
    INK_WAIT.store(on, Ordering::Relaxed);
}

/// Whether the left mouse button is down right now, anywhere on screen. Polling the button state needs no extra
/// permission (unlike an event tap), and only runs while a drawing waits for a click.
#[cfg(target_os = "macos")]
fn left_button_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    }
    // kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft
    unsafe { CGEventSourceButtonState(0, 0) }
}
#[cfg(target_os = "windows")]
fn left_button_down() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
    }
    // VK_LBUTTON; the high bit is set while it's held.
    unsafe { (GetAsyncKeyState(0x01) as u16 & 0x8000) != 0 }
}
#[cfg(target_os = "linux")]
fn left_button_down() -> bool {
    linux::left_button_down()
}
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn left_button_down() -> bool {
    false
}

/// The modifier keys held right now, as tap.rs bits. Like the button above, reading key state needs no permission.
#[cfg(target_os = "macos")]
fn mods_down() -> u8 {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceFlagsState(state: i32) -> u64;
    }
    // kCGEventSourceStateCombinedSessionState
    let flags = unsafe { CGEventSourceFlagsState(0) };
    // Shift, Control, Alternate, Command and SecondaryFn in CGEventFlags. Caps Lock is a state, not a key held.
    [(0x2_0000, tap::SHIFT), (0x4_0000, tap::CONTROL), (0x8_0000, tap::OPTION), (0x10_0000, tap::COMMAND), (0x80_0000, tap::OTHER_MOD)]
        .iter()
        .filter(|(flag, _)| flags & flag != 0)
        .fold(0, |m, (_, bit)| m | bit)
}
/// Whether any key that isn't a modifier, or a mouse button, is down. Only asked while a tap is under way.
#[cfg(target_os = "macos")]
fn other_input_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    }
    // Virtual key codes 54 to 63 are the modifiers (Command, Shift, Caps Lock, Option, Control, their right twins, Fn).
    unsafe { (0..5).any(|b| CGEventSourceButtonState(0, b)) || (0..128u16).any(|k| !(54..=63).contains(&k) && CGEventSourceKeyState(0, k)) }
}
#[cfg(target_os = "windows")]
fn vk_down(vk: i32) -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
    }
    unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
}
#[cfg(target_os = "windows")]
fn mods_down() -> u8 {
    // VK_CONTROL, VK_LMENU (left Alt), VK_SHIFT, VK_LWIN, VK_RWIN. VK_RMENU (right Alt) is AltGr on many layouts,
    // reported as Ctrl+Alt: never the pair's Alt, and held it spoils a tap (as in voice-win's keys.rs).
    [(0x11, tap::CONTROL), (0xA4, tap::OPTION), (0x10, tap::SHIFT), (0x5B, tap::COMMAND), (0x5C, tap::COMMAND), (0xA5, tap::OTHER_MOD)]
        .iter()
        .filter(|(vk, _)| vk_down(*vk))
        .fold(0, |m, (_, bit)| m | bit)
}
/// Mouse buttons (0x01 to 0x06) and every key but the modifiers.
#[cfg(target_os = "windows")]
fn other_input_down() -> bool {
    (0x01..=0xFE).filter(|vk| !matches!(vk, 0x10..=0x12 | 0x5B | 0x5C | 0xA0..=0xA5)).any(vk_down)
}
#[cfg(target_os = "linux")]
fn mods_down() -> u8 {
    linux::keys_state(false).0
}
#[cfg(target_os = "linux")]
fn other_input_down() -> bool {
    linux::keys_state(true).1
}
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn mods_down() -> u8 {
    0
}
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn other_input_down() -> bool {
    false
}

/// Windows: leaves an overlay out of every capture, so Roamies never shows up in its own screenshots, area snaps
/// or the pictures it reads text from.
#[cfg(target_os = "windows")]
fn exclude_from_capture(w: &WebviewWindow) {
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: isize, affinity: u32) -> i32;
    }
    // WDA_EXCLUDEFROMCAPTURE (Windows 10 2004 and later).
    if let Ok(h) = w.hwnd() {
        unsafe { SetWindowDisplayAffinity(h.0 as isize, 0x11) };
    }
}

/// Cursor entered or left something clickable: flip click-through.
#[tauri::command]
fn set_hot(window: WebviewWindow, hot: bool) {
    // Linux lets clicks through by region (set_hit_rects); switching the whole window would undo its shape.
    if cfg!(target_os = "linux") {
        return;
    }
    // A fullscreen game in front gets every click (fullscreen.rs).
    #[cfg(target_os = "macos")]
    let hot = hot && !fullscreen::GAME.load(Ordering::Relaxed);
    OVERLAY_HOT.store(hot, Ordering::Relaxed);
    let _ = window.set_ignore_cursor_events(!hot);
}

/// Linux: the parts of this overlay that take clicks, as [x, y, w, h, …] in CSS px (host.js). Everything else
/// passes through to whatever is below.
#[tauri::command]
fn set_hit_rects(window: WebviewWindow, rects: Vec<f64>) {
    #[cfg(target_os = "linux")]
    linux::set_hit_rects(&window, &rects);
    #[cfg(not(target_os = "linux"))]
    let _ = (window, rects);
}

/// macOS: hand the cursor-form sidekick to the voice helper to draw while it just follows the cursor (on: true, with
/// its picture, motion and follow rules in this overlay's CSS px), or take it back (on: false). False when there's no
/// helper to draw it, so the page keeps drawing it itself.
#[tauri::command]
fn buddy(app: AppHandle, window: WebviewWindow, msg: Value) -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut msg = msg;
        let on = msg.get("on").and_then(Value::as_bool) == Some(true);
        if app.state::<Voice>().0.lock().unwrap().is_none() {
            BUDDY_ON.store(false, Ordering::Relaxed);
            return false;
        }
        if on {
            // Page px to global points: one points space across screens on macOS.
            let (Ok(pos), Ok(scale)) = (window.inner_position(), window.scale_factor()) else { return false };
            let o = pos.to_logical::<f64>(scale);
            for (k, d) in [("x", o.x), ("l", o.x), ("r", o.x), ("y", o.y), ("t", o.y), ("b", o.y)] {
                if let Some(v) = msg.get(k).and_then(Value::as_f64) {
                    msg[k] = json!(v + d);
                }
            }
        }
        BUDDY_ON.store(on, Ordering::Relaxed);
        msg["cmd"] = json!("buddy");
        to_voice(&app, &msg);
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, window, msg);
        false
    }
}

/// Voice helper news about the natively drawn sidekick, for the page that owns it.
fn to_sidekick_buddy(app: &AppHandle, msg: &Value) {
    if msg.get("state").and_then(Value::as_str) != Some("shown") {
        BUDDY_ON.store(false, Ordering::Relaxed);
    }
    let js = format!("window.__roamieBuddy&&__roamieBuddy({msg})");
    for (label, w) in app.webview_windows() {
        if is_overlay(&label) {
            let _ = w.eval(&js);
        }
    }
}

/// The overlay's agent state and levels, for the web app's orb in the main window (hydra.rs push).
#[tauri::command]
fn orb_state(app: AppHandle, window: WebviewWindow, msg: Value, playback: Option<Value>, drained_playback: Option<Value>) {
    if is_overlay(window.label()) {
        hydra::push(&app, &msg);
        refresh_tray(&app, msg.get("state").and_then(Value::as_str).unwrap_or(""));
        // Speaking or not, for barge-in: the voice helper listens over Hydra's voice only while it plays.
        static SPEAKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let now = msg.get("state").and_then(Value::as_str) == Some("Speaking");
        static OVERLAY_AUDIO: AtomicBool = AtomicBool::new(false);
        let id = playback.as_ref().and_then(|p| p["id"].as_str())
            .filter(|id| (1..=64).contains(&id.len()) && now);
        let update = OVERLAY_AUDIO.swap(id.is_some(), Ordering::Relaxed) || id.is_some();
        if SPEAKING.swap(now, Ordering::Relaxed) != now || update {
            let name_echo = playback.as_ref().and_then(|p| p["nameEcho"].as_bool()).unwrap_or(true);
            let sampled_at = playback.as_ref().and_then(|p| p["sampledAt"].as_u64());
            to_voice(&app, &json!({ "cmd": "speaking", "on": now, "playback": id, "nameEcho": name_echo, "sampledAt": sampled_at }));
        }
        if let Some(drained) = drained_playback {
            if let (Some(id), Some(take)) = (drained["id"].as_str(), drained["take"].as_str()) {
                if (1..=64).contains(&id.len()) && take.len() == 36 {
                    to_voice(&app, &json!({ "cmd": "playback_drained", "id": id, "take": take }));
                }
            }
        }
    }
}

#[tauri::command]
fn sidecar_send(app: AppHandle, msg: Value) {
    // These messages originate in the shell after verifying the bundled Settings view.
    if msg["type"].as_str().is_some_and(|kind| kind.starts_with("desktop_settings_")) { return; }
    if msg["type"] == "menu" && msg["id"].as_str().is_some_and(|id| id.starts_with("approve-session:")) { return; }
    if msg["type"] == "menu" && matches!(msg["id"].as_str(), Some("phoneview" | "phoneview:end" | "phoneview:retry-off")) { return; }
    to_sidecar(&app, &msg);
}

/// From a user paste in the bundled Ask bar to the signed-in main chat. No OS clipboard or filesystem access.
#[tauri::command]
async fn chat_paste(app: AppHandle, window: WebviewWindow, packet: Value) -> Value {
    let unavailable = Value::Bool(false);
    #[cfg(target_os = "macos")]
    {
        let kind = packet["type"].as_str().unwrap_or("");
        if !is_overlay(window.label())
            || !window.url().is_ok_and(|u| u.scheme() == "tauri" && u.host_str() == Some("localhost") && u.path() == "/desktop.html")
            || !matches!(kind, "begin" | "chunk" | "finish" | "show" | "cancel")
            || (kind != "cancel" && (!TYPING.load(Ordering::Relaxed) || !window.is_focused().unwrap_or(false)))
        {
            return unavailable;
        }
        let encoded = packet.to_string();
        if encoded.len() > 360_000 { return unavailable; }
        let Some(main) = app.get_webview_window(hydra::MAIN_LABEL) else { return unavailable };
        if !main.url().is_ok_and(|u| hydra::is_hydra(&u)) { return unavailable; }
        let (done, mut answer) = tauri::async_runtime::channel(1);
        // Check again in the target frame, in case the main view navigated while the evaluation was queued.
        let script = format!(
            "location.origin === {:?} && window.top === window && (window.__hydraDesktopChatPaste?.({encoded}) ?? false)",
            hydra::HYDRA_ORIGIN,
        );
        if main.eval_with_callback(script, move |result| {
            let _ = done.try_send(serde_json::from_str::<Value>(&result).unwrap_or(Value::Bool(false)));
        }).is_err() {
            return unavailable;
        }
        answer.recv().await.unwrap_or(unavailable)
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = (app, window, packet); unavailable }
}

/// The input bubble needs keystrokes: make the overlay key while typing, then hand focus back.
#[tauri::command]
fn set_typing(app: AppHandle, window: WebviewWindow, on: bool, focus_chat: Option<bool>) {
    let was = TYPING.swap(on, Ordering::Relaxed);
    let _ = window.set_focusable(on);
    // COSMIC: the unmanaged overlay can't get the keyboard, so it's an ordinary window while typing (linux.rs).
    #[cfg(target_os = "linux")]
    if linux::unmanaged_overlay() && was != on {
        linux::set_unmanaged(&window, !on, on);
    }
    let _ = (was, focus_chat);
    if on {
        let _ = window.set_focus();
        #[cfg(target_os = "linux")]
        if !linux::unmanaged_overlay() {
            linux::activate(&window);
        }
        // Opened from a hotkey (e.g. after an area snap), Roamies isn't the active app and macOS 14+
        // ignores plain focus requests, so make the overlay key directly, then ask to activate.
        #[cfg(target_os = "macos")]
        if let Ok(p) = window.ns_window() {
            let p = p as usize;
            let _ = app.run_on_main_thread(move || unsafe {
                use objc2::runtime::{AnyObject, Bool};
                use objc2::{class, msg_send};
                let win = p as *mut AnyObject;
                let _: () = msg_send![win, makeKeyAndOrderFront: std::ptr::null::<AnyObject>()];
                let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let _: () = msg_send![ns_app, activateIgnoringOtherApps: Bool::YES];
            });
        }
    } else {
        #[cfg(target_os = "macos")]
        {
            if focus_chat == Some(true) && was && is_overlay(window.label()) {
                // The Ask bar confirmed its media draft reached the main webview.
                hydra::open_main(&app);
                return;
            }
            let _ = app.run_on_main_thread(|| unsafe {
                use objc2::runtime::AnyObject;
                use objc2::{class, msg_send};
                let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let _: () = msg_send![ns_app, deactivate];
            });
        }
    }
    let _ = &app;
}

/// Runs the voice helper in a one-shot permission mode and returns what it printed.
fn helper_perms(args: &[&str]) -> Value {
    let Some(bin) = voice_binary() else { return json!({ "type": "perms", "unsupported": true }) };
    let out = match hide_console(&mut Command::new(bin)).args(args).stdin(Stdio::null()).stderr(Stdio::null()).output() {
        Ok(o) => o,
        Err(e) => return json!({ "type": "perms", "error": true, "spawn": e.to_string() }),
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str::<Value>(l).ok())
        // Said nothing: how it ended tells a missing DLL from a CPU it can't run on (#95, #128).
        .unwrap_or_else(|| json!({ "type": "perms", "error": true, "exit": exit_info(out.status) }))
}

/// Prefer the listener's authorization state while voice is running.
fn voice_permissions(app: &AppHandle, prompt: Option<&str>) -> Value {
    #[cfg(target_os = "macos")]
    if prompt != Some("screen") {
        if let Some(status) = voice::live_permissions(app, prompt) {
            return if status.is_null() { json!({ "type": "perms", "error": true }) } else { status };
        }
    }
    let _ = app;
    match prompt {
        Some(kind) => helper_perms(&["--request", kind]),
        None => helper_perms(&["--perms"]),
    }
}

/// How a helper process ended, for diagnostics.
pub(crate) fn exit_info(status: std::process::ExitStatus) -> Value {
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(&status);
    #[cfg(not(unix))]
    let signal: Option<i32> = None;
    exit_json(status.code(), signal)
}

fn exit_json(code: Option<i32>, signal: Option<i32>) -> Value {
    let mut v = json!({ "code": code, "signal": signal });
    if let Some(c) = code.filter(|c| *c < 0) {
        // Windows crash codes are NTSTATUS values; their hex form is what people search for.
        v["hex"] = json!(format!("{:#010X}", c as u32));
    }
    let meaning = match code.map(|c| c as u32) {
        Some(0xC000_001D) => Some("illegal instruction: the CPU lacks an instruction the helper uses"),
        Some(0xC000_0135) => Some("a DLL it needs is missing"),
        Some(0xC000_007B) => Some("a DLL it loaded is the wrong build"),
        Some(0xC000_0139) => Some("a DLL it loaded is missing a function (often an old Visual C++ runtime)"),
        Some(0xC000_0005) => Some("access violation (crashed)"),
        Some(0xC000_0409) => Some("stack buffer overrun or fast-fail (crashed)"),
        _ => None,
    };
    if let Some(m) = meaning {
        v["meaning"] = json!(m);
    }
    v
}

#[cfg(test)]
mod exit_tests {
    use super::*;

    #[test]
    fn windows_crash_codes_are_named() {
        let v = exit_json(Some(0xC000_001Du32 as i32), None);
        assert_eq!(v["code"], json!(-1073741795));
        assert_eq!(v["hex"], json!("0xC000001D"));
        assert!(v["meaning"].as_str().unwrap().starts_with("illegal instruction"));
        assert_eq!(exit_json(Some(0xC000_0135u32 as i32), None)["meaning"], json!("a DLL it needs is missing"));
    }

    #[test]
    fn plain_exits_and_signals_stay_plain() {
        assert_eq!(exit_json(Some(1), None), json!({ "code": 1, "signal": null }));
        assert_eq!(exit_json(None, Some(4)), json!({ "code": null, "signal": 4 }));
    }
}

/// What the shell knows for a diagnostics report (the sidecar writes it): screens, the tray icon, the panel, the
/// webview, the helpers, and the voice helper's view of permissions and microphones.
fn diagnostics(app: &AppHandle) -> Value {
    let screens: Vec<Value> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let (p, z, wa) = (m.position(), m.size(), m.work_area());
            json!({ "name": m.name(), "at": [p.x, p.y], "size": [z.width, z.height], "scale": m.scale_factor(),
                    "usable": [wa.position.x, wa.position.y, wa.size.width, wa.size.height] })
        })
        .collect();
    let rect = |r: tauri::Rect| {
        let (p, z) = (r.position.to_physical::<f64>(1.0), r.size.to_physical::<f64>(1.0));
        json!([p.x, p.y, z.width, z.height])
    };
    let panel = app.get_webview_window(PANEL_LABEL).map(|w| {
        json!({ "visible": w.is_visible().ok(), "at": w.outer_position().ok().map(|p| [p.x, p.y]),
                "size": w.outer_size().ok().map(|s| [s.width, s.height]), "opens_upward": PANEL_FROM_BOTTOM.load(Ordering::SeqCst) })
    });
    let mut perms = voice_permissions(app, None);
    if cfg!(target_os = "macos") {
        perms["accessibility"] = json!(accessibility(false));
    }
    // Windows and Linux: every microphone, the default one and the format it records in (voice-win --devices).
    let mics = if cfg!(any(windows, target_os = "linux")) { helper_perms(&["--devices"]) } else { Value::Null };
    json!({
        "type": "diagnostics",
        "os": std::env::consts::OS, "arch": std::env::consts::ARCH,
        "webview": tauri::webview_version().ok(),
        "screens": screens,
        "primary": app.primary_monitor().ok().flatten().and_then(|m| m.name().cloned()),
        "tray_icon": app.tray_by_id("roamies").and_then(|t| t.rect().ok().flatten()).map(rect),
        "panel": panel,
        "windows": app.webview_windows().keys().cloned().collect::<Vec<_>>(),
        "voice_helper": voice_binary().map(|p| p.exists()),
        "hands_helper": helper_binary("roamies-hands").map(|p| p.exists()),
        "voice_running": app.state::<Voice>().0.lock().map(|v| v.is_some()).unwrap_or(false),
        "voice_exit": voice::last_voice_exit(),
        "permissions": perms,
        "microphones": mics,
    })
}

/// Accessibility (reading and controlling other apps) is checked by the hands helper.
fn accessibility(prompt: bool) -> &'static str {
    let Some(bin) = helper_binary("roamies-hands") else { return "unknown" };
    let mut cmd = Command::new(bin);
    cmd.arg("trusted");
    if prompt {
        cmd.arg("--prompt");
    }
    let ok = cmd.stdin(Stdio::null()).stderr(Stdio::null()).output().ok()
        .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
        .and_then(|v| v.get("trusted").and_then(Value::as_bool))
        .unwrap_or(false);
    if ok { "granted" } else { "unknown" }
}

#[tauri::command]
async fn perm_status(app: AppHandle) -> Value {
    // Windows: only the microphone privacy switch, read by the voice helper. Linux has no switch: the helper says
    // whether there's a microphone at all.
    if cfg!(windows) || cfg!(target_os = "linux") {
        return tauri::async_runtime::spawn_blocking(|| helper_perms(&["--perms"])).await.unwrap_or(Value::Null);
    }
    if !cfg!(target_os = "macos") {
        return json!({ "type": "perms", "unsupported": true });
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut v = voice_permissions(&app, None);
        v["accessibility"] = json!(accessibility(false));
        v
    })
    .await
    .unwrap_or(Value::Null)
}

/// Shows the system prompt for one permission (mic waits for the answer), then returns the new state.
#[tauri::command]
async fn perm_request(app: AppHandle, kind: String) -> Value {
    if !cfg!(target_os = "macos") || !["mic", "speech", "screen", "accessibility"].contains(&kind.as_str()) {
        return json!({ "type": "perms", "unsupported": true });
    }
    if kind == "accessibility" {
        // Shows macOS's "would like to control this computer" dialog; it opens Settings itself.
        return tauri::async_runtime::spawn_blocking(move || {
            let state = accessibility(true);
            let mut v = voice_permissions(&app, None);
            v["accessibility"] = json!(state);
            v
        })
        .await
        .unwrap_or(Value::Null);
    }
    tauri::async_runtime::spawn_blocking(move || voice_permissions(&app, Some(&kind))).await.unwrap_or(Value::Null)
}

/// Opens one Privacy & Security pane in System Settings.
#[tauri::command]
fn open_settings(pane: String) {
    const PANES: [&str; 6] = ["Privacy_Microphone", "Privacy_SpeechRecognition", "Privacy_ScreenCapture", "Privacy_FilesAndFolders", "Privacy_AllFiles", "Privacy_Accessibility"];
    // explorer hands ms-settings: links to the Settings app. Taskbar: where Roamies' tray icon is switched on.
    if cfg!(windows) && (pane == "privacy-microphone" || pane == "taskbar") {
        let _ = hide_console(&mut Command::new("explorer")).arg(format!("ms-settings:{pane}")).spawn();
        return;
    }
    if !cfg!(target_os = "macos") || !PANES.contains(&pane.as_str()) {
        return;
    }
    let _ = Command::new("open").arg(format!("x-apple.systempreferences:com.apple.preference.security?{pane}")).spawn();
}

/// Takes one throwaway screenshot to prove Screen Recording really works, not just that it's switched on.
#[tauri::command]
async fn screen_check() -> Value {
    if !cfg!(target_os = "macos") {
        return json!({ "unsupported": true });
    }
    tauri::async_runtime::spawn_blocking(|| {
        let Some(bin) = helper_binary("roamies-hands") else { return json!({ "unsupported": true }) };
        Command::new(bin)
            .arg("screencheck")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()
            .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
            .unwrap_or_else(|| json!({ "seen": false }))
    })
    .await
    .unwrap_or_else(|_| json!({ "seen": false }))
}

/// Shows the hands helper's panel under System Settings for one Privacy pane ("accessibility" or
/// "screen"): Roamies' icon to drag into the list, in case macOS left it out. Any other kind just
/// closes it. The helper waits for Settings to open and leaves once its stdin (held here) closes.
#[tauri::command]
fn perm_guide(app: AppHandle, kind: Option<String>) {
    stop_perm_guide(&app);
    #[cfg(target_os = "macos")]
    {
        let Some(kind) = kind.filter(|k| k == "accessibility" || k == "screen") else { return };
        let Some(bin) = helper_binary("roamies-hands") else { return };
        // The Roamies.app around this binary; a dev build has none, so the panel shows text only.
        let bundle = std::env::current_exe()
            .ok()
            .and_then(|e| e.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")).map(|p| p.to_string_lossy().into_owned()))
            .unwrap_or_default();
        let child = Command::new(bin)
            .args(["guide", &kind, &bundle])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(log_stdio("sidekick-guide.log"))
            .spawn();
        match child {
            Ok(c) => {
                if let Ok(mut g) = app.state::<PermGuide>().0.lock() {
                    *g = Some(c);
                }
            }
            Err(e) => eprintln!("permission guide failed to start: {e}"),
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = kind;
}

fn stop_perm_guide(app: &AppHandle) {
    let old = app.state::<PermGuide>().0.lock().ok().and_then(|mut g| g.take());
    if let Some(mut c) = old {
        let _ = c.kill();
        let _ = c.wait();
    }
}

/// The guide calls this once its page has loaded: by then the window is really on screen, so
/// putting it on top sticks (doing it at creation time loses to whatever app is frontmost).
#[tauri::command]
fn focus_guide(app: AppHandle) {
    activate_app(&app);
}

/// The guide steps aside while its showcase draws on the desktop (on: true), so no card lands on it, then comes back.
#[tauri::command]
fn guide_aside(app: AppHandle, on: bool) {
    let Some(w) = app.get_webview_window(ONBOARDING_LABEL) else { return };
    if on {
        let _ = w.hide();
    } else {
        let _ = w.show();
        let _ = w.set_focus();
        activate_app(&app);
    }
}

/// The guide hides its title bar, so its top strip calls this to move the window.
#[tauri::command]
fn drag_window(window: WebviewWindow) {
    let _ = window.start_dragging();
}

/// Screen Recording only takes effect after a relaunch. The guide reopens on the same step after.
#[tauri::command]
fn relaunch(app: AppHandle) {
    app.restart();
}

/// The panel's Esc, or an action that happens somewhere else (asking, the setup guide).
#[tauri::command]
fn panel_hide(app: AppHandle) {
    hide_panel(&app, "panel");
}

/// Closes the guide without the drop-in (the chat-only guide is done).
#[tauri::command]
fn guide_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.close();
    }
}

/// Finishes the guide: closes it and has the Sidekick drop in right under the tray icon.
#[tauri::command]
fn onboarding_finish(app: AppHandle, text: String) {
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.close();
    }
    let tray = app.tray_by_id("roamies").and_then(|t| t.rect().ok().flatten());
    let app2 = app.clone();
    // Let the guide window finish closing first, so the drop-in is the only thing moving.
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(350));
        let app3 = app2.clone();
        let _ = app2.run_on_main_thread(move || intro_at_tray(&app3, tray, &text));
    });
}

fn intro_at_tray(app: &AppHandle, tray: Option<tauri::Rect>, text: &str) {
    let overlays: Vec<WebviewWindow> = app.webview_windows().into_iter().filter(|(l, _)| is_overlay(l)).map(|(_, w)| w).collect();
    // Tray icon centre in physical px; without it, aim for the right end of the main screen's menu bar.
    let point = tray.map(|r| {
        let s = 1.0;
        let p = r.position.to_physical::<f64>(s);
        let z = r.size.to_physical::<f64>(s);
        (p.x + z.width / 2.0, p.y + z.height / 2.0)
    });
    for w in &overlays {
        let (Ok(pos), Ok(size), Ok(scale)) = (w.inner_position(), w.inner_size(), w.scale_factor()) else { continue };
        let (x0, y0, x1) = (pos.x as f64, pos.y as f64, pos.x as f64 + size.width as f64);
        let x = match point {
            Some((px, py)) if px >= x0 && px < x1 && py >= y0 - 50.0 && py < y0 + size.height as f64 => (px - x0) / scale,
            Some(_) => continue,
            None => size.width as f64 / scale - 120.0,
        };
        let msg = json!({ "kind": "intro", "x": x, "text": text });
        let _ = w.eval(format!("window.__roamieHost&&__roamieHost({msg})"));
        return;
    }
}

// ---------- menu bar icon ----------

/// The "Wave" icon: the Sidekick waving a floating mitt, as a 12×12 LED grid.
/// The Hydra mark (three linked rings, design/logo/hydra-mark.svg) drawn with smooth edges at 36 px (18 pt at 2x).
/// Black on transparent, used as a template image so macOS tints it for light, dark and highlighted menu bars.
fn tray_image() -> tauri::image::Image<'static> { tray_image_for(TrayLook::Plain) }

/// The menu bar icon's look. Attached (the orb lives in the Hydra window), while that window is hidden it shows the
/// agent's state, in the template's one ink: asleep the rings go faint, thinking they break into dashes, speaking they
/// thicken. Listening and every other case: the plain mark.
#[derive(Clone, Copy, Debug, PartialEq)]
enum TrayLook { Plain, Asleep, Thinking, Speaking }

fn tray_look(state: &str, detached: bool, window_shown: bool) -> TrayLook {
    if detached || window_shown { return TrayLook::Plain; }
    match state {
        "Asleep" => TrayLook::Asleep,
        "Thinking" => TrayLook::Thinking,
        "Speaking" => TrayLook::Speaking,
        _ => TrayLook::Plain,
    }
}

static DETACHED: AtomicBool = AtomicBool::new(false);
static TRAY_LOOK: AtomicU8 = AtomicU8::new(0);

/// Sets the menu bar icon for the agent's state (macOS; the other systems keep their app icon).
fn refresh_tray(app: &AppHandle, state: &str) {
    let shown = app.get_webview_window(hydra::MAIN_LABEL).is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
    let look = tray_look(state, DETACHED.load(Ordering::Relaxed), shown);
    if TRAY_LOOK.swap(look as u8, Ordering::Relaxed) == look as u8 { return; }
    #[cfg(target_os = "macos")]
    if let Some(t) = app.tray_by_id("roamies") {
        let _ = t.set_icon(Some(tray_image_for(look)));
        let _ = t.set_icon_as_template(true);
        let _ = t.set_tooltip(Some(match look { TrayLook::Asleep => "Hydra: asleep", TrayLook::Thinking => "Hydra: thinking", TrayLook::Speaking => "Hydra: speaking", TrayLook::Plain => "Hydra" }));
    }
}

fn tray_image_for(look: TrayLook) -> tauri::image::Image<'static> {
    const N: usize = 36;
    // The mark's box is 69.47 x 66; fit it in 32 px, centred.
    let k = 32.0 / 69.47;
    let (ox, oy) = ((N as f64 - 69.47 * k) / 2.0, (N as f64 - 66.0 * k) / 2.0);
    let rings = [(34.74, 21.71), (21.71, 44.29), (47.76, 44.29)];
    let (r, half) = (19.21 * k, 2.9 * k * if look == TrayLook::Speaking { 1.7 } else { 1.0 });
    let alpha = if look == TrayLook::Asleep { 0.4 } else { 1.0 };
    let mut rgba = vec![0u8; N * N * 4];
    for y in 0..N {
        for x in 0..N {
            let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
            let cover = rings.iter().map(|(cx, cy)| {
                let (dx, dy) = (px - (ox + cx * k), py - (oy + cy * k));
                // Thinking: each ring in 8 dashes.
                if look == TrayLook::Thinking && (dy.atan2(dx) / std::f64::consts::PI * 8.0).rem_euclid(2.0) < 0.8 { return 0.0; }
                let d = (dx * dx + dy * dy).sqrt();
                (half + 0.5 - (d - r).abs()).clamp(0.0, 1.0)
            }).fold(0.0, f64::max);
            rgba[(y * N + x) * 4 + 3] = (cover * alpha * 255.0).round() as u8;
        }
    }
    tauri::image::Image::new_owned(rgba, N as u32, N as u32)
}

// ---------- panel ----------

// Wide enough for the sidebar beside a page as roomy as the old one-column panel.
const PANEL_W: f64 = 560.0;
const PANEL_H: f64 = 560.0;

/// Plays the panel's close animation, then hides it (unless it was opened again meanwhile). why: what closed it,
/// for the log (blur, icon, esc, panel).
pub(crate) fn hide_panel(app: &AppHandle, why: &'static str) {
    let Some(w) = app.get_webview_window(PANEL_LABEL) else { return };
    if !w.is_visible().unwrap_or(false) || PANEL_CLOSING.swap(true, Ordering::SeqCst) {
        return;
    }
    let gen = PANEL_GEN.load(Ordering::SeqCst);
    let _ = w.eval("window.__panelShut&&__panelShut()");
    let app = app.clone();
    thread::spawn(move || {
        // A little past the animation, so its last frame has drawn before the window goes.
        thread::sleep(Duration::from_millis(PANEL_SHUT_MS + 40));
        if PANEL_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        PANEL_CLOSING.store(false, Ordering::SeqCst);
        if let Some(w) = app.get_webview_window(PANEL_LABEL) {
            let _ = w.hide();
        }
        to_sidecar(&app, &json!({ "type": "panel_closed", "why": why }));
    });
}

/// Opens the panel by the icon (or closes it if it's open). `toggle`: false from the menu's Open Panel, which
/// only opens. The icon's rect comes with a click; from the menu, it's asked for.
fn show_panel(app: &AppHandle, rect: Option<tauri::Rect>, toggle: bool) {
    let existing = app.get_webview_window(PANEL_LABEL);
    if let Some(w) = &existing {
        if w.is_visible().unwrap_or(false) {
            // On its way out: a toggle lets it go, an open brings it back.
            let closing = PANEL_CLOSING.load(Ordering::SeqCst);
            if toggle || !closing {
                if toggle && !closing {
                    hide_panel(app, "icon");
                }
                return;
            }
            PANEL_GEN.fetch_add(1, Ordering::SeqCst);
            PANEL_CLOSING.store(false, Ordering::SeqCst);
            let _ = w.eval(panel_open_js());
            let _ = w.set_focus();
            return;
        }
    }
    // The click that took focus away (and so hid it) is the same one asking to toggle: leave it closed.
    if toggle && PANEL_BLURRED.lock().unwrap().is_some_and(|t| t.elapsed() < Duration::from_millis(400)) {
        return;
    }
    let w = match existing {
        Some(w) => w,
        None => {
            let b = WebviewWindowBuilder::new(app, PANEL_LABEL, WebviewUrl::App("panel/index.html".into()))
                .title("Hydra")
                .inner_size(PANEL_W, PANEL_H)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .decorations(false)
                // macOS: the first click acts even while another app is active, instead of only activating Roamies.
                .accept_first_mouse(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible_on_all_workspaces(true)
                // Transparent, so it opens and closes as its own shape (panel.css draws the frame).
                // No native shadow: macOS works it out from the drawn pixels and would trail the animation.
                .transparent(true)
                .shadow(false)
                .initialization_script(hydra::appearance_script(app))
                .visible(false);
            match b.build() {
                Ok(w) => {
                    #[cfg(target_os = "macos")]
                    over_fullscreen(&w);
                    let app2 = app.clone();
                    w.on_window_event(move |e| {
                        if let tauri::WindowEvent::Focused(false) = e {
                            *PANEL_BLURRED.lock().unwrap() = Some(Instant::now());
                            hide_panel(&app2, "blur");
                        }
                    });
                    w
                }
                Err(e) => {
                    eprintln!("panel failed to open: {e}");
                    return;
                }
            }
        }
    };
    let rect = rect.or_else(|| app.tray_by_id("roamies").and_then(|t| t.rect().ok().flatten()));
    PANEL_FROM_BOTTOM.store(place_panel(app, &w, rect), Ordering::SeqCst);
    PANEL_GEN.fetch_add(1, Ordering::SeqCst);
    PANEL_CLOSING.store(false, Ordering::SeqCst);
    let _ = w.eval(panel_open_js());
    let _ = w.show();
    let _ = w.set_focus();
    activate_window(app, PANEL_LABEL);
    to_sidecar(app, &json!({ "type": "panel_open" }));
}

/// Right under the icon in the menu bar (macOS, or a taskbar at the top), right above it in a taskbar at the
/// bottom (Windows), kept inside the screen's usable area. True when it's above the icon.
fn place_panel(app: &AppHandle, w: &WebviewWindow, rect: Option<tauri::Rect>) -> bool {
    let icon = rect.map(|r| {
        let p = r.position.to_physical::<f64>(1.0);
        let z = r.size.to_physical::<f64>(1.0);
        (p.x, p.y, z.width, z.height)
    });
    // The icon is in pixels of its own screen; the lookup takes pixels on Windows and points on macOS.
    let k = tray_scale(app);
    let monitor = match icon {
        Some((x, y, iw, ih)) => app.monitor_from_point((x + iw / 2.0) / k, (y + ih / 2.0) / k).ok().flatten(),
        None => None,
    }
    .or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return false };
    let s = m.scale_factor();
    let wa = m.work_area();
    let (ax, ay, aw, ah) = (wa.position.x as f64, wa.position.y as f64, wa.size.width as f64, wa.size.height as f64);
    let gap = 6.0 * s;
    let margin = 8.0 * s;
    let h = (PANEL_H * s).min(ah - 2.0 * margin);
    let pw = PANEL_W * s;
    set_panel_size(w, pw, h, s);
    let (cx, y, above) = match icon {
        Some((x, y, iw, ih)) if y + ih / 2.0 < ay + ah / 2.0 => (x + iw / 2.0, (y + ih).max(ay) + gap, false),
        Some((x, y, iw, _)) => (x + iw / 2.0, y.min(ay + ah) - h - gap, true),
        None => (ax + aw - pw / 2.0 - margin, ay + gap, false),
    };
    let x = (cx - pw / 2.0).clamp(ax + margin, (ax + aw - pw - margin).max(ax + margin));
    let y = y.clamp(ay + margin.min(gap), (ay + ah - h - margin).max(ay));
    set_panel_position(w, x, y, s);
    above
}

// macOS converts physical sizes with the scale of the screen the window is on now, not the one it's going to,
// so with mixed 1x/2x screens the panel came out half (or twice) its size. Its global space is in points.
#[cfg(target_os = "macos")]
fn set_panel_size(w: &WebviewWindow, pw: f64, h: f64, s: f64) {
    let _ = w.set_size(tauri::LogicalSize::new(pw.round() / s, h.round() / s));
}
#[cfg(target_os = "macos")]
fn set_panel_position(w: &WebviewWindow, x: f64, y: f64, s: f64) {
    let _ = w.set_position(tauri::LogicalPosition::new(x.round() / s, y.round() / s));
}
// The scale of the screen the menu bar icon is on (1 when it can't be read). Looked up in pixels, an icon on a
// Retina screen matched the screen to its right, or none at all.
#[cfg(target_os = "macos")]
fn tray_scale(app: &AppHandle) -> f64 {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::msg_send;
    let read = |t: &tauri::tray::TrayIcon| {
        t.with_inner_tray_icon(|t| unsafe {
            let item = t.ns_status_item()?;
            let button: *mut AnyObject = msg_send![Retained::as_ptr(&item) as *mut AnyObject, button];
            if button.is_null() { return None; }
            let win: *mut AnyObject = msg_send![button, window];
            if win.is_null() { return None; }
            let k: f64 = msg_send![win, backingScaleFactor];
            Some(k)
        })
        .ok()
        .flatten()
    };
    app.tray_by_id("roamies").and_then(|t| read(&t)).filter(|k| *k > 0.0).unwrap_or(1.0)
}
#[cfg(not(target_os = "macos"))]
fn tray_scale(_app: &AppHandle) -> f64 {
    1.0
}
#[cfg(not(target_os = "macos"))]
fn set_panel_size(w: &WebviewWindow, pw: f64, h: f64, _s: f64) {
    let _ = w.set_size(tauri::PhysicalSize::new(pw.round() as u32, h.round() as u32));
}
#[cfg(not(target_os = "macos"))]
fn set_panel_position(w: &WebviewWindow, x: f64, y: f64, _s: f64) {
    let _ = w.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

// ---------- setup guide window ----------

/// While the setup guide is open Roamies is a normal app (Dock icon, ⌘Tab), so it's easy to get
/// back to after a trip to System Settings. Otherwise it lives only in the menu bar.
fn set_dock(app: &AppHandle, visible: bool) {
    // Hydra Desktop is a normal app with a Dock icon and its main window: the setup guide never takes it away.
    if !visible {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let policy = if visible { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory };
        if let Err(e) = app.set_activation_policy(policy) {
            eprintln!("dock icon {}: {e}", if visible { "on" } else { "off" });
        }
    }
    let _ = (app, visible);
}

/// The setup guide, or (mode "chat") just its get-to-know-you chat. If it's already open, it's brought forward
/// and told which part to show.
fn open_onboarding(app: &AppHandle, mode: Option<&str>) {
    set_dock(app, true);
    let chat = mode == Some("chat");
    if let Some(w) = app.get_webview_window(ONBOARDING_LABEL) {
        let _ = w.show();
        let _ = w.set_focus();
        activate_app(app);
        if chat {
            to_onboarding(app, &json!({ "kind": "mode", "mode": "chat" }));
        }
        return;
    }
    let url = if chat { "onboarding/index.html?mode=chat" } else { "onboarding/index.html" };
    let mut b = WebviewWindowBuilder::new(app, ONBOARDING_LABEL, WebviewUrl::App(url.into()))
        .title(if chat { "Get to know you" } else { "Welcome to Hydra" })
        .inner_size(780.0, 540.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .center()
        // macOS: the first click acts even while another app is active, instead of only activating Roamies.
        .accept_first_mouse(true)
        .focused(true)
        .background_color(hydra::appearance_background(app))
        .initialization_script(hydra::appearance_script(app));
    #[cfg(target_os = "macos")]
    {
        b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    match b.build() {
        Ok(w) => {
            ONBOARDING.store(true, Ordering::Relaxed);
            let app2 = app.clone();
            w.on_window_event(move |e| {
                if let tauri::WindowEvent::Destroyed = e {
                    ONBOARDING.store(false, Ordering::Relaxed);
                    stop_perm_guide(&app2);
                    set_dock(&app2, false);
                    to_sidecar(&app2, &json!({ "type": "ob_closed" }));
                }
            });
            activate_app(app);
        }
        Err(e) => {
            set_dock(app, false);
            eprintln!("setup guide failed to open: {e}");
        }
    }
}

/// A menu-bar-only app isn't frontmost, and macOS 14+ ignores requests to activate it from the
/// background. So the guide window is put on top directly, then the app asks to become active.
fn activate_app(app: &AppHandle) {
    activate_window(app, ONBOARDING_LABEL);
}

fn activate_window(app: &AppHandle, label: &str) {
    #[cfg(target_os = "macos")]
    {
        let ptr = app.get_webview_window(label).and_then(|w| w.ns_window().ok()).map(|p| p as usize);
        let _ = app.run_on_main_thread(move || unsafe {
            use objc2::runtime::{AnyObject, Bool};
            use objc2::{class, msg_send};
            if let Some(p) = ptr {
                let win = p as *mut AnyObject;
                let _: () = msg_send![win, orderFrontRegardless];
                let _: () = msg_send![win, makeKeyWindow];
            }
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, activateIgnoringOtherApps: Bool::YES];
        });
    }
    let _ = (app, label);
}

// ---------- overlays ----------

/// Messages that make the sidekick appear or start something new (not the stream of an answer under way).
fn starts_interaction(msg: &Value) -> bool {
    let kind = msg.get("kind").and_then(Value::as_str);
    let ty = |k: &str| msg.get(k).and_then(Value::as_str);
    match kind {
        Some("summon" | "say" | "ask" | "list") => true,
        Some("voice") => ty("type") == Some("state") && ty("state") == Some("listening"),
        Some("agent") => msg.pointer("/e/type").and_then(Value::as_str) == Some("start"),
        _ => false,
    }
}

/// The first thing of an answer that appears on screen: the listening pill by the cursor makes way for it.
/// (The turn's start isn't one: the pill's dots are what shows while it thinks.)
fn shows_answer(msg: &Value) -> bool {
    match msg.get("kind").and_then(Value::as_str) {
        Some("summon" | "say" | "ask" | "list") => true,
        Some("agent") => match msg.pointer("/e/type").and_then(Value::as_str) {
            Some("tool") => msg.pointer("/e/anim").is_some_and(|a| !a.is_null()),
            Some("text" | "emote" | "draw" | "act_start" | "trail" | "done" | "error") => true,
            _ => false,
        },
        _ => false,
    }
}

/// The cursor in global points (macOS) or physical pixels (Windows): the units monitor_from_point takes.
fn cursor_global(app: &AppHandle) -> Option<(f64, f64)> {
    let cur = app.cursor_position().ok()?;
    let s = app.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
    Some(cursor_from_raw(cur.x, cur.y, s))
}

/// macOS reports the cursor in points times the main screen's scale; Windows in physical pixels as is.
fn cursor_from_raw(x: f64, y: f64, primary_scale: f64) -> (f64, f64) {
    if cfg!(target_os = "macos") {
        (x / primary_scale, y / primary_scale)
    } else {
        let _ = primary_scale;
        (x, y)
    }
}

/// The first thing a drawing marks on the real screen, [x, y, w, h] in global screen points.
fn point_target(msg: &Value) -> Option<[f64; 4]> {
    if msg.get("kind").and_then(Value::as_str) != Some("agent") || msg.pointer("/e/type").and_then(Value::as_str) != Some("draw") {
        return None;
    }
    let beats = msg.pointer("/e/beats")?.as_array()?;
    let rect = beats
        .iter()
        .filter_map(|b| b.get("marks")?.as_array())
        .flatten()
        .find_map(|m| m.pointer("/at/rect")?.as_array().cloned())?;
    let v: Vec<f64> = rect.iter().filter_map(Value::as_f64).collect();
    (v.len() == 4).then(|| [v[0], v[1], v[2], v[3]])
}

/// Move the sidekick's overlay to the screen the cursor is on, so it pops up where you're working.
fn follow_cursor(app: &AppHandle) {
    if let Some((x, y)) = cursor_global(app) {
        move_sidekick_to(app, x, y);
    }
}

/// Move the sidekick's overlay to the screen containing (x, y) (cursor_global's units), if it isn't there.
fn move_sidekick_to(app: &AppHandle, x: f64, y: f64) {
    // The active carry owns the overlay's display until release or attachment.
    if orb_drag_id().is_some() { return; }
    let Some(label) = SIDEKICK_OVERLAY.lock().unwrap().clone() else { return };
    let Some(w) = app.get_webview_window(&label) else { return };
    let Ok(Some(mon)) = app.monitor_from_point(x, y) else { return };
    if w.current_monitor().ok().flatten().is_some_and(|now| same_monitor(&now, &mon)) { return; }
    move_sidekick_overlay(&w, &mon, false);
}

fn same_monitor(a: &tauri::Monitor, b: &tauri::Monitor) -> bool {
    a.position() == b.position() && a.size() == b.size() && a.scale_factor() == b.scale_factor()
}

fn move_sidekick_overlay(w: &WebviewWindow, mon: &tauri::Monitor, carrying: bool) {
    // Logical on macOS (one points space across screens); physical on Windows, where a logical size
    // would be converted with the old screen's scale.
    #[cfg(target_os = "macos")]
    {
        let s = mon.scale_factor();
        let _ = w.set_position(mon.position().to_logical::<f64>(s));
        let _ = w.set_size(mon.size().to_logical::<f64>(s));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = w.set_position(*mon.position());
        // A pixel short, as when it was made (build_overlays).
        let size = tauri::PhysicalSize::new(mon.size().width, mon.size().height.saturating_sub(1));
        #[cfg(target_os = "linux")]
        fix_overlay_size(w, size);
        let _ = w.set_size(size);
    }
    let _ = w.eval(safe_js(mon));
    let _ = w.eval(format!("window.__roamieMoved&&__roamieMoved({carrying})"));
}

/// Follow the destination monitor's transform while the window server applies its move and resize.
fn orb_display_point(mon: &tauri::Monitor, (x, y): (f64, f64)) -> (f64, f64) {
    let pos = mon.position();
    let scale = mon.scale_factor();
    if cfg!(target_os = "macos") {
        (x - pos.x as f64 / scale, y - pos.y as f64 / scale)
    } else {
        ((x - pos.x as f64) / scale, (y - pos.y as f64) / scale)
    }
}

fn orb_display_contains(mon: &tauri::Monitor, point: (f64, f64)) -> bool {
    let (x, y) = orb_display_point(mon, point);
    let size = mon.size().to_logical::<f64>(mon.scale_factor());
    x >= 0.0 && x < size.width && y >= 0.0 && y < size.height
}

/// Both native window effects and sidecar attachment run on the main thread. A sample collected by the
/// cursor worker can reach this queue after attachment, so claim it only for the carry that requested it.
fn apply_orb_drag_sample(app: &AppHandle, id: usize, down: bool, point: Option<(f64, f64)>, at: f64) {
    let mut drag = ORB_DRAG.lock().unwrap();
    if !drag.active || drag.id != id { return; }
    if !down { drag.active = false; }
    if !down && point.is_some_and(|p| drag.drop_target.matches(p) && over_main_window(app, p)) {
        to_overlays(app, &json!({ "kind": "orb_drop", "reattach": true }));
        to_sidecar(app, &json!({ "type": "orb_set", "detached": false, "from": "drop" }));
        return;
    }

    let destination = point.and_then(|point| {
        let label = SIDEKICK_OVERLAY.lock().unwrap().clone()?;
        let w = app.get_webview_window(&label)?;
        let cached = drag.display.as_ref().filter(|(old, m)| *old == label && orb_display_contains(m, point));
        let moved = cached.is_none();
        if moved {
            let mon = app.monitor_from_point(point.0, point.1).ok()??;
            let first = drag.display.as_ref().is_none_or(|(old, _)| *old != label);
            let already_there = first && w.current_monitor().ok().flatten().is_some_and(|now| same_monitor(&now, &mon));
            if !already_there { move_sidekick_overlay(&w, &mon, true); }
            drag.display = Some((label, mon));
        }
        let mon = &drag.display.as_ref()?.1;
        let (x, y) = orb_display_point(mon, point);
        Some((w, x, y, moved, mon.size().to_logical::<f64>(mon.scale_factor())))
    });
    if let Some((w, x, y, reset, size)) = destination {
        if down {
            let _ = w.eval(format!("window.__roamiePtr&&__roamiePtr({x:.1},{y:.1},{at:.1},{reset})"));
        } else {
            let height = if cfg!(target_os = "macos") { size.height } else { size.height - 1.0 };
            let _ = w.eval(format!("window.__roamieOrbDrop&&__roamieOrbDrop({x},{y},false,[{:.0},{height:.0}])", size.width));
        }
    } else if !down {
        // Without a release display there is no trustworthy desktop position to persist.
        to_overlays(app, &json!({ "kind": "orb_drop", "reattach": true }));
    }
}

/// Linux: the overlay's minimum and maximum size are its size. tao makes a window non-resizable only once it's up,
/// and Mutter (GNOME) auto-maximizes a resizable window covering most of the screen as it maps; a maximized window
/// above a fullscreen app keeps GNOME's top bar and dock up (#78). Size limits are in place before it maps.
#[cfg(target_os = "linux")]
fn fix_overlay_size(w: &WebviewWindow, size: tauri::PhysicalSize<u32>) {
    let _ = w.set_max_size(None::<tauri::Size>);
    let _ = w.set_min_size(Some(size));
    let _ = w.set_max_size(Some(size));
}

fn build_overlays(app: &AppHandle) -> tauri::Result<()> {
    for (label, w) in app.webview_windows() {
        if is_overlay(&label) {
            w.destroy()?;
        }
    }
    let gen = GENERATION.fetch_add(1, Ordering::Relaxed);
    let monitors = app.available_monitors()?;
    *BUILT_FOR.lock().unwrap() = screens(&monitors);
    let ids = app.state::<Roster>().0.lock().unwrap().clone();
    let n = monitors.len().max(1);
    for (i, mon) in monitors.iter().enumerate() {
        let mine: Vec<String> = ids.iter().enumerate().filter(|(j, _)| j % n == i).map(|(_, id)| format!("{id:?}")).collect();
        if mine.is_empty() {
            continue;
        }
        let scale = mon.scale_factor();
        let pos = mon.position().to_logical::<f64>(scale);
        let size = mon.size().to_logical::<f64>(scale);
        let init = format!("window.ROAMIE_ONLY=[{}];window.ROAMIE_AUTOSOUND=true;window.ROAMIE_UNIT=400;", mine.join(","));
        // Linux: the page reports its click areas (host.js). Linux and Windows: the window stops a pixel short of the
        // screen, as one of exactly its size is taken for a fullscreen app (GNOME then hides its top bar; Windows
        // draws a strip by an auto-hidden taskbar, #58).
        #[cfg(target_os = "linux")]
        let init = format!("{init}window.ROAMIE_LINUX={:?};", linux::session().name());
        #[cfg(not(target_os = "macos"))]
        let size = tauri::LogicalSize::new(size.width, size.height - 1.0);
        let label = format!("overlay-{gen}-{i}");
        if mine.iter().any(|id| id == "\"sidekick\"") {
            *SIDEKICK_OVERLAY.lock().unwrap() = Some(label.clone());
        }
        // COSMIC: built hidden, then shown unmanaged (linux.rs set_unmanaged).
        #[cfg(target_os = "linux")]
        let unmanaged = linux::unmanaged_overlay();
        #[cfg(not(target_os = "linux"))]
        let unmanaged = false;
        let b = WebviewWindowBuilder::new(app, label, WebviewUrl::App("desktop.html".into()))
            .title("Hydra")
            .visible(!unmanaged)
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            // macOS: a click on its bubbles and buttons (Allow, Don't allow) acts even while another app is active,
            // instead of only activating Roamies. It stays unfocusable: set_typing decides when it takes the keyboard.
            .accept_first_mouse(true)
            .focused(false)
            .focusable(false)
            .position(pos.x, pos.y)
            .inner_size(size.width, size.height)
            .initialization_script(hydra::appearance_script(app))
            .initialization_script(init);
        // Linux: a fixed size from the start, so it's never resizable as it maps (fix_overlay_size, #78).
        #[cfg(target_os = "linux")]
        let b = b.min_inner_size(size.width, size.height).max_inner_size(size.width, size.height);
        let w = b.build()?;
        w.set_ignore_cursor_events(true)?;
        #[cfg(target_os = "linux")]
        {
            linux::keep_unmaximized(&w);
            if unmanaged {
                linux::set_unmanaged(&w, true, false);
            }
        }
        #[cfg(target_os = "macos")]
        full_frame_rate(&w);
        #[cfg(target_os = "macos")]
        over_fullscreen(&w);
        #[cfg(target_os = "windows")]
        exclude_from_capture(&w);
    }
    Ok(())
}

/// Tauri's always-on-top is the floating level, under games' own fullscreen windows (GLFW, e.g. Minecraft, puts
/// them at the status bar level), and only fullScreenAuxiliary windows may join another app's fullscreen Space.
/// So: one level above the status bar, allowed over fullscreen apps, like the voice helper's sidekick.
#[cfg(target_os = "macos")]
fn over_fullscreen(w: &WebviewWindow) {
    let Ok(p) = w.ns_window() else { return };
    let p = p as usize;
    let _ = w.run_on_main_thread(move || unsafe {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
        const STATUS_BAR_LEVEL: isize = 25;
        let win = p as *mut AnyObject;
        let behavior: usize = msg_send![win, collectionBehavior];
        let _: () = msg_send![win, setCollectionBehavior: behavior | FULL_SCREEN_AUXILIARY];
        let _: () = msg_send![win, setLevel: STATUS_BAR_LEVEL + 1];
    });
}

/// WebKit caps page animation frames near 60 fps; on a 120 Hz screen that makes following the cursor
/// visibly coarser than a native overlay, so the overlays lift the cap (a WebKit feature flag; a no-op
/// if this WebKit doesn't have it).
#[cfg(target_os = "macos")]
fn full_frame_rate(w: &WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use objc2::runtime::{AnyClass, AnyObject, Bool};
        use objc2::{msg_send, sel};
        let Some(cls) = AnyClass::get(c"WKPreferences") else { return };
        let ok: Bool = msg_send![cls, respondsToSelector: sel!(_features)];
        if !ok.as_bool() {
            return;
        }
        let web = wv.inner() as *mut AnyObject;
        let cfg: *mut AnyObject = msg_send![web, configuration];
        let prefs: *mut AnyObject = msg_send![cfg, preferences];
        let can: Bool = msg_send![prefs, respondsToSelector: sel!(_setEnabled:forFeature:)];
        if prefs.is_null() || !can.as_bool() {
            return;
        }
        let feats: *mut AnyObject = msg_send![cls, _features];
        let n: usize = msg_send![feats, count];
        for i in 0..n {
            let f: *mut AnyObject = msg_send![feats, objectAtIndex: i];
            let key: *mut AnyObject = msg_send![f, key];
            if key.is_null() {
                continue;
            }
            let c: *const std::ffi::c_char = msg_send![key, UTF8String];
            if !c.is_null() && std::ffi::CStr::from_ptr(c).to_bytes() == b"PreferPageRenderingUpdatesNear60FPSEnabled" {
                let _: () = msg_send![prefs, _setEnabled: Bool::NO, forFeature: f];
            }
        }
    });
}

/// One NSScreen: its frame (points: x, width, height; y is flipped, so it isn't compared) and its camera notch,
/// if any, as (x, w, h) in points relative to the screen's left edge and top.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug)]
struct ScreenNotch {
    frame_x: f64,
    frame_w: f64,
    frame_h: f64,
    notch: Option<(f64, f64, f64)>,
}

#[cfg(target_os = "macos")]
static SCREEN_NOTCHES: Mutex<Vec<ScreenNotch>> = Mutex::new(Vec::new());

/// Some screen has a camera notch (kept by refresh_screen_notches; always false off macOS).
static HAS_NOTCH: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy)]
struct NsPoint {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy)]
struct NsSize {
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy)]
struct NsRect {
    origin: NsPoint,
    size: NsSize,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy)]
struct NsEdgeInsets {
    top: f64,
    left: f64,
    bottom: f64,
    right: f64,
}

#[cfg(target_os = "macos")]
unsafe impl objc2::encode::Encode for NsPoint {
    const ENCODING: objc2::encode::Encoding =
        objc2::encode::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

#[cfg(target_os = "macos")]
unsafe impl objc2::encode::Encode for NsSize {
    const ENCODING: objc2::encode::Encoding =
        objc2::encode::Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}

#[cfg(target_os = "macos")]
unsafe impl objc2::encode::Encode for NsRect {
    const ENCODING: objc2::encode::Encoding =
        objc2::encode::Encoding::Struct("CGRect", &[NsPoint::ENCODING, NsSize::ENCODING]);
}

#[cfg(target_os = "macos")]
unsafe impl objc2::encode::Encode for NsEdgeInsets {
    const ENCODING: objc2::encode::Encoding = objc2::encode::Encoding::Struct(
        "NSEdgeInsets",
        &[f64::ENCODING, f64::ENCODING, f64::ENCODING, f64::ENCODING],
    );
}

/// Reads every NSScreen's frame and camera notch into SCREEN_NOTCHES. AppKit: call on the main thread.
/// Notch = the gap between the two top auxiliary areas, below the menu bar (safeAreaInsets.top > 0).
/// Returns true when whether any screen has a notch changed.
#[cfg(target_os = "macos")]
fn refresh_screen_notches() -> bool {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel};
    let mut out = Vec::new();
    unsafe {
        let Some(cls) = AnyClass::get(c"NSScreen") else { return false };
        let screens: *mut AnyObject = msg_send![cls, screens];
        if screens.is_null() {
            return false;
        }
        let n: usize = msg_send![screens, count];
        for i in 0..n {
            let s: *mut AnyObject = msg_send![screens, objectAtIndex: i];
            if s.is_null() {
                continue;
            }
            let frame: NsRect = msg_send![s, frame];
            let mut notch = None;
            // safeAreaInsets and the auxiliary areas are macOS 12+.
            let has_insets: Bool = msg_send![s, respondsToSelector: sel!(safeAreaInsets)];
            let has_aux: Bool = msg_send![s, respondsToSelector: sel!(auxiliaryTopLeftArea)];
            let has_aux_r: Bool = msg_send![s, respondsToSelector: sel!(auxiliaryTopRightArea)];
            if has_insets.as_bool() && has_aux.as_bool() && has_aux_r.as_bool() {
                let insets: NsEdgeInsets = msg_send![s, safeAreaInsets];
                if insets.top > 0.0 {
                    let left: NsRect = msg_send![s, auxiliaryTopLeftArea];
                    let right: NsRect = msg_send![s, auxiliaryTopRightArea];
                    if left.size.width > 0.0 && right.size.width > 0.0 {
                        let left_end = left.origin.x + left.size.width;
                        let w = right.origin.x - left_end;
                        if w > 0.0 && w <= 400.0 {
                            notch = Some((left_end - frame.origin.x, w, insets.top));
                        }
                    }
                }
            }
            out.push(ScreenNotch {
                frame_x: frame.origin.x,
                frame_w: frame.size.width,
                frame_h: frame.size.height,
                notch,
            });
        }
    }
    let any = out.iter().any(|s| s.notch.is_some());
    *SCREEN_NOTCHES.lock().unwrap() = out;
    HAS_NOTCH.swap(any, Ordering::SeqCst) != any
}

/// The notch of the screen whose frame matches a monitor (logical x, width, height in points), as a JS object
/// literal, or `null`. Reads the cache SCREEN_NOTCHES, so it's safe from any thread.
#[cfg(target_os = "macos")]
fn notch_js(x: f64, w: f64, h: f64) -> String {
    let all = SCREEN_NOTCHES.lock().unwrap();
    let hit = all.iter().find(|s| (s.frame_x - x).abs() <= 1.0 && (s.frame_w - w).abs() <= 1.0 && (s.frame_h - h).abs() <= 1.0);
    match hit.and_then(|s| s.notch) {
        Some((nx, nw, nh)) => format!("{{x:{nx:.1},w:{nw:.1},h:{nh:.1}}}"),
        None => "null".into(),
    }
}

#[cfg(not(target_os = "macos"))]
fn notch_js(_x: f64, _w: f64, _h: f64) -> String {
    "null".into()
}

/// Edges of a monitor covered by the menu bar, Dock or taskbar, in CSS px, as a JS call.
/// On macOS it also carries the camera notch (see notch_js), or null.
fn safe_js(mon: &tauri::Monitor) -> String {
    let s = mon.scale_factor();
    let (p, z, wa) = (mon.position(), mon.size(), mon.work_area());
    let top = (wa.position.y - p.y).max(0) as f64 / s;
    let left = (wa.position.x - p.x).max(0) as f64 / s;
    let bottom = ((p.y + z.height as i32) - (wa.position.y + wa.size.height as i32)).max(0) as f64 / s;
    let right = ((p.x + z.width as i32) - (wa.position.x + wa.size.width as i32)).max(0) as f64 / s;
    // origin: this screen's top-left in global points, so the page can place things given in screen
    // coordinates (like the window being captured).
    let (ox, oy) = (p.x as f64 / s, p.y as f64 / s);
    let notch = notch_js(ox, z.width as f64 / s, z.height as f64 / s);
    format!("window.__roamieSafe&&__roamieSafe({{top:{top:.0},left:{left:.0},bottom:{bottom:.0},right:{right:.0},ox:{ox:.0},oy:{oy:.0},notch:{notch}}})")
}

/// A screen as the overlays were laid out for it: where it is and its size (physical pixels), and its scale.
#[derive(Clone, Debug, PartialEq)]
struct Screen {
    pos: (i32, i32),
    size: (u32, u32),
    scale: f64,
}

/// The screens the overlays were last built for.
static BUILT_FOR: Mutex<Vec<Screen>> = Mutex::new(Vec::new());

fn screens(monitors: &[tauri::Monitor]) -> Vec<Screen> {
    monitors.iter().map(|m| Screen { pos: (m.position().x, m.position().y), size: (m.size().width, m.size().height), scale: m.scale_factor() }).collect()
}

/// Why the overlays need building again, or None. `have` overlays are open and `roster` Roamies want one each, at
/// most one per screen. Never with no screens: while the only display sleeps macOS lists none (it lists active
/// displays), and the overlays already made are kept for when it wakes.
fn overlays_stale(built: &[Screen], now: &[Screen], have: usize, roster: usize) -> Option<&'static str> {
    if now.is_empty() {
        None
    } else if have < roster.min(now.len()) {
        Some("an overlay is missing")
    } else if built != now {
        Some("the screens changed")
    } else {
        None
    }
}

/// The overlays were built at launch and when the roster changed, and never again. Started while the only display
/// slept, Roamies listed no screens, built no overlay and never showed the Roamie (it still talked); a screen plugged
/// in or taken away later wasn't followed either. So every 3 s, on the main thread, they're built again when one is
/// missing or the screens changed.
fn watch_screens(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(3));
        if sidecar::QUITTING.load(Ordering::SeqCst) {
            return;
        }
        let app2 = app.clone();
        // Monitor queries belong on the main thread (see pump_cursor), and so does making windows.
        let _ = app.run_on_main_thread(move || {
            // Notches only change with the screens, so this 3 s pass keeps the cache that safe_js reads.
            #[cfg(target_os = "macos")]
            if refresh_screen_notches() {
                to_sidecar(&app2, &json!({ "type": "notch_screen", "on": HAS_NOTCH.load(Ordering::SeqCst) }));
            }
            let Ok(monitors) = app2.available_monitors() else { return };
            let now = screens(&monitors);
            let have = app2.webview_windows().keys().filter(|l| is_overlay(l)).count();
            let roster = app2.state::<Roster>().0.lock().unwrap().len();
            let built = BUILT_FOR.lock().unwrap().clone();
            if let Some(why) = overlays_stale(&built, &now, have, roster) {
                eprintln!("[overlays] building them again: {why} ({} screens, {have} overlays)", now.len());
                if let Err(e) = build_overlays(&app2) {
                    eprintln!("[overlays] couldn't build them: {e}");
                }
            }
        });
    });
}

// ~120 Hz (so a fresh position is ready for every frame, even on 120 Hz screens): hand each overlay the
// cursor in its own CSS pixels. Every ~2 s, refresh the safe area (the Dock can move, auto-hide or resize).
// Each sample carries the time it was read (ms since launch), so the overlay can replay the cursor's path at an
// even pace instead of whenever samples happen to arrive (which made the Sidekick stutter when following it).
fn pump_cursor(app: AppHandle) {
    let mut n: u32 = 0;
    let mut primary_scale = 1.0;
    let start = std::time::Instant::now();
    let mut next = start;
    let mut sent: std::collections::HashMap<String, (f64, f64)> = std::collections::HashMap::new();
    let mut last_raw = (f64::NAN, f64::NAN);
    let mut was_down = false;
    let mut tap = tap::Tap::new();
    let drag_sample_pending = Arc::new(AtomicBool::new(false));
    let mut last_drag_sample = None;
    thread::spawn(move || loop {
        // A steady 8 ms beat (sleep alone drifts and bunches samples up).
        next += Duration::from_millis(8);
        let now = std::time::Instant::now();
        if next > now {
            thread::sleep(next - now);
        } else {
            next = now;
        }
        n = n.wrapping_add(1);
        // The type-to-ask shortcut: a quick tap of its two modifier keys. Not while the setup guide is open (its
        // Shortcuts step is where the pair is picked, and its chat has a field of its own).
        let chord = WRITE_CHORD.load(Ordering::Relaxed);
        if chord != 0 && tap.step(chord, mods_down(), other_input_down, start.elapsed().as_millis() as u64) && !ONBOARDING.load(Ordering::Relaxed) {
            to_sidecar(&app, &json!({ "type": "write_tap" }));
        }
        // A drawing waits for a click: report each press (where, when) to the overlays, which check it hit the mark.
        if INK_WAIT.load(Ordering::Relaxed) {
            let down = left_button_down();
            if down && !was_down {
                if let Ok(raw) = app.cursor_position() {
                    let cur = cursor_from_raw(raw.x, raw.y, primary_scale);
                    let t = start.elapsed().as_secs_f64() * 1000.0;
                    for (label, w) in app.webview_windows() {
                        if !is_overlay(&label) {
                            continue;
                        }
                        let (Ok(pos), Ok(scale)) = (w.inner_position(), w.scale_factor()) else { continue };
                        #[cfg(target_os = "macos")]
                        let (x, y) = {
                            let o = pos.to_logical::<f64>(scale);
                            (cur.0 - o.x, cur.1 - o.y)
                        };
                        #[cfg(not(target_os = "macos"))]
                        let (x, y) = ((cur.0 - pos.x as f64) / scale, (cur.1 - pos.y as f64) / scale);
                        let _ = w.eval(format!("window.__roamieClick&&__roamieClick({x:.1},{y:.1},{t:.1})"));
                    }
                }
            }
            was_down = down;
        } else {
            was_down = false;
        }
        // Each monitor query is a round trip to the main thread, so the main screen's scale is looked up rarely.
        if n % 240 == 1 {
            primary_scale = app.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
        }
        // While the sidebar carry owns the cursor, ordinary samples use the window's possibly stale origin.
        if let Some(id) = orb_drag_id() {
            if drag_sample_pending.load(Ordering::Acquire) { continue; }
            let down = left_button_down();
            let point = if down {
                app.cursor_position().ok().map(|raw| cursor_from_raw(raw.x, raw.y, primary_scale))
            } else {
                cursor_global(&app)
            };
            if down && last_drag_sample == Some((id, point)) { continue; }
            let at = start.elapsed().as_secs_f64() * 1000.0;
            let app2 = app.clone();
            let pending = drag_sample_pending.clone();
            drag_sample_pending.store(true, Ordering::Release);
            if app.run_on_main_thread(move || {
                apply_orb_drag_sample(&app2, id, down, point, at);
                pending.store(false, Ordering::Release);
            }).is_ok() {
                last_drag_sample = Some((id, point));
            } else {
                drag_sample_pending.store(false, Ordering::Release);
            }
            continue;
        }
        // The voice helper draws the following sidekick itself: the page only needs the cursor for its own bookkeeping.
        // Except while typing: the field beside the cursor follows every sample.
        if BUDDY_ON.load(Ordering::Relaxed) && !TYPING.load(Ordering::Relaxed) && n % 4 != 1 {
            continue;
        }
        let Ok(raw) = app.cursor_position() else { continue };
        // Cursor still: nothing new to send, so skip the per-window lookups (each is a main-thread round trip).
        if (raw.x, raw.y) == last_raw && n % 240 != 1 {
            continue;
        }
        last_raw = (raw.x, raw.y);
        let cur = cursor_from_raw(raw.x, raw.y, primary_scale);
        for (label, w) in app.webview_windows() {
            if !is_overlay(&label) {
                continue;
            }
            if n % 240 == 1 {
                if let Ok(Some(mon)) = w.current_monitor() {
                    let _ = w.eval(safe_js(&mon));
                }
            }
            let (Ok(pos), Ok(scale)) = (w.inner_position(), w.scale_factor()) else { continue };
            // In the overlay's CSS px. macOS: global points minus the window's origin in points (screens
            // can have different scales). Windows: physical pixels, scaled by this window's screen.
            #[cfg(target_os = "macos")]
            let (x, y) = {
                let o = pos.to_logical::<f64>(scale);
                (cur.0 - o.x, cur.1 - o.y)
            };
            #[cfg(not(target_os = "macos"))]
            let (x, y) = ((cur.0 - pos.x as f64) / scale, (cur.1 - pos.y as f64) / scale);
            if sent.get(&label) == Some(&(x, y)) {
                continue;
            }
            sent.insert(label.clone(), (x, y));
            let t = start.elapsed().as_secs_f64() * 1000.0;
            let _ = w.eval(format!("window.__roamiePtr&&__roamiePtr({x:.1},{y:.1},{t:.1})"));
        }
    });
}

/// Whether a point (cursor_global's units) is on the Hydra window while it shows.
fn over_main_window(app: &AppHandle, (x, y): (f64, f64)) -> bool {
    let Some(w) = app.get_webview_window(hydra::MAIN_LABEL) else { return false };
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) { return false; }
    let (Ok(pos), Ok(size), Ok(scale)) = (w.outer_position(), w.outer_size(), w.scale_factor()) else { return false };
    #[cfg(target_os = "macos")]
    let (p, s) = { let (p, s) = (pos.to_logical::<f64>(scale), size.to_logical::<f64>(scale)); ((p.x, p.y), (s.width, s.height)) };
    #[cfg(not(target_os = "macos"))]
    let (p, s) = { let _ = scale; ((pos.x as f64, pos.y as f64), (size.width as f64, size.height as f64)) };
    inside((x, y), p, s)
}
fn inside((x, y): (f64, f64), (px, py): (f64, f64), (w, h): (f64, f64)) -> bool { x >= px && y >= py && x <= px + w && y <= py + h }

// ---------- tray menu, described by the sidecar as JSON ----------

fn menu_items(app: &AppHandle, items: &[Value]) -> tauri::Result<Vec<Box<dyn IsMenuItem<Wry>>>> {
    let mut out: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();
    for it in items {
        if it.get("sep").and_then(Value::as_bool) == Some(true) {
            out.push(Box::new(PredefinedMenuItem::separator(app)?));
            continue;
        }
        let label = it.get("label").and_then(Value::as_str).unwrap_or("");
        let id = it.get("id").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("sub:{label}"));
        let enabled = it.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        if let Some(children) = it.get("items").and_then(Value::as_array) {
            let kids = menu_items(app, children)?;
            let refs: Vec<&dyn IsMenuItem<Wry>> = kids.iter().map(|b| b.as_ref()).collect();
            out.push(Box::new(Submenu::with_id_and_items(app, id, label, enabled, &refs)?));
        } else if let Some(checked) = it.get("checked").and_then(Value::as_bool) {
            out.push(Box::new(CheckMenuItem::with_id(app, id, label, enabled, checked, None::<&str>)?));
        } else {
            let accel = it.get("accel").and_then(Value::as_str);
            out.push(Box::new(MenuItem::with_id(app, id, label, enabled, accel)?));
        }
    }
    Ok(out)
}

fn set_menu(app: &AppHandle, items: &[Value]) {
    #[cfg(target_os = "macos")]
    {
        use objc2::{msg_send, rc::Retained, runtime::AnyObject};
        let (handle, items) = (app.clone(), items.to_vec());
        let _ = app.run_on_main_thread(move || {
            if agent_menu::redress(&items) { return; }
            build_menu(&handle, &items);
            let menu = handle.tray_by_id("roamies").and_then(|tray| tray.with_inner_tray_icon(|tray| {
                let menu: Option<Retained<AnyObject>> = tray.ns_status_item().and_then(|item| unsafe { msg_send![&*item, menu] });
                menu.map(|menu| Retained::into_raw(menu) as usize)
            }).ok().flatten());
            if let Some(menu) = menu.and_then(|raw| unsafe { Retained::from_raw(raw as *mut AnyObject) }) { agent_menu::follow(menu, &items); }
        });
    }
    #[cfg(not(target_os = "macos"))]
    build_menu(app, items);
}

fn build_menu(app: &AppHandle, items: &[Value]) {
    let Some(tray) = app.tray_by_id("roamies") else { return };
    let built = menu_items(app, items).and_then(|kids| {
        let refs: Vec<&dyn IsMenuItem<Wry>> = kids.iter().map(|b| b.as_ref()).collect();
        Menu::with_items(app, &refs)
    });
    match built {
        Ok(menu) => { let _ = tray.set_menu(Some(menu)); }
        Err(e) => eprintln!("menu build failed: {e}"),
    }
}

fn fallback_menu(app: &AppHandle, status: &str) {
    set_menu(app, &[
        json!({ "id": "status", "label": status, "enabled": false }),
        json!({ "sep": true }),
        json!({ "id": "restart", "label": "Restart Hydra" }),
        json!({ "id": "quit", "label": "Quit Hydra" }),
    ]);
}

// ---------- bundled helpers ----------

/// A bundled helper next to the app binary (Contents/MacOS on macOS).
fn helper_binary(name: &str) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let p = exe.parent()?.join(if cfg!(windows) { format!("{name}.exe") } else { name.to_string() });
    p.is_file().then_some(p)
}

fn log_stdio(name: &str) -> Stdio {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .and_then(|h| log_path(std::path::Path::new(&h), name))
        .and_then(|p| {
            rotate_log(&p);
            OpenOptions::new().create(true).append(true).open(p).ok()
        })
        .map(Stdio::from)
        .unwrap_or_else(Stdio::null)
}

/// Where the app's own logs go: ~/HydraAgent/Data/logs. Until the sidecar has moved old data out of ~/.gg or
/// ~/Roamies (datadir.mjs), they stay in the old place, so creating the new folder here never makes a move think it's
/// already done.
fn log_path(home: &std::path::Path, name: &str) -> Option<PathBuf> {
    let root = if home.join("Roamies").is_dir() && !home.join("HydraAgent").exists() { "Roamies" } else { "HydraAgent" };
    let data = home.join(root).join("Data");
    let old = home.join(".gg");
    if !data.exists() && (old.join("sidekick").exists() || old.join("sidekick.json").exists()) {
        return Some(old.join(name));
    }
    let logs = data.join("logs");
    std::fs::create_dir_all(&logs).ok()?;
    Some(logs.join(name))
}

// Each helper log stays under ~2 MB: past 1 MB it becomes <name>.old (replacing the last one) and starts again.
const LOG_MAX: u64 = 1 << 20;
fn rotate_log(p: &std::path::Path) {
    if std::fs::metadata(p).is_ok_and(|m| m.len() > LOG_MAX) {
        let mut old = p.as_os_str().to_owned();
        old.push(".old");
        let _ = std::fs::rename(p, old);
    }
}

/// Open at Login. Only an installed copy registers (in Applications on macOS, not a build folder or the DMG),
/// so stray copies never end up starting at login. `set`: None just reports. Replies login_item_status.
fn login_item(app: &AppHandle, set: Option<bool>) {
    let exe = std::env::current_exe().unwrap_or_default();
    // Linux: an AppImage runs from a temporary mount, so where it is means the AppImage file.
    #[cfg(target_os = "linux")]
    let exe = linux::appimage().unwrap_or(exe);
    let exe_s = exe.to_string_lossy().replace('\\', "/");
    let installed = !exe_s.contains("/target/") && !exe_s.starts_with("/Volumes/") && !exe_s.contains("/AppTranslocation/") && !exe_s.starts_with("/tmp/");
    #[cfg(target_os = "macos")]
    let (supported, on, approval) = {
        use objc2_service_management::{SMAppService, SMAppServiceStatus};
        let in_apps = exe_s.starts_with("/Applications/") || exe_s.contains("/Applications/Roamies.app/");
        if !objc2::available!(macos = 13.0) || !installed || !in_apps {
            (false, false, false)
        } else {
            // SAFETY: ServiceManagement calls with no arguments beyond the shared main-app service.
            unsafe {
                let svc = SMAppService::mainAppService();
                match set {
                    Some(true) if svc.status() != SMAppServiceStatus::Enabled => { let _ = svc.registerAndReturnError(); }
                    Some(false) if svc.status() != SMAppServiceStatus::NotRegistered => { let _ = svc.unregisterAndReturnError(); }
                    _ => {}
                }
                let st = svc.status();
                (true, st == SMAppServiceStatus::Enabled || st == SMAppServiceStatus::RequiresApproval, st == SMAppServiceStatus::RequiresApproval)
            }
        }
    };
    #[cfg(windows)]
    let (supported, on, approval) = {
        // The per-user Run key: what Task Manager's Startup apps lists and can switch off.
        const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        use std::os::windows::process::CommandExt;
        let reg = |args: &[&str]| Command::new("reg").args(args).creation_flags(0x0800_0000).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false);
        if !installed {
            (false, false, false)
        } else {
            match set {
                Some(true) => { let v = format!("\"{}\"", exe.display()); reg(&["add", KEY, "/v", "Roamies", "/t", "REG_SZ", "/d", &v, "/f"]); }
                Some(false) => { reg(&["delete", KEY, "/v", "Roamies", "/f"]); }
                None => {}
            }
            (true, reg(&["query", KEY, "/v", "Roamies"]), false)
        }
    };
    #[cfg(target_os = "linux")]
    let (supported, on, approval) = {
        let (supported, on) = linux::login_item(set, installed);
        (supported, on, false)
    };
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    let (supported, on, approval) = { let _ = (set, installed); (false, false, false) };
    to_sidecar(app, &json!({ "type": "login_item_status", "supported": supported, "on": on, "approval": approval }));
}

/// macOS permission states in the bridge's words (W3 bridge v3): granted, denied or not_determined.
fn perm_word(v: Option<&str>) -> &'static str {
    match v { Some("granted") => "granted", Some("denied") => "denied", _ => "not_determined" }
}
/// One permission's state now. mic counts speech recognition too, where this Mac still needs it.
fn perm_now(app: &AppHandle, kind: &str) -> &'static str {
    if !cfg!(target_os = "macos") { return "not_determined"; }
    if kind == "accessibility" { return perm_word(Some(accessibility(false))); }
    let v = voice_permissions(app, None);
    let s = |k: &str| perm_word(v.get(k).and_then(Value::as_str));
    match kind {
        "mic" => {
            let speech = if v.get("speechNeeded").and_then(Value::as_bool) == Some(true) { s("speech") } else { "granted" };
            if s("mic") == "denied" || speech == "denied" { "denied" } else if s("mic") == "granted" && speech == "granted" { "granted" } else { "not_determined" }
        }
        _ => s("screen"),
    }
}

/// window.hydraDesktop.setup(): the permissions here, the rest (paired, Claude, version) from the sidecar, which
/// answers the page (bridge_req setup).
pub(crate) fn bridge_setup(app: &AppHandle, id: u32) {
    let app = app.clone();
    thread::spawn(move || {
        let perms = json!({ "mic": perm_now(&app, "mic"), "accessibility": perm_now(&app, "accessibility"), "screen": perm_now(&app, "screen") });
        to_sidecar(&app, &json!({ "type": "bridge_req", "id": id, "cmd": "setup", "perms": perms }));
    });
}

/// window.hydraDesktop.requestPermission(kind): the macOS prompt, or the right System Settings pane when it was
/// already refused; then the new state once it changes, or after 2 minutes.
pub(crate) fn bridge_permission(app: &AppHandle, id: u32, kind: String) {
    let app = app.clone();
    thread::spawn(move || {
        let before = perm_now(&app, &kind);
        if cfg!(target_os = "macos") && before != "granted" {
            let pane = match kind.as_str() { "mic" => "Privacy_Microphone", "screen" => "Privacy_ScreenCapture", _ => "Privacy_Accessibility" };
            let until = Instant::now() + Duration::from_secs(120);
            match (kind.as_str(), before) {
                ("accessibility", _) => { accessibility(true); }
                (_, "denied") => open_settings(pane.into()),
                ("mic", _) => {
                    let v = voice_permissions(&app, Some("mic"));
                    if v.get("speechNeeded").and_then(Value::as_bool) == Some(true) && v.get("speech").and_then(Value::as_str) != Some("granted") {
                        voice_permissions(&app, Some("speech"));
                    }
                }
                _ => { voice_permissions(&app, Some("screen")); }
            }
            while perm_now(&app, &kind) == before && Instant::now() < until {
                thread::sleep(Duration::from_secs(1));
            }
        }
        hydra::answer(&app, id, json!(perm_now(&app, &kind)));
    });
}

fn handle_sidecar(app: &AppHandle, msg: Value) {
    match msg.get("type").and_then(Value::as_str) {
        // The Hydra window's bridge (hydra.rs): reply and heard text, muted and paused, UI actions, promise answers.
        #[cfg(target_os = "macos")]
        Some("ring_cursor") => ring_cursor::route(app, &msg),
        Some("hydra_push") => {
            if let Some(m) = msg.get("msg") {
                hydra::push(app, m);
            }
        }
        #[cfg(target_os = "macos")]
        Some("notify") => notify::show(app, &msg),
        #[cfg(target_os = "macos")]
        Some("notify_clear") => notify::clear(),
        #[cfg(target_os = "macos")]
        Some("notification_delivery_status") => notify::report_permission(app, &msg),
        #[cfg(target_os = "macos")]
        Some("notification_test_receipts") => notify::test_receipts(app, &msg),
        #[cfg(target_os = "macos")]
        Some("notify_cue") => {
            if let Some(volume) = msg.get("volume").and_then(Value::as_u64).filter(|v| (1..=100).contains(v)) {
                if !voice::notification_cue(app) {
                    hydra::notification_sound::play_background(app, volume);
                }
            }
        }
        #[cfg(target_os = "macos")]
        Some("notification_sound_volume") => hydra::notification_sound::play_with_volume(app, &msg),
        #[cfg(target_os = "macos")]
        Some(kind @ ("movie_page" | "movie_play")) => hydra::movie_request(app, kind, &msg),
        Some("login_item") => login_item(app, msg.get("on").and_then(Value::as_bool)),
        Some("menu") => {
            if let Some(items) = msg.get("items").and_then(Value::as_array) {
                set_menu(app, items);
            }
        }
        Some("ui") => {
            if let Some(m) = msg.get("msg") {
                #[cfg(target_os = "macos")]
                app_sounds::update_preferences(m);
                if m.get("kind").and_then(Value::as_str) == Some("orb_mode") && m.get("detached").and_then(Value::as_bool) == Some(false) {
                    let mut drag = ORB_DRAG.lock().unwrap();
                    drag.active = false;
                    drag.display = None;
                }
                #[cfg(target_os = "macos")]
                if ring_cursor::replaces_step(m) { return; }
                to_overlays(app, m);
            }
        }
        // Hydra's voice played by the voice helper (the same engine as the mic: the echo reference), W5 contract 6.
        Some("voice_play") => {
            if let Some(cmd) = msg.get("msg").and_then(voice::play_cmd) {
                to_voice(app, &cmd);
            }
        }
        Some("panel") => {
            if let Some(m) = msg.get("msg") {
                to_panel(app, m);
            }
        }
        #[cfg(target_os = "macos")]
        Some("desktop_settings") => {
            if let Some(m) = msg.get("msg") {
                hydra::desktop_settings::push(app, m);
            }
        }
        Some("panel_show") => show_panel(app, None, false),
        Some("main_show") => {
            hydra::open_main(app);
            if let Some(url) = msg.get("url").and_then(Value::as_str) {
                hydra::navigate(app, url);
            }
        }
        Some("diagnostics") => {
            let app = app.clone();
            thread::spawn(move || to_sidecar(&app, &diagnostics(&app)));
        }
        // A drawing is on a window (or isn't any more): the voice helper reports clicks there that change the screen.
        Some("watch_clicks") => to_voice(app, &json!({ "cmd": "watch_clicks", "on": msg.get("on").and_then(Value::as_bool) == Some(true) })),
        Some("quit") => app.exit(0),
        Some("onboard") => {
            if let Some(m) = msg.get("msg") {
                to_onboarding(app, m);
            }
        }
        Some("onboarding") => open_onboarding(app, msg.get("mode").and_then(Value::as_str)),
        Some("keybinds") => {
            for (slot, which) in [(0usize, "summon"), (1, "snap"), (2, "list")] {
                if let Some(accel) = msg.get(which).and_then(Value::as_str) {
                    if let Err(e) = set_hotkey(slot, accel) {
                        eprintln!("{which} shortcut {accel}: {e}");
                        to_sidecar(app, &json!({ "type": "keybind_error", "which": which, "accel": accel, "error": e }));
                    }
                }
            }
            if let Some(mods) = msg.get("talk").and_then(Value::as_array) {
                let mods: Vec<String> = mods.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
                if mods.len() == 2 {
                    *app.state::<TalkChord>().0.lock().unwrap() = mods.clone();
                    to_voice(app, &json!({ "cmd": "chord", "mods": mods }));
                }
            }
            // The type-to-ask pair; none sent (Wayland) switches the tap off.
            let write = msg.get("write").and_then(Value::as_array).and_then(|m| {
                tap::mask(&m.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect::<Vec<_>>())
            });
            WRITE_CHORD.store(write.unwrap_or(0), Ordering::Relaxed);
        }
        // Listen right away, hands-free (after an area snap: snap, then just talk).
        // wait: seconds the mic waits for words (auto-listen's setting, #44).
        // via: what opened it ('orb' chimes, 'wake' opens silently after the wake chime; voice/cue.swift).
        // afterVoice: the take opens once Hydra's voice has said its line (an ask's "Say yes or no.").
        Some("listen") => to_voice(app, &json!({ "cmd": "listen", "wait": msg.get("wait").cloned().unwrap_or(Value::Null), "via": msg.get("via").cloned().unwrap_or(Value::Null), "capture": msg.get("capture"), "afterVoice": msg.get("afterVoice").and_then(Value::as_bool) == Some(true) })),
        Some("voice_approval_scope") => to_voice(app, &json!({ "cmd": "approval_scope", "lane": msg.get("lane"), "token": msg.get("token") })),
        Some("live_sound") => to_voice(app, &json!({ "cmd": "live_sound", "on": msg["on"] == true, "keep": msg["keep"] == true })),
        Some("voice_turn") => to_voice(app, &json!({ "cmd": "voice_turn", "on": msg["on"] == true })),
        Some("continue_take") => to_voice(app, &json!({ "cmd": "continue_take", "take": msg.get("take") })),
        Some("chat_listen_cancel") => to_voice(app, &json!({ "cmd": "cancel_chat", "take": msg.get("take"), "capture": msg.get("capture") })),
        #[cfg(target_os = "macos")]
        Some("app_sound") => app_sounds::handle(app, &msg),
        // Hydra's cues, played by the voice helper (voice/cue.swift): the wake chime.
        // The startup sound goes through the once-per-launch latch, with its level (v, 0..1) in the message. The app
        // plays the bundled file itself, so the tone never waits for the voice helper (voice on or off) and starts with
        // the launch logo. The helper is told while it
        // plays (voice::OwnSound), so it never hears the tone as claps. A take opened by the wake phrase in its 1.2 s plays
        // over it (the Mac's sound is never muted; voice processing ducks it the least it can).
        #[cfg(target_os = "macos")]
        Some("cue") if msg.get("name").and_then(Value::as_str) == Some("startup") => {
            let since = LAUNCHED.get().map(Instant::elapsed).unwrap_or(Duration::MAX);
            let done = STARTUP_CUE_DONE.swap(true, Ordering::SeqCst);
            if let Some(why) = startup::drop_reason(done, since) {
                eprintln!("startup cue: dropped ({why})");
            } else {
                let v = msg.get("v").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
                app_sounds::startup(app, v, since);
            }
        }
        Some("cue") => to_voice(app, &json!({ "cmd": "cue", "name": msg.get("name").and_then(Value::as_str).unwrap_or("") })),
        // The orb dragged out of the Hydra window: it rides the cursor (on the cursor's screen) until the button is up.
        Some("orb_drag") => {
            let mut drag = ORB_DRAG.lock().unwrap();
            drag.id = drag.id.wrapping_add(1);
            drag.active = true;
            drag.display = None;
            drag.drop_target = OrbDropTarget::from_bridge(app, msg.get("dock"));
        }
        // Linux: the sidecar's screenshot and copy go through the shell (GTK, X11 and the desktop portal).
        #[cfg(target_os = "linux")]
        Some("screenshot") => {
            if let Some(file) = msg.get("file").and_then(Value::as_str) {
                linux::screenshot(app, msg.get("id").cloned().unwrap_or(Value::Null), file.to_owned());
            }
        }
        #[cfg(target_os = "linux")]
        Some("clipboard") => {
            if let Some(text) = msg.get("text").and_then(Value::as_str) {
                linux::set_clipboard(text);
            }
            to_sidecar(app, &json!({ "type": "clipboard_done", "id": msg.get("id"), "ok": msg.get("text").is_some_and(Value::is_string) }));
        }
        // `roamies --talk` (Linux): start a take, or send the one under way.
        Some("talk_toggle") => to_voice(app, &json!({ "cmd": "toggle" })),
        // Roamies is answering or speaking: the wake word waits, so it can't wake itself.
        Some("wake_hold") => to_voice(app, &json!({ "cmd": "wake_hold", "on": msg.get("on").and_then(Value::as_bool) == Some(true) })),
        // Esc while it's listening: drop the take. only "ask": just the take an ask opened, never the owner's own.
        Some("listen_cancel") => {
            if let Some(reset) = msg.get("pairingReset").and_then(Value::as_str) {
                voice::reset_voice_pairing(app, reset);
            } else {
                to_voice(app, &json!({ "cmd": "cancel", "only": msg.get("only") }));
            }
        }
        // An orb tap during a take: send what was heard (Esc cancels it, above).
        Some("listen_finish") => to_voice(app, &json!({ "cmd": "finish" })),
        // Notch mode: the capsule at the notch shows the listening, so the pill by the cursor stays off.
        Some("pill") => to_voice(app, &json!({ "cmd": "pill", "on": msg.get("on").and_then(Value::as_bool) != Some(false) })),
        // Whether any screen has a camera notch: the notch capsule is only offered then.
        Some("notch_screen") => to_sidecar(app, &json!({ "type": "notch_screen", "on": HAS_NOTCH.load(Ordering::SeqCst) })),
        // The panel's mic picker: ask for the list, and pass on the pick (an id from it, or "" for automatic).
        Some("voice_mics") => to_voice(app, &json!({ "cmd": "mics" })),
        Some("voice_mic") => to_voice(app, &json!({ "cmd": "mic", "id": msg.get("id").and_then(Value::as_str).unwrap_or("") })),
        // The panel's "Clap twice" and its live clap level.
        Some("voice_clap_calibrate") => to_voice(app, &json!({ "cmd": "clap_calibrate" })),
        Some("voice_clap_meter") => to_voice(app, &json!({ "cmd": "clap_meter", "on": msg.get("on").and_then(Value::as_bool) == Some(true) })),
        // Where the orb lives: attached to the Hydra window (default) or detached on the desktop.
        Some("orb_mode") => {
            #[cfg(target_os = "macos")]
            if msg["detached"] == true { ring_cursor::reset(app); }
            DETACHED.store(msg.get("detached").and_then(Value::as_bool).unwrap_or(false), Ordering::Relaxed);
            TRAY_LOOK.store(u8::MAX, Ordering::Relaxed); // look again on the next state
            hydra::push(app, &json!({ "detached": DETACHED.load(Ordering::Relaxed) }));
        }
        Some("voice_config") => {
            if let Some(dir) = msg.get("model").and_then(Value::as_str) {
                *app.state::<VoiceModel>().0.lock().unwrap() = Some(dir.to_owned());
            }
            // Hydra never mutes or unmutes the Mac: voice_config carries no mute (sidecar nosystemmute.mjs).
            if msg.get("enabled").and_then(Value::as_bool) == Some(true) {
                app.state::<Voice>().1.store(0, Ordering::Relaxed);
                start_voice(app);
                #[cfg(target_os = "macos")]
                voice::tell_own_sound(app);
                let sound = msg.get("sound").and_then(Value::as_bool).unwrap_or(true);
                to_voice(app, &json!({ "cmd": "sound", "on": sound }));
                let wake = msg.get("wake").and_then(Value::as_bool).unwrap_or(false);
                to_voice(app, &json!({ "cmd": "wake", "on": wake }));
                let name = msg.get("wakeName").and_then(Value::as_str).unwrap_or("");
                to_voice(app, &json!({ "cmd": "wake_name", "word": name }));
                // The language takes are recognised in ("auto": the Mac's own language list). macOS helper only.
                let lang = msg.get("lang").and_then(Value::as_str).unwrap_or("auto");
                to_voice(app, &json!({ "cmd": "lang", "id": lang }));
                // The on-device double-clap detector: asleep it only wakes Hydra; awake (clap-to-talk) it starts a take.
                // The sleep word, while it's awake. Barge-in: talking over Hydra stops it and starts a take.
                let clap = msg.get("clap").and_then(Value::as_bool).unwrap_or(false);
                to_voice(app, &json!({ "cmd": "clap", "on": clap, "sensitivity": msg.get("clapSensitivity").and_then(Value::as_f64).unwrap_or(0.5),
                    "asleep": msg.get("asleep").and_then(Value::as_bool).unwrap_or(false), "talk": msg.get("clapTalk").and_then(Value::as_bool).unwrap_or(false),
                    // The owner's own claps from "Clap twice" ({ peakDb, riseDb }), or null.
                    "cal": msg.get("clapCal").cloned().unwrap_or(Value::Null) }));
                // Off unless the sidecar says on: its echo cancellation turns other apps' sound down while Hydra talks.
                to_voice(app, &json!({ "cmd": "barge", "on": msg.get("barge").and_then(Value::as_bool).unwrap_or(false) }));
                to_voice(app, &json!({ "cmd": "sleep_word", "phrase": msg.get("sleepWord").and_then(Value::as_str).unwrap_or("") }));
                // Hydra's wake phrase (agent_settings.wake_phrase), after wake_name: it decides.
                if let Some(p) = msg.get("wakePhrase").and_then(Value::as_str) {
                    to_voice(app, &json!({ "cmd": "wake_phrase", "phrase": p }));
                }
            } else {
                stop_voice(app);
            }
        }
        Some("overlays") => {
            let ids: Vec<String> = msg.get("ids").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default();
            let state = app.state::<Roster>();
            let changed = {
                let mut roster = state.0.lock().unwrap();
                let changed = *roster != ids;
                *roster = ids;
                changed
            };
            if changed {
                let _ = build_overlays(app);
            }
        }
        _ => {}
    }
}

/// What a second launch asks the running app to do: `roamies --summon | --list | --talk | --ask | --panel`. They're
/// for binding to keys in the desktop's keyboard settings, the one kind of global shortcut Wayland lets every app
/// have. None: a plain launch.
fn cli_action(args: &[String]) -> Option<&'static str> {
    const ACTIONS: [&str; 5] = ["summon", "list", "talk", "ask", "panel"];
    args.iter().skip(1).find_map(|a| ACTIONS.into_iter().find(|f| a.strip_prefix("--") == Some(*f)))
}

/// A second launch quit and handed its arguments over (the single-instance plugin). A plain one summons the
/// Roamie and, on Windows and Linux, opens the panel: Windows 11 hides a new tray icon behind the ^ arrow and many
/// Linux desktops show none, so opening Roamies again from the Start menu or the app list is the way in.
fn second_launch(app: &AppHandle, args: &[String]) {
    match cli_action(args) {
        Some("summon") => to_overlays(app, &json!({ "kind": "summon" })),
        Some("panel") => show_panel(app, None, false),
        // The sidecar's to do: it knows whether voice is on and ready, and owns the ask bubble and the list.
        Some(action) => to_sidecar(app, &json!({ "type": "cli", "action": action })),
        None if cfg!(target_os = "linux") => show_panel(app, None, false),
        None if cfg!(windows) => {
            to_overlays(app, &json!({ "kind": "summon" }));
            show_panel(app, None, false);
        }
        None => to_overlays(app, &json!({ "kind": "summon" })),
    }
}

fn app_commands(invoke: tauri::ipc::Invoke<Wry>) -> bool {
    let handler: fn(tauri::ipc::Invoke<Wry>) -> bool = tauri::generate_handler![buddy, ink_wait, set_hot, set_hit_rects, sidecar_send, chat_paste, set_typing, perm_status, perm_request, perm_guide, screen_check, open_settings, onboarding_finish, guide_close, panel_hide, esc_watch, relaunch, focus_guide, guide_aside, drag_window, orb_state];
    handler(invoke)
}

fn main() {
    #[cfg(target_os = "linux")]
    linux::init();
    tauri::Builder::default()
        // Must be the first plugin. A second launch (say, straight from the DMG) quits and tells this one what it wanted.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let app2 = app.clone();
            let _ = app.run_on_main_thread(move || second_launch(&app2, &args));
        }))
        .manage(Sidecar(Mutex::new(None)))
        .manage(Roster(Mutex::new(vec!["sidekick".into()])))
        .manage(Voice(Mutex::new(None), AtomicUsize::new(0), voice_epoch::VoiceEpoch::default(), AtomicBool::new(false)))
        .manage(TalkChord(Mutex::new(vec!["control".into(), "option".into()])))
        .manage(VoiceModel(Mutex::new(None)))
        .manage(PermGuide(Mutex::new(None)))
        .invoke_handler({
            // The main window shows a web site: it gets no app commands at all (its bridge is hydra.rs).
            move |invoke: tauri::ipc::Invoke<Wry>| {
                if invoke.message.webview().label() == hydra::MAIN_LABEL {
                    invoke.resolver.reject("Hydra's window has no app commands");
                    return true;
                }
                #[cfg(target_os = "macos")]
                if invoke.message.webview().label() == hydra::desktop_settings::LABEL {
                    if invoke.message.command() == hydra::desktop_settings::EVENT {
                        let handler: fn(tauri::ipc::Invoke<Wry>) -> bool =
                            tauri::generate_handler![hydra::desktop_settings::desktop_settings_event];
                        return handler(invoke);
                    }
                    invoke.resolver.reject("Desktop Settings only accepts its own controls");
                    return true;
                }
                app_commands(invoke)
            }
        })
        .on_menu_event(|app, e| match e.id.as_ref() {
            "quit" => app.exit(0),
            "restart" => spawn_sidecar(app),
            "open_main" => hydra::open_main(app),
            #[cfg(target_os = "macos")]
            "settings" => { hydra::open_main(app); hydra::open_settings(app); }
            #[cfg(target_os = "macos")]
            id if id.starts_with("agent:") => { hydra::open_main(app); to_sidecar(app, &json!({ "type": "menu", "id": id })); }
            id => to_sidecar(app, &json!({ "type": "menu", "id": id })),
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Regular);
                // The standard app menu: it gives text fields Cmd+V/C/X/A/Z and the window Cmd+W/M/Q.
                app.set_menu(Menu::default(app.handle())?)?;
                notify::install(app.handle());
            }

            let starting = MenuItem::with_id(app, "status", "Starting Hydra…", false, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Hydra", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&starting, &quit])?;
            // On the Mac both clicks open the menu. Elsewhere a left click opens the panel.
            let mut tray = TrayIconBuilder::with_id("roamies")
                .tooltip("Hydra")
                .menu(&menu)
                .show_menu_on_left_click(cfg!(target_os = "macos"))
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = e {
                        if cfg!(target_os = "macos") { return; }
                        show_panel(tray.app_handle(), Some(rect), true);
                    }
                });
            #[cfg(target_os = "macos")]
            {
                tray = tray.icon(tray_image()).icon_as_template(true);
            }
            #[cfg(not(target_os = "macos"))]
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            init_hotkeys(app.handle());
            if let Err(e) = set_hotkey(0, "Control+Alt+KeyS") {
                eprintln!("could not register the show/hide shortcut: {e}");
            }
            if let Err(e) = set_hotkey(1, "Control+Alt+KeyA") {
                eprintln!("could not register the area shortcut: {e}");
            }
            #[cfg(target_os = "macos")]
            refresh_screen_notches();
            build_overlays(app.handle())?;
            pump_cursor(app.handle().clone());
            watch_screens(app.handle().clone());
            #[cfg(target_os = "macos")]
            snapshot::watch_screenshots(app.handle().clone());
            #[cfg(target_os = "macos")]
            fullscreen::watch(app.handle().clone());
            let _ = LAUNCHED.set(Instant::now());
            spawn_sidecar(app.handle());
            hydra::open_main(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to run Hydra")
        .run(|app, e| {
            if matches!(e, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                let restarting = matches!(e, tauri::RunEvent::ExitRequested { code: Some(tauri::RESTART_EXIT_CODE), .. });
                if !sidecar::QUITTING.swap(true, Ordering::SeqCst) {
                    for window in app.webview_windows().values() {
                        let _ = window.hide();
                    }
                    voice::finish(app);
                    sidecar::finish(app, !restarting);
                }
            }
            // A click on the Dock icon brings the main window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = e {
                hydra::open_main(app);
            }
            let _ = app;
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_menu_bar_icon_shows_the_state_only_when_attached_and_the_window_is_hidden() {
        use super::{tray_image_for, tray_look, TrayLook};
        assert_eq!(tray_look("Asleep", false, false), TrayLook::Asleep);
        assert_eq!(tray_look("Thinking", false, false), TrayLook::Thinking);
        assert_eq!(tray_look("Speaking", false, false), TrayLook::Speaking);
        assert_eq!(tray_look("Listening", false, false), TrayLook::Plain);
        assert_eq!(tray_look("Asleep", false, true), TrayLook::Plain, "the window shows the orb itself");
        assert_eq!(tray_look("Speaking", true, false), TrayLook::Plain, "detached: the desktop orb shows it");
        let ink = |l| tray_image_for(l).rgba().chunks(4).map(|p| p[3] as u64).sum::<u64>();
        let plain = ink(TrayLook::Plain);
        assert!(ink(TrayLook::Asleep) < plain * 6 / 10, "asleep is faint");
        assert!(ink(TrayLook::Thinking) < plain * 8 / 10, "thinking is dashed");
        assert!(ink(TrayLook::Speaking) > plain * 12 / 10, "speaking is bolder");
        assert!(tray_image_for(TrayLook::Asleep).rgba().chunks(4).all(|p| p[0] == 0 && p[1] == 0 && p[2] == 0), "one ink, no colour (a template image)");
    }

    use super::*;

    #[test]
    fn the_hydra_window_contains_its_edges_and_interior() {
        let win = ((100.0, 50.0), (1440.0, 900.0));
        assert!(inside((100.0, 50.0), win.0, win.1) && inside((900.0, 400.0), win.0, win.1) && inside((1540.0, 950.0), win.0, win.1));
        assert!(!inside((99.0, 400.0), win.0, win.1) && !inside((900.0, 951.0), win.0, win.1), "outside the window it stays detached");
    }

    #[test]
    fn a_web_orb_drop_only_matches_its_dock_when_geometry_is_present() {
        let dock = OrbDropTarget::Dock([100., 200., 40., 40.]);
        assert!(dock.matches((119., 220.)));
        assert!(!dock.matches((750., 360.)), "elsewhere in the main window is a floating drop");
        assert!(OrbDropTarget::MainWindow.matches((750., 360.)), "legacy Web uses the window bounds");
        assert!(!OrbDropTarget::None.matches((119., 220.)), "invalid geometry uses explicit Attach");
    }

    #[test]
    fn a_second_launch_says_what_it_wants_with_one_flag() {
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(cli_action(&args(&["roamies"])), None, "a plain launch");
        for f in ["summon", "list", "talk", "ask", "panel"] {
            assert_eq!(cli_action(&args(&["/usr/bin/roamies", &format!("--{f}")])), Some(f));
        }
        assert_eq!(cli_action(&args(&["roamies", "--verbose", "--talk"])), Some("talk"), "other arguments are skipped");
        assert_eq!(cli_action(&args(&["roamies", "talk"])), None, "only as a flag");
        assert_eq!(cli_action(&args(&["roamies", "--talks"])), None);
        assert_eq!(cli_action(&args(&["--talk"])), None, "the first argument is the program");
        assert_eq!(cli_action(&args(&[])), None);
    }

    #[test]
    fn the_overlays_are_built_again_when_a_screen_comes_back_or_the_screens_change() {
        let s = |x: i32, w: u32| Screen { pos: (x, 0), size: (w, 1080), scale: 2.0 };
        let (one, two) = (vec![s(0, 1920)], vec![s(0, 1920), s(1920, 1920)]);
        // Regression: started while the only display slept, no screens were listed and no overlay was ever made.
        assert_eq!(overlays_stale(&[], &[], 0, 1), None, "no screens yet: nothing to build on");
        assert!(overlays_stale(&[], &one, 0, 1).is_some(), "the display woke: build");
        assert_eq!(overlays_stale(&one, &one, 1, 1), None, "the same screen, its overlay open: nothing to do");
        assert_eq!(overlays_stale(&one, &[], 1, 1), None, "the display went to sleep: the overlay is kept");
        assert_eq!(overlays_stale(&one, &one, 1, 1), None, "and it woke the same: nothing to do");
        assert!(overlays_stale(&one, &one, 0, 1).is_some(), "the same screen but no overlay: build");
        assert!(overlays_stale(&one, &two, 1, 1).is_some(), "a screen plugged in");
        assert!(overlays_stale(&two, &one, 1, 1).is_some(), "a screen taken away");
        assert!(overlays_stale(&one, &[s(0, 2560)], 1, 1).is_some(), "resolution changed");
        assert!(overlays_stale(&one, &[s(100, 1920)], 1, 1).is_some(), "moved in the arrangement");
        assert!(overlays_stale(&one, &[Screen { scale: 1.0, ..s(0, 1920) }], 1, 1).is_some(), "scale changed");
        assert_eq!(overlays_stale(&two, &two, 1, 1), None, "two screens and one Roamie: one overlay is all there is");
        assert!(overlays_stale(&two, &two, 1, 2).is_some(), "two Roamies on two screens and one overlay: build");
        // build_overlays puts every Roamie on one screen's overlay when there's one screen: counting one overlay per
        // Roamie there would rebuild every 3 s, forever.
        assert_eq!(overlays_stale(&one, &one, 1, 2), None, "two Roamies on one screen: one overlay holds both");
        assert!(overlays_stale(&one, &one, 0, 2).is_some(), "two Roamies on one screen and no overlay: build");
        assert_eq!(overlays_stale(&one, &one, 0, 0), None, "no Roamies: no overlay is missing");
    }

    #[test]
    fn a_helper_log_past_its_limit_starts_again_keeping_one_old_copy() {
        let dir = std::env::temp_dir().join(format!("roamies-log-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (log, old) = (dir.join("sidekick.log"), dir.join("sidekick.log.old"));
        std::fs::write(&log, vec![b'x'; 1000]).unwrap();
        rotate_log(&log);
        assert!(log.exists() && !old.exists(), "a small log is left alone");
        std::fs::write(&log, vec![b'x'; LOG_MAX as usize + 1]).unwrap();
        rotate_log(&log);
        assert!(!log.exists() && std::fs::metadata(&old).unwrap().len() == LOG_MAX + 1, "a big one moves to .old");
        std::fs::write(&log, vec![b'y'; LOG_MAX as usize + 1]).unwrap();
        rotate_log(&log);
        assert_eq!(std::fs::read(&old).unwrap()[0], b'y', "the newer one replaces the older .old");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn app_logs_go_in_the_hydra_data_folder_once_old_data_has_moved() {
        let home = std::env::temp_dir().join(format!("hydra-logpath-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(".gg").join("sidekick")).unwrap();
        assert_eq!(log_path(&home, "sidekick.log"), Some(home.join(".gg").join("sidekick.log")), "old data not moved yet");
        assert!(!home.join("HydraAgent").exists(), "and Data/ isn't created early");
        std::fs::create_dir_all(home.join("HydraAgent").join("Data")).unwrap();
        let logs = home.join("HydraAgent").join("Data").join("logs");
        assert_eq!(log_path(&home, "sidekick.log"), Some(logs.join("sidekick.log")), "after the move");
        assert!(logs.is_dir(), "the logs folder is made");
        let fresh = home.join("fresh");
        std::fs::create_dir_all(&fresh).unwrap();
        assert_eq!(log_path(&fresh, "sidekick-voice.log"), Some(fresh.join("HydraAgent").join("Data").join("logs").join("sidekick-voice.log")), "a fresh install");
        // ~/Roamies not moved yet: logs stay there, and ~/HydraAgent isn't made early (the move would think it's done).
        let before = home.join("before");
        std::fs::create_dir_all(before.join("Roamies").join("Data")).unwrap();
        assert_eq!(log_path(&before, "a.log"), Some(before.join("Roamies").join("Data").join("logs").join("a.log")));
        assert!(!before.join("HydraAgent").exists());
        let _ = std::fs::remove_dir_all(&home);
    }
}
