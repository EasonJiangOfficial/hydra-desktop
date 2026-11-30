// Hydra Desktop adapts the renderer generated from Hydra Web to the floating canvas and the notch LEDs.
(() => {
  const R = window.Roamie;
  const shared = typeof HydraOrb === 'undefined' ? null : HydraOrb;
  if (!shared) console.warn('Hydra Orb renderer is missing.');
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const reducedMQ = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const appearanceMQ = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  const epoch = performance.timeOrigin ?? Date.now() - performance.now();
  const tools = new Set();
  let thinking = false, hearing = false, mic = 0, errorAt = null, press = null, notch = null;

  function createView(rim, appearance = 'light') {
    if (!shared) return null;
    const isDark = () => appearance === 'system' ? appearanceMQ?.matches
      : appearance === 'surface' && document.documentElement?.dataset.theme === 'dark';
    const appearanceTone = () => !rim || isDark() ? 'white' : 'ink';
    let tone = appearanceTone(), orb = shared.createOrb({ tone, rim });
    const input = { status: 'asleep', phase: null, level: 0, bands: null, wokeAt: null, errorAt: null,
      pointer: null, press: null, reduced: false };
    let size = 0, density = 0;
    return {
      step(st, radius, dpr = 1) {
        const next = radius / shared.ORB_R;
        if (next !== size || dpr !== density) {
          size = next;
          density = dpr;
          orb.resize(size, density);
        }
        const now = performance.now();
        const mode = st.voice != null ? 'talk' : hearing ? 'listen' : st.mode ?? (thinking || R.pendingAt != null ? 'think' : null);
        input.status = (st.asleep ?? R.asleep) ? 'asleep' : mode === 'talk' ? 'speaking' : mode === 'think' ? 'thinking' : 'listening';
        input.phase = tools.size ? 'checking' : null;
        input.level = input.status === 'speaking' ? st.voice ?? 0 : input.status === 'listening' ? hearing ? mic : st.heard ?? 0 : 0;
        input.wokeAt = R.wokeAt == null ? null : epoch + R.wokeAt;
        input.errorAt = errorAt;
        input.pointer = st.pointer ?? null;
        input.press = rim ? press : null;
        input.reduced = st.reduced ?? reducedMQ.matches;
        const frame = orb.step(input, now, epoch + now);
        const nextTone = appearanceTone();
        // Finish the running wake before handing off. The engine's saved state
        // carries the turn, work bands and event stamps into the new tone.
        if (nextTone === tone || orb.stats.wake) return frame;
        const continuity = orb.continuity();
        tone = nextTone;
        orb = shared.createOrb({ tone, rim });
        orb.resize(size, density);
        orb.restore(continuity);
        return orb.step(input, now, epoch + now);
      },
      paint(ctx, x, y) { orb.paint(ctx, x, y); },
      get placed() { return orb.placed; },
      get stats() { return orb.stats; },
    };
  }

  // The renderer publishes placement during paint. The notch consumes only the
  // projected nodes and alpha, so this context records no canvas drawing.
  const noop = () => {};
  const placement = { globalAlpha: 1, save: noop, restore: noop, beginPath: noop,
    moveTo: noop, lineTo: noop, arc: noop, stroke: noop, fill: noop };

  R.hydra = {
    INK: '#1D1D1F', GRAY: '#6E6E73', PALE: '#A1A1A6', HAIR: '#E5E5EA',
    createView,
    agentEvent(e) {
      if (e.type === 'tool' && e.id != null) tools.add(e.id);
      else if (e.type === 'tool_end') tools.delete(e.id);
      else if (e.type === 'start' || e.type === 'done' || e.type === 'error') {
        thinking = e.type === 'start';
        tools.clear();
        if (e.type === 'start') errorAt = null;
        else if (e.type === 'error') errorAt = epoch + performance.now();
      }
    },
    sleep() {
      tools.clear();
      thinking = hearing = false;
      mic = 0;
      errorAt = press = null;
    },
    voiceEvent(m) {
      if (m.type === 'state' || m.type === 'final') {
        hearing = m.state === 'listening';
        mic = 0;
      } else if (m.type === 'level' && hearing) mic = Number(m.v) || 0;
    },
    press(x, y, radius) {
      press = x == null ? null : { at: performance.now(), x: x / radius, y: y / radius };
    },
    body(k, cx, cy, radius, st) {
      notch ??= createView(false);
      if (!notch) return;
      notch.step(st, radius);
      placement.globalAlpha = 1;
      notch.paint(placement, 0, 0);
      const { n, x, y, a } = notch.placed;
      for (let i = 0; i < n; i++) {
        const light = Math.round(k.L * a[i]);
        if (light > 0) k.put(cx + x[i] * radius, cy + y[i] * radius, light);
      }
    },

    // 0..1: how much the surface moves. The real voice while speaking, the mic while listening, a breath otherwise.
    level(st) {
      if (st.asleep) return 0;
      if (st.mode === 'talk') return st.voice != null ? clamp(0.15 + st.voice * 0.95, 0, 1) : 0.4;
      if (st.mode === 'listen') return clamp(st.heard ?? 0.25, 0, 1);
      if (st.mode === 'think') return 0.12;
      return 0.04;
    },

    // Cursor form (a drawing holds it as its pointer): a small ring of dots round the body point, a dot at the tip.
    cursor(k, cx, cy, hx, hy, st) {
      const still = reducedMQ.matches, t = still ? 0 : st.t;
      const v = still ? 0 : this.level(st), r = 4.2 + v * 0.8;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2 + (st.mode === 'think' && !still ? t * 1.5 : 0);
        if (k.dot) k.dot(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0.32, 0); else k.put(cx + Math.cos(a) * r, cy + Math.sin(a) * r, k.L - 1);
      }
      if (k.dot) k.dot(hx, hy, 0.45, 0); else k.put(hx, hy, k.L);
    },
  };
})();
