//! The Settings test plays one bundled notification cue using the live local sound settings.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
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
    preferences_until: Instant,
    deadline: Deadline,
    playing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Deadline {
    monotonic: Instant,
    wall: SystemTime,
}

impl Deadline {
    fn remaining(self, now: Instant, wall: SystemTime) -> Duration {
        // The wall cutoff accounts for Mac sleep. The monotonic cutoff prevents a clock rollback adding time.
        self.monotonic
            .saturating_duration_since(now)
            .min(self.wall.duration_since(wall).unwrap_or_default())
    }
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
    fn begin(&mut self, id: u32, now: Instant, deadline: Deadline) -> Begin {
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
            .is_some_and(|r| r.playing || now < r.preferences_until)
        {
            return Begin::Busy;
        }
        self.active = Some(Request {
            id,
            preferences_until: deadline.monotonic.min(now + PREFERENCE_WAIT),
            deadline,
            playing: false,
        });
        Begin::Started
    }

    fn claim(&mut self, id: u32, now: Instant) -> Option<Deadline> {
        let r = self.active.as_mut().filter(|r| r.id == id && !r.playing)?;
        if now >= r.preferences_until {
            self.active = None;
            return None;
        }
        r.playing = true;
        Some(r.deadline)
    }
}

fn click_deadline(now: Instant, wall: SystemTime, deadline_ms: u64) -> Option<Deadline> {
    let due = UNIX_EPOCH.checked_add(Duration::from_millis(deadline_ms))?;
    let remaining = due.duration_since(wall).ok()?;
    (!remaining.is_zero() && remaining <= Duration::from_millis(super::NOTIFICATION_TEST_WINDOW_MS))
        .then(|| Deadline {
            monotonic: now + remaining,
            wall: due,
        })
}

fn is_focused(app: &AppHandle) -> bool {
    app.get_webview_window(super::MAIN_LABEL).is_some_and(|w| {
        w.is_focused().unwrap_or(false) && w.url().is_ok_and(|u| super::is_hydra(&u))
    })
}

pub(super) fn request(app: &AppHandle, id: u32, deadline_ms: u64, test_id: Option<&str>) {
    if !is_focused(app) {
        super::answer(app, id, json!({ "status": "unavailable" }));
        return;
    }
    let now = Instant::now();
    let Some(deadline) = click_deadline(now, SystemTime::now(), deadline_ms) else {
        super::answer(app, id, json!({ "status": "unavailable" }));
        return;
    };
    let start = REQUEST.lock().unwrap().begin(id, now, deadline);
    match start {
        Begin::Started => crate::to_sidecar(
            app,
            &json!({ "type": "bridge_req", "id": id, "cmd": "testNotificationSound", "testId": test_id }),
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
    let Some(deadline) = REQUEST.lock().unwrap().claim(id, Instant::now()) else {
        return;
    };
    if msg.get("deferred").and_then(Value::as_bool) == Some(true) {
        // A cached page understands this legacy reply. It submits the test, and its
        // existing post-success event brings the row through native delivery.
        return finish(app, id, "unavailable");
    }
    let level = msg
        .get("volume")
        .and_then(Value::as_u64)
        .filter(|v| *v <= 100);
    let Some(level) = level.filter(|_| {
        is_focused(app)
            && !deadline
                .remaining(Instant::now(), SystemTime::now())
                .is_zero()
    }) else {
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
    let test_id = msg
        .get("testId")
        .and_then(Value::as_str)
        .filter(|id| super::notification_uuid(id))
        .map(str::to_owned);
    let worker_app = app.clone();
    if thread::Builder::new()
        .spawn(move || {
            let sound = crate::voice::OwnSound::start(&worker_app);
            let played = play(&wav, level as f64 / 100.0, deadline);
            drop(sound);
            let status = if played {
                crate::to_sidecar(
                    &worker_app,
                    &json!({ "type": "notification_preview_played", "testId": test_id }),
                );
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

// The voice helper is off when voice input is disabled. Play the same one-shot without starting the mic.
pub(crate) fn play_background(app: &AppHandle, volume: u64) {
    let Ok(dir) = app.path().resource_dir() else {
        return;
    };
    let wav = dir.join("sounds").join("notify.wav");
    let deadline = Deadline {
        monotonic: Instant::now() + Duration::from_secs(3),
        wall: SystemTime::now() + Duration::from_secs(3),
    };
    let app = app.clone();
    thread::spawn(move || {
        let _sound = crate::voice::OwnSound::start(&app);
        play(&wav, volume as f64 / 100.0, deadline);
    });
}

pub(crate) fn play_bundled_one_shot(wav: &Path, volume: f64) -> bool {
    let deadline = Deadline {
        monotonic: Instant::now() + PLAYBACK_WAIT,
        wall: SystemTime::now() + PLAYBACK_WAIT,
    };
    spawn_player(wav, volume, deadline)
}

fn finish(app: &AppHandle, id: u32, status: &str) {
    REQUEST.lock().unwrap().active = None;
    super::answer(app, id, json!({ "status": status }));
}

fn player_deadline(now: Instant, wall: SystemTime, click_deadline: Deadline) -> Option<Deadline> {
    (click_deadline.remaining(now, wall) >= PLAYBACK_WAIT).then(|| Deadline {
        monotonic: now + PLAYBACK_WAIT,
        wall: wall + PLAYBACK_WAIT,
    })
}

fn play(wav: &Path, volume: f64, deadline: Deadline) -> bool {
    // Leave the player its full budget inside the click window. A delayed settings reply or worker
    // cannot give the process a fresh playback window after the page's request is due to expire.
    let Some(deadline) = player_deadline(Instant::now(), SystemTime::now(), deadline) else {
        return false;
    };
    spawn_player(wav, volume, deadline)
}

fn spawn_player(wav: &Path, volume: f64, deadline: Deadline) -> bool {
    let child = Command::new("/usr/bin/afplay")
        .arg("-v")
        .arg(volume.to_string())
        .arg(wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    child.is_ok_and(|mut child| wait_for_playback(&mut child, deadline))
}

fn wait_for_playback(child: &mut Child, deadline: Deadline) -> bool {
    loop {
        let remaining = deadline.remaining(Instant::now(), SystemTime::now());
        if remaining.is_zero() {
            break;
        }
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => thread::sleep(remaining.min(Duration::from_millis(20))),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn deadline_after(now: Instant, after: Duration) -> Deadline {
        Deadline {
            monotonic: now + after,
            wall: SystemTime::now() + after,
        }
    }

    #[test]
    fn only_the_live_request_can_play_and_replays_are_ignored() {
        let mut requests = Requests {
            active: None,
            recent: VecDeque::new(),
        };
        let now = Instant::now();
        let timed_out = now + PREFERENCE_WAIT;
        let deadline = deadline_after(now, Duration::from_secs(5));
        assert_eq!(requests.begin(7, now, deadline), Begin::Started);
        assert_eq!(requests.begin(7, now, deadline), Begin::Replay);
        assert_eq!(requests.begin(8, now, deadline), Begin::Busy);
        assert_eq!(requests.claim(8, now), None);
        assert_eq!(requests.claim(7, timed_out), None);
        assert_eq!(requests.begin(7, timed_out, deadline), Begin::Replay);
        assert_eq!(requests.begin(9, timed_out, deadline), Begin::Started);
        assert_eq!(requests.claim(9, timed_out), Some(deadline));
        assert_eq!(requests.claim(9, timed_out), None);
        assert_eq!(
            requests.begin(10, timed_out + PREFERENCE_WAIT, deadline),
            Begin::Busy
        );
    }

    #[test]
    fn delayed_preferences_cannot_restart_the_browser_click_budget() {
        let mut requests = Requests {
            active: None,
            recent: VecDeque::new(),
        };
        let now = Instant::now();
        let wall_ms = 1700000001000;
        let wall = UNIX_EPOCH + Duration::from_millis(wall_ms);
        assert_eq!(click_deadline(now, wall, wall_ms + 5001), None);
        assert_eq!(click_deadline(now, wall, wall_ms), None);
        assert_eq!(click_deadline(now, wall, wall_ms - 1), None);
        // IPC spent 2 s in the browser queue, so only 3 s remain.
        let deadline = click_deadline(now, wall, wall_ms + 3000).unwrap();
        assert_eq!(requests.begin(1, now, deadline), Begin::Started);
        assert!(player_deadline(now, wall, deadline).is_some());
        let delayed = now + Duration::from_millis(1500);
        let claimed = requests.claim(1, delayed).unwrap();
        assert_eq!(claimed, deadline);
        assert_eq!(
            player_deadline(delayed, wall + Duration::from_millis(1500), claimed),
            None,
            "too late to start the player"
        );
        assert_eq!(
            player_deadline(now, wall + Duration::from_secs(4), deadline),
            None,
            "Mac sleep consumes the original wall budget even when uptime stops"
        );

        // A reply past the entire deadline is dropped, even if within the native settings timeout.
        let mut requests = Requests {
            active: None,
            recent: VecDeque::new(),
        };
        let queued = deadline_after(now, Duration::from_secs(1));
        assert_eq!(requests.begin(2, now, queued), Begin::Started);
        assert_eq!(requests.claim(2, queued.monotonic), None);
    }

    #[test]
    fn playback_reports_the_player_result_with_an_offline_sink() {
        // A zero-gain run exercises the real macOS player and the shipped WAV without making an audible sound.
        let wav = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../roamies/sounds/notify.wav");
        let deadline = deadline_after(Instant::now(), Duration::from_secs(5));
        assert!(play(&wav, 0.0, deadline));
        assert!(!play(&wav.with_extension("missing"), 0.0, deadline));
        let expired = deadline_after(Instant::now(), Duration::ZERO);
        assert!(!play(&wav, 0.0, expired));
        let mut stuck = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        assert!(!wait_for_playback(&mut stuck, expired));
        assert!(
            !stuck.wait().unwrap().success(),
            "a timed-out player is stopped and reaped"
        );
    }
}
