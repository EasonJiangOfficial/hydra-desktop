//! The agents' rows in the menu bar menu: each agent's three linked rings, drawn here, and what AppKit shows beside a name.
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_foundation::{NSSize, NSString};
use serde_json::Value;
use std::cell::RefCell;
use std::ptr::NonNull;
use std::time::Instant;

const SIDE: usize = 18;
const DOT: (f64, f64, f64) = (15.1, 2.9, 2.6);

/// One ring on an 18 point square: centre, half axes, tilt. The sidecar owns the shapes (faces.mjs).
#[derive(Clone, Copy)]
pub struct Ring { x: f64, y: f64, a: f64, b: f64, tilt: f64 }

pub fn rings(it: &Value) -> Option<[Ring; 3]> {
    let one = |v: &Value| {
        let n: Vec<f64> = v.as_array()?.iter().map(Value::as_f64).collect::<Option<_>>()?;
        let [x, y, a, b, tilt] = n.try_into().ok()?;
        (a > 0.5 && b > 0.5).then_some(Ring { x, y, a, b, tilt })
    };
    it.get("rings")?.as_array()?.iter().map(one).collect::<Option<Vec<_>>>()?.try_into().ok()
}

/// Hydra's one blue (the web's --check-fill): the stretch that runs while an agent works, and the unread dot.
fn accent(dark: bool) -> [f64; 3] { if dark { [0.0, 0.569, 1.0] } else { [0.0, 0.533, 1.0] } }

/// A face in premultiplied RGBA at `scale` pixels a point. Working: a blue stretch runs round each ring, `turn` radians along.
pub fn face(set: &[Ring; 3], working: bool, unread: bool, turn: f64, dark: bool, scale: usize) -> Vec<u8> {
    const HALF: f64 = 0.8;
    let (n, s) = (SIDE * scale, scale as f64);
    let mut out = vec![0u8; n * n * 4];
    for py in 0..n {
        for px in 0..n {
            let (x, y) = ((px as f64 + 0.5) / s, (py as f64 + 0.5) / s);
            let (mut light, mut alpha, mut blue) = (0.0f64, 0.0f64, 0.0f64);
            let near = set.map(|r| {
                let (dx, dy, c, t) = (x - r.x, y - r.y, r.tilt.cos(), r.tilt.sin());
                let (u, v) = (dx * c + dy * t, dy * c - dx * t);
                let level = ((u / r.a).powi(2) + (v / r.b).powi(2)).sqrt();
                let slope = ((u / (r.a * r.a)).powi(2) + (v / (r.b * r.b)).powi(2)).sqrt() / level.max(1e-6);
                ((level - 1.0) / slope.max(1e-6), (v / r.b).atan2(u / r.a), dy.atan2(dx))
            });
            for i in 0..3 {
                let (off, at, facing) = near[i];
                let cover = ((HALF - off.abs()) * s + 0.5).clamp(0.0, 1.0);
                if cover <= alpha { continue; }
                let behind = (turn - at - 2.1 * i as f64).rem_euclid(std::f64::consts::TAU) / std::f64::consts::TAU;
                blue = if working { (1.0 - (behind - 0.34) / 0.1).clamp(0.0, 1.0) } else { 0.0 };
                let sheen = 0.5 + 0.5 * (2.0 * (facing + 2.2)).cos();
                (light, alpha) = ((0.15 + 0.85 * sheen) * cover, cover);
            }
            let (low, high) = if dark { (0.60, 1.0) } else { (0.16, 0.56) };
            let tone = if alpha > 0.0 { low + (high - low) * light / alpha } else { 0.0 };
            let (mut rgb, tint) = ([tone, tone, (tone * 1.02).min(1.0)], accent(dark));
            for c in 0..3 { rgb[c] += (tint[c] - rgb[c]) * blue; }
            if unread {
                let far = ((x - DOT.0).powi(2) + (y - DOT.1).powi(2)).sqrt();
                alpha *= 1.0 - ((DOT.2 + 0.9 - far) * s + 0.5).clamp(0.0, 1.0);
                let dot = ((DOT.2 - far) * s + 0.5).clamp(0.0, 1.0);
                if dot > 0.0 { (rgb, alpha) = (tint, dot); }
            }
            let to = (py * n + px) * 4;
            for c in 0..3 { out[to + c] = (rgb[c] * alpha * 255.0).round() as u8; }
            out[to + 3] = (alpha * 255.0).round() as u8;
        }
    }
    out
}

fn picture(set: &[Ring; 3], working: bool, unread: bool, turn: f64, dark: bool) -> Option<Retained<AnyObject>> {
    unsafe {
        let size = NSSize::new(SIDE as f64, SIDE as f64);
        let image: Retained<AnyObject> = msg_send![msg_send![class!(NSImage), alloc], initWithSize: size];
        for scale in [1usize, 2] {
            let (n, bytes) = ((SIDE * scale) as isize, face(set, working, unread, turn, dark, scale));
            let space = NSString::from_str("NSDeviceRGBColorSpace");
            let rep: Option<Retained<AnyObject>> = msg_send![msg_send![class!(NSBitmapImageRep), alloc],
                initWithBitmapDataPlanes: std::ptr::null_mut::<*mut u8>(), pixelsWide: n, pixelsHigh: n, bitsPerSample: 8isize,
                samplesPerPixel: 4isize, hasAlpha: Bool::YES, isPlanar: Bool::NO, colorSpaceName: &*space, bytesPerRow: n * 4, bitsPerPixel: 32isize];
            let rep = rep?;
            let data: *mut u8 = msg_send![&*rep, bitmapData];
            if data.is_null() { return None; }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), data, bytes.len());
            let _: () = msg_send![&*rep, setSize: size];
            let _: () = msg_send![&*image, addRepresentation: &*rep];
        }
        Some(image)
    }
}

pub fn dark_now() -> bool {
    unsafe {
        let app: Option<Retained<AnyObject>> = msg_send![class!(NSApplication), sharedApplication];
        let Some(look) = app.and_then(|a| -> Option<Retained<AnyObject>> { msg_send![&*a, effectiveAppearance] }) else { return false };
        let name: Retained<NSString> = msg_send![&*look, name];
        name.to_string().contains("Dark")
    }
}

fn text_of(it: &Value, key: &str) -> Option<Retained<NSString>> { it.get(key).and_then(Value::as_str).map(NSString::from_str) }
fn on(it: &Value, key: &str) -> bool { it.get(key).and_then(Value::as_bool) == Some(true) }

fn put_face(row: &AnyObject, it: &Value, turn: f64, dark: bool) {
    let Some(set) = rings(it) else { return };
    let Some(image) = picture(&set, on(it, "working"), on(it, "unread"), turn, dark) else { return };
    unsafe {
        let _: () = msg_send![row, setImage: &*image];
        // macOS 27 hides the pictures in menus unless a row asks for its own.
        let can: bool = msg_send![row, respondsToSelector: objc2::sel!(setPreferredImageVisibility:)];
        if can { let _: () = msg_send![row, setPreferredImageVisibility: 1isize]; }
    }
}

fn each_row(menu: &AnyObject, items: &[Value], mut with: impl FnMut(&AnyObject, &Value)) {
    let count: isize = unsafe { msg_send![menu, numberOfItems] };
    for (i, it) in items.iter().enumerate().take(count.max(0) as usize) {
        let row: Option<Retained<AnyObject>> = unsafe { msg_send![menu, itemAtIndex: i as isize] };
        if let Some(row) = row { with(&row, it); }
    }
}

/// Adds what the menu library can't: faces, the talk keys, the line under a name, and words for VoiceOver.
/// `items` is the list the menu was built from, in the same order. Main thread only.
pub fn dress(menu: &AnyObject, items: &[Value], turn: f64, dark: bool) {
    each_row(menu, items, |row, it| unsafe {
        put_face(row, it, turn, dark);
        let can: bool = msg_send![row, respondsToSelector: objc2::sel!(setSubtitle:)];
        if can && it.get("rings").is_some() { let _: () = msg_send![row, setSubtitle: text_of(it, "note").as_deref()]; }
        if let Some(said) = text_of(it, "said") { let _: () = msg_send![row, setAccessibilityLabel: &*said]; }
        // Keys that are only held (Control+Option) have no key equivalent: an empty-looking one shows the signs in the system's own column.
        if let Some(mask) = it.get("hold").and_then(Value::as_u64) {
            let _: () = msg_send![row, setKeyEquivalent: &*NSString::from_str("\u{200b}")];
            let _: () = msg_send![row, setKeyEquivalentModifierMask: mask as usize];
        }
    });
}

struct Live { menu: Retained<AnyObject>, items: Vec<Value>, since: Instant, timer: Option<Retained<AnyObject>> }
thread_local! { static LIVE: RefCell<Option<Live>> = const { RefCell::new(None) }; }

const FRAME: f64 = 1.0 / 15.0;
fn turn(live: &Live) -> f64 { live.since.elapsed().as_secs_f64() * 3.4 }

fn still() -> bool {
    unsafe {
        let space: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
        msg_send![&*space, accessibilityDisplayShouldReduceMotion]
    }
}

/// One frame of the working faces. The menu is on screen, so only those rows are drawn again.
fn frame() {
    LIVE.with_borrow(|live| {
        let Some(live) = live else { return };
        let (turn, dark) = (turn(live), dark_now());
        each_row(&live.menu, &live.items, |row, it| if on(it, "working") { put_face(row, it, turn, dark); });
    });
}

fn opened() {
    LIVE.with_borrow_mut(|live| {
        let Some(live) = live else { return };
        dress(&live.menu, &live.items, turn(live), dark_now());
        if live.timer.is_some() || still() { return; }
        // A menu that is open runs its own loop: the timer has to be in the common modes to tick there.
        let tick = RcBlock::new(|_: NonNull<AnyObject>| frame());
        unsafe {
            let timer: Retained<AnyObject> = msg_send![class!(NSTimer), timerWithTimeInterval: FRAME, repeats: Bool::YES, block: &*tick];
            let main: Retained<AnyObject> = msg_send![class!(NSRunLoop), mainRunLoop];
            let _: () = msg_send![&*main, addTimer: &*timer, forMode: &*NSString::from_str("kCFRunLoopCommonModes")];
            live.timer = Some(timer);
        }
    });
}

fn closed() {
    LIVE.with_borrow_mut(|live| {
        if let Some(timer) = live.as_mut().and_then(|live| live.timer.take()) { let _: () = unsafe { msg_send![&*timer, invalidate] }; }
    });
}

fn is_ours(note: NonNull<AnyObject>) -> bool {
    let menu: Option<Retained<AnyObject>> = unsafe { msg_send![note.as_ref(), object] };
    LIVE.with_borrow(|live| live.as_ref().zip(menu).is_some_and(|(live, menu)| std::ptr::eq(&*live.menu, &*menu)))
}

/// Told once by AppKit when any menu opens or closes; only ours is looked at.
fn watch() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        let center: Retained<AnyObject> = msg_send![class!(NSNotificationCenter), defaultCenter];
        for (name, then) in [("NSMenuDidBeginTrackingNotification", opened as fn()), ("NSMenuDidEndTrackingNotification", closed as fn())] {
            let told = RcBlock::new(move |note: NonNull<AnyObject>| if is_ours(note) { then() });
            let token: Retained<AnyObject> = msg_send![&*center, addObserverForName: &*NSString::from_str(name),
                object: std::ptr::null::<AnyObject>(), queue: std::ptr::null::<AnyObject>(), usingBlock: &*told];
            std::mem::forget(token);
        }
    });
}

fn shape(items: &[Value]) -> Vec<(Option<&Value>, Option<&Value>, Option<&Value>)> { items.iter().map(|it| (it.get("id"), it.get("label"), it.get("accel"))).collect() }

/// Main thread only. Only what the rows show changed: the menu stays, open or not, and its rows are dressed again. False when it has to be built.
pub fn redress(items: &[Value]) -> bool {
    LIVE.with_borrow_mut(|live| {
        let Some(live) = live.as_mut().filter(|live| shape(&live.items) == shape(items)) else { return false };
        live.items = items.to_vec();
        dress(&live.menu, &live.items, turn(live), dark_now());
        true
    })
}

/// A menu just built from `items` is the one in the menu bar now.
pub fn follow(menu: Retained<AnyObject>, items: &[Value]) {
    watch();
    closed();
    dress(&menu, items, 0.0, dark_now());
    LIVE.set(Some(Live { menu, items: items.to_vec(), since: Instant::now(), timer: None }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn strength(pixels: &[u8]) -> u64 { pixels.chunks_exact(4).map(|p| u64::from(p[3])).sum() }
    fn blue(pixels: &[u8]) -> usize { pixels.chunks_exact(4).filter(|p| p[3] > 128 && p[2] > 150 && p[0] < 60).count() }

    #[test]
    fn a_working_agent_keeps_its_rings_and_shows_blue_in_every_still_frame() {
        for (name, shape) in [("round", json!([[9, 6, 4.5, 4.5, 0], [5.9, 11.4, 4.5, 4.5, 0], [12.1, 11.4, 4.5, 4.5, 0]])),
                              ("tilted", json!([[4.6, 9, 6.4, 2.6, -1.15], [9, 9, 6.4, 2.6, -1.15], [13.4, 9, 6.4, 2.6, -1.15]]))] {
            let set = rings(&json!({ "rings": shape })).unwrap();
            for dark in [false, true] {
                let rest = face(&set, false, false, 0.0, dark, 2);
                assert_eq!(blue(&rest), 0, "{name} at rest");
                for turn in 0..12 {
                    let busy = face(&set, true, false, f64::from(turn) * 0.6, dark, 2);
                    assert_eq!(strength(&busy), strength(&rest), "{name}: full strength");
                    assert!(blue(&busy) > 40, "{name} {dark} {turn}: {}", blue(&busy));
                }
            }
        }
    }
    #[test]
    fn a_row_without_three_whole_rings_has_no_face() {
        for bad in [json!({}), json!({ "rings": [[1, 2, 3, 3, 0]] }), json!({ "rings": [[1, 2, 0, 3, 0], [1, 2, 3, 3, 0], [1, 2, 3, 3, 0]] }), json!({ "rings": [1, 2, 3] })] {
            assert!(rings(&bad).is_none(), "{bad}");
        }
    }
    #[test]
    fn a_change_of_faces_keeps_the_menu_and_a_change_of_rows_does_not() {
        let row = |working: bool, label: &str| vec![json!({ "id": "agent:scout", "label": label, "working": working })];
        assert_eq!(shape(&row(true, "Scout")), shape(&row(false, "Scout")));
        assert_ne!(shape(&row(true, "Scout")), shape(&row(true, "Finder")));
    }
}
