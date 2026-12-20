use super::*;

#[derive(Default)]
struct Session {
    source: u64,
    id: u64,
    active: bool,
    visible: bool,
    target_sent: bool,
    navigation_pending: bool,
}

impl Session {
    fn route(&mut self, msg: &Value) -> Option<Value> {
        let source = msg.get("id")?.as_u64()?;
        let on = msg.get("on")?.as_bool()?;
        if on && source > self.source && msg.get("bounds").is_none() && msg.get("i").is_none() {
            self.id += 1;
            self.source = source;
            self.navigation_pending = false;
            self.active = true;
            self.visible = false;
            self.target_sent = false;
        } else if source != self.source || !self.active {
            return None;
        } else if !on {
            self.active = false;
        } else {
            let step = msg.get("i")?.as_u64()?;
            let bounds: [f64; 4] = serde_json::from_value(msg.get("bounds")?.clone()).ok()?;
            if bounds[2] <= 0. || bounds[3] <= 0. {
                return None;
            }
            self.target_sent = true;
            return Some(
                json!({"cmd":"ring_cursor", "id":self.id, "on":true, "i":step, "bounds":bounds}),
            );
        }
        Some(json!({"cmd":"ring_cursor", "id":self.id, "on":on}))
    }

    fn acknowledge(&mut self, id: u64, visible: bool) -> bool {
        if id != self.id || (visible && !self.target_sent) || visible == self.visible {
            return false;
        }
        self.visible = visible;
        if !visible {
            self.target_sent = false;
        }
        true
    }

    fn clear(&mut self) {
        *self = Self {
            id: self.id,
            ..Self::default()
        };
    }
}

static SESSION: Mutex<Session> = Mutex::new(Session {
    source: 0,
    id: 0,
    active: false,
    visible: false,
    target_sent: false,
    navigation_pending: false,
});

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(hydra::MAIN_LABEL)
        .filter(|w| w.url().is_ok_and(|url| hydra::is_hydra(&url)))
}

const RING_DOCK: &str = include_str!("ring-dock.js");

fn show_cursor(app: &AppHandle, visible: bool) {
    if let Some(w) = window(app) {
        let _ = w.eval(format!("{RING_DOCK}({visible})"));
    }
}

pub(super) fn reset(app: &AppHandle) {
    let visible = {
        let mut session = SESSION.lock().unwrap();
        let visible = session.visible;
        session.clear();
        visible
    };
    to_voice(app, &json!({"cmd":"ring_cursor", "reset":true}));
    if visible {
        show_cursor(app, false);
    }
}

pub(super) fn acknowledge(app: &AppHandle, msg: &Value) {
    if let (Some(id), Some(visible)) = (msg["id"].as_u64(), msg["visible"].as_bool()) {
        if SESSION.lock().unwrap().acknowledge(id, visible) {
            show_cursor(app, visible);
        }
    }
}

pub(super) fn replaces_step(msg: &Value) -> bool {
    msg["kind"] == "hands"
        && (msg.get("step").is_some() || msg["borrow"] == true)
        && SESSION.lock().unwrap().active
}

pub(super) fn route(app: &AppHandle, msg: &Value) {
    if msg["reset"] == true {
        return reset(app);
    }
    if DETACHED.load(Ordering::Relaxed) || app.state::<Voice>().0.lock().unwrap().is_none() {
        return;
    }
    let (command, was_visible) = {
        let mut session = SESSION.lock().unwrap();
        let visible = session.visible;
        let Some(command) = session.route(msg) else {
            return;
        };
        (command, visible)
    };
    to_voice(app, &command);
    if command["on"] != true || command.get("i").is_some() {
        return;
    }
    if was_visible {
        show_cursor(app, false);
    }
    let Some(w) = window(app)
        .filter(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
    else {
        return;
    };
    let id = command["id"].as_u64().unwrap();
    let handle = app.clone();
    let _ = w.eval_with_callback(format!("{RING_DOCK}()"), move |raw| {
        let Ok([x, y, dpr]) = serde_json::from_str::<[f64; 3]>(&raw) else {
            return;
        };
        let Some(dock) = screen_rect(&handle, x, y, dpr) else { return };
        let current = {
            let session = SESSION.lock().unwrap();
            session.active && session.id == id
        };
        if current {
            to_voice(
                &handle,
                &json!({"cmd":"ring_cursor","id":id,"on":true,"dock":dock}),
            );
        }
    });
}

fn screen_rect(app: &AppHandle, x: f64, y: f64, dpr: f64) -> Option<[f64; 4]> {
    let main = window(app)?;
    let origin = main.inner_position().ok()?.to_logical::<f64>(main.scale_factor().ok()?);
    let rect = json!([origin.x, origin.y, x - 1., y - 1., 2., 2., dpr]);
    match OrbDropTarget::from_bridge(app, Some(&rect)) {
        OrbDropTarget::Dock(bounds) => Some(bounds),
        _ => None,
    }
}

pub(super) fn navigate(app: &AppHandle, href: &str) {
    if DETACHED.load(Ordering::Relaxed) || app.state::<Voice>().0.lock().unwrap().is_none() {
        return;
    }
    let Some(w) = window(app)
        .filter(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
    else { return };
    let id = {
        let mut session = SESSION.lock().unwrap();
        if session.active || session.visible { return; }
        session.id += 1;
        session.target_sent = false;
        session.navigation_pending = true;
        session.id
    };
    let handle = app.clone();
    let _ = w.eval_with_callback(format!("{RING_DOCK}({})", json!(href)), move |raw| {
        let Ok([x, y, dpr, tx, ty]) = serde_json::from_str::<[f64; 5]>(&raw) else {
            return;
        };
        let Some(dock) = screen_rect(&handle, x, y, dpr) else { return };
        let Some(bounds) = screen_rect(&handle, tx, ty, dpr) else { return };
        {
            let mut session = SESSION.lock().unwrap();
            if session.id != id || !session.navigation_pending || DETACHED.load(Ordering::Relaxed) { return; }
            session.navigation_pending = false;
            session.target_sent = true;
        }
        to_voice(&handle, &json!({"cmd":"ring_cursor","id":id,"on":true,"dock":dock}));
        to_voice(&handle, &json!({"cmd":"ring_cursor","id":id,"on":true,"i":0,"bounds":bounds}));
        to_voice(&handle, &json!({"cmd":"ring_cursor","id":id,"on":false}));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quick_action_can_finish_before_the_helper_reports_its_first_frame() {
        let mut session = Session::default();
        session.route(&json!({"id":1,"on":true})).unwrap();
        session
            .route(&json!({"id":1,"on":true,"i":0,"bounds":[0,20,12,12]}))
            .unwrap();
        session.route(&json!({"id":1,"on":false})).unwrap();
        assert!(session.acknowledge(1, true));
        assert!(session.acknowledge(1, false));
        assert!(!session.acknowledge(1, true));
    }

    #[test]
    fn retired_work_cannot_move_or_hide_the_replacement() {
        let mut session = Session::default();
        let start = json!({"id":1,"on":true});
        let target = json!({"id":1,"on":true,"bounds":[-20,60,12,20],"i":0,"text":"omitted"});
        let end = json!({"id":1,"on":false});
        assert!(session.route(&target).is_none());
        assert!(session.route(&start).is_some());
        assert!(session.route(&start).is_none());
        assert_eq!(
            session.route(&target),
            Some(
                json!({"cmd":"ring_cursor","id":1,"on":true,"bounds":[-20.0,60.0,12.0,20.0],"i":0})
            )
        );
        assert!(session.acknowledge(1, true));
        assert!(session.route(&end).is_some());
        assert!(session.route(&target).is_none());
        assert!(session.acknowledge(1, false));
        assert!(!session.acknowledge(1, true));
        assert!(session.route(&json!({"id":2,"on":true})).is_some());
        assert!(session.route(&end).is_none());
        assert!(!session.acknowledge(2, true));
        session
            .route(&json!({"id":2,"on":true,"i":0,"bounds":[-1,2,4,4]}))
            .unwrap();
        assert!(session.acknowledge(2, true));
        assert!(!session.acknowledge(1, false));
        session.clear();
        assert_eq!(session.route(&start).unwrap()["id"], 3);
        assert!(!session.acknowledge(1, true));
    }
}
