// Desktop build 4 E4, sounds and the wake look (owner: "And the sound effects sometimes play randomly and it didn't play
// when I triggered the orb for listening"; "when I clap or say hey hydra there should be a sound effect that plays and
// the orb should change texture or color"; "when I wake hydra up from sleep it should go into listenting for my
// commands"; the pending experience; "I should be able to drag the orb and that automatically detaches it"). By
// behavior where the code can run here (the wake flow and orb taps on stubs, the progress cadence on a fake clock, the
// orb's drawing, the pending sound file), source checks for the wiring. The voice helper's own checks are its
// --test-cue; the bridge's are hydra.rs tests (cargo test).
// Run: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FILLER_MS, PROGRESS_MS, pendingWanted, startProgress, wakeActions } from '../voiceturn.mjs';
import { FILLERS, PROGRESS } from '../speaker.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const side = read('../sidekick.mjs'), host = read('../../../roamies/host.js'), agent = read('../../../roamies/agent.js');
const dither = read('../../../roamies/10-dither.js'), home = read('../../../roamies/agent-home.js'), tools = read('../../../roamies/agent-tools.js');
const cards = read('../../../roamies/agent-cards.js'), ink = read('../../../roamies/ink.js'), bridge = read('../../../../docs/BRIDGE.md');
const swift = read('../../src-tauri/voice/main.swift'), cue = read('../../src-tauri/voice/cue.swift'), mainRs = read('../../src-tauri/src/main.rs');
const voiceRs = read('../../src-tauri/src/voice.rs'), macConf = JSON.parse(read('../../src-tauri/tauri.macos.conf.json'));

// ---- Every wake opens a take at once, with the wake chime and no greeting (the phrase's take is already open).
{
  for (const why of ['clap', 'web', 'orb', 'panel', 'asked']) assert.deepEqual(wakeActions(why), { cue: true, listen: true, woke: why === 'clap' }, why);
  assert.deepEqual(wakeActions('phrase'), { cue: false, listen: false, woke: true }, "the phrase's own take listens, with its listen chime");
  assert.deepEqual(wakeActions('talk'), { cue: false, listen: false, woke: false }, 'a talk wake is a take');
  // The real power.onChange, run on stubs, for each wake source and the sleeps.
  const block = side.match(/\n  onChange: \(\{ asleep, why \}\) => \{\n([\s\S]*?)\n  \},\n\}\);/)[1];
  assert.doesNotMatch(block, /speakLine|at your service|listen_after/, 'no greeting, no wait for one');
  const run = (asleep, why, enabled = true) => {
    const sent = [], uis = [], web = [], said = [];
    let toolRefreshes = 0, rested = 0;
    vm.runInNewContext(block, {
      geminiLive: { rest() { rested++; } }, asleep, why, wakeActions, Date, chatVoice: null, clearWakeTake() {}, voiceInputEnabled: () => enabled, logLine() {}, voiceConfig() {}, menu() {}, interruptQuietly() {}, asksAsleep() {}, speech: { stop() {} },
      send: (m) => sent.push(m), ui: (m) => uis.push(m), pushWeb: (m) => web.push(m), speakLine: (t) => said.push(t),
      notificationPull: null,
      refreshHydraTools: () => { toolRefreshes += 1; }, warmLocalPick: () => {},
    });
    return JSON.parse(JSON.stringify({ sent, uis, web, said, toolRefreshes, rested })); // out of the vm's realm
  };
  for (const why of ['clap', 'web', 'orb', 'panel']) {
    const r = run(false, why);
    assert.deepEqual(r.said, [], `${why}: nothing spoken`);
    assert.equal(r.toolRefreshes, 1, `${why}: waking refreshes the paired tool catalogue once`);
    assert.deepEqual(r.sent.filter((m) => m.type === 'listen'), [{ type: 'listen', via: 'wake', wait: 8 }], `${why}: a take opens at once`);
    assert.deepEqual(r.sent.filter((m) => m.type === 'cue'), [{ type: 'cue', name: 'wake' }], `${why}: one wake chime`);
    assert.equal(r.sent.findIndex((m) => m.type === 'cue') < r.sent.findIndex((m) => m.type === 'listen'), true, 'the chime first, so the take keeps it audible');
  }
  for (const why of ['clap', 'web', 'orb', 'panel', 'phrase']) {
    const deafened = run(false, why, false);
    assert.deepEqual(deafened.sent.filter((m) => m.type === 'listen' || m.type === 'cue'), [], 'deafen prevents wake input and its cue');
    assert.deepEqual(deafened.web, [], 'deafen prevents a wake burst');
    assert.equal(deafened.toolRefreshes, 1, 'deafen does not disable paired tool refresh');
  }
  assert.equal(run(true, 'idle').rested, 1, 'sleep closes the line to Google');
  assert.equal(run(false, 'orb').rested, 0, 'waking does not');
  const ph = run(false, 'phrase');
  assert.deepEqual(ph.sent.filter((m) => m.type === 'listen' || m.type === 'cue'), [], 'the phrase: its take is already open');
  for (const why of ['clap', 'phrase']) {
    const r = run(false, why);
    assert.equal(r.web.length, 1); assert.equal(r.web[0].woke.from, why); assert.ok(Number.isInteger(r.web[0].woke.at));
    assert.deepEqual(r.uis.filter((m) => m.kind === 'woke'), [{ kind: 'woke', from: why }], `${why}: the overlay orb's burst`);
  }
  for (const why of ['web', 'orb', 'panel']) assert.deepEqual(run(false, why).web, [], `${why}: no wake burst on the web`);
  for (const why of ['sleep_word', 'idle', 'web']) {
    const r = run(true, why);
    assert.deepEqual(r.sent.filter((m) => m.type === 'listen' || m.type === 'cue'), [], `asleep (${why}): no take, no chime`);
    assert.deepEqual(r.web, []);
    assert.equal(r.toolRefreshes, 0, 'sleep does not refresh the paired tool catalogue');
  }
  // A wake's take that hears nothing: Hydra stays awake, with no "I didn't hear anything" (the helper never reports it).
  assert.match(swift, /quietEmpty = via == "wake"/);
  assert.match(swift, /reportEmpty = shown && !failed && !quietEmpty/);
}

// ---- The router: the auto_listen 'wake' branch is reachable (it was after the catch-all), voice_trigger too, and
// an orb tap listens.
{
  const at = (re) => side.search(re);
  assert.ok(at(/m\.type === 'auto_listen' && m\.turn === 'wake'/) < at(/else if \(m\.type === 'auto_listen'\) \{/), "the 'wake' branch comes first");
  assert.equal([...side.matchAll(/m\.type === 'auto_listen' && m\.turn === 'wake'/g)].length, 1, 'one wake branch');
  assert.ok(at(/m\.type === 'voice_trigger'/) < at(/m\.type\?\.startsWith\('voice'\)\) onVoice\(m\)/), "voice_trigger before the voice* catch-all");
  const tap = side.match(/\n  else if \(m\.type === 'orb_listen' &&[^\n]+\n  else if \(m\.type === 'orb_listen'\) \{[\s\S]*?\n  \}\n/)?.[0];
  assert.ok(tap, 'the orb route includes its input guard');
  const run = (m, asleep, voiceBusy, enabled = true) => {
    const sent = [], woke = [];
    vm.runInNewContext('(() => { if (false) {}' + tap + ' })()', {
      m: { type: 'orb_listen', ...m }, voiceBusy, voiceInputEnabled: () => enabled, prepareOrbTap: () => true,
      logLine() {}, send: (x) => sent.push(x), power: { asleep, wake: (f) => woke.push(f) },
    });
    return JSON.parse(JSON.stringify({ sent, woke }));
  };
  assert.deepEqual(run({ from: 'web' }, false, false).sent, [{ type: 'listen', via: 'orb' }], 'awake: a take, with the listen chime');
  assert.deepEqual(run({ from: 'web' }, false, true).sent, [{ type: 'listen_finish' }], 'mid-take: the take is sent (lane E fix round)');
  assert.deepEqual(run({ from: 'web' }, true, false), { sent: [], woke: ['web'] }, 'asleep: it wakes (and so listens)');
  assert.deepEqual(run({ from: 'orb' }, true, false).woke, ['orb']);
  assert.deepEqual(run({ from: 'evil' }, true, false).woke, ['web'], 'only web or orb');
  for (const asleep of [true, false]) {
    assert.deepEqual(run({ from: 'web' }, asleep, false, false), { sent: [], woke: [] }, 'deafen blocks an orb tap');
  }
  // The desktop orb: a click (under 6 px) asleep wakes, awake listens; a drag is a drag.
  assert.match(host, /Roamie\.orbTap = \(\) => \{\n    send\(Roamie\.asleep \? \{ type: 'agent_power', on: true, from: 'orb' \} : \{ type: 'orb_listen', from: 'orb' \}\);/);
}

// ---- The listen and wake chimes play in the voice helper (never muted), only for the owner's own triggers.
{
  // No mute any more (audit 2026-11-26, 02 A1): the chime simply plays as the take opens.
  assert.match(swift, /quietEmpty = via == "wake" \|\| via == "barge_name" \|\| via == "barge_clap" \|\| via == "chat_speech" \|\| via == "conversation"\n[\s\S]{0,200}Cue\.pending\(false\)\n        if !dryRun && Cue\.audible\(via: via\) \{ Cue\.play\("listen"\) \}/,
    'the chime plays as the take opens, in the same process');
  assert.match(cue, /static func audible\(via: String\) -> Bool \{ \["clap", "phrase", "keys", "orb"\]\.contains\(via\) \}/);
  assert.doesNotMatch(cue, /OutputMute|kAudioDevicePropertyMute/, 'a cue never touches the system mute');
  assert.match(swift, /listenNow\(wait: wait, via: via\)/, 'a clap take passes what started it');
  assert.match(swift, /showListening\("handsfree", uptime\(\), via: "barge", approval: bargeApproval\)/, 'a talk-over take passes barge');
  assert.match(swift, /\["orb", "wake", "conversation"\]\.contains\(\$0\) \? \$0 : nil \} \?\? "listen"/, "the sidecar's listen: orb, wake, conversation, else a silent auto-listen");
  assert.match(swift, /case "sound": [^\n]*Cue\.soundOn = on/, 'the sound switch gates the cues');
  assert.match(swift, /let levels = Cue\.levels\(speech: v, cue: msg\["cueV"\] as\? Double\)[\s\S]{0,180}voice\.out\.volume = levels\.speech\s+Cue\.volume = levels\.cue/, 'the helper applies independent speech and cue volumes');
  assert.match(mainRs, /Some\("listen"\) => to_voice\(app, &json!\(\{ "cmd": "listen", "wait": [^\n]*"via": msg\.get\("via"\)/);
  assert.match(mainRs, /Some\("cue"\) => to_voice/); assert.match(mainRs, /Some\("pending"\) => to_voice/);
  assert.match(voiceRs, /cmd\.arg\("--sounds"\)\.arg\(dir\.join\("sounds"\)\)/);
  assert.equal(macConf.bundle.resources['../../roamies/sounds/'], 'sounds/', 'the WAVs ship with the app');
  assert.equal(macConf.bundle.resources['../sidecar/dist/'], 'sidecar/', 'the sidecar still ships');
}

// ---- Nothing else makes a sound the owner didn't cause.
{
  assert.doesNotMatch(dither, /\bS\(name\)/, 'acts are silent (the idle loop, emotes)');
  assert.match(dither, /const startAct = \(name\) => \{\n        if \(pres\.state !== 'shown'\) \{ pending = name; return; \}\n        act = /);
  assert.doesNotMatch(agent, /k\.S\('(toolstart|listen)'\)/);
  assert.doesNotMatch(tools, /S\('shutter'\)/);
  assert.doesNotMatch(cards, /'error'\)/, 'no error chime on a card step');
  assert.doesNotMatch(ink, /REM\.ticked\.set\(i\.id, t\); sfx\('done'\)/, 'a list push is silent');
  assert.doesNotMatch(home, /S\('(remind|done|error)'\)/, 'background agents are silent');
  assert.doesNotMatch(host, /play\('(listen|hydra_wake)'\)/);
  assert.doesNotMatch(read('../../../onboarding/onboarding.js'), /sfx\('listen'\)/, 'the setup window: one listen chime (the helper), not two');
  // Kept: heard, the sleep word, done for the owner's own tool turn, the sound switch (sounds.test.mjs).
  assert.match(host, /Roamie\.sfx\?\.play\('heard'\)/);
  assert.match(host, /if \(toolsRan && !e\.stopped\) Roamie\.sfx\?\.play\('done'\);/);
}

// ---- Progress lines every 5 to 6 s, the owner's phrases, never twice in a row.
{
  assert.ok(PROGRESS_MS >= 5000 && PROGRESS_MS <= 6000, 'every 5 to 6 s');
  for (const l of ['Checking it now.', 'Looking at it now.', 'Almost there.', 'Still on it.', 'One more second.']) assert.ok(PROGRESS.includes(l), l);
  assert.ok(PROGRESS.every((l) => !FILLERS.includes(l)));
  let t = 0, timers = [];
  const c = { now: () => t, setTimer: (f, ms) => { const h = { f, at: t + ms }; timers.push(h); return h; }, clearTimer: (h) => { timers = timers.filter((x) => x !== h); } };
  const advance = (ms) => { const end = t + ms; for (;;) { const n = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0]; if (!n) break; timers = timers.filter((h) => h !== n); t = n.at; n.f(); } t = end; };
  const said = [];
  let r = 0;
  const p = startProgress({ voice: { beat: () => { said.push(['beat', t]); return true; }, progress: (l) => { said.push([l, t]); return true; } }, live: () => true, random: () => (r = (r + 0.37) % 1), ...c });
  advance(FILLER_MS + PROGRESS_MS * 6);
  assert.deepEqual(said[0], ['beat', 1100], 'the opener at 1.1 s');
  assert.equal(said.length, 7);
  for (let i = 1; i < said.length; i++) {
    assert.equal(said[i][1] - said[i - 1][1], PROGRESS_MS, 'one each 5.5 s of quiet');
    if (i > 1) assert.notEqual(said[i][0], said[i - 1][0], 'never the same twice in a row');
  }
  p.stop();
  assert.match(bridge, /about 5\.5 s pass with nothing new/);
}

// ---- The pending sound: a spoken turn at work, until its answer; never over the owner or an ask.
{
  const base = { voice: true, busy: true, answerSaid: false, listening: false, asking: false };
  assert.equal(pendingWanted(base), true);
  for (const [k, v] of [['voice', false], ['busy', false], ['answerSaid', true], ['listening', true], ['asking', true]]) assert.equal(pendingWanted({ ...base, [k]: v }), false, `${k}: ${v}`);
  // Wiring: on at the turn's start, off at the first answer sentence, on again at a tool after it, off with the turn,
  // the owner's take and any yes/no; sent to the helper and the overlay on change only.
  assert.match(side, /pendingVoice = own \? voice : null; answerSaid = false; pendingNow\(\);/);
  assert.match(side, /voice\.say\(t\); if \(!answerSaid\) \{ answerSaid = true; pendingNow\(\); \}/);
  assert.match(side, /msg\.e\?\.type === 'tool' && answerSaid\) \{ answerSaid = false; pendingNow\(\); \}/);
  const pendingNow = side.match(/^function pendingNow\(\) \{[\s\S]*?^}/m)[0];
  const endSpokenTurn = side.match(/^    busy = false; turnVoice = null; turnImage = null; addOnTake = false;\n    pendingVoice = null; pendingNow\(\);/m)[0];
  const voice = {}, events = [];
  const state = {
    busy: true, turnVoice: voice, turnImage: null, addOnTake: false,
    pendingVoice: voice, pendingSent: true, answerSaid: false,
    yesNoOpen: new Map(), foldWait: null, voiceBusy: false, pendingWanted, power: { asleep: false },
    send: ({ type, on }) => events.push(['helper', type, on]),
    ui: ({ kind, on }) => events.push(['overlay', kind, on]),
  };
  vm.runInNewContext(`${pendingNow}\n${endSpokenTurn}\npendingNow();`, state);
  assert.equal(state.pendingVoice, null, 'the turn end drops its pending voice');
  assert.deepEqual(events, [['helper', 'pending', false], ['overlay', 'pending', false]], 'off goes to the helper and overlay once each');
  assert.match(side, /voiceBusy = m\.state === 'listening' \|\| m\.state === 'processing';\s+if \(m\.state === 'listening'\) \{ emptyTake = true; takeAt = Date\.now\(\); \}\s+stir\(\); pendingNow\(\);/);
  assert.match(side, /const w = \{ a, to, voice, panelMessage \};\n\s+yesNoOpen\.set\(id, w\);\n[^\n]+\n\s+syncVoiceApproval\(\); pendingNow\(\);/);
  assert.match(side, /yesNoOpen\.delete\(id\); syncVoiceApproval\(\); pendingNow\(\);/);
  assert.match(side, /if \(on !== pendingSent\) \{\n    pendingSent = on;\n    send\(\{ type: 'pending', on \}\);\n    ui\(\{ kind: 'pending', on \}\);\n  \}/);
  // The helper: 0.6 s in, 150 ms out, ducked under Hydra's voice, never while listening.
  assert.match(cue, /static let pendingDelay = 0\.6, pendingFadeIn = 0\.4, pendingFadeOut = 0\.15/);
  // The loop itself: 2.4 s, quiet (about -24 dBFS peak), no click at the loop point.
  const b = readFileSync(new URL('../../../roamies/sounds/pending.wav', import.meta.url));
  assert.equal(b.readUInt16LE(22), 2); assert.equal(b.readUInt32LE(24), 48000); assert.equal(b.readUInt16LE(34), 24);
  const n = b.readUInt32LE(40) / 6, s = (i) => b.readIntLE(44 + i * 6, 3) / 8388607;
  assert.equal(n, 2.4 * 48000);
  let pk = 0, step = 0;
  for (let i = 0; i < n; i++) { pk = Math.max(pk, Math.abs(s(i))); if (i) step = Math.max(step, Math.abs(s(i) - s(i - 1))); }
  assert.ok(Math.abs(20 * Math.log10(pk) + 24) < 0.5, `peak ${(20 * Math.log10(pk)).toFixed(1)} dBFS`);
  assert.ok(Math.abs(s(0) - s(n - 1)) <= step * 1.01, 'the loop point is as smooth as any other step');
  assert.ok(step < 0.002, 'no harsh transient');
}

// ---- The desktop Orb consumes the existing overlay events without changing their voice and tap routing.
{
  assert.match(host, /function agentEvent\(e\) \{[^]*?Roamie\.hydra\?\.agentEvent\(e\);/);
  assert.match(host, /function onVoice\(m\) \{\s+Roamie\.hydra\?\.voiceEvent\(m\);/);
  assert.match(host, /m\.kind === 'pending'\) \{ Roamie\.pendingAt = m\.on \? performance\.now\(\) \+ 600 : null; return; \}/);
}

// ---- Drag to detach: the bridge's point reaches the overlay, the shell drops it when the button is let go.
{
  // setOrbMode, run for real against stubs (as orbmode.test.mjs does), with the drag the bridge passes on.
  const body = side.match(/const orbDetached = [^\n]+\nfunction setOrbMode[\s\S]*?\n}\n/)[0];
  const run = (detached, from, drag) => {
    const sent = [], uis = [];
    const ctx = { config: {}, saveConfig() {}, logLine() {}, ui: (x) => uis.push(x), send: (x) => sent.push(x), menu() {}, panel() {}, panelOpen: false, Number };
    vm.runInNewContext(`${body}\nsetOrbMode(${JSON.stringify(detached)}, ${JSON.stringify(from)}, ${JSON.stringify(drag ?? null)});`, ctx);
    return JSON.parse(JSON.stringify({ sent: sent.filter((x) => x.type === 'orb_drag'), uis: uis.filter((x) => x.kind === 'orb_drag'), detached: ctx.config.orbDetached }));
  };
  const d = run(true, 'web', { x: 812, y: 40 });
  assert.equal(d.detached, true);
  assert.deepEqual(d.uis, [{ kind: 'orb_drag', x: 812, y: 40 }], 'the overlay puts the orb under the cursor');
  assert.deepEqual(d.sent, [{ type: 'orb_drag' }], 'the shell watches the button');
  const dock = [-545, 309, -11.5, -23, 40, 40, 2.5];
  assert.deepEqual(run(true, 'web', { x: 812, y: 40, dock }).sent, [{ type: 'orb_drag', dock }]);
  assert.deepEqual(run(true, 'web', { x: 812, y: 40, dock: null }).sent, [{ type: 'orb_drag', dock: null }]);
  assert.deepEqual(run(true, 'web').sent, [], 'a plain detach');
  assert.deepEqual(run(true, 'web', { x: 'a', y: 1 }).uis, []);
  assert.deepEqual(run(false, 'drop', { x: 1, y: 1 }), { sent: [], uis: [], detached: false }, 'let go over the Hydra window: attached');
  assert.match(side, /m\.type === 'orb_set'\) setOrbMode\(!!m\.detached, m\.from \?\? 'web', m\.drag\);/);
  assert.match(mainRs, /if let Some\(id\) = orb_drag_id\(\)[^]*?let down = left_button_down\(\);[^]*?apply_orb_drag_sample\(&app2, id, down, point, at\);/);
  const drop = host.match(/window\.__roamieOrbDrop = [^]*?\n  };/)[0];
  const release = ({ cursor = null, args = [], dragging = true } = {}) => {
    const calls = [], window = {}, Roamie = { orbDrag: dragging };
    const agent = { visible: true, drop: (...point) => calls.push(point), carry: (on) => calls.push(on) };
    vm.runInNewContext(drop, { window, Roamie, cursor, held: null, getAgent: () => agent });
    window.__roamieOrbDrop(...args);
    window.__roamieOrbDrop(500, 500); // a duplicate or stray release has no effect
    assert.equal(Roamie.orbDrag, false);
    return calls;
  };
  assert.deepEqual(release({ cursor: [650, 400], args: [726, 460] }), [[726, 460]], 'native release wins over the previous sample');
  assert.deepEqual(release({ args: [150, 350, false, [1440, 900]] }), [[150, 350, [1440, 900]]], 'the shell supplies the release display size even before a WebView resize');
  assert.deepEqual(release({ cursor: [650, 400] }), [[650, 400]], 'a legacy shell uses the latest pointer, even before the frame');
  assert.deepEqual(release({ cursor: [650, 400], args: [726] }), [[650, 400]], 'incomplete release arguments use the latest pointer');
  assert.deepEqual(release(), [false], 'with no cursor sample, release where the orb is');
  assert.deepEqual(release({ args: [726, 460], dragging: false }), [], 'a reloaded overlay without its drag ignores the release');
  assert.match(agent, /carry: \(on, x, y\) => \{/);
  for (const w of ['listen?(): void', 'detach(drag?: { x: number; y: number; dragging: true; dock?: OrbDockAnchor | null })', "woke?: { at: number; from: 'clap' | 'phrase' }", 'drag=1&x=']) assert.ok(bridge.includes(w), `BRIDGE.md: ${w}`);
}

console.log('build 4 E4 (sounds and wake look): ok');
