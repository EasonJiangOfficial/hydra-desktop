use super::*;

#[derive(Default)]
struct Session {
    source: u64,
    id: u64,
    active: bool,
    visible: bool,
    target_sent: bool,
    acknowledged_target: bool,
    navigation_request: u64,
    waiting_for_dock: Option<Vec<Value>>,
    last_step: Option<u64>,
}

impl Session {
    fn route(&mut self, msg: &Value) -> Option<Value> {
        let source = msg.get("id")?.as_u64()?;
        let on = msg.get("on")?.as_bool()?;
        if on && source > self.source && msg.get("bounds").is_none() && msg.get("i").is_none() {
            self.id += 1;
            self.source = source;
            self.navigation_request += 1;
            self.active = true;
            self.target_sent = false;
            self.acknowledged_target = false;
            self.waiting_for_dock = Some(Vec::new());
            self.last_step = None;
            return Some(json!({"cmd":"ring_cursor","id":self.id,"on":true}));
        }
        if source != self.source || !self.active {
            return None;
        }
        let command = if !on {
            self.active = false;
            json!({"cmd":"ring_cursor","id":self.id,"on":false})
        } else {
            let step = msg.get("i")?.as_u64()?;
            let bounds: [f64; 4] = serde_json::from_value(msg.get("bounds")?.clone()).ok()?;
            if bounds[2] <= 0.
                || bounds[3] <= 0.
                || step > i64::MAX as u64
                || self.last_step.is_some_and(|last| step <= last)
            {
                return None;
            }
            self.last_step = Some(step);
            json!({"cmd":"ring_cursor", "id":self.id, "on":true, "i":step, "bounds":bounds})
        };
        if let Some(pending) = &mut self.waiting_for_dock {
            pending.push(command);
            return None;
        }
        self.target_sent |= on;
        Some(command)
    }

    fn dock_ready(&mut self, id: u64, dock: Option<[f64; 4]>) -> Vec<Value> {
        if self.id != id {
            return Vec::new();
        }
        let Some(mut commands) = self.waiting_for_dock.take() else {
            return Vec::new();
        };
        if let Some(dock) = dock {
            commands.insert(
                0,
                json!({"cmd":"ring_cursor","id":id,"on":true,"dock":dock}),
            );
        }
        self.target_sent = self.last_step.is_some();
        commands
    }

    fn request_navigation(&mut self) -> Option<u64> {
        if self.active {
            return None;
        }
        self.navigation_request += 1;
        Some(self.navigation_request)
    }

    fn start_navigation(&mut self, request: u64) -> Option<u64> {
        if self.navigation_request != request {
            return None;
        }
        self.navigation_request += 1;
        self.waiting_for_dock = None;
        self.id += 1;
        self.target_sent = true;
        self.acknowledged_target = false;
        Some(self.id)
    }

    fn acknowledge(&mut self, id: u64, visible: bool) -> bool {
        if id != self.id || (visible && !self.target_sent) {
            return false;
        }
        // A previous return may land after a replacement starts but before its first frame.
        if visible {
            self.acknowledged_target = true;
        } else if self.acknowledged_target {
            self.target_sent = false;
            self.acknowledged_target = false;
        }
        std::mem::replace(&mut self.visible, visible) != visible
    }

    fn clear(&mut self) {
        *self = Self {
            id: self.id,
            navigation_request: self.navigation_request + 1,
            ..Self::default()
        };
    }
}

static SESSION: std::sync::LazyLock<Mutex<Session>> = std::sync::LazyLock::new(Mutex::default);

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(hydra::MAIN_LABEL)
        .filter(|w| w.url().is_ok_and(|url| hydra::is_hydra(&url)))
}

const RING_DOCK: &str = include_str!("ring-dock.js");

fn dock_script(arg: &str) -> String {
    format!(
        "location.origin === {:?} && window.top === window && {RING_DOCK}({arg})",
        hydra::HYDRA_ORIGIN
    )
}

fn show_cursor(app: &AppHandle, visible: bool) {
    if let Some(w) = window(app) {
        let _ = w.eval(dock_script(if visible { "true" } else { "false" }));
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

fn deliver(app: &AppHandle, id: u64, dock: Option<[f64; 4]>) {
    let commands = SESSION.lock().unwrap().dock_ready(id, dock);
    for command in commands {
        to_voice(app, &command);
    }
}

pub(super) fn route(app: &AppHandle, msg: &Value) {
    if msg["reset"] == true {
        return reset(app);
    }
    if DETACHED.load(Ordering::Relaxed) || app.state::<Voice>().0.lock().unwrap().is_none() {
        return;
    }
    let Some(command) = SESSION.lock().unwrap().route(msg) else {
        return;
    };
    to_voice(app, &command);
    if command["on"] != true || command.get("i").is_some() {
        return;
    }
    let id = command["id"].as_u64().unwrap();
    let Some(w) = window(app)
        .filter(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
    else {
        return deliver(app, id, None);
    };
    let handle = app.clone();
    let (finished, signal) = std::sync::mpsc::channel();
    if w.eval_with_callback(dock_script(""), move |raw| {
        let _ = finished.send(());
        let dock = serde_json::from_str::<[f64; 4]>(&raw)
            .ok()
            .and_then(|[x, y, dpr, size]| screen_rect(&handle, x, y, dpr, size));
        deliver(&handle, id, dock);
    })
    .is_err()
    {
        return deliver(app, id, None);
    }
    // WebKit can discard a callback during page load. Never hold action feedback beyond one native flight.
    let handle = app.clone();
    thread::spawn(move || {
        if signal.recv_timeout(Duration::from_millis(200)).is_err() {
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || deliver(&app, id, None));
        }
    });
}

fn screen_rect(app: &AppHandle, x: f64, y: f64, dpr: f64, size: f64) -> Option<[f64; 4]> {
    if size <= 0. {
        return None;
    }
    let main = window(app)?;
    let origin = main
        .inner_position()
        .ok()?
        .to_logical::<f64>(main.scale_factor().ok()?);
    let rect = json!([
        origin.x,
        origin.y,
        x - size / 2.,
        y - size / 2.,
        size,
        size,
        dpr
    ]);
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
    else {
        return;
    };
    let Some(request) = SESSION.lock().unwrap().request_navigation() else {
        return;
    };
    let handle = app.clone();
    let _ = w.eval_with_callback(dock_script(&json!(href).to_string()), move |raw| {
        let Ok([x, y, dpr, size, tx, ty]) = serde_json::from_str::<[f64; 6]>(&raw) else {
            return;
        };
        let Some(dock) = screen_rect(&handle, x, y, dpr, size) else {
            return;
        };
        let Some(bounds) = screen_rect(&handle, tx, ty, dpr, 2.) else {
            return;
        };
        if DETACHED.load(Ordering::Relaxed) {
            return;
        }
        let Some(id) = SESSION.lock().unwrap().start_navigation(request) else {
            return;
        };
        to_voice(
            &handle,
            &json!({"cmd":"ring_cursor","id":id,"on":true,"dock":dock}),
        );
        to_voice(
            &handle,
            &json!({"cmd":"ring_cursor","id":id,"on":true,"i":0,"bounds":bounds}),
        );
        to_voice(&handle, &json!({"cmd":"ring_cursor","id":id,"on":false}));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fast_target_waits_for_the_actual_dock() {
        let mut session = Session::default();
        session.route(&json!({"id":1,"on":true})).unwrap();
        assert!(session
            .route(&json!({"id":1,"on":true,"i":0,"bounds":[0,20,12,12]}))
            .is_none());
    }

    #[test]
    fn fast_steps_flush_once_in_order_with_a_dock_even_after_stop() {
        let mut session = Session::default();
        session.route(&json!({"id":10,"on":true})).unwrap();
        for i in [0, 0, 2, 1] {
            assert!(session
                .route(&json!({"id":10,"on":true,"i":i,"bounds":[1,2,4,4]}))
                .is_none());
        }
        assert!(session.route(&json!({"id":10,"on":false})).is_none());
        assert!(!session.acknowledge(1, true));
        let dock = [-120., 0., 122., 122.];
        let messages = session.dock_ready(1, Some(dock));
        assert_eq!(messages.len(), 4);
        assert_eq!(messages[0]["dock"], json!(dock));
        assert_eq!(messages[1]["i"], 0);
        assert_eq!(messages[2]["i"], 2);
        assert_eq!(messages[3]["on"], false);
        assert!(session.dock_ready(1, None).is_empty());
        assert!(session.acknowledge(1, true));
        assert!(session.acknowledge(1, false));
    }

    #[test]
    fn missing_dock_does_not_strand_a_flight_or_honor_late_measurements() {
        let mut session = Session::default();
        session.route(&json!({"id":1,"on":true}));
        session.route(&json!({"id":1,"on":true,"i":0,"bounds":[1,2,4,4]}));
        session.route(&json!({"id":1,"on":false}));
        let messages = session.dock_ready(1, None);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["i"], 0);
        assert_eq!(messages[1]["on"], false);
        assert!(session.dock_ready(1, Some([0., 0., 40., 40.])).is_empty());
    }

    #[test]
    fn replacement_keeps_the_single_visible_cursor_and_drops_superseded_callbacks() {
        let mut session = Session::default();
        let first = session.request_navigation().unwrap();
        let second = session.request_navigation().unwrap();
        assert!(session.start_navigation(first).is_none());
        assert_eq!(session.start_navigation(second), Some(1));
        assert!(session.acknowledge(1, true));
        let old = session.request_navigation().unwrap();
        session.route(&json!({"id":1,"on":true}));
        assert!(session.visible);
        assert!(session.start_navigation(old).is_none());
        assert!(session.request_navigation().is_none());
        assert!(!session.acknowledge(1, false));
        session.route(&json!({"id":1,"on":true,"i":0,"bounds":[1,2,4,4]}));
        session.route(&json!({"id":2,"on":true}));
        assert!(session.dock_ready(2, None).is_empty());
        assert!(session.visible);
        assert!(session.acknowledge(3, false));
        session.route(&json!({"id":2,"on":true,"i":0,"bounds":[1,2,4,4]}));
        session.clear();
        assert!(session.dock_ready(3, None).is_empty());
        let request = session.request_navigation().unwrap();
        session.clear();
        assert!(session.start_navigation(request).is_none());
    }

    #[test]
    fn a_previous_return_landing_does_not_discard_the_first_replacement_frame() {
        let mut session = Session::default();
        let first = session.request_navigation().unwrap();
        session.start_navigation(first).unwrap();
        assert!(session.acknowledge(1, true));
        session.route(&json!({"id":1,"on":true}));
        session.dock_ready(2, None);
        session.route(&json!({"id":1,"on":true,"i":0,"bounds":[1,2,4,4]}));
        assert!(session.acknowledge(2, false));
        assert!(session.acknowledge(2, true));
        assert!(session.acknowledge(2, false));
        assert!(!session.acknowledge(2, true));
    }

    #[test]
    fn a_quick_action_can_finish_before_the_helper_reports_its_first_frame() {
        let mut session = Session::default();
        session.route(&json!({"id":1,"on":true})).unwrap();
        session.dock_ready(1, None);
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
        session.dock_ready(1, None);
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
        session.dock_ready(2, None);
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
