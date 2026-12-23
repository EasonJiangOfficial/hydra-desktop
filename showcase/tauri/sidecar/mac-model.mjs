// This Mac's own model as Hydra's web app and the panel see it (docs/BRIDGE.md, "This Mac's own model"): `ready` when its
// server answered and has the model, `waking` while no answer came yet, `off` when the server refused or lacks the model.
import { VPS_QWEN_NAME } from './vps-model.mjs';

export const QUICK_MS = 1_500;
export const PATIENT_MS = 30_000;
const RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000];
const RECHECK_MS = { ready: 120_000, off: 30_000 };

export const OFF_TEXT = {
  closed: 'Open Ollama on this Mac, then try again. Your model did not change.',
  missing: `Ollama does not have ${VPS_QWEN_NAME} yet. Install it there, then try again. Your model did not change.`,
};
export const WAKING_TEXT = `${VPS_QWEN_NAME} is still waking up on this Mac. Ask me again in a moment.`;

/**
 * `ask(timeoutMs)` → connectLocal's answer for the model's server. A quick look comes first; when nothing came back in
 * time the state is `waking` and a patient one follows in the background, again and again, until the server says yes or no.
 */
export function createMacModel({ id, ask, onChange = () => {}, quickMs = QUICK_MS, patientMs = PATIENT_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let state = null, why = null, quick = null, patient = null, timer = null, misses = 0, stopped = false;
  const waiting = new Set();
  const set = (next, reason = null) => {
    const changed = next !== state || reason !== why;
    state = next; why = reason;
    if (next !== 'waking') { misses = 0; for (const done of [...waiting]) done(); }
    if (changed) onChange(next);
  };
  const again = (ms) => {
    clearTimer(timer);
    if (stopped) return;
    timer = setTimer(() => { void look(); }, ms);
    timer?.unref?.();
  };
  async function answer(timeoutMs) {
    const r = await ask(timeoutMs).catch(() => ({ ok: false, models: [] }));
    if (r.models?.some((m) => m.id === id)) return set('ready');
    if (r.slow) return null;
    set('off', r.ok ? 'missing' : 'closed');
  }
  async function keepAsking() {
    const slow = await answer(patientMs) === null;
    patient = null;
    if (slow) { set('waking'); again(RETRY_MS[Math.min(misses++, RETRY_MS.length - 1)]); } else again(RECHECK_MS[state]);
  }
  /** The state after at most `quickMs`. */
  function look() {
    if (stopped || patient) return Promise.resolve(state);
    quick ??= (async () => {
      clearTimer(timer);
      const slow = await answer(quickMs) === null;
      quick = null;
      // A model that worked a moment ago stays ready until the patient ask is over too: a busy server answers late.
      if (slow) { if (state !== 'ready') set('waking'); patient = keepAsking(); } else again(RECHECK_MS[state]);
      return state;
    })();
    return quick;
  }
  return {
    look,
    get state() { return state; },
    get offText() { return OFF_TEXT[why ?? 'closed']; },
    /** Waits for a yes or a no, `ms` at most. → the state. */
    async wait(ms) {
      if (await look() !== 'waking') return state;
      await new Promise((resolve) => {
        const end = setTimer(finish, ms);
        function finish() { clearTimer(end); waiting.delete(finish); resolve(); }
        waiting.add(finish);
      });
      return state;
    },
    stop() { stopped = true; clearTimer(timer); for (const done of [...waiting]) done(); },
  };
}
