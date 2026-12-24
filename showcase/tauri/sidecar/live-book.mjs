import { readFileSync, renameSync, writeFileSync } from 'node:fs';

/**
 * Google's free voice allows 20 new conversations a day, counted per Google project until midnight in California. So one conversation is kept as
 * long as Google keeps it: a day from its start, and an hour after the last connection closed. Written down are the day's count and the limit only:
 * what the conversation has read is known in memory alone (voice-brain.mjs), so after a restart nobody could tell its private words, and a new one begins.
 */
const HOUR = 3_600_000, WHOLE_MS = 23.5 * HOUR, APART_MS = 55 * 60_000;
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
export const googleDay = (at) => day.format(at);
/** The next midnight in California: it always falls on a whole hour here. */
export function nextGoogleDay(at) {
  let t = Math.floor(at / HOUR) * HOUR + HOUR;
  while (googleDay(t) === googleDay(at)) t += HOUR;
  return t;
}

/** On this Mac, for its owner only. Written at once: a quit must not lose it. */
export const bookFile = (file) => ({
  load() { try { const read = JSON.parse(readFileSync(file, 'utf8')); return read && typeof read === 'object' && !Array.isArray(read) ? read : null; } catch { return null; } },
  save(state) { try { writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 }); renameSync(`${file}.new`, file); } catch {} },
});

/** store: { load(), save(state) }. began(): Google made a new one. seen(): it is in use. lost(why): the next one is new, for this reason. */
export function createLiveBook({ store = { load: () => null, save() {} }, log = () => {}, now = Date.now } = {}) {
  const { day: on, count, fullUntil } = store.load() ?? {};
  let state = { day: on, count, fullUntil }, why = on ? 'a restart' : null;
  const save = () => { const { day, count, fullUntil } = state; store.save({ day, count, fullUntil }); };
  const reason = () => { const { id, born, at } = state; return !id ? why ?? 'first' : now() - born >= WHOLE_MS ? 'a day old' : now() - at >= APART_MS ? 'an hour apart' : null; };
  return {
    /** The conversation Google still has, or null. */
    get current() { return reason() ? null : { id: state.id, level: state.level }; },
    /** The one in use, also when the next line would begin another. */
    get id() { return state.id ?? null; },
    began(id, level) {
      const because = reason() ?? 'replaced', today = googleDay(now());
      state = { ...state, id, level, born: now(), at: now(), secret: false, takenBack: false, day: today, count: state.day === today ? state.count + 1 : 1 };
      why = null;
      save();
      log('live_new_conversation', { reason: because, today: state.count });
    },
    seen() { if (state.id) state.at = now(); },
    lost(because) { if (!state.id) return; why = because; delete state.id; },
    /** It was told a secret, or half a sentence they took back. */
    get secret() { return !!state.id && !!state.secret; },
    set secret(on) { state.secret = on; },
    get takenBack() { return !!state.id && !!state.takenBack; },
    set takenBack(on) { state.takenBack = on; },
    get today() { return state.day === googleDay(now()) ? state.count : 0; },
    /** Google said no more until then. Kept, so that a restart doesn't ask it again. */
    get fullUntil() { return state.fullUntil > now() ? state.fullUntil : null; },
    full(until) { state.fullUntil = until; save(); },
  };
}
