export const STEPS = ['voice_start', 'voice_end', 'words_final', 'route', 'first_token', 'first_audio', 'last_audio', 'first_tool', 'tool_done'];
const FIRST = new Set(['voice_start', 'route', 'first_token', 'first_audio', 'first_tool']);
const DROP_MS = 180_000;

export function createTurnTrace({ write, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let turn = null, timer = null;
  function flush() {
    clearTimer(timer);
    timer = null;
    const done = turn;
    turn = null;
    if (!done?.at.words_final) return;
    const from = done.at.voice_end ?? done.at.words_final;
    write({ via: done.via, how: done.how, filler: done.filler, ...Object.fromEntries(STEPS.filter((s) => done.at[s] !== undefined).map((s) => [s, Math.round(done.at[s] - from)])) });
  }
  return {
    begin(via = '') {
      flush();
      turn = { via, how: '', filler: false, at: {} };
      timer = setTimer(flush, DROP_MS);
      timer?.unref?.();
    },
    mark(step, { at = now(), how, filler } = {}) {
      if (!turn) return;
      if (step === 'first_audio' && !turn.at.words_final) return;
      if (how && !turn.how) turn.how = how;
      if (step === 'first_audio' && turn.at.first_audio === undefined && filler) turn.filler = true;
      if (FIRST.has(step) && turn.at[step] !== undefined) return;
      turn.at[step] = at;
    },
    flush,
    get open() { return !!turn; },
  };
}

export function quantile(values, q) {
  const list = values.filter(Number.isFinite).sort((a, b) => a - b);
  return list.length ? list[Math.min(list.length - 1, Math.ceil(q * list.length) - 1)] : null;
}

export function summarize(turns) {
  const rows = {};
  for (const step of STEPS) {
    const values = turns.map((t) => t[step]).filter(Number.isFinite);
    if (values.length) rows[step] = { n: values.length, p50: quantile(values, 0.5), p75: quantile(values, 0.75), p95: quantile(values, 0.95) };
  }
  return rows;
}
