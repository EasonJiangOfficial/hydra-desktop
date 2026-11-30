//! Short, non-interrupting Hydra app cues. Audio is mixed by the OS like the startup cue.
use std::{
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

pub(crate) const WINDOW_MS: u64 = 1200;
static PLAYING: AtomicBool = AtomicBool::new(false);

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

pub(crate) fn handle(app: &AppHandle, msg: &serde_json::Value) {
    let Some(kind) = msg["kind"].as_str() else {
        return;
    };
    let Some(file) = cue_resource(kind) else {
        return;
    };
    let Some(volume) = msg["volume"].as_u64().filter(|v| (1..=100).contains(v)) else {
        return;
    };
    let Some(deadline) = msg["deadline"].as_u64() else {
        return;
    };
    if !now_ms().is_some_and(|now| now < deadline && deadline - now <= WINDOW_MS)
        || !window_ready(app, kind)
    {
        return;
    }
    let Ok(dir) = app.path().resource_dir() else {
        return;
    };
    if PLAYING.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = thread::Builder::new().spawn(move || {
        if now_ms().is_some_and(|now| now < deadline) {
            crate::hydra::notification_sound::play_bundled_one_shot(
                &dir.join("sounds").join(file),
                volume as f64 / 100.0,
            );
        }
        PLAYING.store(false, Ordering::SeqCst);
    });
    if spawned.is_err() {
        PLAYING.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::cue_resource;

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
}
