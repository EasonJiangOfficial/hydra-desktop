import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { BLOCK, checkWindow, credentialField, hasCardNumber } from './safety.mjs';
import { moneySurface, signinPage } from './hardlimits-core.mjs';

const identity = w => JSON.stringify([w?.id, w?.app, w?.bundle, w?.title, w?.url, w?.document, w?.bounds]);
const same = (a, b) => !!a && !!b && a.proof === b.proof && a.pid === b.pid &&
  a.browserGuard === b.browserGuard && identity(a.window) === identity(b.window);

export function createFrameStream({ hands, tools, current, signal, home = homedir(), allowImages = () => false }) {
  const read = tools.find(t => t.name === 'read_window');
  const capture = tools.find(t => t.name === 'take_screenshot');
  let latest;
  let pending = false;
  const active = () => !signal.aborted && current() === true;
  const authorized = visual => active() && (!visual || allowImages() === true);

  async function foreground() {
    if (!active()) return null;
    const result = await hands('locate', 'front', 'observe');
    const w = result?.window;
    if (!active() || !result?.ok || !result.proof || !Number.isSafeInteger(result.pid) || result.pid <= 0 ||
        !Number.isSafeInteger(w?.id) || w.id <= 0 || !w.app || !w.bundle || !Array.isArray(w.bounds) ||
        w.bounds.length !== 4 || !w.bounds.every(Number.isFinite) || w.bounds[2] <= 0 || w.bounds[3] <= 0) return null;
    const verdict = checkWindow(w, home);
    if (verdict.level === BLOCK || verdict.vault || verdict.secret || moneySurface(w) || signinPage([w.title, w.url])) return null;
    return result;
  }

  async function sample(binding, visual) {
    let visible;
    const w = binding.window;
    const raw = await read.execute({ target: 'front' }, {
      signal,
      onReadWindow(actual, controls) {
        if (identity(actual) !== identity(w) || controls.some(c => credentialField(c))) return;
        visible = controls.filter(c => !c.offscreen && Number.isSafeInteger(c.id) && c.id >= 0)
          .map(({ id, role, label }) => ({ id, role: String(role ?? ''), label: String(label ?? '') }));
      },
    });
    if (!authorized(visual) || !visible || typeof raw !== 'string' || !raw.trim() || hasCardNumber(raw) ||
        signinPage([raw]) || credentialField(raw)) return null;
    const elementIds = visible.map(c => c.id);
    const text = raw;
    const target = 'window:' + w.id;
    const images = [];
    let width, height;
    if (visual) {
      const shot = await capture.execute({ target }, {
        signal,
        frameObservation: { window: { ...w, pid: binding.pid }, proof: binding.proof, active: () => authorized(true) },
        onReadImage(actual, size) {
          if (identity(actual) === identity(w) && size?.length === 2 && size.every(n => Number.isInteger(n) && n > 0 && n <= 1568)) {
            [width, height] = size;
          }
        },
      });
      const image = shot?.content?.find(item => item.type === 'image');
      if (!authorized(true) || !width || !height || !image?.data || image.mediaType !== 'image/jpeg') return null;
      images.push(image);
    }
    if (!same(binding, await foreground()) || !authorized(visual)) return null;
    const digest = createHash('sha256').update(JSON.stringify([text, visible, width, height])).update(images[0]?.data ?? '').digest('hex');
    return { digest, text, images, width, height, elementIds, controls: visible, app: w.app, target, at: Date.now(), browserGuard: binding.browserGuard };
  }

  async function observe({ visual = false, settle = false } = {}) {
    signal.throwIfAborted();
    if (pending || !read || !active()) return null;
    pending = true;
    const previous = latest;
    latest = null;
    try {
      const binding = await foreground();
      if (!binding || !active()) return null;
      const withImage = Boolean(visual && capture && allowImages() === true);
      let last;
      for (let i = 0; i < (settle ? 3 : 1); i++) {
        const frame = await sample(binding, withImage);
        if (!frame || !authorized(withImage)) return null;
        if (last?.digest === frame.digest) break;
        last = frame;
      }
      const { digest, ...frame } = last;
      const changed = !same(binding, previous?.binding) || digest !== previous.digest;
      const stamp = changed ? randomUUID() : previous.stamp;
      latest = { binding, digest, stamp, withImage };
      return { ...frame, stamp, changed, ...(!changed && { text: '', images: [] }) };
    } catch {
      return null;
    } finally {
      pending = false;
      signal.throwIfAborted();
    }
  }

  async function matches(stamp) {
    const snapshot = latest;
    if (!snapshot || stamp !== snapshot.stamp) return false;
    try {
      if (same(snapshot.binding, await foreground()) && snapshot === latest && authorized(snapshot.withImage)) return true;
    } catch {
      // A lost window invalidates the plan even if it later returns.
    }
    if (snapshot === latest) latest = null;
    return false;
  }

  return { observe, matches };
}
