//! The Settings test plays one bundled notification cue using the live local sound settings.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const PREFERENCE_WAIT: Duration = Duration::from_secs(2);
const PLAYBACK_WAIT: Duration = Duration::from_secs(2);
const RECENT_LIMIT: usize = 64;
static REQUEST: Mutex<Requests> = Mutex::new(Requests {
    active: None,
    recent: VecDeque::new(),
});

struct Request {
    id: u32,
    requested: Instant,
    playing: bool,
}

struct Requests {
    active: Option<Request>,
    recent: VecDeque<u32>,
}

#[derive(Debug, PartialEq)]
enum Begin {
    Started,
    Busy,
    Replay,
}

impl Requests {
    fn begin(&mut self, id: u32, now: Instant) -> Begin {
        if self.active.as_ref().is_some_and(|r| r.id == id) || self.recent.contains(&id) {
            return Begin::Replay;
        }
        self.recent.push_back(id);
        if self.recent.len() > RECENT_LIMIT {
            self.recent.pop_front();
        }
        if self
            .active
            .as_ref()
            .is_some_and(|r| r.playing || now.duration_since(r.requested) < PREFERENCE_WAIT)
        {
            return Begin::Busy;
        }
        self.active = Some(Request {
            id,
            requested: now,
            playing: false,
        });
        Begin::Started
    }

    fn claim(&mut self, id: u32, now: Instant) -> bool {
        let Some(r) = self.active.as_mut().filter(|r| r.id == id && !r.playing) else {
            return false;
        };
        if now.duration_since(r.requested) >= PREFERENCE_WAIT {
            self.active = None;
            return false;
        }
        r.playing = true;
        true
    }
}

fn is_focused(app: &AppHandle) -> bool {
    app.get_webview_window(super::MAIN_LABEL).is_some_and(|w| {
        w.is_focused().unwrap_or(false) && w.url().is_ok_and(|u| super::is_hydra(&u))
    })
}

pub(super) fn request(app: &AppHandle, id: u32) {
    if !is_focused(app) {
        super::answer(app, id, json!({ "status": "unavailable" }));
        return;
    }
    let start = REQUEST.lock().unwrap().begin(id, Instant::now());
    match start {
        Begin::Started => crate::to_sidecar(
            app,
            &json!({ "type": "bridge_req", "id": id, "cmd": "testNotificationSound" }),
        ),
        Begin::Busy => super::answer(app, id, json!({ "status": "unavailable" })),
        Begin::Replay => {}
    }
}

pub(crate) fn play_with_volume(app: &AppHandle, msg: &Value) {
    let Some(id) = msg
        .get("id")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
    else {
        return;
    };
    if !REQUEST.lock().unwrap().claim(id, Instant::now()) {
        return;
    }
    let level = msg
        .get("volume")
        .and_then(Value::as_u64)
        .filter(|v| *v <= 100);
    let Some(level) = level.filter(|_| is_focused(app)) else {
        finish(app, id, "unavailable");
        return;
    };
    if level == 0 {
        finish(app, id, "muted");
        return;
    }
    let Ok(dir) = app.path().resource_dir() else {
        finish(app, id, "unavailable");
        return;
    };
    let wav = dir.join("sounds").join("notify.wav");
    let worker_app = app.clone();
    if thread::Builder::new()
        .spawn(move || {
            let status = if play(&wav, level as f64 / 100.0) {
                "played"
            } else {
                "unavailable"
            };
            finish(&worker_app, id, status);
        })
        .is_err()
    {
        finish(app, id, "unavailable");
    }
}

fn finish(app: &AppHandle, id: u32, status: &str) {
    REQUEST.lock().unwrap().active = None;
    super::answer(app, id, json!({ "status": status }));
}

fn play(wav: &Path, volume: f64) -> bool {
    let child = Command::new("/usr/bin/afplay")
        .arg("-v")
        .arg(volume.to_string())
        .arg(wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    child.is_ok_and(|mut child| wait_for_playback(&mut child, PLAYBACK_WAIT))
}

fn wait_for_playback(child: &mut Child, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_live_request_can_play_and_replays_are_ignored() {
        let mut requests = Requests {
            active: None,
            recent: VecDeque::new(),
        };
        let now = Instant::now();
        let timed_out = now + PREFERENCE_WAIT;
        assert_eq!(requests.begin(7, now), Begin::Started);
        assert_eq!(requests.begin(7, now), Begin::Replay);
        assert_eq!(requests.begin(8, now), Begin::Busy);
        assert!(!requests.claim(8, now));
        assert!(!requests.claim(7, timed_out));
        assert_eq!(requests.begin(7, timed_out), Begin::Replay);
        assert_eq!(requests.begin(9, timed_out), Begin::Started);
        assert!(requests.claim(9, timed_out));
        assert!(!requests.claim(9, timed_out));
        assert_eq!(requests.begin(10, timed_out + PREFERENCE_WAIT), Begin::Busy);
    }

    #[test]
    fn playback_reports_the_player_result_with_an_offline_sink() {
        // A zero-gain run exercises the real macOS player and the shipped WAV without making an audible sound.
        let wav = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../roamies/sounds/notify.wav");
        assert!(play(&wav, 0.0));
        assert!(!play(&wav.with_extension("missing"), 0.0));
        let mut stuck = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        assert!(!wait_for_playback(&mut stuck, Duration::ZERO));
        assert!(
            !stuck.wait().unwrap().success(),
            "a timed-out player is stopped and reaped"
        );
    }
}
