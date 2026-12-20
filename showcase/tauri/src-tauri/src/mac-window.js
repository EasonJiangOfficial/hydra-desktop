(() => {
  if (window.top !== window || location.origin !== "__HYDRA_ORIGIN__") return;
  const chrome = new CSSStyleSheet();
  chrome.replaceSync(`
    :root[data-hydra-ring-cursor] :is([data-testid="agent-orb"] canvas[data-slot="orb"], [data-orb-ghost]) {
      visibility: hidden;
    }
    :root:has([data-shell="next"]) {
      --island-header-h: 40px;
      --rail-w: 94px;
    }
    [data-island-controls] [data-island-toggle="island"] {
      order: 1;
      margin-inline-end: var(--island-inset);
    }
    [data-voice-pill] {
      display: flex;
      align-items: center;
      gap: 2px;
      width: min(196px, 100%);
      box-sizing: border-box;
      padding: 4px;
      border: 1px solid color-mix(in srgb, var(--ink) 9%, transparent);
      border-radius: 999px;
      background: color-mix(in srgb, var(--ink) 5%, var(--bg));
      box-shadow: inset 0 1px 0 #ffffff0a, 0 2px 5px #00000009;
    }
    [data-voice-pill] > button {
      flex: 0 0 28px;
      border: none;
      border-radius: 50%;
      color: var(--ink-2);
    }
    [data-voice-pill] > button[aria-label="Stop"] {
      background: #d83444;
      color: white;
    }
    [data-voice-pill] > button[aria-label="Stop"]:hover { background: #bc2536; }
    [data-voice-pill] > canvas {
      flex: 1 1 60px;
      min-width: 0;
      height: 24px;
      margin-inline: 3px;
      pointer-events: none;
    }
  `);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, chrome];

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const wave = document.createElement('canvas');
  wave.setAttribute('aria-hidden', 'true');
  wave.width = 180;
  wave.height = 72;
  const ctx = wave.getContext('2d');
  if (!ctx) return;
  ctx.scale(3, 3);
  let frame = 0, last = 0, level = 0, target = 0;
  let speaking = false;

  function draw(now) {
    frame = 0;
    if (!wave.isConnected || document.hidden || !wave.getClientRects().length) return;
    const dt = Math.min(64, now - last);
    last = now;
    const still = reduce.matches;
    level = still ? target : level + (target - level) * (1 - Math.exp(-dt / (target > level ? 42 : 115)));
    if (Math.abs(target - level) < .002) level = target;
    const t = still ? 0 : now / 1000;
    const dark = document.documentElement.dataset.theme === 'dark';
    const tint = speaking ? (dark ? '#b4bdfb' : '#535db2') : (dark ? '#a4dbed' : '#246989');
    const gradient = ctx.createLinearGradient(0, 0, 60, 0);
    gradient.addColorStop(0, tint + '55');
    gradient.addColorStop(.25, tint);
    gradient.addColorStop(.5, dark ? '#f8fcff' : '#172b41');
    gradient.addColorStop(.75, tint);
    gradient.addColorStop(1, tint + '55');
    ctx.clearRect(0, 0, 60, 24);
    ctx.strokeStyle = gradient;
    ctx.lineCap = ctx.lineJoin = 'round';
    for (let j = 2; j >= 0; j--) {
      ctx.beginPath();
      const q = j * .62;
      for (let i = 0; i <= 120; i++) {
        const x = i / 60 - 1;
        const envelope = Math.exp(-4.4 * x * x) * (1 - x * x);
        const y = Math.sqrt(level) * envelope * (7 * Math.sin(x * 13 - t * 7 + q) + 3.1 * Math.cos(x * 22 + t * 4 - q));
        ctx.lineTo(1 + 29 * (x + 1), 12 + y);
      }
      ctx.globalAlpha = j ? level * .42 : .68 + .32 * level;
      ctx.lineWidth = j ? 1 : 1.65;
      ctx.stroke();
    }
    if (!still && (level || target)) frame = requestAnimationFrame(draw);
  }

  function clear() {
    cancelAnimationFrame(frame);
    frame = last = level = target = 0;
    wave.parentElement?.removeAttribute('data-voice-pill');
    wave.remove();
  }

  function update(state) {
    if (!state || state.detached || state.state === 'Asleep' || state.wake === 'phrase') {
      if (wave.parentElement) clear();
      return;
    }
    if (!wave.isConnected) {
      clear();
      const stop = document.querySelector('[data-testid="agent-card"] button[aria-label="Stop"]');
      const controls = stop?.parentElement;
      if (!controls?.querySelector('button[aria-label="Open the thread"]')) return;
      controls.querySelector('canvas[data-voice-wave]')?.remove();
      controls.setAttribute('data-voice-pill', '');
      wave.setAttribute('data-voice-wave', '');
      controls.insertBefore(wave, stop);
    }
    speaking = state.state === 'Speaking';
    const volume = speaking ? !state.muted && !state.paused && state.outputLevel
      : state.state === 'Listening' && !state.deafened && state.micLevel;
    target = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
    if (!frame && !document.hidden) frame = requestAnimationFrame(draw);
  }
  window.addEventListener('hydradesktop', e => update(e.detail));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clear();
    else update(window.hydraDesktop?.snapshot());
  });
})();
