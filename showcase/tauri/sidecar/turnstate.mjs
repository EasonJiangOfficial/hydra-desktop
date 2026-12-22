export const VOICE_STATES = ['asleep', 'woke', 'idle', 'hearing', 'thinking', 'working', 'speaking', 'interrupted', 'asking', 'done', 'failed'];
export const FLASH_MS = { woke: 600, interrupted: 400, done: 900, failed: 1600 };
export const LIMITS_MS = { heldVoice: 4_000, take: 65_000, playback: 12_000, clockJump: 30_000, firstSound: 4_000 };

const START = { asleep: false, take: false, open: false, words: false, asking: false, turn: 'none', tool: false, voice: 'silent', helper: true };

export function faceOf(s) {
  if (s.asleep) return 'asleep';
  if (s.asking) return 'asking';
  if (s.take) return 'hearing';
  if (s.voice === 'speaking') return 'speaking';
  if (s.turn === 'running') return s.tool ? 'working' : 'thinking';
  return 'idle';
}

export function next(s, e) {
  switch (e.type) {
    case 'sleep': return { ...START, asleep: true, helper: s.helper };
    case 'wake': return s.asleep ? { ...s, asleep: false } : s;
    case 'helper_lost':
    case 'helper_ready': return { ...s, helper: e.type === 'helper_ready', take: false, open: false, words: false, voice: s.voice === 'held' ? 'speaking' : s.voice };
  }
  if (s.asleep) return s;
  switch (e.type) {
    case 'take': return s.helper ? { ...s, take: true, open: !!e.open, words: false, voice: s.voice === 'speaking' ? 'held' : s.voice } : s;
    case 'words': return s.take ? { ...s, words: true } : s;
    case 'take_end': return s.take ? { ...s, take: false, open: false, words: false, voice: s.voice === 'held' ? (e.words && s.turn === 'none' ? 'silent' : 'speaking') : s.voice } : s;
    case 'turn': return { ...s, turn: 'running', tool: false };
    case 'tool': return s.turn === 'running' ? { ...s, tool: true } : s;
    case 'tool_end': return s.tool ? { ...s, tool: false } : s;
    case 'ask': return { ...s, asking: true };
    case 'ask_end': return s.asking ? { ...s, asking: false } : s;
    case 'audio': return { ...s, voice: s.take ? 'held' : 'speaking' };
    case 'audio_end': return s.voice === 'silent' ? s : { ...s, voice: 'silent' };
    case 'turn_end': return s.turn === 'none' ? s : { ...s, turn: 'none', tool: false, asking: false };
    case 'stop': return { ...s, take: false, open: false, words: false, turn: 'none', tool: false, asking: false, voice: 'silent' };
    default: return s;
  }
}

function flashOf(before, e, after) {
  if (after.asleep) return null;
  if (e.type === 'wake' && before.asleep) return 'woke';
  if (e.type === 'take' && before.voice === 'speaking' && after.voice === 'held') return 'interrupted';
  if (e.type === 'turn_end' && before.turn === 'running') return e.how === 'failed' ? 'failed' : e.how === 'done' && e.acted ? 'done' : null;
  return null;
}

const ENDINGS = new Set(['done', 'failed']);
/** FNV-1a over the UTF-8 bytes of the failure's own line: the same line in the page's state.error gives the same id. */
export function errorId(line) {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(String(line ?? '').trim())) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

export function createTurnState({ publish, recover = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let s = START, seq = 0, sent = '', last = null, flash = null, result = null, flashTimer = null, soundTimer = null, spoke = false, failure = '', lastTick = now();
  const since = { take: 0, voice: 0 };
  let audioUntil = 0;

  function show() {
    const face = faceOf(s);
    if (ENDINGS.has(flash) && face !== 'idle') setFlash(null);
    if (result && !soundTimer && face === 'idle') { const name = result; result = null; setFlash(name); }
    const state = flash && (face === 'idle' || flash === 'woke' && face === 'hearing' || flash === 'interrupted' && face === 'hearing') ? flash : face;
    const hearing = state === 'asking' && s.take;
    if (state === sent && hearing === !!last.hearing) return;
    sent = state;
    publish(last = { state, seq: ++seq, at: now(), ...(hearing && { hearing }), ...(FLASH_MS[state] && { ms: FLASH_MS[state] }), ...(state === 'failed' && { error: failure }) });
  }
  /** The reason or the result is still to be said: its look waits for that sound to come and end, up to a limit. */
  function waitForSound(on) {
    clearTimer(soundTimer);
    soundTimer = on ? setTimer(() => { soundTimer = null; show(); }, LIMITS_MS.firstSound) : null;
    soundTimer?.unref?.();
  }
  function setFlash(name) {
    clearTimer(flashTimer);
    flash = name;
    if (!name) return;
    flashTimer = setTimer(() => { flash = null; show(); }, FLASH_MS[name]);
    flashTimer?.unref?.();
  }
  function send(event) {
    const e = typeof event === 'string' ? { type: event } : event;
    const before = s;
    s = next(s, e);
    if (e.type === 'audio' && Number.isFinite(e.until)) audioUntil = Math.max(audioUntil, e.until);
    if (s.voice === 'silent') audioUntil = 0;
    if (s.take && (!before.take || e.type === 'words')) since.take = now();
    if (s.voice !== before.voice || e.type === 'audio') since.voice = now();
    const f = flashOf(before, e, s);
    if (e.type === 'turn') spoke = false;
    if (f === 'failed') failure = errorId(e.line);
    if (e.type === 'audio') { spoke = true; if (soundTimer) waitForSound(false); }
    if (f && ENDINGS.has(f)) { result = f; waitForSound(!!e.voiced && s.voice === 'silent' && (f === 'failed' || !spoke)); }
    else if (f) setFlash(f);
    else if (flash && (s.asleep || ['turn', 'audio', 'stop'].includes(e.type))) setFlash(null);
    if (s.asleep || ['turn', 'stop'].includes(e.type) || e.type === 'take_end' && e.words) { result = null; waitForSound(false); }
    show();
    return s;
  }
  function tick() {
    const t = now(), jumped = t - lastTick > LIMITS_MS.clockJump;
    lastTick = t;
    if (jumped && !s.asleep && (s.take || s.voice !== 'silent' || s.turn === 'running')) {
      recover('mac_slept', { ...s });
      return send('stop');
    }
    const quietCall = s.open && !s.words && s.voice !== 'held';
    if (s.take && !quietCall && t - Math.max(since.take, s.voice === 'held' ? since.voice : 0) > LIMITS_MS.take) { recover('take_lost', { ...s }); send({ type: 'take_end', words: false }); }
    if (s.voice === 'held' && !s.take && t - since.voice > LIMITS_MS.heldVoice) { recover('voice_held', { ...s }); send('audio'); }
    if (s.voice === 'speaking' && t - Math.max(since.voice, audioUntil) > LIMITS_MS.playback) { recover('playback_lost', { ...s }); send('audio_end'); }
    return s;
  }
  return { send, tick, get last() { if (!last) show(); return last; }, get state() { return s; }, get shown() { return sent; } };
}
