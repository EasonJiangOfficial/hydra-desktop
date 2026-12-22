import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { BLOCK, checkWindow, credentialField, hasCardNumber } from './safety.mjs';
import { moneySurface, signinPage } from './hardlimits-core.mjs';

const identity = w => JSON.stringify([w?.id, w?.app, w?.bundle, w?.title, w?.url, w?.document, w?.bounds]);
const same = (a, b) => !!a && !!b && a.proof === b.proof && a.pid === b.pid &&
  a.browserGuard === b.browserGuard && identity(a.window) === identity(b.window);

// Match Freefall's CaptureOptions ceiling. A slow read skips ticks rather than building a queue.
export const frameInterval = 1000 / 4;

export function createFrameStream({ hands, tools, current, signal: owner, home = homedir(), allowImages = () => false, background = false, warm }) {
  const read = tools.find(t => t.name === 'read_window');
  const capture = tools.find(t => t.name === 'take_screenshot');
  const lifetime = new AbortController();
  const signal = AbortSignal.any([owner, lifetime.signal]);
  let latest, delivered, refresh, timer;
  let streaming = false, busy = false;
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

  async function sample(binding, visual, frameRefresh, pointed) {
    let visible, pointer;
    const w = binding.window;
    const raw = await read.execute({ target: 'front' }, {
      signal, frameRefresh: frameRefresh || background, pointed,
      onReadWindow(actual, controls, hit) {
        if (identity(actual) !== identity(w) || controls.some(c => credentialField(c))) return;
        visible = controls.filter(c => !c.offscreen && Number.isSafeInteger(c.id) && c.id >= 0)
          .map(({ id, role, label, tab }) => ({ id, role: String(role ?? ''), label: String(label ?? ''), ...(tab === true && { tab }) }));
        if (!pointed || !Array.isArray(hit?.at) || hit.at.length !== 2 || !hit.at.every(Number.isFinite) || !Array.isArray(hit.ids)) return;
        const [x,y,width,height] = w.bounds;
        const [px,py] = hit.at;
        if (px < x || px >= x+width || py < y || py >= y+height) return;
        const ids = [...new Set(hit.ids.filter(id=>visible.some(control=>control.id===id)))];
        if (ids.length) pointer = {at:hit.at,bounds:w.bounds,ids};
      },
    });
    if (!authorized(visual) || !visible || typeof raw !== 'string' || !raw.trim() || hasCardNumber(raw) ||
        signinPage([raw]) || credentialField(raw)) return null;
    const elementIds = visible.map(c => c.id);
    const text = raw;
    const target = 'window:' + w.id;
    const images = [];
    let width, height, source;
    const key = createHash('sha256').update(JSON.stringify([binding.proof,binding.browserGuard,text,visible])).digest('hex');
    if (visual) {
      const shot = await capture.execute({ target }, {
        signal, frameRefresh: frameRefresh || background,
        frameObservation: { background, cached: !delivered && !frameRefresh ? warm?.(key)?.source : undefined, window: { ...w, pid: binding.pid }, proof: binding.proof, active: () => authorized(true) },
        onReadImage(actual, size, original) {
          source = original;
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
    return { digest, ...(background && {key,source}), ...(pointer && {pointer}), text, images, width, height, elementIds, controls: visible, app: w.app, target, at: Date.now(), browserGuard: binding.browserGuard };
  }

  async function update(visual, settle, frameRefresh, pointed = false) {
    const previous = latest;
    latest = null;
    if (!read || !authorized(visual)) return;
    const binding = await foreground();
    if (!binding || !authorized(visual) || frameRefresh && !same(binding, previous?.binding)) return;
    let last;
    for (let i = 0; i < (settle ? 3 : 1); i++) {
      const frame = await sample(binding, visual, frameRefresh, pointed);
      if (!frame || !authorized(visual)) return;
      if (last?.digest === frame.digest) break;
      last = frame;
    }
    const { digest, ...frame } = last;
    const changed = !same(binding, previous?.binding) || digest !== previous.digest;
    const stamp = changed ? randomUUID() : previous.stamp;
    latest = { binding, digest, stamp, withImage: visual, buffered: frameRefresh, frame };
    if (frameRefresh && changed && streaming) publish?.({...frame,stamp,changed:true});
  }

  function schedule() {
    if (!streaming || !latest || busy || signal.aborted || timer || refresh) return;
    timer = setTimeout(() => {
      timer = null;
      refresh = update(latest.withImage, false, true).catch(() => {
        latest = null;
      }).finally(() => {
        refresh = null;
        schedule();
      });
    }, frameInterval);
    timer.unref?.();
  }

  function pause() {
    clearTimeout(timer);
    timer = null;
  }

  function stop() {
    streaming = false;
    pause();
    latest = delivered = null;
    lifetime.abort();
  }

  let publish;
  function begin(onChange) {
    publish = onChange;
    if (!streaming && latest && active()) {
      streaming = true;
      signal.addEventListener('abort', stop, { once: true });
      schedule();
    }
    return stop;
  }

  async function observe({ visual = false, settle = false, pointed = false } = {}) {
    signal.throwIfAborted();
    if (busy || !active()) return null;
    busy = true;
    pause();
    try {
      await refresh;
      const withImage = Boolean(visual && capture && allowImages() === true);
      if (streaming && !latest && !settle) return null;
      if (!latest?.buffered || settle || latest.withImage !== withImage) {
        await update(withImage, settle, false, pointed);
      } else if (!same(latest.binding, await foreground()) || !authorized(withImage)) {
        latest = null;
      }
      if (!latest) return null;
      const { frame, stamp } = latest;
      const changed = stamp !== delivered;
      delivered = stamp;
      latest.buffered = false;
      return { ...frame, stamp, changed, ...(!background && !changed && { text: '', images: [] }) };
    } catch {
      latest = null;
      return null;
    } finally {
      busy = false;
      schedule();
      signal.throwIfAborted();
    }
  }

  async function matches(stamp) {
    if (busy || !active()) return false;
    busy = true;
    // Freeze the native control and screenshot mappings until the post-action readback.
    pause();
    try {
      await refresh;
      const snapshot = latest;
      if (!snapshot || stamp !== snapshot.stamp) return false;
      if (same(snapshot.binding, await foreground()) && snapshot === latest && authorized(snapshot.withImage)) return true;
    } catch {
      // A lost window invalidates the plan even if it later returns.
    } finally {
      busy = false;
    }
    latest = null;
    return false;
  }

  return { observe, matches, begin };
}
