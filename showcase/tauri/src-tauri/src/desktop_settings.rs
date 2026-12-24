//! The bundled Settings view is a sheet attached to Hydra's main window. Its IPC stays local.
use block2::RcBlock;
use objc2::{msg_send, runtime::AnyObject};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub(crate) const LABEL: &str = "desktop-settings";
pub(crate) const EVENT: &str = "desktop_settings_event";
const PAGE: &str = "panel/index.html";
static ENDING: AtomicBool = AtomicBool::new(false);

fn is_bundled_settings(url: &Url) -> bool {
    url.scheme() == "tauri"
        && url.host_str() == Some("localhost")
        && url.path() == "/panel/index.html"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

pub(super) fn open(app: &AppHandle) {
    let owned = app.clone();
    let _ = app.run_on_main_thread(move || {
        let app = owned;
        let Some(main) = app.get_webview_window(super::MAIN_LABEL) else {
            return;
        };
        if app.get_webview_window(LABEL).is_some() {
            return;
        }
        if let Err(error) = attach(&main) {
            eprintln!("desktop settings could not open: {error}");
            restore_main(&app);
        }
    });
}

fn attach(main: &WebviewWindow) -> tauri::Result<()> {
    let parent = main.ns_window()?.cast::<AnyObject>();
    let attached: *mut AnyObject = unsafe { msg_send![parent, attachedSheet] };
    if !attached.is_null()
        || !main.is_focused()?
        || !main.url().is_ok_and(|url| super::is_settings_page(&url))
    {
        restore_main(main.app_handle());
        return Ok(());
    }
    let sheet = WebviewWindowBuilder::new(main.app_handle(), LABEL, WebviewUrl::App(PAGE.into()))
        .title("This Mac")
        .inner_size(crate::PANEL_W, crate::PANEL_H)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .visible(false)
        .focused(false)
        .initialization_script(super::appearance_script(main.app_handle()))
        .initialization_script(
            "Object.defineProperty(window, '__hydraDesktopSettingsPanel', { value: true });",
        )
        .on_navigation(is_bundled_settings)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .incognito(true)
        .background_color(super::appearance_background(main.app_handle()))
        .build()?;
    let native = sheet.ns_window()?.cast::<AnyObject>();
    let app = main.app_handle().clone();
    let close_app = app.clone();
    sheet.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            close(&close_app);
        }
    });
    let dismissed = sheet.clone();
    let complete = RcBlock::new(move |_response: isize| {
        let _ = dismissed.destroy();
        ENDING.store(false, Ordering::Relaxed);
        restore_main(&app);
    });
    // AppKit retains and presents the hidden window as a window-modal sheet. The hosted DOM stays mounted.
    unsafe {
        let _: () = msg_send![parent, beginSheet: native, completionHandler: &*complete];
    }
    let _ = sheet.as_ref().set_focus();
    Ok(())
}

fn restore_main(app: &AppHandle) {
    if let Some(main) = app.get_webview_window(super::MAIN_LABEL) {
        let _ = main.eval("window.__hydraDesktopSettingsClosed?.()");
    }
}

pub(super) fn close(app: &AppHandle) {
    let owned = app.clone();
    let _ = app.run_on_main_thread(move || {
        let app = owned;
        let Some(sheet) = app.get_webview_window(LABEL) else {
            return;
        };
        let Ok(native) = sheet.ns_window() else {
            return;
        };
        let native = native.cast::<AnyObject>();
        let parent: *mut AnyObject = unsafe { msg_send![native, sheetParent] };
        if parent.is_null() || ENDING.swap(true, Ordering::Relaxed) {
            return;
        }
        crate::to_sidecar(&app, &json!({ "type": "desktop_settings_closed" }));
        unsafe {
            let _: () = msg_send![parent, endSheet: native];
        }
    });
}

pub(crate) fn push(app: &AppHandle, msg: &Value) {
    if ENDING.load(Ordering::Relaxed) {
        return;
    }
    if let Some(sheet) = app
        .get_webview_window(LABEL)
        .filter(|sheet| sheet.url().is_ok_and(|url| is_bundled_settings(&url)))
    {
        let _ = sheet.eval(format!("window.__panel?.({msg})"));
    }
}

pub(crate) fn resync(app: &AppHandle) {
    if ENDING.load(Ordering::Relaxed) {
        return;
    }
    if let Some(sheet) = app.get_webview_window(LABEL) {
        if sheet.url().is_ok_and(|url| is_bundled_settings(&url)) {
            let _ = sheet.eval("window.__panel?.({kind:'settings_restarting'})");
            crate::to_sidecar(app, &json!({ "type": "desktop_settings_open" }));
        }
    }
}

#[tauri::command]
pub(crate) fn desktop_settings_event(window: WebviewWindow, msg: Value) {
    if ENDING.load(Ordering::Relaxed)
        || window.label() != LABEL
        || !window.url().is_ok_and(|url| is_bundled_settings(&url))
    {
        return;
    }
    let app = window.app_handle();
    match msg["type"].as_str() {
        Some("panel_open") => crate::to_sidecar(app, &json!({ "type": "desktop_settings_open" })),
        Some("close") => close(app),
        Some("phone_view") if msg["on"].is_boolean() => {
            crate::to_sidecar(
                app,
                &json!({ "type": "desktop_settings_phone_view", "on": msg["on"] }),
            );
        }
        Some("approve_session") if msg["id"].as_str().is_some_and(|id| id.starts_with("approve-session:") && id.len() <= 64) => {
            crate::to_sidecar(app, &json!({ "type": "desktop_settings_approve_session", "id": msg["id"] }));
        }
        Some("settings_answer") => send_setting_answer(app, &msg),
        Some("menu") if msg["id"].as_str().is_none_or(|id| id == "phoneview" || id.starts_with("approve-session:")) => {}
        Some(
            "menu" | "panel_key" | "panel_local_add" | "panel_fishkey" | "panel_geminikey" | "panel_livekey"
            | "open_link" | "copy_problem",
        ) => {
            crate::to_sidecar(
                app,
                &json!({ "type": "desktop_settings_action", "action": msg }),
            );
            if msg["away"].as_bool() == Some(true) {
                close(app);
            }
        }
        _ => {}
    }
}

fn send_setting_answer(app: &AppHandle, msg: &Value) {
    let Some(id) = msg["id"].as_str().and_then(|id| id.strip_prefix('s')) else {
        return;
    };
    if id.len() != 32
        || !id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return;
    }
    let Some(text) = msg.get("text").filter(|text| {
        text.is_null()
            || text
                .as_str()
                .is_some_and(|s| s.encode_utf16().count() <= 2000)
    }) else {
        return;
    };
    crate::to_sidecar(
        app,
        &json!({ "type": "desktop_settings_answer", "id": msg["id"], "text": text }),
    );
}

#[cfg(test)]
#[test]
fn desktop_settings_accepts_only_the_bundled_panel_page() {
    assert!(is_bundled_settings(
        &Url::parse("tauri://localhost/panel/index.html").unwrap()
    ));
    for other in [
        "https://localhost/panel/index.html",
        "tauri://localhost/launch/index.html",
        "tauri://localhost/panel/index.html?other",
        "tauri://localhost/panel/index.html#other",
        "tauri://elsewhere/panel/index.html",
        "tauri://owner@localhost/panel/index.html",
    ] {
        assert!(!is_bundled_settings(&Url::parse(other).unwrap()), "{other}");
    }
}
