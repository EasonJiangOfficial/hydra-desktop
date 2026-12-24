// Hydra Desktop's main window: the Hydra web app (one codebase for every page), plus a small bridge so the web app's
// orb can mirror the Hydra Agent that runs here. The window only loads Hydra, its Supabase sign-in and Plaid Link (which
// Hydra embeds), plus the matching Entertainment player iframe on macOS. Wry asks about every frame's navigation, so a blocked
// load is never opened anywhere: only a link the owner opens in a new window (target=_blank) goes to the browser. The page gets no Tauri commands at all (main.rs refuses every invoke from this
// window): it talks to the app only through `hydra-desktop://<command>` navigations, which are caught here.
use percent_encoding::percent_decode_str;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
#[path = "playback.rs"]
mod playback;

#[cfg(target_os = "macos")]
#[path = "notification_sound.rs"]
pub(crate) mod notification_sound;

#[cfg(target_os = "macos")]
#[path = "desktop_settings.rs"]
pub(crate) mod desktop_settings;

#[path = "appearance.rs"]
mod appearance;
use appearance::Appearance;

static APPEARANCE: Mutex<Option<Appearance>> = Mutex::new(None);

fn appearance_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("appearance"))
}

fn current_appearance(app: &AppHandle) -> Appearance {
    *APPEARANCE.lock().unwrap().get_or_insert_with(|| {
        appearance_path(app).as_deref().map(Appearance::read).unwrap_or_default()
    })
}

fn background(appearance: Appearance) -> tauri::window::Color {
    match appearance {
        Appearance::Light => tauri::window::Color(255, 255, 255, 255),
        Appearance::Dark => tauri::window::Color(29, 29, 31, 255),
    }
}

pub(crate) fn appearance_background(app: &AppHandle) -> tauri::window::Color {
    background(current_appearance(app))
}

pub(crate) fn appearance_script(app: &AppHandle) -> String {
    current_appearance(app).bundled_script()
}

#[cfg(target_os = "macos")]
fn set_appearance(app: &AppHandle, mode: Appearance) {
    {
        let mut current = APPEARANCE.lock().unwrap();
        if let Some(path) = appearance_path(app) {
            if let Err(error) = mode.persist(&path) {
                eprintln!("Hydra could not save appearance: {error}");
            }
        }
        if *current == Some(mode) { return; }
        *current = Some(mode);
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let mode = current_appearance(&handle);
        for (label, window) in handle.webview_windows() {
            let opaque = matches!(label.as_str(), MAIN_LABEL | crate::ONBOARDING_LABEL | desktop_settings::LABEL);
            if opaque {
                let _ = window.set_background_color(Some(background(mode)));
            }
            // The tray's corners and the detached desktop canvas stay transparent.
            if opaque || label == crate::PANEL_LABEL || label.starts_with("overlay-") {
                let _ = window.eval(mode.bundled_script());
            }
        }
    });
}

pub const MAIN_LABEL: &str = "main";
pub const HYDRA_ORIGIN: &str = "https://hydra-olive-one.vercel.app";
pub const AUTH_ORIGIN: &str = "https://vtspmnippnixoqtomfxi.supabase.co";
const BRIDGE_SCHEME: &str = "hydra-desktop";
const NOTIFICATION_TEST_WINDOW_MS: u64 = 5000;

/// What to do with a navigation the window is about to make.
#[derive(Debug, PartialEq)]
pub enum Nav {
    /// Hydra, its sign-in, Plaid Link, or a page-internal document (about:blank, blob:, data:).
    Allow,
    /// A bridge call from the page: wake, sleep.
    Bridge(String),
    /// Anything else on the web: blocked in the window; from a new-window request the default browser opens it.
    External(String),
    /// Anything else (file:, javascript:, other apps' schemes): dropped.
    Block,
}

/// Hydra's own origin: the only page the bridge answers and the agent's state is sent to.
pub fn is_hydra(url: &Url) -> bool { url.origin().ascii_serialization() == HYDRA_ORIGIN }

fn is_player_path(path: &str) -> bool {
    let mut segments = path.split('/').filter(|segment| !segment.is_empty());
    let mut first = segments.next();
    if first.is_some_and(|s| s.eq_ignore_ascii_case("dev")) {
        first = segments.next();
    }
    first.is_some_and(|s| s.eq_ignore_ascii_case("entertainment"))
        && segments.next().is_some_and(|s| s.eq_ignore_ascii_case("play"))
}

fn is_hydra_player_url(url: &Url) -> bool {
    let origin = url.origin().ascii_serialization();
    (origin == HYDRA_ORIGIN || origin.strip_prefix("http:") == HYDRA_ORIGIN.strip_prefix("https:"))
        && is_player_path(&percent_decode_str(url.path()).decode_utf8_lossy())
}

/// Plaid Link (cdn.plaid.com and the other *.plaid.com hosts), which Hydra embeds to connect bank accounts.
fn is_plaid(url: &Url) -> bool {
    url.scheme() == "https" && url.port().is_none() && url.host_str().is_some_and(|h| h == "plaid.com" || h.ends_with(".plaid.com"))
}

pub fn route(url: &Url) -> Nav {
    match url.scheme() {
        "https" => {
            let origin = url.origin().ascii_serialization();
            if origin == HYDRA_ORIGIN || origin == AUTH_ORIGIN || is_plaid(url) { Nav::Allow } else { Nav::External(url.to_string()) }
        }
        "http" | "mailto" => Nav::External(url.to_string()),
        "about" | "blob" | "data" => Nav::Allow,
        // The app's own launch page (launch/index.html: the loading logo, then on to Hydra).
        "tauri" if url.host_str() == Some("localhost") => Nav::Allow,
        s if s == BRIDGE_SCHEME => Nav::Bridge(url.host_str().unwrap_or("").to_owned()),
        _ => Nav::Block,
    }
}

/// A random secret made at launch. Only the main frame gets it (the init script below is main-frame only on macOS:
/// tauri's `initialization_script`, a WKUserScript with forMainFrameOnly), so a call from an embedded frame (Plaid's
/// iframe, an ad) can't carry it, and is ignored.
pub fn bridge_token() -> &'static str {
    static T: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    T.get_or_init(|| {
        use std::io::Read;
        let mut b = [0u8; 16];
        let ok = std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).is_ok();
        if !ok {
            // No /dev/urandom (never on a Mac): the clock and the process id, hashed.
            use std::hash::{BuildHasher, Hasher};
            let mut h = std::collections::hash_map::RandomState::new().build_hasher();
            h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
            h.write_u32(std::process::id());
            b[..8].copy_from_slice(&h.finish().to_le_bytes());
            b[8..].copy_from_slice(&std::collections::hash_map::RandomState::new().build_hasher().finish().to_le_bytes());
        }
        b.iter().map(|x| format!("{x:02x}")).collect()
    })
}

/// What a bridge call does: tell the sidecar something, open a link in the default browser, or (version 3, answered
/// through the push channel with the call's id) report setup or ask macOS for a permission.
#[derive(Debug, PartialEq)]
pub(crate) enum BridgeAct { Sidecar(Value), OnSettings(Value), KeyFromSettings(u32), SecretFromSettings(u32, String), Open(String), Setup(u32), Permission(u32, String), TestNotificationSound { id: u32, deadline_ms: u64, test_id: Option<String> }, OpenDesktopSettings, AppCompletion { kind: String, entity: Option<String> }, SetAppearance(Appearance), NotificationTest { id: u32, preview_ids: Vec<String>, pull: bool }, Page { path: String, document_id: Option<String> } }

pub(super) fn is_settings_page(url: &Url) -> bool {
    is_hydra(url) && matches!(url.path(), "/settings" | "/settings/")
}

/// A call's request id (the page's counter, 1 to 9 digits), or None.
pub fn call_id(url: &Url) -> Option<u32> {
    url.query_pairs().find(|(n, _)| n == "id").and_then(|(_, v)| parse_call_id(&v))
}

pub(crate) fn notification_uuid(value: &str) -> bool {
    value.len() == 36 && value.bytes().enumerate().all(|(i, byte)| {
        if matches!(i, 8 | 13 | 18 | 23) { byte == b'-' } else { byte.is_ascii_hexdigit() }
    })
}

fn parse_call_id(v: &str) -> Option<u32> {
    if !(1..=9).contains(&v.len()) || !v.bytes().all(|b| b.is_ascii_digit()) { return None; }
    v.parse().ok()
}

/// A call with the token, a real id and exactly these parameters, each once, and nothing else in the address.
fn exact_call(url: &Url, extra: &[&str]) -> bool {
    url.path().is_empty() && url.fragment().is_none() && url.username().is_empty() && url.password().is_none() && url.port().is_none()
        && url.query_pairs().count() == 2 + extra.len()
        && ["t", "id"].iter().chain(extra).all(|key| url.query_pairs().filter(|(name, _)| name == *key).count() == 1)
        && call_id(url).is_some_and(|id| id > 0)
}

fn is_agent_id(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn on_settings(act: BridgeAct) -> BridgeAct {
    match act { BridgeAct::Sidecar(msg) => BridgeAct::OnSettings(msg), other => other }
}

/// The changes Hydra's Settings page may ask of this Mac (macsettings.mjs checks each value). Keys and servers' addresses are not among them.
const MAC_CHANGES: [&str; 36] = ["replies", "volume", "effects", "mic", "voice", "wake", "clap", "interrupt", "reminders", "point", "lang", "keep", "wait", "quality",
    "shortcut", "place", "orb", "size", "game", "lite", "jobs", "agents", "backup", "handOff", "allJobs", "job", "agent", "backupModel", "effort", "signIn", "signOut",
    "app", "connectApp", "allow", "forgetSpeechKey", "server"];

fn is_change_value(value: &str) -> bool { value.len() <= 400 && !value.contains(char::is_control) }

/// Whose key is handed over: a provider's id, "fish", or "server" for a server's name, address and key together.
fn is_key_slot(slot: &str) -> bool {
    (1..=40).contains(&slot.len()) && slot.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// What the page handed over for one call: a key as a person pastes it, or None.
fn key_from_page(answer: &str, longest: usize) -> Option<String> {
    serde_json::from_str::<Option<String>>(answer).ok().flatten().filter(|key| (1..=longest).contains(&key.len()) && !key.contains(char::is_control))
}

/// The key never travels in an address. The page holds it under the call's id, and only this asks for it, once, while Settings is still open.
#[cfg(target_os = "macos")]
fn take_key(app: &AppHandle, id: u32, slot: Option<String>) {
    let refuse = |app: &AppHandle| answer(app, id, json!({ "ok": false }));
    let Some(main) = app.get_webview_window(MAIN_LABEL).filter(|w| w.url().is_ok_and(|u| is_settings_page(&u))) else { return refuse(app) };
    let script = format!("location.origin === {HYDRA_ORIGIN:?} && window.top === window ? (window.__hydraDesktopTake?.({:?}, {id}) ?? null) : null", bridge_token());
    let back = app.clone();
    let asked = main.eval_with_callback(script, move |given| {
        let here = back.get_webview_window(MAIN_LABEL).is_some_and(|w| w.url().is_ok_and(|u| is_settings_page(&u)));
        let longest = if slot.as_deref() == Some("server") { 2000 } else { 1000 };
        match key_from_page(&given, longest).filter(|_| here) {
            Some(key) => crate::to_sidecar(&back, &match &slot {
                None => json!({ "type": "bridge_req", "id": id, "cmd": "setMacVoice", "change": { "do": "key", "value": key } }),
                Some(slot) => json!({ "type": "bridge_req", "id": id, "cmd": "setMacSettings", "change": { "do": "key", "for": slot, "value": key } }),
            }),
            None => answer(&back, id, json!({ "ok": false })),
        }
    });
    if asked.is_err() { refuse(app); }
}

fn valid_chat_approval_scope(scope: &str) -> bool {
    (1..=128).contains(&scope.len()) && scope.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.:".contains(&byte))
}

fn clean_chat_speech_call(url: &Url) -> bool {
    if !url.path().is_empty() || url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return false;
    }
    let arg = match url.host_str() {
        Some("chat-speech") => "text",
        Some("chat-speech-stop") => "listen",
        Some("chat-speech-approval") => "scope",
        _ => return false,
    };
    let keys = ["id", "t", "turn", arg];
    url.query_pairs().count() == keys.len()
        && keys.iter().all(|key| url.query_pairs().filter(|(name, _)| name.as_ref() == *key).count() == 1)
        && call_id(url).is_some_and(|id| id > 0)
}

/// A `hydra-desktop://<cmd>?t=<token>[&u=<link>]` call, or None: no token or the wrong one (another frame), a page that
/// isn't Hydra's own, an unknown call, or a link that isn't https, http or mailto.
pub(crate) fn bridge_action(url: &Url, token: &str, on_hydra: bool) -> Option<BridgeAct> {
    if !on_hydra || url.scheme() != BRIDGE_SCHEME { return None; }
    let param = |k: &str| url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
    if param("t").as_deref() != Some(token) || token.is_empty() { return None; }
    // A promise call's id (version 3): the page's counter, echoed back in the answer.
    let id = || call_id(url);
    let req = |cmd: &str, extra: Value| -> Option<BridgeAct> {
        let mut m = json!({ "type": "bridge_req", "id": id()?, "cmd": cmd });
        if let (Some(o), Value::Object(x)) = (m.as_object_mut(), extra) { o.extend(x); }
        Some(BridgeAct::Sidecar(m))
    };
    match url.host_str().unwrap_or("") {
        // Version 3: the web card's buttons drive the Mac's voice.
        // An older web window may still send pause. It means Stop. A late Resume does not wake Hydra.
        "stop" | "pause" => Some(BridgeAct::Sidecar(json!({ "type": "menu", "id": "stop", "via": "web" }))),
        "mute" => match param("on").as_deref() {
            Some("1") => Some(BridgeAct::Sidecar(json!({ "type": "bridge_voice", "muted": true }))),
            Some("0") => Some(BridgeAct::Sidecar(json!({ "type": "bridge_voice", "muted": false }))),
            _ => None,
        },
        "deafen" if url.query_pairs().filter(|(name, _)| name == "on").count() == 1 => match param("on").as_deref() {
            Some("1") => Some(BridgeAct::Sidecar(json!({ "type": "bridge_voice", "deafened": true }))),
            Some("0") => Some(BridgeAct::Sidecar(json!({ "type": "bridge_voice", "deafened": false }))),
            _ => None,
        },
        // Version 3: one setup in the Hydra window.
        "setup" => id().map(BridgeAct::Setup),
        "perm" => {
            let kind = param("kind").filter(|k| ["mic", "accessibility", "screen"].contains(&k.as_str()))?;
            Some(BridgeAct::Permission(id()?, kind))
        }
        // The one-time pairing code: letters, digits and dashes only (the server's codes), never logged.
        "pair" => {
            let code = param("code").filter(|c| (6..=20).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))?;
            req("pair", json!({ "code": code }))
        }
        "claude" => req("signInClaude", json!({})),
        "chatgpt" if url.path().is_empty() && url.fragment().is_none()
            && url.username().is_empty() && url.password().is_none() && url.port().is_none()
            && url.query_pairs().count() == 2 && id().is_some_and(|n| n > 0) => req("signInChatGPT", json!({})),
        "unpair" => req("unpair", json!({})),
        "context-usage" if url.path().is_empty() && url.fragment().is_none() && url.username().is_empty()
            && url.password().is_none() && url.port().is_none()
            && url.query_pairs().count() == 2 && id().is_some_and(|n| n > 0) => req("contextUsage", json!({})),
        // This Mac's own model (docs/BRIDGE.md). Mac only: the page has no such calls elsewhere.
        "local-model" if cfg!(target_os = "macos") && url.path().is_empty() && url.fragment().is_none() && url.username().is_empty()
            && url.password().is_none() && url.port().is_none()
            && url.query_pairs().count() == 2 && id().is_some_and(|n| n > 0) => req("localModel", json!({})),
        "use-local-model" if cfg!(target_os = "macos") && url.path().is_empty() && url.fragment().is_none() && url.username().is_empty()
            && url.password().is_none() && url.port().is_none()
            && url.query_pairs().count() == 3 && id().is_some_and(|n| n > 0) => match param("on").as_deref() {
            Some("1") => req("useLocalModel", json!({ "on": true })),
            Some("0") => req("useLocalModel", json!({ "on": false })),
            _ => None,
        },
        "mac-voice" if cfg!(target_os = "macos") && exact_call(url, &[]) => req("macVoice", json!({})).map(on_settings),
        "mac-voice-key" if cfg!(target_os = "macos") && exact_call(url, &[]) => id().map(BridgeAct::KeyFromSettings),
        "mac-voice-set" if cfg!(target_os = "macos") => {
            let change = match param("do").as_deref()? {
                what @ ("test" | "remove" | "allow") if exact_call(url, &["do"]) => json!({ "do": what }),
                "voice" if exact_call(url, &["do", "value"]) => json!({ "do": "voice", "value": param("value").filter(|v| matches!(v.as_str(), "google" | "mac"))? }),
                "thinking" if exact_call(url, &["do", "value"]) =>
                    json!({ "do": "thinking", "value": param("value").filter(|v| matches!(v.as_str(), "minimal" | "low" | "medium" | "high"))? }),
                _ => return None,
            };
            req("setMacVoice", json!({ "change": change })).map(on_settings)
        }
        "mac-settings" if cfg!(target_os = "macos") && exact_call(url, &[]) => req("macSettings", json!({})).map(on_settings),
        "mac-settings-key" if cfg!(target_os = "macos") && exact_call(url, &["for"]) => Some(BridgeAct::SecretFromSettings(id()?, param("for").filter(|slot| is_key_slot(slot))?)),
        "mac-settings-set" if cfg!(target_os = "macos") && exact_call(url, &["do", "value"]) => {
            let (what, value) = (param("do").filter(|what| MAC_CHANGES.contains(&what.as_str()))?, param("value").filter(|value| is_change_value(value))?);
            req("setMacSettings", json!({ "change": { "do": what, "value": value } })).map(on_settings)
        }
        "agent-talk" if cfg!(target_os = "macos") && exact_call(url, &["agent"]) => req("agentTalk", json!({ "agent": param("agent").filter(|a| is_agent_id(a))? })),
        "app-completion" if url.path().is_empty() && url.fragment().is_none()
            && url.username().is_empty() && url.password().is_none() && url.port().is_none() => {
            let kind = param("kind").filter(|kind| matches!(kind.as_str(), "workout" | "task" | "goal"))?;
            let entity = param("entity");
            if !id().is_some_and(|n| n > 0) || url.query_pairs().count() != 3 + usize::from(entity.is_some())
                || entity.as_deref().is_some_and(|entity| kind == "task" || !notification_uuid(entity)) {
                return None;
            }
            Some(BridgeAct::AppCompletion { kind, entity })
        }
        "test-notification-sound"
            if url.path().is_empty() && url.fragment().is_none() && url.username().is_empty()
                && url.password().is_none() && url.port().is_none() =>
        {
            let id = id().filter(|n| *n > 0)?;
            let deadline = param("deadline")?;
            if !(1..=16).contains(&deadline.len()) || !deadline.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let test_id = param("test");
            let expected_params = if test_id.is_some() { 4 } else { 3 };
            if url.query_pairs().count() != expected_params || test_id.as_deref().is_some_and(|id| !notification_uuid(id)) { return None; }
            Some(BridgeAct::TestNotificationSound { id, deadline_ms: deadline.parse().ok()?, test_id })
        }
        cmd @ ("notifications-changed" | "notification-preview") if url.path().is_empty() && url.fragment().is_none()
            && url.username().is_empty() && url.password().is_none() && url.port().is_none() => {
            let previews = param("preview");
            let expected_params = if previews.is_some() { 3 } else { 2 };
            if url.query_pairs().count() != expected_params { return None; }
            let preview_ids: Vec<String> = previews.as_deref().map(|value| value.split(',').map(str::to_owned).collect()).unwrap_or_default();
            if preview_ids.len() > 64 || preview_ids.iter().any(|id| !notification_uuid(id)) { return None; }
            let pull = cmd == "notifications-changed";
            if !pull && preview_ids.is_empty() { return None; }
            Some(BridgeAct::NotificationTest { id: id().filter(|n| *n > 0)?, preview_ids, pull })
        }
        "appearance" if url.path().is_empty() && url.fragment().is_none()
            && url.username().is_empty() && url.password().is_none() && url.port().is_none()
            && id().is_some_and(|id| id > 0)
            && url.query_pairs().count() == 3
            && ["t", "id", "mode"].iter().all(|key| url.query_pairs().filter(|(name, _)| name == *key).count() == 1) =>
                Some(BridgeAct::SetAppearance(Appearance::parse(param("mode")?.as_str())?)),
        "desktop-settings" if url.path().is_empty() && url.fragment().is_none()
            && url.username().is_empty() && url.password().is_none() && url.port().is_none()
            && url.query_pairs().count() == 2 && id().is_some_and(|n| n > 0) => Some(BridgeAct::OpenDesktopSettings),
        // W5 contract 1: the owner changed the agent settings in this window; the Mac reads them again now.
        "settings" => Some(BridgeAct::Sidecar(json!({ "type": "hydra_settings_changed" }))),
        "voice-state" => Some(BridgeAct::Sidecar(json!({ "type": "bridge_voice_state" }))),
        "page" => {
            let path = param("path").filter(|path| path.is_empty() || is_report_path(path))?;
            let document_id = param("doc").filter(|id| valid_document_id(id) && param("ui").as_deref() == Some("1"));
            Some(BridgeAct::Page { path, document_id })
        }
        "wake" => Some(BridgeAct::Sidecar(json!({ "type": "agent_power", "on": true, "from": "web" }))),
        "sleep" => Some(BridgeAct::Sidecar(json!({ "type": "agent_power", "on": false, "from": "web" }))),
        "chat-start" => Some(BridgeAct::Sidecar(json!({ "type": "local_chat_turn", "id": id().filter(|n| *n > 0)?, "active": true }))),
        "chat-end" => {
            id().filter(|n| *n > 0)?;
            let turn = parse_call_id(param("turn")?.as_str()).filter(|n| *n > 0)?;
            Some(BridgeAct::Sidecar(json!({ "type": "local_chat_turn", "id": turn, "active": false })))
        }
        "chat-speech" if clean_chat_speech_call(url) => {
            let id = parse_call_id(param("turn")?.as_str()).filter(|n| *n > 0)?;
            let text = param("text").filter(|text| !text.trim().is_empty() && text.chars().count() <= 1_000)?;
            Some(BridgeAct::Sidecar(json!({ "type": "local_chat_speech", "id": id, "text": text })))
        }
        "chat-speech-stop" if clean_chat_speech_call(url) => {
            let id = parse_call_id(param("turn")?.as_str()).filter(|n| *n > 0)?;
            let listen = match param("listen").as_deref()? { "1" => true, "0" => false, _ => return None };
            Some(BridgeAct::Sidecar(json!({ "type": "local_chat_speech_stop", "id": id, "listen": listen })))
        }
        "chat-speech-approval" if clean_chat_speech_call(url) => {
            let id = parse_call_id(param("turn")?.as_str()).filter(|n| *n > 0)?;
            let scope = param("scope")?;
            if !scope.is_empty() && !valid_chat_approval_scope(&scope) { return None; }
            Some(BridgeAct::Sidecar(json!({ "type": "local_chat_speech_approval", "id": id, "scope": (!scope.is_empty()).then_some(scope) })))
        }
        // Build 4 E4: an awake orb tap opens a take (asleep it wakes Hydra, mid-take it ends the take).
        "listen" => Some(BridgeAct::Sidecar(json!({ "type": "orb_listen", "from": "web" }))),
        // Dragged out of the window (drag=1 with the pointer's screen point x, y in points): the desktop orb comes out under
        // the cursor and rides it until the button is let go. Without a usable point it is a plain detach.
        "detach" => {
            let at = |k: &str| param(k).and_then(|v| v.parse::<f64>().ok()).filter(|v| v.is_finite() && v.abs() <= 100_000.0);
            let mut m = json!({ "type": "orb_set", "detached": true, "from": "web" });
            if let (Some("1"), Some(x), Some(y)) = (param("drag").as_deref(), at("x"), at("y")) {
                m["drag"] = json!({ "x": x, "y": y });
                if let Some(dock) = param("dock") {
                    let rect = dock.split(',').map(|v| v.parse::<f64>().ok())
                        .collect::<Option<Vec<_>>>()
                        .and_then(|v| <[f64; 7]>::try_from(v).ok())
                        .filter(|[x, y, dx, dy, w, h, dpr]| {
                            x.abs() <= 100_000. && y.abs() <= 100_000.
                                && *w > 0. && *w <= 256. && *h > 0. && *h <= 256.
                                && -w <= *dx && *dx <= 0. && -h <= *dy && *dy <= 0.
                                && *dpr > 0. && *dpr <= 16.
                        });
                    m["drag"]["dock"] = json!(rect);
                }
            }
            Some(BridgeAct::Sidecar(m))
        }
        "attach" => Some(BridgeAct::Sidecar(json!({ "type": "orb_set", "detached": false, "from": "web" }))),
        // A link the owner clicked in Hydra that leaves Hydra: the default browser opens it (never in the window).
        "open" => {
            let link = param("u")?.parse::<Url>().ok()?;
            (["https", "http", "mailto"].contains(&link.scheme()) && !is_hydra_player_url(&link))
                .then(|| BridgeAct::Open(link.to_string()))
        }
        _ => None,
    }
}

/// window.hydraDesktop, for the Hydra web app (only on Hydra's own origin, main frame only). Documented in
/// docs/BRIDGE.md. It also sends a click on a link that leaves Hydra to the default browser.
#[cfg(test)]
fn bridge_js(token: &str) -> String {
    bridge_js_with_appearance(token, Appearance::Light)
}

fn bridge_js_with_appearance(token: &str, appearance: Appearance) -> String {
    BRIDGE_JS.replace("__HYDRA_TOKEN__", token)
        .replace("__HYDRA_APPEARANCE__", appearance.name())
        .replace("__HYDRA_NOTIFICATION_WINDOW_MS__", &NOTIFICATION_TEST_WINDOW_MS.to_string())
        .replace("__HYDRA_DESKTOP_SETTINGS__", if cfg!(target_os = "macos") { "true" } else { "false" })
}
const BRIDGE_JS: &str = r#"(() => {
  if (location.origin !== 'https://hydra-olive-one.vercel.app' || window.hydraDesktop || window.top !== window) return;
  const T = '__HYDRA_TOKEN__';
  const documentId = globalThis.crypto?.randomUUID?.().replaceAll('-', '') ?? null;
  let reportedPath = '', softAnchor = null;
  let snap = { state: 'Asleep', wake: 'off', micLevel: 0, outputLevel: 0, detached: false, muted: false, paused: false, deafened: false, reply: null, heard: null, chatSpeech: null, ui: null, voice: null };
  let notificationSoundClick = null;
  let latestNotificationTest = null;
  let appearance = '__HYDRA_APPEARANCE__';
  const hasDesktopSettings = __HYDRA_DESKTOP_SETTINGS__;
  const notificationTestId = (id) => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
  const testPreviewPrefix = 'hydra:notify-test-cue:'; // Exact shipped WebKit preview keys.
  const previewArg = (ids) => ids.length ? '&preview=' + encodeURIComponent(ids.join(',')) : '';
  function savedTestPreviews() {
    try {
      return Object.keys(localStorage).filter((key) => key.startsWith(testPreviewPrefix))
        .map((key) => [key.slice(testPreviewPrefix.length), Number(localStorage.getItem(key))])
        .filter(([id, expires]) => notificationTestId(id) && Number.isFinite(expires) && expires > Date.now())
        .sort((a, b) => a[1] - b[1]).slice(-64).map(([id]) => id);
    } catch { return []; }
  }
  if (hasDesktopSettings) {
    Object.defineProperty(window, '__hydraNotificationTestReceipts', { value: (ids) => {
      if (!Array.isArray(ids) || ids.length > 20) return null;
      try {
        const now = Date.now();
        return ids.filter((id) => notificationTestId(id) && Number(localStorage.getItem(testPreviewPrefix + id)) > now);
      } catch { return null; }
    } });
    window.addEventListener?.('hydra:notification-test-sent', () => {
      latestNotificationTest = ask('notifications-changed', previewArg(savedTestPreviews()), 15000)
        .catch(() => ({ status: 'unavailable' }));
    });
    // Carry any earlier preview marker across restart before the Settings page is opened.
    const saved = savedTestPreviews();
    if (saved.length) setTimeout(() => ask('notification-preview', previewArg(saved), 3000).catch(() => {}), 0);
  }
  let settingsFocus = null;
  Object.defineProperty(window, '__hydraDesktopSettingsClosed', { value: () => {
    const prior = settingsFocus;
    settingsFocus = null;
    if (prior?.isConnected) prior.focus({ preventScroll: true });
  } });
  const subs = new Set(), waiting = new Map(), handed = new Map();
  let requestedVoiceState = false;
  // Request ids start at a random point on each page load, so an answer meant for the page before a reload never
  // resolves a call on this one (they stay 9 digits, as the app checks).
  let n = Math.floor(Math.random() * 4e8), windowUi = false;
  // Every call is a top-level navigation to hydra-desktop://, caught and cancelled by the app (hydra.rs). The page's
  // CSP doesn't govern top-level navigations (it would block a frame). They go one at a time: the next only once the
  // app says it caught the last ({ ack: id } through the push channel), or after 500 ms, so two calls in a row never
  // replace each other.
  const queue = [];
  let sending = 0, gap = null;
  const next = () => { clearTimeout(gap); sending = 0; pump(); };
  const pump = () => {
    if (sending) return;
    while (queue.length) {
      const [url, id, deadline] = queue.shift();
      if (deadline && Date.now() >= deadline) {
        const done = waiting.get(id);
        waiting.delete(id);
        done?.();
        continue;
      }
      sending = id;
      location.href = url;
      gap = setTimeout(next, 500);
      return;
    }
  };
  const call = (cmd, extra = '', id = ++n, deadline = 0) => { queue.push(['hydra-desktop://' + cmd + '?t=' + T + '&id=' + id + extra, id, deadline]); pump(); };
  // A call with an answer: the app replies through __hydraDesktopPush({ res: { id, result } }).
  const ask = (cmd, extra = '', ms = 180000, deadline = 0, hand = null) => new Promise((resolve, reject) => {
    const id = ++n;
    if (hand !== null) { handed.clear(); handed.set(id, hand); }
    const t = setTimeout(() => {
      waiting.delete(id);
      handed.delete(id);
      const queued = queue.findIndex(([, queuedId]) => queuedId === id);
      if (queued !== -1) queue.splice(queued, 1);
      reject(new Error('Hydra Desktop did not answer'));
    }, ms);
    waiting.set(id, (r) => { clearTimeout(t); resolve(r); });
    call(cmd, extra, id, deadline);
  });
  // A key is never part of an address. The app takes it from here, once, and only the app knows the token.
  Object.defineProperty(window, '__hydraDesktopTake', { value: (token, id) => {
    if (token !== T || !handed.has(id)) return null;
    const given = handed.get(id);
    handed.delete(id);
    return given;
  } });
  const refusedChange = () => Promise.resolve({ ok: false });
  Object.defineProperty(window, 'hydraDesktop', { value: Object.freeze({
    version: 3,
    desktopSettings: hasDesktopSettings,
    get state() { return snap.state; },
    get detached() { return snap.detached; },
    get micLevel() { return snap.micLevel; },
    get outputLevel() { return snap.outputLevel; },
    snapshot: () => ({ ...snap }),
    subscribe(fn) {
      softAnchor = null;
      subs.add(fn);
      try { fn({ ...snap }); } catch {}
      if (!requestedVoiceState) { requestedVoiceState = true; call('voice-state'); }
      return () => { subs.delete(fn); if (subs.size === 0) softAnchor = null; };
    },
    nativeContext: () => ask('context-usage', '', 3000),
    wake: () => call('wake'),
    sleep: () => call('sleep'),
    beginChatTurn: () => { const id = ++n; call('chat-start', '', id); return id; },
    endChatTurn: (id) => { if (Number.isInteger(id) && id > 0 && id <= 999999999) call('chat-end', '&turn=' + id); },
    ...(hasDesktopSettings ? {
      macVoice: () => ask('mac-voice', '', 5000),
      setMacVoice: (change) => {
        const what = change?.do, value = change?.value;
        if (what === 'key') return typeof value === 'string' && value.trim() && value.length <= 1000 ? ask('mac-voice-key', '', 60000, 0, value.trim()) : refusedChange();
        if (what === 'test' || what === 'remove' || what === 'allow') return ask('mac-voice-set', '&do=' + what, 60000);
        return (what === 'voice' || what === 'thinking') && typeof value === 'string' ? ask('mac-voice-set', '&do=' + what + '&value=' + encodeURIComponent(value), 15000) : refusedChange();
      },
      macSettings: () => ask('mac-settings', '', 5000),
      setMacSettings: (change) => {
        const what = change?.do, value = change?.value ?? '';
        if (typeof what !== 'string' || typeof value !== 'string') return refusedChange();
        if (what === 'key') {
          const slot = change.for;
          return typeof slot === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(slot) && value.trim() && value.length <= (slot === 'server' ? 2000 : 1000)
            ? ask('mac-settings-key', '&for=' + slot, 60000, 0, value.trim()) : refusedChange();
        }
        return value.length <= 400 ? ask('mac-settings-set', '&do=' + encodeURIComponent(what) + '&value=' + encodeURIComponent(value), 30000) : refusedChange();
      },
      agentTalk: (id) => typeof id === 'string' && /^[a-z0-9-]{1,40}$/.test(id) ? ask('agent-talk', '&agent=' + id, 5000) : Promise.resolve(null),
      localModel: () => ask('local-model', '', 15000),
      useLocalModel: (on) => typeof on === 'boolean' ? ask('use-local-model', '&on=' + (on ? 1 : 0), 15000)
        : Promise.resolve({ ok: false, message: 'Pick a model, then try again.' }),
      playCompletionSound(kind, entity) {
        if (!['workout', 'task', 'goal'].includes(kind)
          || (entity !== undefined && (kind === 'task' || !notificationTestId(entity)))) return;
        call('app-completion', '&kind=' + kind + (entity === undefined ? '' : '&entity=' + entity), ++n, Date.now() + 1200);
      },
      chatSpeechVersion: 1,
      queueChatSpeech: (id, text) => {
        if (!Number.isInteger(id) || id <= 0 || id > 999999999 || typeof text !== 'string' || !text.trim() || Array.from(text).length > 1000) return;
        try { call('chat-speech', '&turn=' + id + '&text=' + encodeURIComponent(text)); } catch {}
      },
      stopChatSpeech: (id, listen) => {
        if (Number.isInteger(id) && id > 0 && id <= 999999999 && typeof listen === 'boolean') call('chat-speech-stop', '&turn=' + id + '&listen=' + (listen ? 1 : 0));
      },
      setChatSpeechApproval: (id, scope) => {
        if (!Number.isInteger(id) || id <= 0 || id > 999999999) return;
        if (scope !== null && (typeof scope !== 'string' || !/^[a-z0-9_.:-]{1,128}$/i.test(scope))) return;
        call('chat-speech-approval', '&turn=' + id + '&scope=' + encodeURIComponent(scope ?? ''));
      },
    } : {}),
    detach: (o) => {
      if (!o || o.dragging !== true || !Number.isFinite(+o.x) || !Number.isFinite(+o.y)) return call('detach');
      let args = '&drag=1&x=' + Math.round(+o.x) + '&y=' + Math.round(+o.y);
      if (Object.hasOwn(o, 'dock')) {
        const d = o.dock;
        const rect = d && [d.screenX, d.screenY, d.offsetX, d.offsetY, d.width, d.height, d.dpr];
        args += '&dock=' + (rect && rect.every(Number.isFinite) ? rect.join(',') : '');
      }
      return call('detach', args);
    },
    listen: () => call('listen'),
    attach: () => call('attach'),
    stop: () => call('stop'),
    pause: () => call('pause'),
    resume: () => call('resume'),
    setMuted: (muted) => call('mute', '&on=' + (muted ? 1 : 0)),
    setDeafened: (deafened) => call('deafen', '&on=' + (deafened ? 1 : 0)),
    setup: () => ask('setup'),
    pair: (code) => ask('pair', '&code=' + encodeURIComponent(String(code))),
    signInClaude: () => ask('claude', '', 600000),
    signInChatGPT: () => ask('chatgpt', '', 600000),
    requestPermission: (kind) => ask('perm', '&kind=' + encodeURIComponent(String(kind)), 150000),
    unpair: () => ask('unpair').then(() => undefined),
    ...(hasDesktopSettings ? {
      rememberNotificationTestPreview: (id) => notificationTestId(id)
        ? ask('notification-preview', previewArg([id]), 3000)
        : Promise.resolve({ saved: false }),
      notificationDeliveryStatus: () => latestNotificationTest ?? Promise.resolve({ status: 'unavailable' }),
    } : {}),
    async testNotificationSound(testId) {
      // The trusted click must still be dispatching (including keyboard activation of the button).
      if (!notificationSoundClick?.event.eventPhase) return { status: 'unavailable' };
      const { deadline } = notificationSoundClick;
      notificationSoundClick = null;
      const remaining = Math.min(__HYDRA_NOTIFICATION_WINDOW_MS__, deadline - Date.now());
      if (remaining <= 0) return { status: 'unavailable' };
      try {
        const test = notificationTestId(testId) ? '&test=' + encodeURIComponent(testId) : '';
        const result = await ask('test-notification-sound', '&deadline=' + deadline + test, remaining, deadline);
        if (result?.status === 'played' || result?.status === 'muted') return { status: result.status };
      } catch {}
      return { status: 'unavailable' };
    },
    ...(hasDesktopSettings ? {
      get appearance() { return appearance; },
      setAppearance(mode) {
        if (mode !== 'light' && mode !== 'dark') return;
        appearance = mode;
        call('appearance', '&mode=' + mode);
      },
    } : {}),
    refreshSettings: () => call('settings'),
    page: (path, windowUiVersion) => {
      if (path === '' || (typeof path === 'string' && path.length <= 500 && path === location.pathname)) {
        windowUi = windowUiVersion === 1 && documentId !== null;
        reportedPath = windowUi ? path : '';
        if (!reportedPath || (softAnchor && !softAnchor.paths.includes(reportedPath))) softAnchor = null;
        call('page', '&path=' + encodeURIComponent(path) + (windowUi ? '&ui=1&doc=' + documentId : ''));
      }
    },
  }) });
  Object.defineProperty(window, '__hydraDesktopPush', { value: (m, requiresWindowUi, fence) => {
    if (m && m.ack !== undefined) { if (m.ack === sending) next(); return; }
    if (m && m.res) { const done = waiting.get(m.res.id); if (done) { waiting.delete(m.res.id); done(m.res.result); } return; }
    if (m?.ui) {
      const soft = m.ui.kind === 'navigate' && m.ui.soft === true;
      const activeDocument = windowUi && subs.size && fence?.documentId === documentId;
      const sameRoute = fence?.path === reportedPath && reportedPath === location.pathname;
      const matchingFence = soft ? sameRoute && fence?.anchor === m.ui.at
        : fence?.anchor === undefined ? sameRoute
        : fence.anchor === softAnchor?.at && softAnchor.paths.includes(location.pathname);
      if ((soft || requiresWindowUi || fence) && !(activeDocument && matchingFence)) {
        m = { ...m };
        delete m.ui;
        if (!Object.keys(m).length) return;
      } else if (m.ui.kind === 'navigate') {
        softAnchor = soft ? { at: fence.anchor, paths: [fence.path, new URL(m.ui.href, location.origin).pathname] } : null;
      }
    }
    const update = { ...snap, ...m };
    // A later subscriber must not replay one step without having seen the soft navigation that scoped it.
    snap = m?.ui && fence ? { ...update, ui: null } : update;
    // The saved-file signal is one notification; later subscribers load their thread normally.
    if (snap.savedLocalTurn) {
      snap = { ...snap };
      delete snap.savedLocalTurn;
    }
    for (const fn of subs) { try { fn({ ...update }); } catch {} }
    window.dispatchEvent(new CustomEvent('hydradesktop', { detail: { ...update } }));
  } });
  // Links that leave Hydra (its sign-in and Plaid load in the window as usual): to the default browser.
  const stays = (u) => u.origin === location.origin || u.origin === 'https://vtspmnippnixoqtomfxi.supabase.co'
    || (u.protocol === 'https:' && !u.port && (u.hostname === 'plaid.com' || u.hostname.endsWith('.plaid.com')));
  document.addEventListener('click', (e) => {
    // Only a real click by the owner (a script's synthetic click can't open anything).
    notificationSoundClick = e.isTrusted && e.button === 0
      ? { event: e, deadline: Date.now() + __HYDRA_NOTIFICATION_WINDOW_MS__ }
      : null;
    if (!e.isTrusted || e.defaultPrevented || e.button !== 0) return;
    if (hasDesktopSettings && /^\/settings\/?$/.test(location.pathname)) {
      const button = e.target?.closest?.('button[data-hydra-desktop-settings]:enabled');
      if (button) {
        e.preventDefault();
        const prior = document.activeElement;
        settingsFocus ??= prior && prior !== document.body && prior !== document.documentElement ? prior : button;
        call('desktop-settings');
        return;
      }
    }
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    let u; try { u = new URL(a.href, location.href); } catch { return; }
    if (!['https:', 'http:', 'mailto:'].includes(u.protocol) || stays(u)) return;
    e.preventDefault();
    call('open', '&u=' + encodeURIComponent(u.href));
  }, true);
})();"#;

#[cfg(target_os = "macos")]
fn request_app_sound(app: &AppHandle, kind: &str, entity: Option<&str>) {
    if !crate::app_sounds::window_ready(app, kind) {
        return;
    }
    let Some(deadline) = crate::app_sounds::now_ms().and_then(|now| now.checked_add(crate::app_sounds::WINDOW_MS)) else {
        return;
    };
    crate::to_sidecar(app, &json!({ "type": "app_sound_request", "kind": kind, "entity": entity, "deadline": deadline }));
}

/// Opens the main window, or brings it back.
pub fn open_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN_LABEL) {
        #[cfg(target_os = "macos")]
        let was_hidden = w.is_visible().ok() == Some(false);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        #[cfg(target_os = "macos")]
        if was_hidden && w.is_visible().ok() == Some(true) {
            request_app_sound(app, "reopen", None);
        }
        return;
    }
    let nav_app = app.clone();
    let page_app = app.clone();
    // The default WKWebView store is on disk (not incognito), so the sign-in cookie survives restarts.
    let builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::App("launch/index.html".into()));
    // Deliver the first click to WebKit even when it also activates the Hydra window.
    // Let WebKit handle Finder drops so the composer receives dropped files like picked or pasted ones.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // Wry offsets the native title container. The measured button centers are at y=28 in the 40pt sidebar header.
        .traffic_light_position(tauri::LogicalPosition::new(25., 30.))
        .initialization_script(include_str!("mac-window.js").replace("__HYDRA_ORIGIN__", HYDRA_ORIGIN))
        .accept_first_mouse(true)
        .disable_drag_drop_handler();
    let built = builder
        .title("Hydra")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .center()
        .background_color(appearance_background(app))
        .initialization_script(appearance_script(app))
        .initialization_script(bridge_js_with_appearance(bridge_token(), current_appearance(app)))
        .on_navigation(move |url| match route(url) {
            Nav::Allow => true,
            Nav::Bridge(_) => {
                // Only while the window shows Hydra itself, and only with the main frame's secret.
                let current = nav_app.get_webview_window(MAIN_LABEL).and_then(|w| w.url().ok());
                let on_hydra = current.as_ref().is_some_and(is_hydra);
                match bridge_action(url, bridge_token(), on_hydra) {
                    Some(BridgeAct::Sidecar(msg)) if msg["cmd"] == "signInChatGPT" => {
                        if current.as_ref().is_some_and(is_settings_page) { crate::to_sidecar(&nav_app, &msg); }
                        else if let Some(id) = call_id(url) {
                            answer(&nav_app, id, json!({ "ok": false, "error": "ChatGPT sign-in did not finish." }));
                        }
                    }
                    Some(BridgeAct::Sidecar(msg)) => crate::to_sidecar(&nav_app, &msg),
                    Some(BridgeAct::OnSettings(msg)) => {
                        if current.as_ref().is_some_and(is_settings_page) { crate::to_sidecar(&nav_app, &msg); }
                        else if let Some(id) = call_id(url) { answer(&nav_app, id, json!({ "ok": false })); }
                    }
                    #[cfg(target_os = "macos")]
                    Some(BridgeAct::KeyFromSettings(id)) => take_key(&nav_app, id, None),
                    #[cfg(target_os = "macos")]
                    Some(BridgeAct::SecretFromSettings(id, slot)) => take_key(&nav_app, id, Some(slot)),
                    #[cfg(not(target_os = "macos"))]
                    Some(BridgeAct::KeyFromSettings(_) | BridgeAct::SecretFromSettings(..)) => {}
                    Some(BridgeAct::Open(link)) => open_in_browser(&link),
                    Some(BridgeAct::Setup(id)) => crate::bridge_setup(&nav_app, id),
                    Some(BridgeAct::Permission(id, kind)) => crate::bridge_permission(&nav_app, id, kind),
                    #[cfg(target_os = "macos")]
                    Some(BridgeAct::TestNotificationSound { id, deadline_ms, test_id }) => notification_sound::request(&nav_app, id, deadline_ms, test_id.as_deref()),
                    #[cfg(not(target_os = "macos"))]
                    Some(BridgeAct::TestNotificationSound { id, .. }) => answer(&nav_app, id, json!({ "status": "unavailable" })),
                    #[cfg(target_os = "macos")]
                    Some(BridgeAct::OpenDesktopSettings) if current.as_ref().is_some_and(is_settings_page) => desktop_settings::open(&nav_app),
                    Some(BridgeAct::OpenDesktopSettings) => {}
                    #[cfg(target_os = "macos")]
                    Some(BridgeAct::SetAppearance(mode)) => set_appearance(&nav_app, mode),
                    #[cfg(not(target_os = "macos"))]
                    Some(BridgeAct::SetAppearance(_)) => {}
                    #[cfg(target_os = "macos")]
                    Some(BridgeAct::NotificationTest { id, preview_ids, pull }) if !pull || current.as_ref().is_some_and(is_settings_page) => {
                        let cmd = if pull { "notificationsChanged" } else { "notificationPreview" };
                        crate::to_sidecar(&nav_app, &json!({ "type": "bridge_req", "cmd": cmd, "id": id, "previewIds": preview_ids }));
                    }
                    Some(BridgeAct::NotificationTest { .. }) => {}
                    #[cfg(target_os = "macos")]
                    Some(BridgeAct::AppCompletion { kind, entity }) => request_app_sound(&nav_app, &kind, entity.as_deref()),
                    #[cfg(not(target_os = "macos"))]
                    Some(BridgeAct::AppCompletion { .. }) => {}
                    Some(BridgeAct::Page { path, document_id }) => {
                        if let Some(msg) = current.as_ref().and_then(|here| page_report(&path, here, document_id.as_deref())) {
                            crate::to_sidecar(&nav_app, &msg);
                        }
                    }
                    None => {}
                }
                // Tell the page this call was caught, so its queue sends the next one (a navigation sent before the
                // last was answered could replace it).
                if on_hydra { if let Some(id) = call_id(url) { push(&nav_app, &json!({ "ack": id })); } }
                false
            }
            // Blocked, and not opened anywhere: this fires for every frame (an ad or embed loading), not just clicks.
            Nav::External(_) | Nav::Block => false,
        })
        .on_page_load(move |_, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                crate::to_sidecar(&page_app, &json!({ "type": "bridge_page", "path": null }));
            }
        })
        .on_new_window(|url, _| {
            // The player belongs in Hydra, including when an assistant link requests a popup.
            if let Some(link) = popup_browser_target(&url) {
                open_in_browser(&link);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build();
    match built {
        Ok(w) => {
            #[cfg(target_os = "macos")]
            playback::install(&w);
            let w2 = w.clone();
            // Closing hides it, so the page (and the orb in it) is there again at once from the Dock or the menu.
            w.on_window_event(move |e| {
                if let tauri::WindowEvent::Focused(true) = e {
                    crate::to_sidecar(w2.app_handle(), &json!({ "type": "hydra_front" }));
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    #[cfg(target_os = "macos")]
                    desktop_settings::close(w2.app_handle());
                    let _ = w2.hide();
                }
            });
        }
        Err(e) => eprintln!("main window failed to open: {e}"),
    }
}

fn popup_browser_target(url: &Url) -> Option<String> {
    if is_hydra_player_url(url) { return None; }
    match route(url) {
        Nav::External(link) => Some(link),
        Nav::Allow if url.scheme() == "https" => Some(url.to_string()),
        _ => None,
    }
}

fn open_in_browser(link: &str) {
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(link).spawn();
    #[cfg(not(target_os = "macos"))]
    let _ = link;
}

/// Takes the window to a Hydra or sign-in page (a pasted email sign-in link). Anything else is ignored.
pub fn navigate(app: &AppHandle, link: &str) {
    let Ok(url) = link.parse::<Url>() else { return };
    if is_hydra_player_url(&url) { return; }
    if !is_hydra(&url) && url.origin().ascii_serialization() != AUTH_ORIGIN { return; }
    if let Some(w) = app.get_webview_window(MAIN_LABEL) {
        let _ = w.navigate(url);
    }
}

/// Hydra's own Settings page. A window that already shows Hydra goes there itself, so nothing reloads.
#[cfg(target_os = "macos")]
pub fn open_settings(app: &AppHandle) {
    let here = app.get_webview_window(MAIN_LABEL).and_then(|w| w.url().ok());
    if here.as_ref().is_some_and(is_settings_page) { return; }
    if here.as_ref().is_some_and(is_hydra) {
        return push(app, &json!({ "ui": { "kind": "navigate", "href": "/settings", "at": crate::app_sounds::now_ms().unwrap_or(1) } }));
    }
    navigate(app, &format!("{HYDRA_ORIGIN}/settings"));
}

/// The relay's shared limits (Hydra's src/lib/agent/relay-schema.ts): the panels a UI action may open, and a path
/// inside Hydra. Match the schema's `internalHref`, including its decoded path checks and character limit.
const PANEL_PARAMS: &[&str] = &[
    "tx", "day", "account", "task", "goal", "deal", "category", "routine", "taxline", "note",
    "exercise", "template", "workout", "event", "business", "avatar",
];

fn is_scope_slug(scope: &str) -> bool {
    let mut bytes = scope.bytes();
    (1..=40).contains(&scope.len())
        && bytes.next().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_report_path(path: &str) -> bool {
    path.starts_with('/') && path.chars().count() <= 500 && !path.contains(['?', '#'])
}

fn valid_document_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// An empty report clears context. A reported pathname must also match the current first-party page.
fn page_report(path: &str, current: &Url, document_id: Option<&str>) -> Option<Value> {
    if !is_hydra(current) { return None; }
    if !path.is_empty() && (current.path() != path || !is_report_path(path)) { return None; }
    Some(json!({ "type": "bridge_page", "path": is_internal_href(path).then_some(path),
        "windowUi": document_id.is_some(), "documentId": document_id }))
}
pub(crate) fn is_internal_href(h: &str) -> bool {
    if h.chars().count() > 500 || !h.starts_with('/') || h.starts_with("//")
        || h.chars().any(|c| c == '\\' || c.is_whitespace() || c.is_control() || c == '\u{feff}') { return false; }
    let Ok(base) = Url::parse("https://hydra.invalid") else { return false };
    let Ok(u) = base.join(h) else { return false };
    if u.origin() != base.origin() { return false; }

    // The decoder preserves malformed escapes, while the web's decodeURIComponent rejects them.
    let bytes = u.path().as_bytes();
    if bytes.iter().enumerate().any(|(i, &b)| b == b'%'
        && !bytes.get(i + 1..i + 3).is_some_and(|pair| pair.iter().all(u8::is_ascii_hexdigit))) { return false; }
    let Ok(path) = percent_decode_str(u.path()).decode_utf8() else { return false };
    if path.contains("//") { return false; }
    let path = path.to_ascii_lowercase();
    let segments = path.strip_prefix('/').unwrap_or(&path);
    let first = segments.split('/').next().unwrap_or("");
    !["api", "auth", "login"].contains(&first) && !is_player_path(&path)
}

#[cfg(any(target_os = "macos", test))]
const MAX_MOVIE_ID: u64 = 999_999_999;
#[cfg(any(target_os = "macos", test))]
const AGENT_PLAY_PARAM: &str = "playByRequest";

#[cfg(any(target_os = "macos", test))]
fn movie_detail(url: &Url) -> Option<(u64, bool)> {
    if !is_hydra(url) { return None; }
    let (path, dev) = url.path().strip_prefix("/dev").map_or((url.path(), false), |path| (path, true));
    let id = path.strip_prefix("/entertainment/movie/")?;
    let id = id.strip_suffix('/').unwrap_or(id);
    if id.starts_with('0') || !id.bytes().all(|b| b.is_ascii_digit()) { return None; }
    Some((id.parse::<u64>().ok().filter(|id| (1..=MAX_MOVIE_ID).contains(id))?, dev))
}

#[cfg(any(target_os = "macos", test))]
fn movie_target(current: &Url, action: &Value, expected_path: Option<&str>) -> Result<Url, &'static str> {
    let invalid = "unavailable";
    let fields = action.as_object().ok_or(invalid)?;
    let id = fields.get("id").and_then(Value::as_u64).filter(|id| (1..=MAX_MOVIE_ID).contains(id)).ok_or(invalid)?;
    let current_only = match fields.get("current") {
        Some(Value::Bool(true)) => true,
        None => false,
        _ => return Err(invalid),
    };
    if !is_hydra(current) || fields.len() != 2 + usize::from(current_only)
        || fields.get("kind").and_then(Value::as_str) != Some("playMovie") { return Err(invalid); }
    let dev = if current_only {
        let (open_id, dev) = movie_detail(current).ok_or("page_changed")?;
        if open_id != id || expected_path != Some(current.path()) { return Err("page_changed"); }
        dev
    } else {
        current.path().starts_with("/dev/entertainment/")
    };
    let prefix = if dev { "/dev" } else { "" };
    Url::parse(&format!("{HYDRA_ORIGIN}{prefix}/entertainment/play/movie/{id}?{AGENT_PLAY_PARAM}=1")).map_err(|_| invalid)
}

#[cfg(any(target_os = "macos", test))]
fn window_path(url: &Url) -> Option<&str> {
    (is_hydra(url) && is_internal_href(url.path())).then(|| url.path())
}

#[cfg(any(target_os = "macos", test))]
fn settings_layout_tab(url: &Url) -> Option<String> {
    if !is_settings_page(url) { return None; }
    let selected = url.query_pairs().find(|(key, _)| key == "tab").map(|(_, value)| value);
    Some(match selected {
        Some(tab) if matches!(tab.as_ref(), "businesses" | "general" | "notifications" | "agent" | "entertainment" | "fitness" | "connections") => tab.into_owned(),
        _ => "businesses".to_owned(),
    })
}

#[cfg(target_os = "macos")]
pub fn movie_request(app: &AppHandle, kind: &str, msg: &Value) {
    let Some(id) = msg.get("id").and_then(Value::as_u64).filter(|n| *n > 0) else { return };
    let mut answer = json!({ "type": "movie_answer", "request": kind, "id": id });
    let window = app.get_webview_window(MAIN_LABEL);
    let current = window.as_ref().and_then(|window| window.url().ok());
    if kind == "movie_page" {
        if let Some(current) = current.as_ref() {
            if let Some(path) = window_path(current) { answer["pathname"] = json!(path); }
            if let Some(tab) = settings_layout_tab(current) { answer["layoutTab"] = json!(tab); }
        }
    } else {
        // Sidecar output is dispatched on the main thread, so the page check and navigation are one step.
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
        let live = msg.get("deadlineMs").and_then(Value::as_u64).map(u128::from)
            .is_some_and(|deadline| now < deadline && deadline <= now + 1500);
        let status = match (window, current) {
            (Some(window), Some(current)) if live => match movie_target(&current, &msg["action"], msg["expectedPath"].as_str()) {
                Ok(target) => {
                    if current == target || window.navigate(target).is_ok() {
                        open_main(app);
                        "requested"
                    } else {
                        "unavailable"
                    }
                }
                Err(status) => status,
            },
            _ => "unavailable",
        };
        answer["status"] = json!(status);
    }
    crate::to_sidecar(app, &answer);
}

/// The same list, in the same order, as VOICE_STATES in sidecar/turnstate.mjs (test/turnstate.test.mjs compares them).
const VOICE_STATES: [&str; 11] = ["asleep", "woke", "idle", "hearing", "thinking", "working", "speaking", "interrupted", "asking", "done", "failed"];

/// This Mac's own model as the page may see it (docs/fixtures/local-model.json), or nothing when a field is off.
fn clean_local_model(m: &Value) -> Option<Value> {
    let words = |k: &str| m.get(k).and_then(Value::as_str).filter(|v| !v.is_empty() && v.chars().count() <= 200);
    let state = words("state").filter(|s| ["ready", "waking", "off"].contains(s))?;
    Some(json!({ "id": words("id")?, "name": words("name")?, "selected": m.get("selected").and_then(Value::as_bool)?, "state": state }))
}

/// What may go to the page from the app: the orb's state and levels, attached or not (version 2); muted, paused, the
/// reply being spoken, the words heard, a UI action and a promise call's answer (version 3). Anything else is dropped.
pub fn clean_push(msg: &Value) -> Option<Value> {
    let state = msg.get("state").and_then(Value::as_str).filter(|s| ["Asleep", "Listening", "Thinking", "Speaking"].contains(s));
    let level = |k: &str| msg.get(k).and_then(Value::as_f64).map(|v| (v.clamp(0.0, 1.0) * 1000.0).round() / 1000.0);
    let text = |v: &Value| v.as_str().map(|t| t.chars().take(20_000).collect::<String>());
    let mut out = serde_json::Map::new();
    if let Some(s) = state { out.insert("state".into(), json!(s)); }
    if let Some(w) = msg.get("wake").and_then(Value::as_str).filter(|w| ["phrase", "off"].contains(w)) { out.insert("wake".into(), json!(w)); }
    if let Some(v) = msg.get("voice") {
        let state = v.get("state").and_then(Value::as_str).filter(|s| VOICE_STATES.contains(s));
        let number = |k: &str| v.get(k).and_then(Value::as_u64).filter(|n| (1..=9_007_199_254_740_991).contains(n));
        if let (Some(state), Some(seq), Some(at)) = (state, number("seq"), number("at")) {
            let mut view = json!({ "state": state, "seq": seq, "at": at });
            if let Some(ms) = number("ms") { view["ms"] = json!(ms); }
            if state == "asking" && v.get("hearing") == Some(&json!(true)) { view["hearing"] = json!(true); }
            if let Some(id) = v.get("error").and_then(Value::as_str).filter(|id| state == "failed" && id.len() == 8 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))) { view["error"] = json!(id); }
            out.insert("voice".into(), view);
        }
    }
    if let Some(v) = level("micLevel") { out.insert("micLevel".into(), json!(v)); }
    if let Some(v) = level("outputLevel") { out.insert("outputLevel".into(), json!(v)); }
    // W5 contract 5: the orb's spectrum, 24 bands of 0..1 (output while speaking, the mic while listening).
    if let Some(b) = msg.get("bands").and_then(Value::as_array).filter(|b| b.len() == 24) {
        let v: Option<Vec<f64>> = b.iter().map(|x| x.as_f64().map(|f| (f.clamp(0.0, 1.0) * 1000.0).round() / 1000.0)).collect();
        if let Some(v) = v { out.insert("bands".into(), json!(v)); }
    }
    // Build 4 E4: Hydra woke to a double clap or the key phrase (the web orb plays its wake burst once per `at`).
    if let Some(w) = msg.get("woke") {
        if w.is_null() { out.insert("woke".into(), Value::Null); }
        if let (Some(at), Some(from)) = (w.get("at").and_then(Value::as_u64), w.get("from").and_then(Value::as_str).filter(|f| ["clap", "phrase"].contains(f))) {
            out.insert("woke".into(), json!({ "at": at, "from": from }));
        }
    }
    for k in ["detached", "muted", "paused", "deafened"] {
        if let Some(d) = msg.get(k).and_then(Value::as_bool) { out.insert(k.into(), json!(d)); }
    }
    match msg.get("openAgent") {
        Some(Value::Null) => { out.insert("openAgent".into(), Value::Null); }
        Some(o) => if let (Some(id), Some(at)) = (o.get("id").and_then(Value::as_str).filter(|id| is_agent_id(id)), o.get("at").and_then(Value::as_u64)) {
            out.insert("openAgent".into(), json!({ "id": id, "at": at }));
        },
        None => {}
    }
    for key in ["stopRevision", "contextRevision", "macRev", "agentsRev"] {
        if let Some(revision) = msg.get(key).and_then(Value::as_u64).filter(|n| (1..=9_007_199_254_740_991).contains(n)) {
            out.insert(key.into(), json!(revision));
        }
    }
    match msg.get("reply") {
        Some(Value::Null) => { out.insert("reply".into(), Value::Null); }
        Some(r) => if let (Some(id), Some(t)) = (r.get("id").filter(|v| v.is_string() || v.is_u64()), r.get("text").and_then(text)) {
            out.insert("reply".into(), json!({ "id": id, "text": t, "final": r.get("final").and_then(Value::as_bool).unwrap_or(false) }));
        },
        None => {}
    }
    match msg.get("heard") {
        Some(Value::Null) => { out.insert("heard".into(), Value::Null); }
        Some(h) => if let Some(t) = h.get("text").and_then(text) {
            out.insert("heard".into(), json!({ "text": t, "final": h.get("final").and_then(Value::as_bool).unwrap_or(false) }));
        },
        None => {}
    }
    match msg.get("localModel") {
        Some(Value::Null) => { out.insert("localModel".into(), Value::Null); }
        Some(m) => if let Some(m) = clean_local_model(m) { out.insert("localModel".into(), m); },
        None => {}
    }
    if let Some(saved) = msg.get("savedLocalTurn") {
        let uuid = |key: &str| {
            saved.get(key).and_then(Value::as_str).filter(|id| {
                id.len() == 36 && id.bytes().enumerate().all(|(i, byte)| {
                    if [8, 13, 18, 23].contains(&i) { byte == b'-' } else { byte.is_ascii_hexdigit() }
                })
            })
        };
        if let (Some(turn), Some(thread)) = (uuid("turnId"), uuid("threadId")) {
            out.insert("savedLocalTurn".into(), json!({ "turnId": turn, "threadId": thread }));
        }
    }
    if let Some(chat) = msg.get("chatSpeech") {
        if chat.is_null() {
            out.insert("chatSpeech".into(), Value::Null);
        } else if let Some(id) = chat.get("id").and_then(Value::as_u64).filter(|id| (1..=999_999_999).contains(id)) {
            let mut view = json!({ "id": id });
            for key in ["playing", "interrupted", "unavailable"] {
                if let Some(value) = chat.get(key).and_then(Value::as_bool) { view[key] = json!(value); }
            }
            if let Some(at) = chat.get("interruptedAt").and_then(Value::as_u64).filter(|at| (1..=9_007_199_254_740_991).contains(at)) {
                view["interruptedAt"] = json!(at);
            }
            match chat.get("approvalScope") {
                Some(Value::Null) => view["approvalScope"] = Value::Null,
                Some(Value::String(scope)) if valid_chat_approval_scope(scope) => view["approvalScope"] = json!(scope),
                _ => {}
            }
            if let Some(heard) = chat.get("heard") {
                let take = heard.get("take").and_then(Value::as_str)
                    .filter(|take| take.len() == 36 && take.bytes().enumerate().all(|(i, b)| {
                        if [8, 13, 18, 23].contains(&i) { b == b'-' } else { b.is_ascii_hexdigit() }
                    }));
                if let (Some(take), Some(words)) = (take, heard.get("text").and_then(text).filter(|words| !words.trim().is_empty())) {
                    view["heard"] = json!({ "take": take, "text": words });
                }
            }
            out.insert("chatSpeech".into(), view);
        }
    }
    // A UI action (the server's UiAction shape); the page checks every path again before acting on it.
    if let Some(a) = msg.get("ui").and_then(Value::as_object) {
        let s = |k: &str| a.get(k).and_then(Value::as_str).filter(|v| v.len() <= 2000);
        let only = |keys: &[&str]| a.keys().all(|key| key == "kind" || key == "at" || keys.contains(&key.as_str()));
        let ok = match s("kind") {
            Some("navigate") if only(&["href", "soft"]) => s("href").filter(|h| is_internal_href(h)).and_then(|h| {
                match a.get("soft") {
                    None => Some(json!({ "kind": "navigate", "href": h })),
                    Some(Value::Bool(true)) => Some(json!({ "kind": "navigate", "href": h, "soft": true })),
                    _ => None,
                }
            }),
            Some("refresh") if only(&[]) => Some(json!({ "kind": "refresh" })),
            Some("openPanel") if only(&["param", "value"]) => s("param").filter(|p| PANEL_PARAMS.contains(p)).zip(s("value").filter(|v| (1..=100).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')))
                .map(|(p, v)| json!({ "kind": "openPanel", "param": p, "value": v })),
            Some("setScope") if only(&["scope"]) => s("scope").filter(|v| is_scope_slug(v)).map(|v| json!({ "kind": "setScope", "scope": v })),
            Some("highlight") if only(&["selector"]) => s("selector").filter(|v| (1..=200).contains(&v.chars().count())).map(|v| json!({ "kind": "highlight", "selector": v })),
            _ => None,
        };
        if let Some(mut v) = ok {
            // Each action is new, even when it repeats the last one.
            v["at"] = a.get("at").filter(|x| x.is_u64()).cloned().unwrap_or(json!(0));
            out.insert("ui".into(), v);
        }
    }
    // A bridge call was caught: the page's queue sends its next one.
    if let Some(id) = msg.get("ack").and_then(Value::as_u64) {
        return Some(json!({ "ack": id }));
    }
    // A promise call's answer. Only these keys reach the page; the sidecar never puts a key or code in one.
    if let Some(r) = msg.get("res") {
        if let Some(id) = r.get("id").and_then(Value::as_u64) {
            return Some(json!({ "res": { "id": id, "result": r.get("result").cloned().unwrap_or(Value::Null) } }));
        }
    }
    (!out.is_empty()).then(|| Value::Object(out))
}

fn requires_window_ui(action: &Value) -> bool {
    match action.get("kind").and_then(Value::as_str) {
        Some("refresh") => true,
        Some("navigate") => action.get("soft").and_then(Value::as_bool) == Some(true),
        Some("openPanel") => action.get("param").and_then(Value::as_str).is_some_and(|param| ["event", "business", "avatar"].contains(&param)),
        _ => false,
    }
}

fn clean_ui_fence(msg: &Value, action: &Value) -> Option<Value> {
    let fence = msg.get("uiFence")?.as_object()?;
    let id = fence.get("documentId")?.as_str().filter(|id| valid_document_id(id))?;
    let path = fence.get("path")?.as_str().filter(|path| is_report_path(path) && is_internal_href(path))?;
    let stamp = action.get("at")?.as_u64().filter(|n| (1..=9_007_199_254_740_991).contains(n))?;
    let kind = action.get("kind").and_then(Value::as_str);
    let soft = kind == Some("navigate") && action.get("soft") == Some(&Value::Bool(true));
    let Some(anchor) = fence.get("anchor") else {
        return (fence.len() == 2 && !soft).then(|| json!({ "documentId": id, "path": path }));
    };
    if fence.len() != 3 { return None; }
    let anchor = anchor.as_u64().filter(|n| (1..=9_007_199_254_740_991).contains(n))?;
    match kind {
        Some("navigate") if soft && stamp == anchor => {}
        Some("openPanel" | "setScope" | "highlight" | "refresh") if stamp > anchor => {}
        _ => return None,
    }
    Some(json!({ "documentId": id, "path": path, "anchor": anchor }))
}

/// Sends what clean_push lets through into the main window, only while it shows Hydra's own page (the sign-in or a
/// blocked page never gets the agent's state).
pub fn push(app: &AppHandle, msg: &Value) {
    let Some(w) = app.get_webview_window(MAIN_LABEL) else { return };
    if !w.url().is_ok_and(|u| is_hydra(&u)) { return; }
    let Some(mut out) = clean_push(msg) else { return };
    // A document can be replaced between validation in the sidecar and delivery here.
    let mut fence = Value::Null;
    if let Some(action) = out.get("ui") {
        if msg.get("uiFence").is_some() || requires_window_ui(action) {
            if let Some(binding) = clean_ui_fence(msg, action) {
                fence = binding;
            } else if let Some(fields) = out.as_object_mut() {
                fields.remove("ui");
                if fields.is_empty() { return; }
            }
        }
    }
    if out["ui"]["kind"] == "navigate" {
        if let Some(href) = out["ui"]["href"].as_str() {
            super::ring_cursor::navigate(app, href);
        }
    }
    let needs_window_ui = out.get("ui").is_some_and(requires_window_ui);
    let _ = w.eval(format!("window.__hydraDesktopPush&&__hydraDesktopPush({out},{needs_window_ui},{fence})"));
}

/// A promise call's answer.
pub fn answer(app: &AppHandle, id: u32, result: Value) {
    push(app, &json!({ "res": { "id": id, "result": result } }));
}

#[cfg(test)]
mod tests {
    #[test]
    fn mac_dragging_is_scoped_to_the_main_hydra_site() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let capabilities = config["app"]["security"]["capabilities"].as_array().unwrap();
        assert_eq!(capabilities.len(), 1);
        let drag = &capabilities[0];
        assert_eq!(drag["windows"], serde_json::json!([super::MAIN_LABEL]));
        assert!(drag.get("webviews").is_none());
        assert_eq!(drag["local"], false);
        assert_eq!(drag["remote"]["urls"], serde_json::json!([super::HYDRA_ORIGIN]));
        assert_eq!(drag["permissions"], serde_json::json!([
            "core:window:allow-start-dragging",
            "core:window:allow-internal-toggle-maximize"
        ]));
    }

    use super::*;
    fn r(s: &str) -> Nav { route(&s.parse().unwrap()) }

    #[test]
    fn a_player_link_never_leaves_hydra_through_generic_navigation() {
        let token = "fixture";
        for path in [
            "/entertainment/play/movie/42",
            "/dev/entertainment/play/tv/43?episode=1",
            "/other/%2e%2e/entertainment/%70lay/movie/42",
            "/dev//entertainment//play/movie/42",
            "/%65ntertainment/play/movie/%FF",
        ] {
            let link = format!("{HYDRA_ORIGIN}{path}");
            let url = Url::parse(&link).unwrap();
            assert_eq!(popup_browser_target(&url), None, "{link}");
            let mut bridge = Url::parse("hydra-desktop://open").unwrap();
            bridge.query_pairs_mut().append_pair("t", token).append_pair("u", &link);
            assert_eq!(bridge_action(&bridge, token, true), None, "{link}");
            assert!(!is_internal_href(path), "{path}");
        }
        for link in [
            format!("{HYDRA_ORIGIN}/entertainment/movie/42"),
            "https://external.example/entertainment/play/movie/42".into(),
            "mailto:person@example.test".into(),
        ] {
            let url = Url::parse(&link).unwrap();
            assert_eq!(popup_browser_target(&url), Some(link.clone()), "{link}");
            let mut bridge = Url::parse("hydra-desktop://open").unwrap();
            bridge.query_pairs_mut().append_pair("t", token).append_pair("u", &link);
            assert_eq!(bridge_action(&bridge, token, true), Some(BridgeAct::Open(link)));
        }
    }

    #[test]
    fn movie_intent_builds_only_a_trusted_hydra_destination() {
        let official = |path| Url::parse(&format!("{HYDRA_ORIGIN}{path}")).unwrap();
        let named = json!({ "kind": "playMovie", "id": 42 });
        let contextual = json!({ "kind": "playMovie", "id": 42, "current": true });
        let detail = official("/entertainment/movie/42");
        assert_eq!(movie_detail(&detail), Some((42, false)));
        assert_eq!(
            movie_target(&official("/entertainment"), &named, None),
            Ok(official("/entertainment/play/movie/42?playByRequest=1")),
        );
        assert_eq!(
            movie_target(&detail, &contextual, Some(detail.path())),
            Ok(official("/entertainment/play/movie/42?playByRequest=1")),
        );
        let dev = official("/dev/entertainment/movie/42/");
        assert_eq!(movie_detail(&dev), Some((42, true)));
        assert_eq!(
            movie_target(&dev, &contextual, Some(dev.path())),
            Ok(official("/dev/entertainment/play/movie/42?playByRequest=1")),
        );
        assert_eq!(movie_target(&dev, &contextual, Some(detail.path())), Err("page_changed"));
        for path in [
            "/entertainment", "/entertainment/movie/43", "/entertainment/movie/042",
            "/entertainment/%6dovie/42", "/entertainment/movie/42/other", "/entertainment/play/movie/42",
        ] {
            assert_eq!(movie_target(&official(path), &contextual, Some(detail.path())), Err("page_changed"), "{path}");
        }
        for url in [
            "https://outside.example/entertainment/movie/42",
            "http://hydra-olive-one.vercel.app/entertainment/movie/42",
            "https://hydra-olive-one.vercel.app.evil.example/entertainment/movie/42",
        ] {
            let url = Url::parse(url).unwrap();
            assert_eq!(movie_detail(&url), None);
            assert_eq!(movie_target(&url, &named, None), Err("unavailable"));
        }
        for action in [
            json!({ "kind": "navigate", "href": "/entertainment/play/movie/42" }),
            json!({ "kind": "playMovie", "id": 42, "href": "https://outside.example" }),
            json!({ "kind": "playMovie", "id": 42, "current": false }),
            json!({ "kind": "playMovie", "id": 1_000_000_000 }),
            json!({ "kind": "playMovie", "id": 0 }),
            json!({ "kind": "playMovie", "id": "42" }),
        ] {
            assert_eq!(movie_target(&detail, &action, None), Err("unavailable"), "{action}");
        }
    }

    #[test]
    fn the_window_only_goes_to_hydra_and_its_sign_in() {
        assert_eq!(r("https://hydra-olive-one.vercel.app/dashboard?x=1"), Nav::Allow);
        assert_eq!(r("https://vtspmnippnixoqtomfxi.supabase.co/auth/v1/authorize"), Nav::Allow);
        assert_eq!(r("about:blank"), Nav::Allow);
        assert!(matches!(r("https://example.com/"), Nav::External(_)));
        assert_eq!(r("https://cdn.plaid.com/link/v2/stable/link-initialize.js"), Nav::Allow, "Plaid Link");
        assert_eq!(r("https://production.plaid.com/link/"), Nav::Allow, "Plaid's other hosts");
        assert!(matches!(r("https://plaid.com.evil.com/"), Nav::External(_)), "look-alike Plaid");
        assert!(matches!(r("https://evilplaid.com/"), Nav::External(_)), "not a Plaid subdomain");
        assert!(matches!(r("http://cdn.plaid.com/"), Nav::External(_)), "plain http is not Plaid");
        assert!(matches!(r("https://hydra-olive-one.vercel.app.evil.com/"), Nav::External(_)), "look-alike host");
        assert!(matches!(r("https://hydra-olive-one.vercel.app:8443/"), Nav::External(_)), "another port is another origin");
        assert!(matches!(r("http://hydra-olive-one.vercel.app/"), Nav::External(_)), "plain http is not Hydra");
        assert!(matches!(r("mailto:a@b.c"), Nav::External(_)));
        assert_eq!(r("file:///etc/passwd"), Nav::Block);
        assert_eq!(r("tauri://localhost/launch/index.html"), Nav::Allow, "the launch page");
        assert_eq!(r("tauri://evil/x"), Nav::Block);
        assert_eq!(r("javascript:alert(1)"), Nav::Block);
        assert_eq!(r("hydra-desktop://wake"), Nav::Bridge("wake".into()));
        assert_eq!(r("hydra-desktop://sleep"), Nav::Bridge("sleep".into()));
    }

    #[test]
    fn bridge_calls_need_hydra_and_the_main_frames_secret() {
        let u = |s: &str| s.parse::<Url>().unwrap();
        let t = "0123456789abcdef0123456789abcdef";
        assert_eq!(r("hydra-desktop://detach?t=x"), Nav::Bridge("detach".into()));
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://detach?t={t}")), t, true), Some(BridgeAct::Sidecar(json!({ "type": "orb_set", "detached": true, "from": "web" }))));
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://attach?t={t}")), t, true), Some(BridgeAct::Sidecar(json!({ "type": "orb_set", "detached": false, "from": "web" }))));
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://wake?t={t}")), t, true), Some(BridgeAct::Sidecar(json!({ "type": "agent_power", "on": true, "from": "web" }))));
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://sleep?t={t}")), t, true), Some(BridgeAct::Sidecar(json!({ "type": "agent_power", "on": false, "from": "web" }))));
        // An embedded frame (Plaid's iframe) has no secret, or guesses one.
        for c in ["wake", "sleep", "detach", "attach"] {
            assert_eq!(bridge_action(&u(&format!("hydra-desktop://{c}")), t, true), None, "{c} without the secret");
            assert_eq!(bridge_action(&u(&format!("hydra-desktop://{c}?t=guess")), t, true), None, "{c} with a wrong secret");
            assert_eq!(bridge_action(&u(&format!("hydra-desktop://{c}?t={t}")), t, false), None, "{c} from a page that isn't Hydra");
        }
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://quit?t={t}")), t, true), None, "unknown calls do nothing");
        assert_eq!(bridge_action(&u("hydra-desktop://wake?t="), "", true), None, "an empty secret never matches");
        // Links that leave Hydra: https, http and mailto go to the browser; nothing else.
        let open = |link: &str| bridge_action(&u(&format!("hydra-desktop://open?t={t}&u={}", url_escape(link))), t, true);
        assert_eq!(open("https://example.com/a?b=1"), Some(BridgeAct::Open("https://example.com/a?b=1".into())));
        assert_eq!(open("http://example.com/"), Some(BridgeAct::Open("http://example.com/".into())));
        assert_eq!(open("mailto:a@b.c"), Some(BridgeAct::Open("mailto:a@b.c".into())));
        assert_eq!(open("javascript:alert(1)"), None);
        assert_eq!(open("file:///etc/passwd"), None);
        assert_eq!(open("x-apple.systempreferences:com.apple.preference.security"), None);
        // The page script: main frame and Hydra only, carries the secret, version 3.
        let js = bridge_js(t);
        assert!(js.contains(&format!("const T = '{t}'")) && !js.contains("__HYDRA_TOKEN__"));
        assert!(js.contains("!e.isTrusted"), "only real clicks open links");
        assert!(js.contains("window.top !== window"));
        assert!(js.contains("version: 3"));
        // bridgequeue.test.mjs runs the page-side detach call and detached getter.
        // Build 4 E4: listen, and detach dragged out with the pointer's screen point.
        assert!(js.contains("listen: () => call('listen')"));
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://listen?t={t}")), t, true), Some(BridgeAct::Sidecar(json!({ "type": "orb_listen", "from": "web" }))));
        assert_eq!(bridge_action(&u("hydra-desktop://listen?t=guess"), t, true), None, "listen needs the secret");
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://detach?t={t}&drag=1&x=812&y=-40.5")), t, true),
            Some(BridgeAct::Sidecar(json!({ "type": "orb_set", "detached": true, "from": "web", "drag": { "x": 812.0, "y": -40.5 } }))));
        for q in ["drag=1&x=NaN&y=3", "drag=1&x=1", "drag=0&x=1&y=2", "x=1&y=2", "drag=1&x=1e9&y=2", "drag=1&x=inf&y=2"] {
            assert_eq!(bridge_action(&u(&format!("hydra-desktop://detach?t={t}&{q}")), t, true), Some(BridgeAct::Sidecar(json!({ "type": "orb_set", "detached": true, "from": "web" }))), "{q}: a plain detach");
        }
        assert_eq!(bridge_token().len(), 32);
        assert_eq!(bridge_token(), bridge_token(), "one secret per launch");
    }

    #[test]
    fn orb_drag_keeps_an_explicit_dock_anchor_or_explicit_invalid_geometry() {
        let token = "orb-dock-test";
        let hit = |dock: &str| {
            let url = Url::parse(&format!("hydra-desktop://detach?t={token}&drag=1&x=10&y=20&dock={dock}")).unwrap();
            bridge_action(&url, token, true)
        };
        let packet = |dock| Some(BridgeAct::Sidecar(json!({
            "type": "orb_set", "detached": true, "from": "web",
            "drag": { "x": 10.0, "y": 20.0, "dock": dock },
        })));
        assert_eq!(hit("-545,309,-11.5,-23,40,40,2.5"), packet(json!([-545.0,309.0,-11.5,-23.0,40.0,40.0,2.5])));
        for invalid in ["", "1,2,0,0,1000,1000,2", "NaN,2,0,0,40,40,2", "1,2,-41,0,40,40,2", "1,2,0,0,40,40,0"] {
            assert_eq!(hit(invalid), packet(Value::Null), "{invalid}");
        }
    }

    #[test]
    fn desktop_settings_open_is_argument_free_and_only_for_hydra_settings() {
        let token = "test-bridge-token";
        let current = |url: &str| is_settings_page(&Url::parse(url).unwrap());
        let call = |query: &str, on_hydra| {
            let url = Url::parse(&format!("hydra-desktop://desktop-settings{query}")).unwrap();
            bridge_action(&url, token, on_hydra)
        };
        assert!(current("https://hydra-olive-one.vercel.app/settings"));
        assert!(current("https://hydra-olive-one.vercel.app/settings/?scope=ugc"));
        for url in ["https://hydra-olive-one.vercel.app/login", "https://hydra-olive-one.vercel.app/settings/other",
                   "https://example.com/settings", "https://hydra-olive-one.vercel.app:8443/settings"] {
            assert!(!current(url), "{url}");
        }
        assert_eq!(call("?t=test-bridge-token&id=1", true), Some(BridgeAct::OpenDesktopSettings));
        assert_eq!(call("?t=test-bridge-token&id=1", false), None);
        for query in ["?t=wrong&id=1", "?t=test-bridge-token", "?t=test-bridge-token&id=0", "?t=test-bridge-token&id=1#other",
                      "?t=test-bridge-token&id=1&on=1", "/other?t=test-bridge-token&id=1", "?t=test-bridge-token&t=test-bridge-token"] {
            assert_eq!(call(query, true), None, "{query}");
        }
        assert!(clean_push(&json!({ "desktopSettings": { "phoneView": true, "providerKey": "fixture" } })).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_voice_calls_need_hydras_own_settings_and_nothing_extra() {
        let t = "0123456789abcdef";
        let call = |rest: &str, on_hydra| bridge_action(&format!("hydra-desktop://{rest}").parse().unwrap(), t, on_hydra);
        let req = |cmd: &str, extra: Value| { let mut m = json!({ "type": "bridge_req", "id": 7, "cmd": cmd }); m.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone()); m };
        let good = [
            (format!("mac-voice?t={t}&id=7"), BridgeAct::OnSettings(req("macVoice", json!({})))),
            (format!("mac-voice-key?t={t}&id=7"), BridgeAct::KeyFromSettings(7)),
            (format!("mac-voice-set?t={t}&id=7&do=voice&value=mac"), BridgeAct::OnSettings(req("setMacVoice", json!({ "change": { "do": "voice", "value": "mac" } })))),
            (format!("mac-voice-set?t={t}&id=7&do=thinking&value=high"), BridgeAct::OnSettings(req("setMacVoice", json!({ "change": { "do": "thinking", "value": "high" } })))),
            (format!("mac-voice-set?t={t}&id=7&do=test"), BridgeAct::OnSettings(req("setMacVoice", json!({ "change": { "do": "test" } })))),
            (format!("mac-voice-set?t={t}&id=7&do=remove"), BridgeAct::OnSettings(req("setMacVoice", json!({ "change": { "do": "remove" } })))),
            (format!("mac-voice-set?t={t}&id=7&do=allow"), BridgeAct::OnSettings(req("setMacVoice", json!({ "change": { "do": "allow" } })))),
            (format!("agent-talk?t={t}&id=7&agent=scout"), BridgeAct::Sidecar(req("agentTalk", json!({ "agent": "scout" })))),
        ];
        for (link, act) in good {
            assert_eq!(call(&link, true), Some(act), "{link}");
            assert_eq!(call(&link, false), None, "{link} from another origin");
            assert_eq!(call(&link.replace(t, "guessed"), true), None, "{link} forged");
            assert_eq!(call(&link.replace(&format!("t={t}&"), ""), true), None, "{link} with no token");
            assert_eq!(call(&link.replace("id=7", "id=0"), true), None, "{link} with no call");
            assert_eq!(call(&format!("{link}&key=AIzaFixture"), true), None, "{link} with a key in the address");
            assert_eq!(call(&format!("{link}&id=8"), true), None, "{link} twice");
            assert_eq!(call(&format!("{link}#x"), true), None, "{link} with a fragment");
            assert_eq!(call(&link.replacen('?', "/x?", 1), true), None, "{link} with a path");
        }
        for bad in ["mac-voice-set?T&do=key&value=AIzaFixture", "mac-voice-set?T&do=key", "mac-voice-set?T&do=voice&value=openai", "mac-voice-set?T&do=voice",
                    "mac-voice-set?T&do=thinking&value=max", "mac-voice-set?T&do=test&value=1", "mac-voice-set?T&do=approveEverything&value=1", "mac-voice-set?T",
                    "agent-talk?T&agent=../x", "agent-talk?T&agent=", "agent-talk?T"] {
            assert_eq!(call(&bad.replace('T', &format!("t={t}&id=7")), true), None, "{bad}");
        }
        for (page, yes) in [("https://hydra-olive-one.vercel.app/settings", true), ("https://hydra-olive-one.vercel.app/money", false), ("https://hydra-olive-one.vercel.app/settings/x", false),
                            ("https://hydra-olive-one.vercel.app.evil.example/settings", false), ("http://hydra-olive-one.vercel.app/settings", false)] {
            assert_eq!(is_settings_page(&page.parse().unwrap()), yes, "{page}");
        }
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn every_mac_setting_needs_hydras_own_settings_a_known_name_and_nothing_extra() {
        let t = "0123456789abcdef";
        let call = |rest: &str, on_hydra| bridge_action(&format!("hydra-desktop://{rest}").parse().unwrap(), t, on_hydra);
        let mut good = vec![(format!("mac-settings?t={t}&id=7"), BridgeAct::OnSettings(json!({ "type": "bridge_req", "id": 7, "cmd": "macSettings" }))),
            (format!("mac-settings-key?t={t}&id=7&for=fish"), BridgeAct::SecretFromSettings(7, "fish".into()))];
        for what in MAC_CHANGES {
            good.push((format!("mac-settings-set?t={t}&id=7&do={what}&value=a%3Ab"),
                BridgeAct::OnSettings(json!({ "type": "bridge_req", "id": 7, "cmd": "setMacSettings", "change": { "do": what, "value": "a:b" } }))));
        }
        for (link, act) in good {
            assert_eq!(call(&link, true), Some(act), "{link}");
            assert_eq!(call(&link, false), None, "{link} from another origin");
            assert_eq!(call(&link.replace(t, "guessed"), true), None, "{link} forged");
            assert_eq!(call(&link.replace(&format!("t={t}&"), ""), true), None, "{link} with no token");
            assert_eq!(call(&link.replace("id=7", "id=0"), true), None, "{link} with no call");
            assert_eq!(call(&format!("{link}&key=fixture"), true), None, "{link} with a key in the address");
            assert_eq!(call(&format!("{link}&id=8"), true), None, "{link} twice");
            assert_eq!(call(&format!("{link}#x"), true), None, "{link} with a fragment");
            assert_eq!(call(&link.replacen('?', "/x?", 1), true), None, "{link} with a path");
        }
        for bad in ["mac-settings-set?T&do=key&value=fixture", "mac-settings-set?T&do=actions&value=on", "mac-settings-set?T&do=approveEverything&value=on", "mac-settings-set?T&do=volume",
                    "mac-settings-set?T&value=1", "mac-settings-set?T&do=mic&value=a%0Ab", "mac-settings-key?T", "mac-settings-key?T&for=", "mac-settings-key?T&for=../x"] {
            assert_eq!(call(&bad.replace('T', &format!("t={t}&id=7")), true), None, "{bad}");
        }
        assert_eq!(call(&format!("mac-settings-set?t={t}&id=7&do=mic&value={}", "a".repeat(401)), true), None);
    }
    #[test]
    fn a_key_is_taken_from_the_page_only_as_one_plain_line() {
        assert_eq!(key_from_page("\"AIzaFixture\"", 1000).as_deref(), Some("AIzaFixture"));
        for bad in ["null", "", "{}", "\"\"", "\"a\\nb\"", "[\"x\"]", "7"] { assert_eq!(key_from_page(bad, 1000), None, "{bad}"); }
        assert_eq!(key_from_page(&format!("\"{}\"", "a".repeat(1001)), 1000), None);
    }
    #[test]
    fn an_agent_to_open_reaches_the_page_as_a_name_and_a_time_only() {
        assert_eq!(clean_push(&json!({ "openAgent": { "id": "scout", "at": 5, "asked": "private" } })), Some(json!({ "openAgent": { "id": "scout", "at": 5 } })));
        assert_eq!(clean_push(&json!({ "openAgent": null, "agentsRev": 9, "macRev": 8 })), Some(json!({ "openAgent": null, "agentsRev": 9, "macRev": 8 })));
        assert_eq!(clean_push(&json!({ "openAgent": { "id": "<b>", "at": 5 } })), None);
    }

    #[test]
    fn appearance_bridge_accepts_only_one_known_mode_from_the_first_party_window() {
        let token = "session-token";
        let parse = |url: &str, on_hydra: bool| {
            bridge_action(&Url::parse(url).unwrap(), token, on_hydra)
        };
        for mode in [Appearance::Light, Appearance::Dark] {
            let url = format!("hydra-desktop://appearance?t={token}&id=1&mode={}", mode.name());
            assert_eq!(parse(&url, true), Some(BridgeAct::SetAppearance(mode)));
            assert_eq!(parse(&url, false), None);
        }
        for url in [
            "hydra-desktop://appearance?t=other&id=1&mode=dark",
            "hydra-desktop://appearance?t=session-token&id=1&mode=system",
            "hydra-desktop://appearance?t=session-token&id=0&mode=dark",
            "hydra-desktop://appearance?t=session-token&id=1&mode=dark&mode=light",
            "hydra-desktop://appearance?t=session-token&id=1&mode=dark#light",
            "hydra-desktop://appearance/other?t=session-token&id=1&mode=dark",
        ] {
            assert_eq!(parse(url, true), None, "{url}");
        }
    }
    fn url_escape(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }

    #[test]
    fn chat_speech_is_bound_to_one_authenticated_request_and_cleans_only_its_state() {
        let token = "abcdef123456";
        let action = |cmd, query: &str, in_hydra| {
            let url: Url = format!("hydra-desktop://{cmd}?{query}").parse().unwrap();
            bridge_action(&url, token, in_hydra)
        };
        let queue = "t=abcdef123456&id=17&turn=7&text=Open%20Finder.";
        assert_eq!(action("chat-speech", queue, true), Some(BridgeAct::Sidecar(json!({
            "type": "local_chat_speech", "id": 7, "text": "Open Finder."
        }))));
        assert_eq!(action("chat-speech", queue, false), None);
        assert_eq!(action("chat-speech", &queue.replace(token, "wrong"), true), None);
        for bad in [
            "t=abcdef123456&id=17&turn=0&text=words",
            "t=abcdef123456&id=17&turn=7&turn=8&text=words",
            "t=abcdef123456&id=17&turn=7&text=%20",
            "t=abcdef123456&id=17&turn=7&text=words&listen=1",
        ] {
            assert_eq!(action("chat-speech", bad, true), None, "{bad}");
        }
        assert_eq!(action("chat-speech-stop", "t=abcdef123456&id=18&turn=7&listen=1", true), Some(BridgeAct::Sidecar(json!({
            "type": "local_chat_speech_stop", "id": 7, "listen": true
        }))));
        assert_eq!(action("chat-speech-stop", "t=abcdef123456&id=18&turn=7&listen=true", true), None);
        let take = "8E5CA3A6-B582-49F4-901A-0F5C9631E666";
        assert_eq!(clean_push(&json!({"chatSpeech": {
            "id": 7, "playing": false, "interrupted": true, "binding": "private",
            "heard": { "take": take, "text": "Open Finder.", "area": "private" }
        }})), Some(json!({"chatSpeech": {
            "id": 7, "playing": false, "interrupted": true, "heard": { "take": take, "text": "Open Finder." }
        }})));
        assert_eq!(clean_push(&json!({ "chatSpeech": { "id": 0 } })), None);
    }

    #[test]
    fn chat_activity_only_carries_a_valid_turn_id_from_hydra() {
        let t = "0123456789abcdef0123456789abcdef";
        let start: Url = format!("hydra-desktop://chat-start?t={t}&id=7").parse().unwrap();
        let end: Url = format!("hydra-desktop://chat-end?t={t}&id=9&turn=7").parse().unwrap();
        for (url, active) in [(start, true), (end, false)] {
            assert_eq!(bridge_action(&url, t, true), Some(BridgeAct::Sidecar(json!({
                "type": "local_chat_turn", "id": 7, "active": active
            }))));
            assert_eq!(bridge_action(&url, t, false), None);
            assert_eq!(bridge_action(&url, "different", true), None);
        }
        for (cmd, key) in [("chat-start", "id"), ("chat-end", "turn")] {
            for v in ["", "0", "-1", "1.5", "1000000000"] {
                let ack = if cmd == "chat-end" { "&id=9" } else { "" };
                let malformed: Url = format!("hydra-desktop://{cmd}?t={t}&{key}={v}{ack}").parse().unwrap();
                assert_eq!(bridge_action(&malformed, t, true), None);
            }
        }
    }

    #[test]
    fn context_usage_is_an_argument_free_read_from_hydra() {
        let t = "0123456789abcdef0123456789abcdef";
        let good: Url = format!("hydra-desktop://context-usage?t={t}&id=7").parse().unwrap();
        let expected = Some(BridgeAct::Sidecar(json!({ "type": "bridge_req", "id": 7, "cmd": "contextUsage" })));
        assert_eq!(bridge_action(&good, t, true), expected);
        assert_eq!(bridge_action(&good, t, true), expected); // A repeated read has the same argument-free shape.
        assert_eq!(bridge_action(&good, t, false), None);
        assert_eq!(bridge_action(&good, "different", true), None);
        for suffix in ["&id=0", "&id=7&threadId=another", "&id=7#fragment"] {
            let bad: Url = format!("hydra-desktop://context-usage?t={t}{suffix}").parse().unwrap();
            assert_eq!(bridge_action(&bad, t, true), None);
        }
        assert_eq!(clean_push(&json!({ "contextRevision": 3, "tokens": "private" })), Some(json!({ "contextRevision": 3 })));
        assert_eq!(clean_push(&json!({ "contextRevision": 3, "stopRevision": 4, "deafened": true, "muted": true })),
            Some(json!({ "contextRevision": 3, "stopRevision": 4, "deafened": true, "muted": true })));
        assert_eq!(clean_push(&json!({ "contextRevision": "3" })), None);
        assert_eq!(clean_push(&json!({ "voice": { "state": "hearing", "seq": 4, "at": 1_766_000_000_000u64, "ms": 600, "words": "private" } })),
            Some(json!({ "voice": { "state": "hearing", "seq": 4, "at": 1_766_000_000_000u64, "ms": 600 } })));
        assert_eq!(clean_push(&json!({ "voice": { "state": "failed", "seq": 5, "at": 1, "error": "0a1b2c3d" } })), Some(json!({ "voice": { "state": "failed", "seq": 5, "at": 1, "error": "0a1b2c3d" } })));
        for (state, kept) in [("asking", true), ("speaking", false)] {
            let mut view = json!({ "state": state, "seq": 6, "at": 1 });
            if kept { view["hearing"] = json!(true); }
            assert_eq!(clean_push(&json!({ "voice": { "state": state, "seq": 6, "at": 1, "hearing": true } })), Some(json!({ "voice": view })));
        }
        for (state, id) in [("failed", "it could not send"), ("failed", "0A1B2C3D"), ("done", "0a1b2c3d")] {
            assert_eq!(clean_push(&json!({ "voice": { "state": state, "seq": 5, "at": 1, "error": id } })), Some(json!({ "voice": { "state": state, "seq": 5, "at": 1 } })));
        }
        assert_eq!(clean_push(&json!({ "voice": { "state": "dancing", "seq": 4, "at": 1 } })), None);
        assert_eq!(clean_push(&json!({ "contextRevision": 9_007_199_254_740_992u64, "stopRevision": 0 })), None);
    }

    #[test]
    fn notifications_changed_only_accepts_a_token_and_request_id() {
        let t = "0123456789abcdef0123456789abcdef";
        let valid: Url = format!("hydra-desktop://notifications-changed?t={t}&id=14").parse().unwrap();
        assert_eq!(bridge_action(&valid, t, true), Some(BridgeAct::NotificationTest { id: 14, preview_ids: vec![], pull: true }));
        assert_eq!(bridge_action(&valid, t, false), None);
        assert_eq!(bridge_action(&valid, "guessed", true), None);
        let preview = "03e8aebb-5a66-429e-9150-000000000001";
        let recorded: Url = format!("hydra-desktop://notification-preview?t={t}&id=14&preview={preview}").parse().unwrap();
        assert_eq!(bridge_action(&recorded, t, true), Some(BridgeAct::NotificationTest { id: 14, preview_ids: vec![preview.to_owned()], pull: false }));
        for suffix in ["", "&id=0", "&id=14#fragment", "&id=14&url=/planning", "&id=14&volume=100", "&id=14&preview=forged"] {
            let forged: Url = format!("hydra-desktop://notifications-changed?t={t}{suffix}").parse().unwrap();
            assert_eq!(bridge_action(&forged, t, true), None, "{suffix}");
        }
    }

    #[test]
    fn app_completion_bridge_cannot_select_a_path_or_reopen() {
        let u = |raw: &str| Url::parse(raw).unwrap();
        let token = "secret";
        let entity = "03e8aebb-5a66-429e-9150-000000000022";
        let url = u(&format!("hydra-desktop://app-completion?t={token}&id=1&kind=workout&entity={entity}"));
        assert_eq!(bridge_action(&url, token, true), Some(BridgeAct::AppCompletion {
            kind: "workout".into(), entity: Some(entity.into()),
        }));
        assert_eq!(bridge_action(&url, token, false), None);
        assert_eq!(bridge_action(&url, "wrong", true), None);
        for params in [
            "kind=reopen", "kind=routine", "kind=notify", "kind=task&kind=goal",
            "kind=goal&volume=100", "kind=workout&entity=..%2Fdone.wav",
            "kind=task&entity=03e8aebb-5a66-429e-9150-000000000022",
        ] {
            let forged = u(&format!("hydra-desktop://app-completion?t={token}&id=1&{params}"));
            assert_eq!(bridge_action(&forged, token, true), None, "{params}");
        }
    }

    #[test]
    fn notification_sound_accepts_only_a_request_id_from_hydras_bridge() {
        let t = "0123456789abcdef0123456789abcdef";
        let u = |s: &str| s.parse::<Url>().unwrap();
        let valid = u(&format!("hydra-desktop://test-notification-sound?t={t}&id=14&deadline=1700000001000"));
        assert_eq!(bridge_action(&valid, t, true), Some(BridgeAct::TestNotificationSound { id: 14, deadline_ms: 1700000001000, test_id: None }));
        let test_id = "03e8aebb-5a66-429e-9150-000000000001".to_owned();
        let identified = u(&format!("hydra-desktop://test-notification-sound?t={t}&id=14&deadline=1700000001000&test={test_id}"));
        assert_eq!(bridge_action(&identified, t, true), Some(BridgeAct::TestNotificationSound { id: 14, deadline_ms: 1700000001000, test_id: Some(test_id) }));
        assert_eq!(bridge_action(&valid, t, false), None);
        assert_eq!(bridge_action(&valid, "guessed", true), None);
        for suffix in [
            "",
            "&id=14",
            "&id=14&deadline=-10",
            "&id=14&deadline=18446744073709551616",
            "&id=14&deadline=1700000001000&deadline=1700000011000",
            "&id=0&deadline=1700000001000",
            "&id=-1&deadline=1700000001000",
            "&id=1000000000&deadline=1700000001000",
            "&id=14&id=15&deadline=1700000001000",
            "&id=14&volume=1&deadline=1700000001000",
            "&id=14&test=bogus&deadline=1700000001000",
            "&id=14&url=file%3A%2F%2F%2Fsecret.wav&deadline=1700000001000",
            "&id=14&deadline=1700000001000#anything",
        ] {
            let forged = u(&format!("hydra-desktop://test-notification-sound?t={t}{suffix}"));
            assert_eq!(bridge_action(&forged, t, true), None, "{suffix}");
        }
    }

    #[test]
    fn version_3_calls() {
        let u = |s: &str| s.parse::<Url>().unwrap();
        let t = "0123456789abcdef0123456789abcdef";
        let b = |s: &str| bridge_action(&u(&format!("hydra-desktop://{s}")), t, true);
        let sc = |v: Value| Some(BridgeAct::Sidecar(v));
        assert_eq!(b(&format!("stop?t={t}")), sc(json!({ "type": "menu", "id": "stop", "via": "web" })));
        assert_eq!(b(&format!("pause?t={t}")), sc(json!({ "type": "menu", "id": "stop", "via": "web" })));
        assert_eq!(b(&format!("resume?t={t}")), None);
        assert_eq!(b(&format!("mute?t={t}&on=1")), sc(json!({ "type": "bridge_voice", "muted": true })));
        assert_eq!(b(&format!("mute?t={t}&on=0")), sc(json!({ "type": "bridge_voice", "muted": false })));
        assert_eq!(b(&format!("deafen?t={t}&on=1")), sc(json!({ "type": "bridge_voice", "deafened": true })));
        assert_eq!(b(&format!("deafen?t={t}&on=0")), sc(json!({ "type": "bridge_voice", "deafened": false })));
        assert_eq!(b(&format!("deafen?t={t}&on=0&on=1")), None);
        assert_eq!(b(&format!("deafen?t={t}&on=true")), None);
        assert_eq!(b(&format!("mute?t={t}&on=yes")), None, "mute needs 1 or 0");
        assert_eq!(b(&format!("setup?t={t}&id=7")), Some(BridgeAct::Setup(7)));
        assert_eq!(b(&format!("setup?t={t}")), None, "a promise call needs its id");
        assert_eq!(b(&format!("setup?t={t}&id=-1")), None);
        assert_eq!(b(&format!("setup?t={t}&id=1234567890")), None, "ids are short counters");
        assert_eq!(b(&format!("perm?t={t}&id=3&kind=mic")), Some(BridgeAct::Permission(3, "mic".into())));
        assert_eq!(b(&format!("perm?t={t}&id=3&kind=accessibility")), Some(BridgeAct::Permission(3, "accessibility".into())));
        assert_eq!(b(&format!("perm?t={t}&id=3&kind=screen")), Some(BridgeAct::Permission(3, "screen".into())));
        assert_eq!(b(&format!("perm?t={t}&id=3&kind=camera")), None, "only the three permissions");
        assert_eq!(b(&format!("pair?t={t}&id=4&code=AB12-CD34")), sc(json!({ "type": "bridge_req", "id": 4, "cmd": "pair", "code": "AB12-CD34" })));
        assert_eq!(b(&format!("pair?t={t}&id=4&code=a%22b%3Bc%3Cd")), None, "codes are letters, digits and dashes");
        assert_eq!(b(&format!("pair?t={t}&id=4&code=abc")), None, "too short");
        assert_eq!(b(&format!("pair?t={t}&code=AB12CD34")), None, "no id");
        assert_eq!(b(&format!("claude?t={t}&id=5")), sc(json!({ "type": "bridge_req", "id": 5, "cmd": "signInClaude" })));
        assert_eq!(b(&format!("unpair?t={t}&id=6")), sc(json!({ "type": "bridge_req", "id": 6, "cmd": "unpair" })));
        assert_eq!(b(&format!("settings?t={t}")), sc(json!({ "type": "hydra_settings_changed" })), "the settings changed: read them again");
        assert_eq!(bridge_action(&u(&format!("hydra-desktop://settings?t=guess")), t, true), None);
        assert!(bridge_js(t).contains("refreshSettings: () => call('settings')"));
        // The secret and Hydra's own page, as for every call.
        for c in ["stop", "pause", "resume", "mute?on=1&", "deafen?on=1&", "setup?id=1&", "perm?id=1&kind=mic&", "pair?id=1&code=AB12CD34&", "claude?id=1&", "unpair?id=1&"] {
            let (host, q) = c.split_once('?').map(|(h, q)| (h, q.to_owned())).unwrap_or((c, String::new()));
            assert_eq!(bridge_action(&u(&format!("hydra-desktop://{host}?{q}t=guess")), t, true), None, "{c} with a wrong secret");
            assert_eq!(bridge_action(&u(&format!("hydra-desktop://{host}?{q}t={t}")), t, false), None, "{c} from a page that isn't Hydra");
        }
        let js = bridge_js(t);
        for f in ["stop: () => call('stop')", "pause: () => call('pause')", "resume: () => call('resume')", "setMuted: (muted)", "setDeafened: (deafened)", "setup: () => ask('setup')",
            "pair: (code)", "signInClaude: ()", "requestPermission: (kind)", "unpair: ()", "if (m && m.res)", "muted: false, paused: false, deafened: false, reply: null, heard: null, chatSpeech: null, ui: null",
            "location.href = url", "'&id=' + id", "if (m.ack === sending) next()", "setTimeout(next, 500)"] {
            assert!(js.contains(f), "the page script has {f}");
        }
        // Top-level navigations (CSP doesn't block them), never a frame (frame-src would).
        assert!(!js.contains("iframe"), "no frame transport");
    }

    #[test]
    fn current_window_path_includes_only_hydra_app_pathnames() {
        let parse = |url: &str| url.parse::<Url>().unwrap();
        assert_eq!(window_path(&parse(&format!("{HYDRA_ORIGIN}/content/brand?view=grid#block"))), Some("/content/brand"));
        assert_eq!(window_path(&parse(&format!("{HYDRA_ORIGIN}/entertainment/movie/42"))), Some("/entertainment/movie/42"));
        assert_eq!(window_path(&parse(&format!("{HYDRA_ORIGIN}/login"))), None);
        assert_eq!(window_path(&parse(&format!("{HYDRA_ORIGIN}/entertainment/play/movie/42"))), None);
        assert_eq!(window_path(&parse("https://outside.example/content/brand")), None);
    }

    #[test]
    fn current_window_settings_context_only_reports_a_known_tab_from_the_main_origin() {
        let parse = |url: &str| url.parse::<Url>().unwrap();
        let official = |url: &str| parse(&format!("{HYDRA_ORIGIN}{url}"));
        for tab in ["businesses", "general", "notifications", "agent", "entertainment", "fitness", "connections"] {
            let path = format!("/settings/?token=private&tab={tab}&tab=unexpected#private");
            let current = official(&path);
            assert_eq!(window_path(&current), Some("/settings/"));
            assert_eq!(settings_layout_tab(&current).as_deref(), Some(tab));
        }
        for path in ["/settings", "/settings?tab=private", "/settings?tab=private&tab=fitness", "/settings?token=private"] {
            assert_eq!(settings_layout_tab(&official(path)).as_deref(), Some("businesses"));
        }
        assert_eq!(settings_layout_tab(&official("/planning?tab=general")), None);
        assert_eq!(settings_layout_tab(&parse("https://outside.example/settings?tab=general")), None);
    }

    #[test]
    fn chatgpt_sign_in_accepts_only_the_authenticated_settings_request_shape() {
        let t = "fixture";
        let call = |suffix: &str, trusted: bool| {
            bridge_action(&format!("hydra-desktop://chatgpt{suffix}").parse().unwrap(), t, trusted)
        };
        assert_eq!(call("?t=fixture&id=7", true), Some(BridgeAct::Sidecar(
            json!({ "type": "bridge_req", "id": 7, "cmd": "signInChatGPT" })
        )));
        assert_eq!(call("?t=fixture&id=7", false), None);
        for suffix in ["?t=guess&id=7", "?t=fixture&id=0", "?t=fixture", "?t=fixture&id=7&id=8",
            "/different?t=fixture&id=7", "?t=fixture&id=7#other", "?t=fixture&id=7&key=fixture"] {
            assert_eq!(call(suffix, true), None, "{suffix}");
        }
        assert!(is_settings_page(&format!("{HYDRA_ORIGIN}/settings?tab=agent").parse().unwrap()));
        assert!(!is_settings_page(&format!("{HYDRA_ORIGIN}/planning").parse().unwrap()));
        assert!(bridge_js(t).contains("signInChatGPT: () => ask('chatgpt', '', 600000)"));
    }

    #[test]
    fn pushes_carry_only_known_fields() {
        let p = |v: Value| clean_push(&v);
        assert_eq!(p(json!({ "state": "Speaking", "outputLevel": 1.7, "token": "x" })), Some(json!({ "state": "Speaking", "outputLevel": 1.0 })));
        assert_eq!(p(json!({ "state": "Dancing" })), None);
        assert_eq!(p(json!({ "state": "Listening", "wake": "phrase" })), Some(json!({ "state": "Listening", "wake": "phrase" })), "waiting for the key phrase");
        assert_eq!(p(json!({ "state": "Listening", "wake": "clap" })), Some(json!({ "state": "Listening" })), "only phrase or off");
        assert_eq!(p(json!({ "muted": true, "paused": false })), Some(json!({ "muted": true, "paused": false })));
        assert_eq!(p(json!({ "deafened": true, "woke": null, "stopRevision": 120 })),
            Some(json!({ "deafened": true, "woke": null, "stopRevision": 120 })));
        assert_eq!(p(json!({ "deafened": "true", "stopRevision": 0 })), None);
        assert_eq!(p(json!({ "reply": { "id": "r1", "text": "Hello", "final": true, "extra": 1 } })), Some(json!({ "reply": { "id": "r1", "text": "Hello", "final": true } })));
        assert_eq!(p(json!({ "reply": null })), Some(json!({ "reply": null })));
        let turn = "acf88499-7d31-4505-9ec1-76793801a2c9";
        let thread = "af2fc631-efbe-4e91-b6e6-d8a1fa77738c";
        assert_eq!(p(json!({ "savedLocalTurn": { "turnId": turn, "threadId": thread, "path": "/tmp/private" } })),
            Some(json!({ "savedLocalTurn": { "turnId": turn, "threadId": thread } })));
        assert_eq!(p(json!({ "savedLocalTurn": { "turnId": "bogus", "threadId": thread } })), None);
        assert_eq!(p(json!({ "reply": { "text": "no id" } })), None);
        assert_eq!(p(json!({ "heard": { "text": "what's my balance" } })), Some(json!({ "heard": { "text": "what's my balance", "final": false } })));
        let long = "a".repeat(30_000);
        assert_eq!(p(json!({ "heard": { "text": long, "final": true } })).unwrap()["heard"]["text"].as_str().unwrap().len(), 20_000);
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "/money?tx=1", "at": 3 } })), Some(json!({ "ui": { "kind": "navigate", "href": "/money?tx=1", "at": 3 } })));
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "//evil.com/" } })), None, "never another site");
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "https://evil.com/" } })), None);
        assert_eq!(p(json!({ "ui": { "kind": "setScope", "scope": "ugc" } })), Some(json!({ "ui": { "kind": "setScope", "scope": "ugc", "at": 0 } })));
        assert_eq!(p(json!({ "ui": { "kind": "setScope", "scope": "acme-llc" } })), Some(json!({ "ui": { "kind": "setScope", "scope": "acme-llc", "at": 0 } })));
        assert_eq!(p(json!({ "ui": { "kind": "setScope", "scope": "Work Co" } })), None);
        for param in ["tx", "note", "exercise", "template", "workout"] {
            assert_eq!(p(json!({ "ui": { "kind": "openPanel", "param": param, "value": "abc" } })),
                Some(json!({ "ui": { "kind": "openPanel", "param": param, "value": "abc", "at": 0 } })));
        }
        // The relay's shared limits: known panels, plain ids, plain paths, short selectors.
        assert_eq!(p(json!({ "ui": { "kind": "openPanel", "param": "wallet", "value": "abc" } })), None, "unknown panel");
        assert_eq!(p(json!({ "ui": { "kind": "openPanel", "param": "tx", "value": "a b" } })), None, "ids are letters, digits, _ and -");
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "/a b" } })), None, "no whitespace");
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "/\\evil.com" } })), None, "no backslash");
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "/a\u{7}" } })), None, "no control characters");
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "/api/agent/devices" } })), None, "never an API route");
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "/money/../Auth/callback" } })), None, "not even after dot segments");
        assert_eq!(p(json!({ "ui": { "kind": "navigate", "href": "/login" } })), None);
        assert!(p(json!({ "ui": { "kind": "navigate", "href": "/apis-and-more" } })).is_some(), "only the route itself");
        assert_eq!(p(json!({ "ui": { "kind": "highlight", "selector": "x".repeat(201) } })), None, "selectors up to 200");
        assert!(p(json!({ "ui": { "kind": "highlight", "selector": "#total" } })).is_some());
        assert_eq!(p(json!({ "ui": { "kind": "eval", "code": "x" } })), None);
        assert_eq!(p(json!({ "res": { "id": 9, "result": { "ok": true } }, "state": "Asleep" })), Some(json!({ "res": { "id": 9, "result": { "ok": true } } })), "an answer goes alone");
        assert_eq!(p(json!({ "res": { "id": "9" } })), None);
        assert_eq!(p(json!({ "ack": 7, "state": "Asleep" })), Some(json!({ "ack": 7 })), "an ack goes alone");
        assert_eq!(p(json!({ "ack": "7" })), None);
        let bands: Vec<f64> = (0..24).map(|i| i as f64 / 25.0).collect();
        assert_eq!(p(json!({ "bands": bands.clone() })), Some(json!({ "bands": bands })), "the orb's 24 bands");
        assert_eq!(p(json!({ "bands": vec![2.0; 24] })).unwrap()["bands"][0], json!(1.0), "clamped to 1");
        assert_eq!(p(json!({ "bands": vec![0.5; 23] })), None, "only 24 bands");
        assert_eq!(p(json!({ "bands": vec!["x"; 24] })), None);
        // Build 4 E4: the wake burst, for a clap or the key phrase only.
        assert_eq!(p(json!({ "woke": { "at": 1763830000000u64, "from": "clap", "x": 1 } })), Some(json!({ "woke": { "at": 1763830000000u64, "from": "clap" } })));
        assert_eq!(p(json!({ "woke": { "at": 5, "from": "phrase" } })), Some(json!({ "woke": { "at": 5, "from": "phrase" } })));
        assert_eq!(p(json!({ "woke": { "at": 5, "from": "web" } })), None, "only a clap or the phrase");
        assert_eq!(p(json!({ "woke": { "at": 1.5, "from": "clap" } })), None, "at is whole ms");
        assert_eq!(p(json!({ "woke": { "at": "5", "from": "clap" } })), None);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn this_macs_own_model_follows_the_shared_fixture() {
        let fixture: Value = serde_json::from_str(include_str!("../../../../docs/fixtures/local-model.json")).unwrap();
        for case in fixture["models"].as_array().unwrap() {
            let model = &case["value"];
            assert_eq!(clean_push(&json!({ "localModel": model })), Some(json!({ "localModel": model })), "{}", case["case"]);
        }
        assert_eq!(clean_push(&json!({ "localModel": null })), Some(json!({ "localModel": null })), "not said yet");
        for model in fixture["invalidModels"].as_array().unwrap().iter().filter(|m| !m.is_null()) {
            assert_eq!(clean_push(&json!({ "localModel": model })), None, "{model}");
        }
        let extra = json!({ "id": "local/ollama/x", "name": "X", "selected": true, "state": "ready", "path": "/Users/someone" });
        assert_eq!(clean_push(&json!({ "localModel": extra })).unwrap()["localModel"].get("path"), None, "only the four fields");
        let t = "s3cret";
        let b = |s: &str| bridge_action(&format!("hydra-desktop://{s}").parse().unwrap(), t, true);
        let want = [json!({ "type": "bridge_req", "id": 7, "cmd": "localModel" }),
            json!({ "type": "bridge_req", "id": 7, "cmd": "useLocalModel", "on": true }),
            json!({ "type": "bridge_req", "id": 7, "cmd": "useLocalModel", "on": false })];
        for (call, want) in fixture["calls"].as_array().unwrap().iter().zip(want) {
            let (cmd, args) = (call["command"].as_str().unwrap(), call["args"].as_str().unwrap());
            assert_eq!(b(&format!("{cmd}?t={t}&id=7{args}")), Some(BridgeAct::Sidecar(want)));
            assert_eq!(b(&format!("{cmd}?t=guess&id=7{args}")), None, "a wrong secret");
            assert_eq!(bridge_action(&format!("hydra-desktop://{cmd}?t={t}&id=7{args}").parse().unwrap(), t, false), None, "not Hydra's page");
            assert_eq!(b(&format!("{cmd}?t={t}{args}")), None, "no id");
            assert_eq!(b(&format!("{cmd}?t={t}&id=7{args}&model=other")), None, "the page can't name a model");
        }
        for on in ["&on=yes", "", "&on=1&on=0"] {
            assert_eq!(b(&format!("use-local-model?t={t}&id=7{on}")), None, "{on}");
        }
    }

    #[test]
    fn relay_panels_match_the_web_schema() {
        let open = |param: &str, value: &str| json!({ "ui": { "kind": "openPanel", "param": param, "value": value, "at": 3 } });
        let note = open("note", "00000000-0000-4000-8000-000000000001");
        assert_eq!(clean_push(&note), Some(note), "forward the Note panel");

        let schema = include_str!("../../sidecar/relayschema.mjs");
        let params = schema.lines().find_map(|line| {
            line.strip_prefix("export const panelParamSchema = z.enum(")?.strip_suffix(");")
        }).expect("the relay schema declares its panel enum");
        let params: Vec<&str> = serde_json::from_str(params).unwrap();
        assert_eq!(PANEL_PARAMS, params.as_slice());
        for param in params {
            let action = open(param, "row_1-2");
            assert_eq!(clean_push(&action), Some(action));
        }
        for param in ["wallet", "Note", "note/../tx", ""] {
            assert_eq!(clean_push(&open(param, "1")), None, "{param:?} is not a panel");
        }
        for value in ["", "a b", "1&task=2", &"a".repeat(101)] {
            assert_eq!(clean_push(&open("note", value)), None, "{value:?} is not a panel id");
        }
    }

    #[test]
    fn relay_window_actions_and_scope_match_the_web_schema() {
        let ui = |action: Value| clean_push(&json!({ "ui": action }));
        for action in [
            json!({ "kind": "refresh", "at": 3 }),
            json!({ "kind": "navigate", "href": "/planning", "soft": true, "at": 4 }),
        ] {
            assert_eq!(ui(action.clone()), Some(json!({ "ui": action })));
        }
        for action in [
            json!({ "kind": "player", "command": "pause" }),
            json!({ "kind": "refresh", "href": "/planning" }),
            json!({ "kind": "navigate", "href": "/planning", "soft": false }),
            json!({ "kind": "navigate", "href": "/planning", "soft": "true" }),
            json!({ "kind": "navigate", "href": "/entertainment/play/movie/1", "soft": true }),
        ] {
            assert_eq!(ui(action), None);
        }
        let schema = include_str!("../../sidecar/relayschema.mjs");
        let scope_pattern = schema.lines().find_map(|line| {
            line.strip_prefix("export const scopeSchema = z.string().regex(/")?.split_once("/,").map(|(p, _)| p)
        }).expect("the relay schema declares its scope regex");
        assert_eq!(scope_pattern, r"^(all|[a-z0-9][a-z0-9-]{0,39})$");
        for scope in ["all", "personal", "ugc", "acme-llc", "0", &"a".repeat(40)] {
            assert!(ui(json!({ "kind": "setScope", "scope": scope })).is_some(), "{scope:?}");
        }
        for scope in ["", "Work Co", "-acme", "a_cme", "a\n", &"a".repeat(41)] {
            assert_eq!(ui(json!({ "kind": "setScope", "scope": scope })), None, "{scope:?}");
        }
    }

    #[test]
    fn only_extended_actions_need_the_document_capability() {
        for action in [
            json!({ "kind": "navigate", "href": "/planning", "soft": true }),
            json!({ "kind": "refresh" }),
            json!({ "kind": "openPanel", "param": "event", "value": "x" }),
            json!({ "kind": "openPanel", "param": "business", "value": "x" }),
            json!({ "kind": "openPanel", "param": "avatar", "value": "x" }),
        ] {
            assert!(requires_window_ui(&action), "{action}");
        }
        for action in [
            json!({ "kind": "navigate", "href": "/planning" }),
            json!({ "kind": "openPanel", "param": "note", "value": "x" }),
            json!({ "kind": "setScope", "scope": "acme-llc" }),
            json!({ "kind": "highlight", "selector": "#row" }),
        ] {
            assert!(!requires_window_ui(&action), "{action}");
        }
    }

    #[test]
    fn page_report_needs_the_bridge_token_current_origin_and_current_path() {
        let u = |s: &str| s.parse::<Url>().unwrap();
        let doc = "cb5b14359db84cc281f898bb18840da1";
        let report = |path: &str| Some(BridgeAct::Page { path: path.into(), document_id: Some(doc.into()) });
        let call = u(&format!("hydra-desktop://page?t=bridge-only&path=%2Fmoney%2Ftransactions&ui=1&doc={doc}"));
        let path = "/money/transactions";
        assert_eq!(bridge_action(&call, "bridge-only", true), report(path));
        assert_eq!(bridge_action(&call, "wrong-token", true), None);
        assert_eq!(bridge_action(&call, "bridge-only", false), None);
        let clear = u(&format!("hydra-desktop://page?t=bridge-only&path=&ui=1&doc={doc}"));
        assert_eq!(bridge_action(&clear, "bridge-only", true), report(""));
        for capability in ["", "&ui=1", "&ui=1&doc=invalid", "&ui=true&doc=invalid"] {
            let legacy = u(&format!("hydra-desktop://page?t=bridge-only&path={capability}"));
            assert_eq!(bridge_action(&legacy, "bridge-only", true), Some(BridgeAct::Page { path: String::new(), document_id: None }));
        }
        assert_eq!(bridge_action(&clear, "wrong-token", true), None);
        assert_eq!(bridge_action(&clear, "bridge-only", false), None);
        assert_eq!(bridge_action(&u("hydra-desktop://page?path=%2Fmoney"), "bridge-only", true), None);
        assert_eq!(bridge_action(&u("hydra-desktop://page?t=bridge-only&path=%2Fmoney%3Fsecret%3D1"), "bridge-only", true), None);
        assert_eq!(bridge_action(&u("hydra-desktop://page?t=bridge-only&path=%2Fmoney%23secret"), "bridge-only", true), None);
        let actual = u(&format!("{HYDRA_ORIGIN}{path}?tx=synthetic#ignored"));
        let page = |path: Value| Some(json!({ "type": "bridge_page", "path": path, "windowUi": true, "documentId": doc }));
        assert_eq!(page_report(path, &actual, Some(doc)), page(json!(path)));
        assert_eq!(page_report("/planning", &actual, Some(doc)), None);
        assert_eq!(page_report(path, &u(&format!("{AUTH_ORIGIN}{path}")), Some(doc)), None);
        assert_eq!(page_report("", &u(&format!("{AUTH_ORIGIN}{path}")), Some(doc)), None);
        let excluded = u(&format!("{HYDRA_ORIGIN}/login?ignored=1#ignored"));
        assert_eq!(page_report("", &excluded, Some(doc)), page(Value::Null));
        assert_eq!(page_report("", &excluded, None), Some(json!({ "type": "bridge_page", "path": null, "windowUi": false, "documentId": null })));
        assert_eq!(page_report(path, &excluded, Some(doc)), None, "a delayed valid report cannot restore stale context");
        assert_eq!(page_report(path, &actual, Some(doc)), page(json!(path)));
        for blocked in ["/login", "/entertainment/play/movie/1", "/dev/entertainment/play/movie/1"] {
            assert_eq!(page_report(blocked, &u(&format!("{HYDRA_ORIGIN}{blocked}")), Some(doc)), page(Value::Null));
        }
        assert!(!is_report_path(&format!("/{}", "a".repeat(500))));
    }

    #[test]
    fn soft_navigation_fence_binds_its_own_later_relative_actions_and_refresh() {
        let valid = json!({ "documentId": "cb5b14359db84cc281f898bb18840da1", "path": "/planning", "anchor": 1 });
        let msg = json!({ "uiFence": valid });
        let soft = json!({ "kind": "navigate", "href": "/planning", "soft": true, "at": 1 });
        let relative = json!({ "kind": "openPanel", "param": "note", "value": "one", "at": 2 });
        assert_eq!(clean_ui_fence(&msg, &soft), Some(valid.clone()));
        assert_eq!(clean_ui_fence(&msg, &relative), Some(valid.clone()));
        assert_eq!(clean_ui_fence(&msg, &json!({ "kind": "refresh", "at": 2 })), Some(valid.clone()));
        for action in [
            json!({ "kind": "navigate", "href": "/planning", "soft": true, "at": 2 }),
            json!({ "kind": "openPanel", "param": "note", "value": "one", "at": 1 }),
            json!({ "kind": "navigate", "href": "/planning", "at": 2 }),
            json!({ "kind": "refresh", "at": 1 }),
        ] {
            assert_eq!(clean_ui_fence(&msg, &action), None);
        }
        for path in ["/planning?q=secret", "/notes#secret", "//outside.invalid", "/entertainment/play/movie/1"] {
            let mut invalid = valid.clone();
            invalid["path"] = json!(path);
            assert_eq!(clean_ui_fence(&json!({ "uiFence": invalid }), &soft), None);
        }
        assert_eq!(clean_ui_fence(&json!({}), &soft), None);
    }

    #[test]
    fn dispatch_fence_validates_document_path_and_stamp_without_a_soft_anchor() {
        let valid = json!({ "documentId": "cb5b14359db84cc281f898bb18840da1", "path": "/planning" });
        let msg = json!({ "uiFence": valid });
        for action in [
            json!({ "kind": "refresh", "at": 2 }),
            json!({ "kind": "navigate", "href": "/notes", "at": 2 }),
            json!({ "kind": "openPanel", "param": "event", "value": "one", "at": 2 }),
        ] {
            assert_eq!(clean_ui_fence(&msg, &action), Some(valid.clone()));
        }
        for action in [
            json!({ "kind": "refresh", "at": 0 }), json!({ "kind": "refresh", "at": 9_007_199_254_740_992u64 }),
            json!({ "kind": "navigate", "href": "/notes", "soft": true, "at": 2 }),
        ] {
            assert_eq!(clean_ui_fence(&msg, &action), None);
        }
        let action = json!({ "kind": "refresh", "at": 2 });
        for invalid in [
            json!({ "documentId": "different", "path": "/planning" }),
            json!({ "documentId": valid["documentId"], "path": "/login" }),
            json!({ "documentId": valid["documentId"], "path": "/planning", "forged": true }),
        ] {
            assert_eq!(clean_ui_fence(&json!({ "uiFence": invalid }), &action), None);
        }
    }

    #[test]
    fn relay_navigation_matches_the_web_schema() {
        let cases: Vec<(String, bool)> = serde_json::from_str(include_str!("../../sidecar/test/fixtures/relay-paths.json")).unwrap();
        for (href, expected) in cases {
            let action = json!({ "ui": { "kind": "navigate", "href": href } });
            assert_eq!(clean_push(&action).is_some(), expected, "{href:?}");
        }
        assert!(is_internal_href(&format!("/{}", "🙂".repeat(499))));
        assert!(!is_internal_href(&format!("/{}", "🙂".repeat(500))));
    }

    #[test]
    fn a_call_id_is_one_to_nine_digits() {
        let id = |s: &str| call_id(&s.parse().unwrap());
        assert_eq!(id("hydra-desktop://wake?t=x&id=42"), Some(42));
        assert_eq!(id("hydra-desktop://wake?t=x&id=1234567890"), None);
        assert_eq!(id("hydra-desktop://wake?t=x&id=4a"), None);
        assert_eq!(id("hydra-desktop://wake?t=x"), None);
    }

    #[test]
    fn the_bridge_and_pushes_only_answer_hydra() {
        let u = |s: &str| s.parse::<Url>().unwrap();
        assert!(is_hydra(&u("https://hydra-olive-one.vercel.app/dashboard")));
        assert!(!is_hydra(&u("https://vtspmnippnixoqtomfxi.supabase.co/auth/v1/authorize")), "the sign-in page is not Hydra");
        assert!(!is_hydra(&u("https://cdn.plaid.com/link/")), "Plaid is allowed in the window, but is not Hydra");
        assert!(!is_hydra(&u("https://hydra-olive-one.vercel.app.evil.com/")));
        assert!(!is_hydra(&u("tauri://localhost/launch/index.html")));
    }
}
