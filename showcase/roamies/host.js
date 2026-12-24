// Tauri host bridge. The shell calls __roamiePtr(x, y) with the real cursor each frame and
// __roamieHost(msg) with messages from the sidekick's brain (the gg-agent sidecar).
// The page answers through set_hot (click-through; set_hit_rects on Linux), set_typing (keyboard focus) and sidecar_send.
// A no-op outside Tauri.
(() => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;
  const send = (msg) => invoke('sidecar_send', { msg }).catch(() => {});
  // An ask's question has played here to its end: only then does the sidecar open its take (principle 1).
  if (Roamie.voiceOut) Roamie.voiceOut.onPlayed = (id, mark) => send({ type: 'voice_played', id, mark });
  const typing = (on, focusChat = false) => invoke('set_typing', { on, focusChat }).catch(() => {});
  // Drawings (ink.js) talk to the sidecar (started, waits done, buttons, closed cards) and arm the shell's click watch.
  if (Roamie.ink) { Roamie.ink.send = send; Roamie.ink.invoke = (cmd, args) => invoke(cmd, args).catch(() => {}); }
  // The agents' corner (agent-home.js): Stop, Allow, file tiles and Open folder go to the sidecar.
  if (Roamie.agentHome) Roamie.agentHome.send = send;
  window.__roamieClick = (x, y) => Roamie.ink?.click(x, y);

  window.__roamieSafe = (s) => Roamie.setSafe?.(s);
  // macOS: the voice helper can draw the cursor-form sidekick while it just follows the cursor (agent.js nativeStep,
  // voice/buddy.swift). Not available (Windows, helper not running): the page keeps drawing it.
  let buddyOff = /Mac/.test(navigator.platform) ? 0 : Infinity;
  const buddyGone = (ms) => { buddyOff = performance.now() + ms; Roamie.buddy.onEvent?.({ state: 'gone' }); };
  Roamie.buddy = {
    onEvent: null,
    available: () => performance.now() > buddyOff,
    show: (msg) => invoke('buddy', { msg: { ...msg, on: true } }).then((ok) => { if (!ok) buddyGone(10000); }, () => buddyGone(60000)),
    hide: () => invoke('buddy', { msg: { on: false } }).catch(() => {}),
  };
  window.__roamieBuddy = (m) => { Roamie.wake?.(); Roamie.buddy.onEvent?.(m); };
  // handsBusy: Roamies is acting in another app (it may take the real cursor), so clicks always go through.
  let hot = null, cursor = null, handsBusy = false;
  // Who is acting in an app right now: 'chat' and each background agent by id. A set, not a count, so an agent that
  // is stopped mid-act (its parent says so) or a sidecar restart (hands_reset) can't leave the overlay stuck.
  const handsOn = new Set();
  Object.defineProperty(Roamie, 'handsBusy', { get: () => handsBusy, configurable: true });
  // Linux ("x11" or "wayland", set by the shell): clicks are let through by region instead (below).
  const LINUX = !!window.ROAMIE_LINUX;
  const setHot = (h) => { if (!LINUX && h !== hot) { hot = h; invoke('set_hot', { hot: h }).catch(() => { hot = null; }); } };
  window.__roamiePtr = (x, y, t, reset) => {
    if (!window.Roamie?.ptr) return;
    cursor = [x, y];
    Roamie.ink?.ptr(x, y);
    Roamie.askBar?.ptr(x, y);
    const h = Roamie.ptr(x, y, t, reset);
    setHot(h && !handsBusy && !Roamie.game);
  };
  // The shell only sends the cursor when it moves, but what's under a resting cursor can change (an Allow button
  // grows into place there while a reply is spoken): look again a few times a second, or a click on it goes to the
  // app below until the mouse moves. Linux sends its click areas on a timer of its own (below).
  if (!LINUX) setInterval(() => { if (cursor && window.Roamie?.ptr) setHot(Roamie.ptr(cursor[0], cursor[1]) && !handsBusy && !Roamie.game); }, 120);
  // macOS: a fullscreen game is in front (fullscreen.rs). It holds the cursor, so every click is its own and the
  // Sidekick stops following the cursor (agent.js).
  window.__roamieGame = (on) => { if (!window.Roamie) return; Roamie.game = !!on; if (on) setHot(false); };

  // Linux: click-through by region. On Wayland the cursor can't be followed over other apps, so instead of flipping
  // the whole window as the cursor comes and goes, the page says which rectangles take clicks (the Roamie, its
  // bubbles, cards and buttons) and the shell makes them the window's input shape. X11 sessions work the same way.
  if (LINUX) {
    let sent = '', sentAt = 0;
    setInterval(() => {
      if (!window.Roamie?.hitTest) return;
      const rects = [];
      const grown = (r) => rects.push(Math.floor(r[0]) - 8, Math.floor(r[1]) - 8, Math.ceil(r[2]) + 16, Math.ceil(r[3]) + 16);
      for (const r of Roamie.inkRects?.() ?? []) grown(r);
      const card = Roamie.panelRect?.();
      if (card) grown(card);
      const bar = Roamie.askBarRect?.();
      if (bar) grown(bar);
      for (const r of Roamie.homeRects?.() ?? []) grown(r);
      const capsule = Roamie.notchTakes?.() ? Roamie.notchRect?.() : null;
      if (capsule) grown(capsule);
      // Sampled a little past the canvas: hit areas can reach beyond what's drawn.
      const box = Roamie.hitBox();
      if (box) rects.push(...Roamie.hitRects(Roamie.hitTest, [box[0] - 48, box[1] - 48, box[2] + 96, box[3] + 96]));
      const key = rects.join(','), now = performance.now();
      // Sent when it changes, and again every couple of seconds in case the window's shape was reset under it.
      if (key === sent && now - sentAt < 2000) return;
      sent = key; sentAt = now;
      invoke('set_hit_rects', { rects }).catch(() => { sent = ''; });
    }, 120);
  }

  let agent = null;
  const getAgent = () => (agent ??= Roamie.tiles?.find((t) => t.creature?.agent)?.creature.agent ?? null);

  // ---------- typing: an input bubble, or the field beside the cursor ----------
  // The bubble (API keys, Allow/Decline, the area follow-up): a real (invisible) input collects keys, so paste, IME
  // and key repeat all just work. Type to ask (m.bar) shows its own field beside the cursor instead (ask-bar.js).
  const field = document.createElement('input');
  Object.assign(field.style, { position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' });
  // Its name is its look's (the sidecar's LOOKS).
  const NAMES = { hydra: 'Hydra' };
  field.setAttribute('aria-label', 'Message for Hydra');
  field.autocomplete = 'off'; field.spellcheck = false;
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(field));
  if (document.body) document.body.appendChild(field);

  let ask = null;
  const bar = Roamie.askBar;
  const focusField = () => { typing(true); setTimeout(() => (ask?.bar ? bar.focus() : field.focus()), 30); ask?.h.focus(true); };
  // Enter sends and Esc closes, in the bubble's hidden input and in the field (where Shift+Enter adds a line).
  const askKey = (e, text, lines = false) => {
    if (e.key === 'Enter' && !e.isComposing && !(lines && e.shiftKey)) { e.preventDefault(); finishAsk(text); }
    else if (e.key === 'Escape') { e.preventDefault(); finishAsk(null); }
  };
  const finishAsk = (text, focusChat = false) => {
    if (!ask) return;
    const { id, h, label } = ask;
    const ask0 = ask;
    ask = null;
    if (label != null) field.setAttribute('aria-label', label);
    field.blur(); field.value = '';
    typing(false, focusChat);
    h.close();
    if (id) send({ type: 'answer', id, text });
    // A typed request: the capsule comes out now, not when the brain gets round to starting the turn.
    if (id && text && ask0?.bar && notchOn()) N().begin();
  };
  const pasteInChat = /Mac/.test(navigator.platform) ? async (files, cancelled) => {
    const target = ask;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const packet = (type, payload = {}) => invoke('chat_paste', { packet: { id, type, ...payload } });
    const deadline = Date.now() + 25_000;
    let cancel, timeout;
    const abort = new Promise((_, reject) => {
      cancel = () => reject(Error('Chat paste expired'));
      timeout = setTimeout(cancel, 25_000);
      cancelled.addEventListener('abort', cancel, { once: true });
    });
    const send = async (type, payload) => {
      if (cancelled.aborted || Date.now() >= deadline) throw new Error('Chat paste expired');
      const result = await Promise.race([packet(type, payload), abort]);
      if (type === 'begin' ? !Array.isArray(result) : result !== true) throw new Error('Chat paste unavailable');
      return result;
    };
    const chunk = 256 * 1024;
    try {
      const manifest = files.slice(0, 50).map(({ name, type: mime, size }) => ({ name, mime, size }));
      const approved = await send('begin', { files: manifest, total: files.length });
      if (approved.some((index, i) => !Number.isInteger(index) || index < 0 || index >= manifest.length || (i > 0 && index <= approved[i - 1]))) {
        throw new Error('Invalid chat paste response');
      }
      for (const file of approved) {
        const source = files[file];
        for (let offset = 0; offset < source.size; offset += chunk) {
          if (cancelled.aborted) return;
          const bytes = new Uint8Array(await source.slice(offset, offset + chunk).arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
          await send('chunk', { file, offset, bytes: btoa(binary) });
        }
      }
      await send('finish', { caption: bar.holdCaption() });
      await send('show');
      if (!cancelled.aborted && ask === target) finishAsk(null, true);
    } finally {
      clearTimeout(timeout);
      cancelled.removeEventListener('abort', cancel);
      void packet('cancel').catch(() => {});
    }
  } : undefined;
  const openAsk = (m) => {
    const a = getAgent();
    if (!a) return;
    if (ask) finishAsk(null);
    if (m.bar && bar && !m.mask && !m.choices) {
      // What it's saying stays up while you type: only what's sent interrupts it.
      ask = { id: m.id, bar: true, h: { close: () => bar.close(), focus() {} }, choices: null, sel: -1, label: null };
      bar.open({
        placeholder: m.prompt || m.placeholder || '', value: m.value || '', label: field.getAttribute('aria-label'), cursor,
        onKey: (e) => askKey(e, bar.value, true), onPress: focusField, onLeft: () => finishAsk(null), onMedia: pasteInChat,
      });
      focusField();
      return;
    }
    endTalk();
    field.value = '';
    field.type = m.mask ? 'password' : 'text';
    // The question goes in the placeholder, so the bubble reads "Paste your API key…" until you type.
    const question = m.prompt || m.placeholder || '';
    // A yes/no: Allow answers yes, any other button no. The field only takes keys then (Y, N, Tab, arrows, Enter).
    const choices = Array.isArray(m.choices) && m.choices.length ? m.choices.map(String) : null;
    const h = capR() && choices && !m.mask
      ? N().prompt(question, choices, (i) => finishAsk(i === 0 ? 'yes' : null))
      : a.prompt({ placeholder: question, mask: m.mask, onPress: focusField, choices, onChoose: (i) => finishAsk(i === 0 ? 'yes' : null) });
    ask = { id: m.id, h, choices, sel: -1, label: null };
    if (choices) { ask.label = field.getAttribute('aria-label'); field.setAttribute('aria-label', `${question} Press Y to allow or N to decline.`); }
    focusField();
  };
  // The bubble draws the caret where the field has it, so moving back to fix a word shows where typing goes.
  const syncField = () => ask && !ask.bar && !ask.choices && ask.h.set(field.value, field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd);
  field.addEventListener('input', syncField);
  field.addEventListener('select', syncField);
  field.addEventListener('keyup', syncField);
  field.addEventListener('keydown', (e) => {
    if (!ask || ask.bar) return;
    if (ask.choices) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      e.preventDefault();
      const n = ask.choices.length, key = e.key.toLowerCase();
      if (key === 'y') finishAsk('yes');
      else if (key === 'n' || key === 'escape') finishAsk(null);
      else if (key === 'tab' || key === 'arrowright' || key === 'arrowleft') {
        const back = key === 'arrowleft' || (key === 'tab' && e.shiftKey);
        ask.sel = ask.sel < 0 ? (back ? n - 1 : 0) : (ask.sel + (back ? n - 1 : 1)) % n;
        ask.h.select(ask.sel);
      } else if ((key === 'enter' || key === ' ') && ask.sel >= 0) finishAsk(ask.sel === 0 ? 'yes' : null);
      return;
    }
    setTimeout(syncField, 0); // arrows, Home and End move the caret without an input event
    askKey(e, field.value);
  });
  field.addEventListener('blur', () => ask?.h.focus(false));

  // ---------- agent events -> body language ----------
  let speech = null, thought = null, nextMood = null, listen = null, heard = null, responding = false;
  let localTurnId = null;
  // waveTurn: a spoken question whose "thinking" shows as dots beside the cursor (macOS), so the Sidekick
  // shows no thought cloud of its own. research: this turn's answer broke down into points, so it goes on the card.
  let hearing = false; // a voice take is open (the mic is on), so Esc can cancel it
  // toolsRan: this request did something (a tool ran), so its end is a finished task: one 'done' chime, not one per tool.
  // Never after a spoken request: Hydra's own voice is the end of that one.
  let toolsRan = false, talked = false;
  let waveTurn = false, research = false, heardText = false, spoken = '', fromWeb = false, listenTake = 0;
  // agentish: they asked for an agent, so the agents' corner hatches one instead of the thought cloud.
  let agentish = false;
  // An answer that turns into points (or cites sources) reads better on the card than in a bubble.
  const LISTY = /\n\s*(?:[-*•]|\d+[.)])\s+\S|\n\s*sources?\s*:/i;
  const panel = () => {
    const p = Roamie.panel;
    if (p && !p.onLink) p.onLink = (url) => send({ type: 'open_link', url });
    return p;
  };
  // The card opens just past the cursor and the Sidekick beside it.
  const near = () => (cursor ? { cursor, buddy: getAgent()?.pos } : null);
  const webStatus = (anim) => (anim.variant === 'fetch' && anim.detail ? `Reading ${anim.detail}` : 'Searching the web');
  const jobs = [];
  let current = null;
  const MOODS = { hype: 'happy', wave: 'happy', upset: 'annoyed', remind: 'concerned', motivate: 'determined' };
  // Notch mode (notch.js): the turn plays in the capsule at the notch instead of beside the cursor.
  const notchOn = () => !!Roamie.notch?.enabled;
  // One place per setting: in notch mode everything (state and replies) is in the capsule.
  const capR = notchOn;
  const N = () => Roamie.notch;
  if (Roamie.notch) Roamie.notch._busy = () => responding;
  const toolWords = (anim) => {
    if (anim.tool === 'web') return webStatus(anim);
    const w = [anim.label, anim.detail].filter(Boolean).join(' ');
    return w ? w[0].toUpperCase() + w.slice(1) : 'Working';
  };
  const endTalk = () => { speech?.end(); thought?.end(); speech = thought = null; };
  // Auto-listen: a spoken question answered with a question. Once the bubble has typed it out and the voice has said
  // it, and a short pause, the mic opens hands-free. Anything the user does first drops it.
  let autoListen = null;
  const dropAutoListen = () => { if (autoListen) { clearInterval(autoListen.t); autoListen = null; } };
  function waitThenListen(l) {
    dropAutoListen();
    const t0 = Date.now(), me = { quietAt: 0 };
    me.t = setInterval(() => {
      if (autoListen !== me) return;
      if (Date.now() - t0 > 90_000 || ask) return dropAutoListen();
      const done = (l.continuous || !getAgent()?.typing()) && (Roamie.voiceOut ? Roamie.voiceOut.finished(l.speech) : true);
      if (!done) { me.quietAt = 0; return; }
      me.quietAt ||= Date.now();
      if (!l.continuous && Date.now() - me.quietAt < 400) return;
      dropAutoListen();
      send({ type: 'auto_listen', turn: l.turn });
    }, 100);
    autoListen = me;
  }

  // Wake word: once a reply has been typed out and said, the sidecar may listen for "Hey Roamies" again.
  let saidWatch = null;
  function reportSaid(rid) {
    clearInterval(saidWatch);
    const t0 = Date.now();
    saidWatch = setInterval(() => {
      const done = !getAgent()?.typing() && (Roamie.voiceOut ? Roamie.voiceOut.finished(rid) : true);
      if (!done && Date.now() - t0 < 90_000) return;
      clearInterval(saidWatch); saidWatch = null;
      send({ type: 'reply_said' });
    }, 200);
  }

  async function playTools() {
    if (current) return;
    while (jobs.length) {
      // Falling behind (lots of quick parallel calls): skip ones that already finished.
      while (jobs.length > 2 && jobs[0].result !== undefined) jobs.shift();
      const job = jobs.shift(), a = getAgent();
      if (!a) break;
      current = job;
      job.h = a.tool(job.anim.tool, { variant: job.anim.variant, label: job.anim.label, detail: job.anim.detail, live: true, rect: job.target, rectName: job.targetName });
      if (job.image) job.h.state.image = job.image;
      if (job.result !== undefined) job.h.done(!job.result);
      await job.h.closed;
      current = null;
    }
    // Every queued tool has finished but the turn is still going: keep a quiet thinking tag up until the next thing.
    if (responding && !notchOn() && !speech && !thought && !listen?.open && !research && !agentish && !Roamie.ink?.playing) {
      thought = getAgent()?.think('', { stream: true, quiet: true }) ?? null;
    }
  }
  const settle = (id, isError) => {
    const job = current?.id === id ? current : jobs.find((j) => j.id === id);
    if (!job) return;
    job.result = isError;
    job.h?.done(!isError);
  };

  // While a drawing plays, the rest of the answer (its last line, the end of the turn) waits for it, so the reply's
  // bubble doesn't ride along on the drawing cursor. Drawings themselves, and a new request or an error, never wait.
  let deferred = null;
  const PASS = new Set(['draw', 'ink_clear', 'ink_stop', 'ink_saved', 'start', 'error', 'tool_target', 'tool_image', 'list_items']);
  function onAgent(e) {
    if (e.type === 'start' || e.type === 'error') flushDeferred();
    // Notch mode: the words and the end of the turn go to the capsule, never held behind a drawing.
    if (capR() && (e.type === 'text' || e.type === 'done') && !deferred) { agentEvent(e); return; }
    if (deferred && !PASS.has(e.type)) { deferred.push(e); return; }
    if (!PASS.has(e.type) && ['text', 'done', 'emote', 'trail'].includes(e.type) && Roamie.ink?.playing) {
      deferred = [e];
      // Never held for good, even if a drawing gets stuck.
      Promise.race([Roamie.ink.whenIdle(), new Promise((r) => setTimeout(r, 150_000))]).then(flushDeferred);
      return;
    }
    agentEvent(e);
  }
  function flushDeferred() { const q = deferred; deferred = null; for (const e of q ?? []) agentEvent(e); }
  function agentEvent(e) {
    const a = getAgent();
    if (!a) return;
    Roamie.hydra?.agentEvent(e);
    switch (e.type) {
      case 'start':
        dropAutoListen();
        // A new request: no tool of an earlier one is still running, whatever was missed (a cut-off call). Its tag
        // ends instead of staying up, with this request's tags queued behind it.
        for (const j of [current, ...jobs]) if (j && j.result === undefined) { j.result = false; j.h?.done(true); }
        // Nor is it still working in another app, even if that work's end was missed.
        a.hand?.end();
        responding = true;
        toolsRan = false;
        talked = !!e.said;
        a.working?.(true);
        Roamie.voiceOut?.warm?.();
        heard = null;
        research = false; fromWeb = false; spoken = '';
        agentish = !!e.agentish;
        if (agentish) {
          const p = a.visible ? [a.pos.x, a.pos.y - a.pos.r - 28] : cursor ? [cursor[0] + 30, cursor[1] + 26] : [innerWidth / 2, innerHeight / 3];
          Roamie.agentHome?.hatch(p);
        } else if (notchOn()) N().begin();
        else if (!listen?.open && !waveTurn) thought = a.think('', { stream: true });
        break;
      case 'thinking':
        if (notchOn()) { if (!research && !agentish) N().think(e.text); break; }
        if (speech || listen?.open || research || agentish || (waveTurn && !a.visible)) break;
        if (!thought) thought = a.think('', { stream: true, quiet: true });
        thought.append(e.text);
        break;
      case 'withdraw_text': {
        const keep = spoken.slice(0, -e.length);
        if (research) panel()?.close();
        research = false;
        if (speech) { speech.end(); a.hush(); speech = null; }
        if (notchOn()) N().reset();
        spoken = '';
        if (keep) agentEvent({ type: 'text', text: keep });
        break;
      }
      case 'text': {
        if (listen?.open) break;
        if (research) {
          if (research === 'looking') { research = 'writing'; panel()?.status('Writing it up'); }
          panel()?.append(e.text);
          break;
        }
        if (capR()) {
          // An answer that turns into points moves to the card, as it does from the bubble.
          if (LISTY.test(spoken + e.text)) {
            const so = (spoken + e.text).replace(/^\s+/, '');
            spoken = ''; research = 'writing';
            N().reset(); N().tool('Writing it up');
            panel()?.open({ status: 'Writing it up', near: near() }).append(so);
            break;
          }
          nextMood = null;
          spoken += e.text;
          N().text(e.text);
          break;
        }
        if (speech && LISTY.test(spoken + e.text)) {
          // Move what's been said so far onto the card and carry on there.
          const so = (spoken + e.text).replace(/^\s+/, '');
          speech.end(); a.hush(); speech = null; spoken = '';
          research = 'writing';
          panel()?.open({ status: 'Writing it up', near: near() }).append(so);
          break;
        }
        let text = e.text;
        if (!speech) {
          // A fresh bubble never starts with the space that joins a follow-up turn.
          text = text.replace(/^\s+/, '');
          if (!text) break;
          // say() morphs an open thought cloud into the speech bubble, so drop the thought handle.
          thought = null;
          speech = a.say('', { stream: true, mood: nextMood });
          nextMood = null;
        }
        speech.append(text);
        spoken += text;
        break;
      }
      case 'tool':
        if (listen?.open) break;
        // Tools with nothing to show (listing commitments) don't interrupt the bubble, nor earn the end's chime.
        if (!e.anim) break;
        toolsRan = true; // a tool visual shows (the notch's line or the task tag), so the end chimes once
        if (notchOn()) {
          if (e.anim.tool === 'web') { fromWeb = true; if (research) { research = 'looking'; panel()?.status(webStatus(e.anim)); break; } }
          N().tool(toolWords(e.anim));
          break;
        }
        endTalk();
        // The web: just the task tag ("searching the web"), and the answer is said in the bubble. The card is for an
        // answer that breaks down into points (LISTY), not every lookup; one already open this turn says what it checks.
        if (e.anim.tool === 'web') {
          fromWeb = true;
          if (research) { research = 'looking'; panel()?.status(webStatus(e.anim)); break; }
        }
        jobs.push({ id: e.id, anim: e.anim }); playTools();
        break;
      case 'tool_end':
        settle(e.id, e.isError);
        break;
      // A drawing's next segment (beats with their places already on screen), or clearing what's drawn.
      case 'draw':
        endTalk();
        if (notchOn()) N().yieldTo('Showing you');
        Roamie.ink?.play(e);
        break;
      case 'ink_clear': Roamie.ink?.clear(e); break;
      // Stop: playing ends, the drawing stays. Saved: these parts are in the owner's Notes (or will be).
      case 'ink_stop': Roamie.ink?.halt?.(); break;
      case 'ink_saved': Roamie.ink?.saved?.(e); break;
      // A drawn list's items after the user added or edited one on the card.
      case 'list_items': Roamie.ink?.listItems?.(e.part, e.items); break;
      case 'tool_target': {
        // The real window being captured, in global screen points → this overlay's coordinates.
        const job = current?.id === e.id ? current : jobs.find((j) => j.id === e.id);
        if (!job || !e.window?.bounds) break;
        const [x, y, w, h] = e.window.bounds, o = Roamie.origin ?? { x: 0, y: 0 };
        const rect = [x - o.x, y - o.y, x - o.x + w, y - o.y + h];
        job.target = rect; job.targetName = e.window.app;
        job.h?.target(rect, e.window.app);
        break;
      }
      case 'tool_image': {
        // The shot it actually took: the screenshot prints it into its frame and onto the photo it carries back.
        const job = current?.id === e.id ? current : jobs.find((j) => j.id === e.id);
        if (!job || !e.src) break;
        const img = new Image();
        img.onload = () => { job.image = img; if (job.h?.state) job.h.state.image = img; };
        img.src = e.src;
        break;
      }
      // The parts of a "do this, then that" request, ticking off.
      case 'trail': a.cards?.trail(e); break;
      case 'emote':
        nextMood = MOODS[e.action] ?? null;
        if (!capR()) a.act(e.action);
        break;
      case 'done':
        responding = false;
        if (toolsRan && !talked && !e.stopped) Roamie.sfx?.play('done');
        toolsRan = false;
        a.working?.(false);
        if (agentish) { agentish = false; Roamie.agentHome?.hatchOff(); }
        if (research) panel()?.end(fromWeb ? 'From the web' : 'Answer');
        research = waveTurn = false;
        endTalk();
        // A request that did something can be rated: Good or Wrong under the reply (the sidecar learns from it).
        if (notchOn()) N().done({ speech: e.speech, ...(e.rate ? { rate: (good) => send({ type: 'feedback', good }) } : {}) });
        if (e.listen) waitThenListen(e.listen);
        reportSaid(e.speech);
        break;
      case 'error':
        if (e.listen) waitThenListen(e.listen); else dropAutoListen();
        responding = false;
        toolsRan = false;
        a.working?.(false);
        if (agentish) { agentish = false; Roamie.agentHome?.hatchOff(); }
        if (research) panel()?.fail(e.message);
        research = waveTurn = false;
        endTalk();
        reportSaid(e.speech);
        for (const j of [current, ...jobs]) if (j && j.result === undefined) settle(j.id, true);
        if (capR()) N().fail(e.message);
        else if (notchOn()) N().close();
        else a.say(e.message, { mood: 'concerned' });
        break;
    }
  }

  // ---------- voice (⌃⌥) ----------
  // ---------- the bridge to the main window: the web app's orb mirrors this one (hydra.rs, docs/BRIDGE.md) ----------
  const ORB_PX = { small: 40, default: 48, large: 64 };
  // Attached (the default): the orb lives in the Hydra window (the web app draws it from the bridge), so none floats
  // on the desktop. Detached: the docked desktop orb. The sidecar says which (orb_mode); drawings still use this layer.
  if (Roamie.orbAttached == null) Roamie.orbAttached = true;
  let liveCall = false, micLevel = 0, hearing2 = false, orbSent = '', orbAt = 0, wakePhrase = false;
  // wake (docs/BRIDGE.md): 'phrase' while awake and idle with only the key phrase listening (no take is open, so
  // nothing said is answered until "Hey Hydra"); 'off' in a real take, thinking, speaking, asleep or with the phrase off.
  function orbNow() {
    const speaking = !!Roamie.voiceOut?.playing(), out = speaking ? Roamie.voiceOut.level() : 0;
    // A password field has the keyboard: the microphone pauses, and the orb holds still and pale as it does asleep.
    if (Roamie.asleep !== false || Roamie.soundHeld) return { state: 'Asleep', wake: 'off', micLevel: 0, outputLevel: 0, detached: !Roamie.orbAttached };
    const state = speaking ? 'Speaking' : hearing2 ? 'Listening' : responding ? 'Thinking' : 'Listening';
    const wake = wakePhrase && !liveCall && !speaking && !hearing2 && !responding ? 'phrase' : 'off';
    return { state, wake, micLevel: (hearing2 || liveCall) && !speaking ? micLevel : 0, outputLevel: out, detached: !Roamie.orbAttached };
  }
  function pushOrb(force = false, drainedPlayback = null) {
    if (Roamie.asleep === undefined) return;
    const o = orbNow(), key = `${o.state}|${o.wake}|${o.micLevel.toFixed(2)}|${o.outputLevel.toFixed(2)}|${o.detached}`, now = performance.now();
    const playback = Roamie.voiceOut?.interruptionAudio?.() ?? null;
    if (!playback && !force && key === orbSent && now - orbAt < 2000) return;
    orbSent = playback ? '' : key; orbAt = now;
    invoke('orb_state', { msg: o, playback, drainedPlayback }).catch(() => {});
  }
  if (Roamie.voiceOut) Roamie.voiceOut.onInterrupted = (drainedPlayback) => pushOrb(true, drainedPlayback);
  setInterval(pushOrb, 66);
  // The overlay's pointer handler recognizes a tap. Asleep it wakes Hydra; awake it opens or sends a take.
  Roamie.orbTap = () => {
    send(Roamie.asleep ? { type: 'agent_power', on: true, from: 'orb' } : { type: 'orb_listen', from: 'orb' });
  };
  // Dragged out of the Hydra window (docs/BRIDGE.md detach { x, y, dragging }): the orb comes out under the cursor and
  // rides it; the shell calls this when the button is let go (main.rs ORB_DRAG), and it settles there.
  window.__roamieOrbDrop = (x, y, reattach, size) => {
    // A screen move can queue the drag start. Keep its release in that same order.
    if (held) { held.q.push({ kind: 'orb_drop', x, y, reattach, size }); return; }
    if (!Roamie.orbDrag) return;
    Roamie.orbDrag = false;
    const a = getAgent();
    if (reattach) { a?.cancelCarry(); return; }
    // Older shells send no coordinates. The last cursor message is still fresher than the last drawn frame.
    const point = Number.isFinite(x) && Number.isFinite(y) ? [x, y] : cursor;
    if (point) a?.drop?.(...(size ? [...point, size] : point));
    else a?.carry?.(false);
    if (a && !a.visible && !Roamie.orbAttached) a.show();
  };
  // Right-click on the floating orb: offer to attach it to the Hydra window.
  document.addEventListener('contextmenu', (e) => {
    const a = getAgent();
    if (Roamie.orbAttached || !a?.visible || !a.pos || Math.hypot(e.clientX - a.pos.x, e.clientY - a.pos.y) > a.pos.r * 1.2) return;
    e.preventDefault();
    send({ type: 'menu', id: 'orb:offer' });
  }, true);

  function onVoice(m) {
    Roamie.hydra?.voiceEvent(m);
    if (m.type === 'state') hearing2 = m.state === 'listening';
    // Windows: the pen trail while the talk keys are held (pen.js).
    if (m.type === 'ink') { Roamie.pen?.(m); return; }
    const a = getAgent();
    if (!a) return;
    if ((m.type === 'state' && m.state !== 'listening') || m.type === 'final') hearing = false;
    if (m.type === 'state' && m.state === 'listening') {
      hearing = true;
      // Do not drop the follow-up window here. An interrupt is itself a take, and cancelling the window
      // made the owner say the wake phrase again once that take ended.
      // A yes/no stays open: the take may be its spoken answer (the sidecar closes it when it is). Anything else closes.
      if (ask && !ask.choices) finishAsk(null);
      endTalk();
      heard = null;
      panel()?.close();
      listenTake++;
      // Notch mode: the capsule listens (the cursor pill is switched off then, voice/wave.swift).
      if (notchOn()) {
        waveTurn = false;
        thought?.end(); thought = null;
        if (a.visible) a.hide();
        if (!ask?.choices) N().listen(); // a yes/no waiting keeps its question in the capsule // the listen chime plays in the voice helper (cue.swift)
        return;
      }
      // macOS: the listening shows as voice bars beside the cursor, so the sidekick steps away until it answers.
      if (m.wave) {
        waveTurn = true;
        thought?.end(); thought = null;
        if (a.visible) a.hide();
        return;
      }
      listen = a.listen({ placeholder: m.mode === 'handsfree' ? 'Listening… tap again to send' : 'Listening…' });
    } else if (m.type === 'partial') { listen?.set(m.text); if (notchOn()) N().heard(m.text); }
    else if (m.type === 'level') { micLevel = Number(m.v) || 0; listen?.level(m.v); if (notchOn()) N().level(m.v); }
    else if (m.type === 'state' && m.state === 'processing') listen?.processing();
    else if (m.type === 'final') {
      heardText = true;
      if (notchOn()) { N().heard(m.text); N().think(); }
      // Keep what was heard on screen until the agent starts thinking.
      if (listen) { listen.set(m.text).processing(); heard = listen; listen = null; }
    } else if (m.type === 'state' && m.state === 'idle') {
      // Nothing was heard (or it was cancelled): no answer is coming for that talk.
      if (m.cancelled || !heardText) { waveTurn = false; if (notchOn() && !responding && !ask) N().close(); }
      // Heard, but no turn ever started (or it never ended): don't leave 'Thinking' up for good.
      // Only for this take: a newer one (talking again within the 20 s) keeps its capsule.
      else if (notchOn()) { const take = listenTake; setTimeout(() => { if (take === listenTake && !responding && !ask && Roamie.notch?.active) N().close(); }, 20000); }
      heardText = false;
      listen?.close(); listen = null;
      if (m.pairingReset) { heard?.close(); heard = null; if (notchOn()) N().heard(''); }
      else if (heard) { const h = heard; setTimeout(() => { if (heard === h) { h.close(); heard = null; } }, 4000); }
    }
  }

  // Moved to the screen the cursor is on: drop the sidekick from its old spot and hold messages until
  // the page has its new size and the cursor's new position, so it appears right beside the cursor.
  let held = null;
  const flush = () => {
    if (!held) return;
    const q = held.q; clearTimeout(held.t); held = null;
    dispatchEvent(new Event('resize')); // the screen's scale may differ even when its size doesn't
    for (const m of q) window.__roamieHost(m);
  };
  window.__roamieMoved = (carrying = false) => {
    dropAutoListen();
    const a = getAgent();
    if (ask) finishAsk(null);
    endTalk(); listen?.close(); listen = null;
    if (a?.visible && !carrying) a.hide({ instant: true });
    Roamie.notch?.close();
    Roamie.ink?.moved?.(); // drawings stay with the screen they were drawn on
    if (held) return;
    held = { q: [], t: setTimeout(flush, 150) };
    addEventListener('resize', () => requestAnimationFrame(() => requestAnimationFrame(flush)), { once: true });
  };

  window.__roamieHost = (m) => {
    Roamie.wake?.(); // the frame loop naps while the sidekick is hidden
    if (m.kind === 'speech') { Roamie.voiceOut?.handle(m); return; } // plays on, even while it changes screens
    if (m.kind === 'voice_pause') { Roamie.voiceOut?.pause?.(m.on); return; }
    // The Mac's voice helper plays Hydra's voice (W5 contract 6): here it only keeps time, silently.
    if (m.kind === 'voice_native') { Roamie.voiceOut?.setNative?.(m.on); return; }
    if (m.kind === 'volume') { Roamie.voiceOut?.setVolume(m.speechV ?? m.v); if (Roamie.sfx) Roamie.sfx.volume = m.v; return; }
    if (m.kind === 'local_turn_stop') { localTurnId = Number.isSafeInteger(m.id) && m.id > 0 ? m.id : null; syncEscWatch(); return; }
    // Its chimes play once: only in the overlay that holds Hydra (every overlay gets these messages).
    if (m.kind === 'power') { Roamie.asleep = !!m.asleep; if (m.asleep && m.sound && getAgent()) Roamie.sfx?.play('sleep');
      if (m.asleep) Roamie.hydra?.sleep();
      pushOrb(true);
      return;
    }
    if (held) {
      // This Escape belongs to the request that was current before the move finished.
      held.q.push(m.kind === 'esc' && m.localTurnId === undefined ? { ...m, localTurnId } : m);
      return;
    }
    if (m.kind === 'notch') { if (Roamie.notch) { Roamie.notch.enabled = !!m.on; if (m.style) Roamie.notch.style = m.style; if (!m.on) Roamie.notch.close(); } return; }
    if (m.kind === 'sound') { if (Roamie.sfx) Roamie.sfx.enabled = m.on; return; }
    // Hydra asleep (5 minutes without talk, or the sleep word) or awake: the orb holds still and pale while asleep.
    if (m.kind === 'orb_mode') {
      Roamie.orbAttached = !m.detached;
      if (Roamie.orbAttached) window.__roamieOrbDrop(undefined, undefined, true);
      pushOrb(true);
      return;
    }
    if (m.kind === 'voice' && m.type === 'session') {
      liveCall = m.on === true;
      micLevel = 0;
      pushOrb(true);
      return;
    }
    if (m.kind === 'voice' && m.type === 'held') { Roamie.soundHeld = m.on === true; pushOrb(true); return; }
    if (m.kind === 'wake_phrase') { wakePhrase = !!m.on; pushOrb(true); return; }
    // Woken by a double clap or the key phrase (E4): the orb's 900 ms wake burst (hydra.js). The wake chime plays in the
    // voice helper (cue.swift), so it is never muted.
    if (m.kind === 'woke') { Roamie.wokeAt = performance.now(); return; }
    // A spoken turn at work (E4): the orb's pending pulse keeps time with the helper's pending loop (it fades in at 0.6 s).
    if (m.kind === 'pending') { Roamie.pendingAt = m.on ? performance.now() + 600 : null; return; }
    if (m.kind === 'orb_drop') { window.__roamieOrbDrop(m.x, m.y, m.reattach, m.size); return; }
    if (m.kind === 'orb_drag') {
      const a = getAgent(), o = Roamie.origin ?? { x: 0, y: 0 };
      if (!a || Roamie.orbAttached) return;
      Roamie.orbDrag = true;
      const [x, y] = cursor ?? [m.x - o.x, m.y - o.y];
      if (!a.visible) a.show();
      a.carry?.(true, x, y);
      return;
    }
    // The orb's size (outer edge, px). It never changes form: the size is the setting.
    if (m.kind === 'size') { Roamie.orbPx = ORB_PX[m.size] ?? 48; for (const t of Roamie.tiles ?? []) t.creature.refit?.(); return; }
    if (m.kind === 'look') {
      for (const t of Roamie.tiles ?? []) t.creature.setLook?.(m.look);
      field.setAttribute('aria-label', 'Message for Hydra');
      if (Roamie.notch) { Roamie.notch.name = 'Hydra'; Roamie.notch.look = 'hydra'; }
      return;
    }
    if (!getAgent()) return;
    if (m.kind === 'agents') {
      // A launch flies out of the visible Roamie (or from the cursor); the hatch, when there is one, wins.
      const a = getAgent();
      Roamie.agentHome?.event(m.e, { from: a.visible ? [a.pos.x, a.pos.y] : cursor });
      return;
    }
    if (m.kind === 'hands_reset') { handsOn.clear(); handsBusy = false; return; }
    if (m.kind === 'hands') {
      // on/off: it is acting in another app. In between: where each step lands (global screen points) and when a
      // step takes the real cursor; the Sidekick hops there in its cursor form instead of chasing the cursor.
      const hand = getAgent().hand;
      if (m.step) {
        const [x, y, w, h] = m.step.bounds, o = Roamie.origin ?? { x: 0, y: 0 }, px = x + w / 2 - o.x, py = y + h / 2 - o.y;
        // A spot on another display isn't this overlay's to show.
        if (px >= 0 && py >= 0 && px <= innerWidth && py <= innerHeight) { hand?.begin(); hand?.at(px, py, { tap: !m.step.hover }); }
      } else if (m.borrow) hand?.begin();
      // Counted: the chat and background agents can each be acting; clicks go through until every one is done.
      else { const id = m.id ?? 'chat'; if (m.on) handsOn.add(id); else handsOn.delete(id); handsBusy = handsOn.size > 0; if (handsBusy) setHot(false); else hand?.end(); }
      return;
    }
    // Launch (and the relaunch after an update): the capsule says hi when it's on, else the Roamie waves by the cursor.
    if (m.kind === 'greet') { if (notchOn()) N().hello(); else getAgent().act('wave'); return; }
    if (m.kind === 'intro') { if (capR()) N().say(m.text); else getAgent().intro(m.x, m.text); return; }
    if (m.kind === 'esc') { if (m.localTurnId === undefined || m.localTurnId === localTurnId) onEsc(); return; }
    if (m.kind === 'summon') {
      // Hydra's orb stays docked and on screen: the shortcut only brings it back if it isn't there (never to the cursor).
      if (Roamie.hydra && !notchOn()) { const a = getAgent(); if (!a.visible) a.show({ summoned: true }); return; }
      // ⌃⌥S toggles; the menu's Show Sidekick only ever shows. With the capsule on, it's the capsule that comes out.
      if (notchOn()) {
        if (!N().active) N().hello();
        else if (!m.show) {
          if (responding || Roamie.voiceOut?.playing()) { send({ type: 'menu', id: 'stop', via: 'hide' }); Roamie.voiceOut?.stop(); }
          N().close();
        }
        return;
      }
      const a = getAgent();
      if (m.show || !a.visible) { if (a.show({ summoned: true })) a.act('wave'); }
      else {
        // Sent away mid-answer: it stops talking too, like Esc (#108).
        if (responding || Roamie.voiceOut?.playing()) { send({ type: 'menu', id: 'stop', via: 'hide' }); Roamie.voiceOut?.stop(); }
        a.hide();
      }
      return;
    }
    if (m.kind === 'say') { if (!ask || ask.bar) { if (capR()) N().say(m.text); else getAgent().say(m.text, { mood: m.mood ?? null }); } } // the field leaves the bubble free
    else if (m.kind === 'ask') openAsk(m);
    else if (m.kind === 'cancel_ask') { if (ask?.id === m.id) { ask.id = null; finishAsk(null); } }
    else if (m.kind === 'agent') onAgent(m.e);
    else if (m.kind === 'voice') onVoice(m);
    else if (m.kind === 'list') Roamie.ink?.reminders(m);
    else if (m.kind === 'front_window') Roamie.sidebar?.front(m);
  };

  // ---------- Esc ----------
  // While it's on screen, Esc stops an answer (and the voice), or sends it away when it's idle. The shell holds a
  // global Esc only meanwhile (other apps don't get Esc while it does), so this overlay says when it's up.
  // A drawing counts while it plays and a short while after (ink.js ESC_REST): it stays until it's closed, by Esc then
  // or later by its × or the Clear chip, so a card left up never takes Esc from other apps. Pinned cards don't count. The reminders card does while it shows (it goes by itself in a few seconds).
  // A voice turn counts too: on macOS the sidekick steps away while the mic is on and until the answer shows.
  const up = () => localTurnId !== null || !!(getAgent()?.visible || Roamie.notch?.active || ask || Roamie.panel?.isOpen || Roamie.ink?.holding || Roamie.ink?.reminding || hearing || waveTurn || Roamie.voiceOut?.playing());
  function onEsc() {
    dropAutoListen();
    const a = getAgent();
    if ((!a && localTurnId === null) || !up()) return;
    if (ask) { finishAsk(null); return; }
    if (hearing || localTurnId !== null || responding || Roamie.voiceOut?.playing()) {
      hearing = false;
      send({ type: 'menu', id: 'stop', via: 'esc', ...(localTurnId !== null ? { localTurnId } : {}) });
      Roamie.voiceOut?.stop();
      return;
    }
    // A drawing playing or just drawn (ink.js ESC_REST): Esc takes it all away (and the sidecar forgets its parts).
    // Not one left up for a while: in Hydra mode the docked agent keeps Esc held, and an Esc meant for another app
    // (closing its dialog) must not wipe the drawings (review r3).
    if (Roamie.ink?.holding) { Roamie.ink.clear({ all: true }); send({ type: 'ink_cleared' }); return; }
    if (Roamie.panel?.isOpen) Roamie.panel.close();
    endTalk(); listen?.close(); listen = null;
    Roamie.notch?.close();
    if (a.visible) a.hide();
  }
  let escUp = null;
  function syncEscWatch() {
    const on = up();
    if (on !== escUp) { escUp = on; invoke('esc_watch', { on }).catch(() => { escUp = null; }); }
  }
  setInterval(syncEscWatch, 150);

  // Start hidden in auto mode and tell the brain we're listening. It replies with the sound setting,
  // and a greeting wave unless the setup guide is about to open.
  const ready = () => {
    const a = getAgent();
    if (!a) return setTimeout(ready, 150);
    // Hydra: always on screen, docked (agent.js DOCKED); no hiding when idle.
    if (Roamie.hydra) a.show(); else { a.setAuto(true); a.hide({ instant: true }); }
    send({ type: 'ui_ready' });
  };
  ready();
})();
