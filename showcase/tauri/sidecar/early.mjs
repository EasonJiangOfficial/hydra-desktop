/**
 * What Hydra does while they are still speaking. One hand: one act at a time, and at most one stands before the sentence is whole.
 * An act may run early only when it brings its own way back: { is, run, final }. is names what it does, so that the whole sentence can keep it.
 * run() gives { result, undo }. final: only a stand-in was done (a window put away for one to be closed), and this is the act that is still to come.
 * What is decided, is decided when the hand is free, never when it was asked: the sentence can be over by then. Model: Early.tla, 2026-12-24.
 */
const NONE = Symbol('no sentence');
export function createEarly({ log = () => {} } = {}) {
  let line = Promise.resolve(), open = NONE, kept = null, base = null; // open: the sentence still being said. base: the screen before anything was done for it
  let waiting = 0;
  const next = (work) => { waiting++; const mine = line.then(work); line = mine.catch(() => {}).then(() => { waiting--; }); return mine; };
  async function back(why) {
    const was = kept;
    kept = null;
    if (!was) return;
    let ok = true;
    try { await was.undo(); } catch { ok = false; }
    base = null;
    log('early_undone', { tool: was.tool, why, ok });
  }
  return {
    /** Nothing stands and nothing is on its way. */
    get idle() { return !kept && !waiting; },
    /** The screen as it was before anything was done early: "it" is what they saw as they spoke. */
    before: (sentence) => (base && base.sentence === sentence ? base.seen : null),
    begin(sentence) { open = sentence; },
    /** Done now, unless the sentence is over or it stands already. True when it stands. */
    act: (sentence, tool, early, seen) => next(async () => {
      if (open !== sentence) return false;
      if (kept?.is === early.is) return true;
      await back('another');
      if (open !== sentence) return false;
      const started = performance.now();
      base = { sentence, seen };
      let done;
      try { done = await early.run(); } catch (error) { base = null; throw error; } // run() has put back what it began
      kept = { sentence, tool, is: early.is, final: early.final, ...done };
      log('early', { tool, ms: Math.round(performance.now() - started) });
      return true;
    }),
    /** The sentence is whole. */
    ends(sentence) { if (open === sentence) open = NONE; },
    /** What the whole sentence asks for. The act that stands is kept when it is that very one, else put back first. */
    settle: (is) => next(async () => {
      if (!kept) return null;
      if (is == null || kept.is !== is) { await back('meant another'); return null; }
      const was = kept;
      kept = base = null;
      log('early_kept', { tool: was.tool });
      return was;
    }),
    /** Never mind, Stop, an error, sleep, or an answer that asked for nothing: as it was. */
    undo(why = 'stopped', mine = () => true) { if (open !== NONE && mine(open)) open = NONE; return next(() => (kept && mine(kept.sentence) ? back(why) : undefined)); },
  };
}
