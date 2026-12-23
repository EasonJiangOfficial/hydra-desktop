//! Short, non-interrupting Hydra app cues. A single worker mixes them into system audio in order.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

pub(crate) const WINDOW_MS: u64 = 1200;
// One in flight and three waiting covers a quick series of manual confirmations.
const WAITING_LIMIT: usize = 3;
const QUEUE_WINDOW: Duration = Duration::from_secs(8);
static QUEUE: Mutex<Queue> = Mutex::new(Queue::new());

struct Cue {
    file: PathBuf,
    volume: f64,
    id: Option<String>,
    expires: Instant,
    startup_ms: Option<u128>,
}

struct Queue {
    active: bool,
    waiting: VecDeque<Cue>,
    sound_on: Option<bool>,
    volume: Option<f64>,
}

impl Queue {
    const fn new() -> Self {
        Self {
            active: false,
            waiting: VecDeque::new(),
            sound_on: None,
            volume: None,
        }
    }

    fn push(&mut self, cue: Cue) -> Result<bool, Cue> {
        if self.waiting.len() >= WAITING_LIMIT {
            return Err(cue);
        }
        self.waiting.push_back(cue);
        Ok(!std::mem::replace(&mut self.active, true))
    }

    fn next(&mut self) -> Option<Cue> {
        let mut next = self.waiting.pop_front();
        self.active = next.is_some();
        if let Some(cue) = &mut next {
            cue.volume = if self.sound_on == Some(false) {
                0.0
            } else {
                self.volume.unwrap_or(cue.volume)
            };
        }
        next
    }

    fn update_preferences(&mut self, msg: &Value) {
        match msg["kind"].as_str() {
            Some("sound") => {
                if let Some(on) = msg["on"].as_bool() {
                    self.sound_on = Some(on);
                }
            }
            Some("volume") => {
                if let Some(volume) = msg["v"].as_f64().filter(|v| (0.0..=1.0).contains(v)) {
                    self.volume = Some(volume);
                }
            }
            _ => {}
        }
    }
}

fn cue_resource(kind: &str) -> Option<&'static str> {
    match kind {
        "reopen" => Some("startup.wav"),
        "workout" | "task" | "goal" => Some("done.wav"),
        _ => None,
    }
}

pub(crate) fn now_ms() -> Option<u64> {
    let elapsed = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(elapsed.as_millis()).ok()
}

pub(crate) fn window_ready(app: &AppHandle, kind: &str) -> bool {
    app.get_webview_window(crate::hydra::MAIN_LABEL)
        .is_some_and(|w| {
            w.is_visible().unwrap_or(false)
                && (kind == "reopen"
                    || (w.is_focused().unwrap_or(false)
                        && w.url().is_ok_and(|url| crate::hydra::is_hydra(&url))))
        })
}

pub(crate) fn update_preferences(msg: &Value) {
    if matches!(msg["kind"].as_str(), Some("sound" | "volume")) {
        QUEUE.lock().unwrap().update_preferences(msg);
    }
}

pub(crate) fn startup(app: &AppHandle, volume: f64, elapsed: Duration) {
    let Ok(dir) = app.path().resource_dir() else {
        eprintln!("startup cue: not played (no resource dir)");
        return;
    };
    enqueue(
        app,
        Cue {
            file: dir.join("sounds").join("startup.wav"),
            volume,
            id: None,
            expires: Instant::now() + QUEUE_WINDOW,
            startup_ms: Some(elapsed.as_millis()),
        },
    );
}

pub(crate) fn handle(app: &AppHandle, msg: &Value) {
    let id = msg["id"]
        .as_str()
        .filter(|id| crate::hydra::notification_uuid(id));
    let eligible = || {
        let kind = msg["kind"].as_str()?;
        let file = cue_resource(kind)?;
        let volume = msg["volume"].as_u64().filter(|v| (1..=100).contains(v))?;
        let deadline = msg["deadline"].as_u64()?;
        if !now_ms().is_some_and(|now| now < deadline && deadline - now <= WINDOW_MS)
            || !window_ready(app, kind)
        {
            return None;
        }
        let dir = app.path().resource_dir().ok()?;
        Some(Cue {
            file: dir.join("sounds").join(file),
            volume: volume as f64 / 100.0,
            id: id.map(str::to_owned),
            expires: Instant::now() + QUEUE_WINDOW,
            startup_ms: None,
        })
    };
    if let Some(cue) = eligible() {
        enqueue(app, cue);
    } else {
        report(app, id, false);
    }
}

fn report(app: &AppHandle, id: Option<&str>, played: bool) {
    if let Some(id) = id {
        crate::to_sidecar(
            app,
            &json!({ "type": "app_sound_result", "id": id, "played": played }),
        );
    }
}

fn enqueue(app: &AppHandle, cue: Cue) {
    let mut queue = QUEUE.lock().unwrap();
    match queue.push(cue) {
        Ok(true) => {
            let app_handle = app.clone();
            if thread::Builder::new()
                .spawn(move || drain(&app_handle))
                .is_err()
            {
                for cue in queue.waiting.drain(..) {
                    report(app, cue.id.as_deref(), false);
                }
                queue.active = false;
            }
        }
        Ok(false) => {}
        Err(cue) => report(app, cue.id.as_deref(), false),
    }
}

fn drain(app: &AppHandle) {
    loop {
        let Some(cue) = QUEUE.lock().unwrap().next() else {
            break;
        };
        let finished = if cue.volume > 0.0 && Instant::now() < cue.expires {
            let _sound = crate::voice::OwnSound::start(app);
            crate::hydra::notification_sound::play_bundled_one_shot(&cue.file, cue.volume)
        } else {
            false
        };
        report(app, cue.id.as_deref(), finished);
        if let Some(ms) = cue.startup_ms {
            let result = if finished {
                Ok(Some(0))
            } else {
                Err("player failed or expired".into())
            };
            eprintln!("{}", crate::startup::afplay_line(ms, result));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_internal_events_select_a_packaged_sound() {
        assert_eq!(cue_resource("reopen"), Some("startup.wav"));
        for kind in ["task", "goal", "workout"] {
            assert_eq!(cue_resource(kind), Some("done.wav"));
        }
        for invalid in ["startup", "notify", "../done.wav", "routine", "Workout", ""] {
            assert_eq!(cue_resource(invalid), None);
        }
    }

    #[test]
    fn quick_completions_during_entry_are_drained_once_in_order() {
        let mut queue = Queue::new();
        let cue = |kind: &str| Cue {
            file: PathBuf::from(cue_resource(kind).unwrap()),
            volume: 0.5,
            id: Some(kind.into()),
            expires: Instant::now() + QUEUE_WINDOW,
            startup_ms: None,
        };
        assert!(matches!(queue.push(cue("reopen")), Ok(true)));
        assert_eq!(queue.next().unwrap().id.as_deref(), Some("reopen"));
        for kind in ["workout", "task", "goal"] {
            assert!(matches!(queue.push(cue(kind)), Ok(false)));
        }
        assert!(queue.push(cue("task")).is_err());
        for kind in ["workout", "task", "goal"] {
            assert_eq!(queue.next().unwrap().id.as_deref(), Some(kind));
        }
        assert!(queue.next().is_none());
        assert!(matches!(queue.push(cue("task")), Ok(true)));
    }
    #[test]
    fn queued_confirmations_use_the_latest_sound_and_volume() {
        let mut queue = Queue::new();
        let cue = || Cue {
            file: PathBuf::from("done.wav"),
            volume: 0.5,
            id: None,
            expires: Instant::now() + QUEUE_WINDOW,
            startup_ms: None,
        };
        assert!(queue.push(cue()).is_ok());
        queue.update_preferences(&json!({ "kind": "sound", "on": false }));
        assert_eq!(queue.next().unwrap().volume, 0.0);
        assert!(queue.push(cue()).is_ok());
        queue.update_preferences(&json!({ "kind": "sound", "on": true }));
        queue.update_preferences(&json!({ "kind": "volume", "v": 0.24, "speechV": 0 }));
        assert_eq!(queue.next().unwrap().volume, 0.24);
    }
}
