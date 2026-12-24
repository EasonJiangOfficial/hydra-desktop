//! The agents' rows in the menu bar menu: each agent's three linked rings, drawn here, and what AppKit shows beside a name.
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_foundation::{NSSize, NSString};
use serde_json::Value;

const SIDE: usize = 18;
const DOT: (f64, f64, f64) = (15.1, 2.9, 2.6);

/// One ring on an 18 point square: centre, half axes, tilt.
#[derive(Clone, Copy)]
struct Ring { x: f64, y: f64, a: f64, b: f64, tilt: f64 }
const fn ring(x: f64, y: f64, a: f64, b: f64, tilt: f64) -> Ring { Ring { x, y, a, b, tilt } }

fn rings(face: &str) -> [Ring; 3] {
    match face {
        "hydra" => [ring(9.0, 6.0, 4.5, 4.5, 0.0), ring(5.9, 11.4, 4.5, 4.5, 0.0), ring(12.1, 11.4, 4.5, 4.5, 0.0)],
        "scout" => [ring(6.8, 6.8, 5.7, 5.7, 0.0), ring(12.3, 12.3, 2.7, 2.7, 0.0), ring(15.3, 15.3, 1.7, 1.7, 0.0)],
        "builder" => [ring(7.6, 12.6, 4.4, 4.4, 0.0), ring(7.6, 6.8, 3.2, 3.2, 0.0), ring(7.6, 2.9, 1.9, 1.9, 0.0)],
        "writer" => [ring(4.6, 9.0, 6.4, 2.6, -1.15), ring(9.0, 9.0, 6.4, 2.6, -1.15), ring(13.4, 9.0, 6.4, 2.6, -1.15)],
        "reviewer" => [ring(4.8, 10.2, 3.9, 3.9, 0.0), ring(13.2, 10.2, 3.9, 3.9, 0.0), ring(9.0, 7.6, 2.0, 2.0, 0.0)],
        "tidier" => [ring(9.0, 9.0, 7.8, 7.8, 0.0), ring(9.0, 11.4, 5.0, 5.0, 0.0), ring(9.0, 13.9, 2.2, 2.2, 0.0)],
        other => {
            let seed = other.bytes().fold(7u32, |h, b| h.wrapping_mul(31).wrapping_add(b as u32));
            let turn = f64::from(seed % 12) * std::f64::consts::TAU / 12.0;
            [0.0, 1.0, 2.0].map(|i| {
                let at = turn + i * std::f64::consts::TAU / 3.0;
                ring(9.0 + 3.6 * at.cos(), 9.0 + 3.6 * at.sin(), [4.6, 3.6, 2.8][i as usize], [4.6, 3.6, 2.8][i as usize], 0.0)
            })
        }
    }
}

/// A face in premultiplied RGBA at `scale` pixels a point. Working: a bright stretch runs round each faint ring, `turn` radians along.
pub fn face(name: &str, working: bool, unread: bool, turn: f64, dark: bool, scale: usize) -> Vec<u8> {
    const HALF: f64 = 0.8;
    let (n, s, set) = (SIDE * scale, scale as f64, rings(name));
    let mut out = vec![0u8; n * n * 4];
    for py in 0..n {
        for px in 0..n {
            let (x, y) = ((px as f64 + 0.5) / s, (py as f64 + 0.5) / s);
            let (mut light, mut alpha) = (0.0f64, 0.0f64);
            let near = set.map(|r| {
                let (dx, dy, c, t) = (x - r.x, y - r.y, r.tilt.cos(), r.tilt.sin());
                let (u, v) = (dx * c + dy * t, dy * c - dx * t);
                let level = ((u / r.a).powi(2) + (v / r.b).powi(2)).sqrt();
                let slope = ((u / (r.a * r.a)).powi(2) + (v / (r.b * r.b)).powi(2)).sqrt() / level.max(1e-6);
                ((level - 1.0) / slope.max(1e-6), (v / r.b).atan2(u / r.a), dy.atan2(dx))
            });
            for i in 0..3 {
                let (off, at, facing) = near[i];
                let mut cover = ((HALF - off.abs()) * s + 0.5).clamp(0.0, 1.0);
                if working {
                    let behind = (turn - at - 2.1 * i as f64).rem_euclid(std::f64::consts::TAU) / std::f64::consts::TAU;
                    cover *= 0.24 + 0.76 * (1.0 - (behind - 0.22) / 0.2).clamp(0.0, 1.0);
                }
                if cover <= alpha { continue; }
                let sheen = 0.5 + 0.5 * (2.0 * (facing + 2.2)).cos();
                (light, alpha) = ((0.15 + 0.85 * sheen) * cover, cover);
            }
            let (low, high) = if dark { (0.60, 1.0) } else { (0.16, 0.56) };
            let tone = if alpha > 0.0 { low + (high - low) * light / alpha } else { 0.0 };
            let mut rgb = [tone, tone, (tone * 1.02).min(1.0)];
            if unread {
                let far = ((x - DOT.0).powi(2) + (y - DOT.1).powi(2)).sqrt();
                alpha *= 1.0 - ((DOT.2 + 0.9 - far) * s + 0.5).clamp(0.0, 1.0);
                let dot = ((DOT.2 - far) * s + 0.5).clamp(0.0, 1.0);
                if dot > 0.0 { (rgb, alpha) = (if dark { [0.04, 0.52, 1.0] } else { [0.0, 0.48, 1.0] }, dot); }
            }
            let to = (py * n + px) * 4;
            for c in 0..3 { out[to + c] = (rgb[c] * alpha * 255.0).round() as u8; }
            out[to + 3] = (alpha * 255.0).round() as u8;
        }
    }
    out
}

fn picture(name: &str, working: bool, unread: bool, turn: f64, dark: bool) -> Option<Retained<AnyObject>> {
    unsafe {
        let size = NSSize::new(SIDE as f64, SIDE as f64);
        let image: Retained<AnyObject> = msg_send![msg_send![class!(NSImage), alloc], initWithSize: size];
        for scale in [1usize, 2] {
            let (n, bytes) = ((SIDE * scale) as isize, face(name, working, unread, turn, dark, scale));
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

/// Adds what the menu library can't: faces, the talk keys, the line under a name, and words for VoiceOver.
/// `items` is the list the menu was built from, in the same order. Main thread only.
pub fn dress(menu: &AnyObject, items: &[Value], dark: bool) {
    let text = |it: &Value, key: &str| it.get(key).and_then(Value::as_str).map(NSString::from_str);
    let on = |it: &Value, key: &str| it.get(key).and_then(Value::as_bool) == Some(true);
    for (i, it) in items.iter().enumerate() {
        unsafe {
            let row: Option<Retained<AnyObject>> = msg_send![menu, itemAtIndex: i as isize];
            let Some(row) = row else { return };
            if let Some(name) = it.get("face").and_then(Value::as_str) {
                if let Some(image) = picture(name, on(it, "working"), on(it, "unread"), 0.0, dark) {
                    let _: () = msg_send![&*row, setImage: &*image];
                    // macOS 27 hides the pictures in menus unless a row asks for its own.
                    let can: bool = msg_send![&*row, respondsToSelector: objc2::sel!(setPreferredImageVisibility:)];
                    if can { let _: () = msg_send![&*row, setPreferredImageVisibility: 1isize]; }
                }
            }
            if let Some(note) = text(it, "note") {
                let can: bool = msg_send![&*row, respondsToSelector: objc2::sel!(setSubtitle:)];
                if can { let _: () = msg_send![&*row, setSubtitle: &*note]; }
            }
            if let Some(said) = text(it, "said") { let _: () = msg_send![&*row, setAccessibilityLabel: &*said]; }
            // Keys that are only held (Control+Option) have no key equivalent: an empty-looking one shows the signs in the system's own column.
            if let Some(mask) = it.get("hold").and_then(Value::as_u64) {
                let _: () = msg_send![&*row, setKeyEquivalent: &*NSString::from_str("\u{200b}")];
                let _: () = msg_send![&*row, setKeyEquivalentModifierMask: mask as usize];
            }
        }
    }
}
