// What Hydra's Settings page may see and change about the voice that listens on this Mac. A key goes in and never comes back out.
const REFUSED = Object.freeze({ ok: false, error: 'not_changed' });

/** state(): { voice, key, saved, asking, thinking, answers, mac }. change() does one thing at a time and answers with that same view. */
export function createMacVoice({ state, voices, thinking, held = () => false, pick, think, save, test, remove, allow, disk = { save: async () => true, saved: async () => true } }) {
  let turn = Promise.resolve();
  const view = (key) => {
    const s = state();
    return { voice: s.voice, key: key ?? s.key, saved: !!s.saved, asking: !!s.asking, thinking: s.thinking, answers: s.answers ?? null, mac: s.mac ?? null };
  };
  /** A choice counts once it is on disk; one that could not be kept is put back. */
  const keep = async (set, value, was) => {
    if (!(await disk.save())) return REFUSED;
    set(value);
    if (await disk.saved()) return view();
    set(was);
    return REFUSED;
  };
  const does = {
    voice: async (value) => { if (!voices.includes(value)) return REFUSED; return keep(pick, value, state().voice); },
    thinking: async (value) => { if (!thinking.includes(value)) return REFUSED; return keep(think, value, state().thinking); },
    key: async (value) => { if (typeof value !== 'string' || !value.trim()) return REFUSED; return view(await save(value)); },
    test: async () => { await test(); return view(); },
    remove: async () => { await remove(); return view(); },
    allow: async () => { allow(); return view(); },
  };
  return {
    view: () => view(),
    change({ do: what, value } = {}) {
      const next = turn.then(async () => (held() || !Object.hasOwn(does, what) ? REFUSED : does[what](value))).catch(() => REFUSED);
      turn = next;
      return next;
    },
  };
}
