import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { createTurnState, errorId, faceOf, FLASH_MS, LIMITS_MS, next, VOICE_STATES } from '../turnstate.mjs';
import { createSpeaker } from '../speaker.mjs';
import { createOpenTurn, leftOverLine, leftOverMessages } from '../openturn.mjs';

function rig({ launched = false } = {}) {
  let clock = 1000, timers = [];
  const shown = [], recovered = [];
  const v = createTurnState({
    publish: (m) => shown.push(m), recover: (what) => recovered.push(what), now: () => clock,
    setTimer: (fn, ms) => { const t = { fn, at: clock + ms }; timers.push(t); return t; },
    clearTimer: (t) => { timers = timers.filter((x) => x !== t); },
  });
  const pass = (ms, step = 1000) => {
    for (let left = ms; left > 0; left -= step) {
      clock += Math.min(step, left);
      for (const t of timers.filter((x) => x.at <= clock)) { timers = timers.filter((x) => x !== t); t.fn(); }
      v.tick();
    }
  };
  if (!launched) { v.send('wake'); pass(700, 100); shown.length = 0; }
  return { v, shown, recovered, pass, jump: (ms) => { clock += ms; v.tick(); }, states: () => shown.map((m) => m.state) };
}
const run = (v, ...events) => { for (const e of events) v.send(e); };

test('one spoken request walks through its states in order, each published once', () => {
  const { v, states, shown, pass } = rig({ launched: true });
  run(v, 'sleep', 'wake', 'take');
  pass(700, 100);
  run(v, 'words', 'words', { type: 'take_end', words: true }, 'turn', 'tool', 'tool_end', 'audio');
  run(v, { type: 'turn_end', how: 'done', acted: true }, 'audio_end');
  pass(1000, 100);
  assert.deepEqual(states(), ['asleep', 'woke', 'hearing', 'idle', 'thinking', 'working', 'thinking', 'speaking', 'done', 'idle']);
  assert.deepEqual(shown.map((m) => m.seq), shown.map((_, i) => i + 1));
  assert.equal(shown.find((m) => m.state === 'done').ms, 900);
});

test('a launch begins asleep: nothing but a wake changes that', () => {
  const { v, states, pass } = rig({ launched: true });
  assert.equal(v.last.state, 'asleep');
  run(v, 'helper_ready', { type: 'take', open: true }, 'words', 'turn', 'audio', 'ask', 'stop', 'helper_lost', 'helper_ready');
  pass(60_000);
  assert.deepEqual(states(), ['asleep']);
  run(v, 'wake');
  assert.deepEqual(states(), ['asleep', 'woke']);
});

test('talking over the reply flashes interrupted and holds the voice, a noise lets it go on, words cut it', () => {
  const a = rig();
  run(a.v, 'turn', 'audio', { type: 'turn_end', how: 'done' }, 'take');
  assert.equal(a.v.shown, 'interrupted');
  assert.equal(a.v.state.voice, 'held');
  a.pass(500, 100);
  assert.equal(a.v.shown, 'hearing');
  a.v.send({ type: 'take_end', words: false });
  assert.equal(a.v.shown, 'speaking');
  run(a.v, 'take', { type: 'take_end', words: true });
  assert.equal(a.v.state.voice, 'silent');
});

test('talking while it works keeps the work, and a yes given by voice brings its voice back', () => {
  const { v } = rig();
  run(v, 'turn', 'tool', 'ask', 'audio', 'take', { type: 'take_end', words: true }, 'ask_end');
  assert.equal(v.state.turn, 'running');
  assert.equal(v.state.voice, 'speaking');
});

test('a failure and a quiet end are told apart', () => {
  const { v, states } = rig();
  run(v, 'turn', { type: 'turn_end', how: 'failed' });
  assert.equal(v.shown, 'failed');
  run(v, 'turn', { type: 'turn_end', how: 'done', acted: false });
  assert.equal(v.shown, 'idle');
  assert.ok(!states().includes('done'));
});

test('every lost ending recovers by itself', () => {
  const take = rig();
  take.v.send('take');
  take.pass(LIMITS_MS.take + 2000);
  assert.deepEqual(take.recovered, ['take_lost']);
  assert.equal(take.v.shown, 'idle');

  const call = rig();
  call.v.send({ type: 'take', open: true });
  call.pass(20 * 60_000);
  assert.deepEqual(call.recovered, [], 'an open call with nobody talking has no limit');
  call.v.send('words');
  call.pass(LIMITS_MS.take + 2000);
  assert.deepEqual(call.recovered, ['take_lost']);

  const holding = rig();
  holding.v.send({ type: 'take', open: true });
  holding.pass(10 * 60_000);
  run(holding.v, 'turn', 'audio');
  holding.pass(LIMITS_MS.take - 2000);
  assert.deepEqual(holding.recovered, []);
  holding.pass(4000);
  assert.deepEqual(holding.recovered, ['take_lost'], 'a quiet call never holds the voice for good');

  const crashed = rig();
  run(crashed.v, 'turn', 'audio', 'take', 'helper_ready');
  assert.equal(crashed.v.state.take, false, 'a new helper has no old take');
  assert.equal(crashed.v.shown, 'speaking');

  const audio = rig();
  audio.v.send({ type: 'audio', until: 1000 + 20_000 });
  audio.pass(20_000 + LIMITS_MS.playback - 1000);
  assert.deepEqual(audio.recovered, [], 'a long reply still playing is left alone');
  audio.pass(3000);
  assert.deepEqual(audio.recovered, ['playback_lost']);
  assert.equal(audio.v.shown, 'idle');

  const helper = rig();
  run(helper.v, 'turn', 'audio', 'take', 'helper_lost');
  assert.equal(helper.v.state.take, false);
  helper.v.send('take');
  assert.equal(helper.v.state.take, false, 'no take without a microphone');
  run(helper.v, 'helper_ready', 'take');
  assert.equal(helper.v.state.take, true);

  const slept = rig();
  slept.v.send('turn');
  slept.jump(LIMITS_MS.clockJump + 1);
  assert.deepEqual(slept.recovered, ['mac_slept']);
  assert.equal(slept.v.shown, 'idle');
  slept.jump(LIMITS_MS.clockJump + 1);
  assert.equal(slept.recovered.length, 1, 'an idle Mac that sleeps says nothing');
});

test('every reachable state keeps the checked rules (the same rules as docs/VoiceState.tla)', () => {
  const events = ['sleep', 'wake', 'take', { type: 'take', open: true }, 'words', { type: 'take_end', words: true }, { type: 'take_end', words: false }, 'turn', 'tool', 'tool_end', 'ask', 'ask_end',
    'audio', 'audio_end', 'voice_end', { type: 'turn_end', how: 'done' }, { type: 'turn_end', how: 'done', voiced: true }, 'stop', 'helper_lost', 'helper_ready'];
  const first = { asleep: false, take: false, open: false, words: false, asking: false, turn: 'none', tool: false, voice: 'silent', due: false, helper: true };
  const seen = new Map([[JSON.stringify(first), first]]), queue = [first];
  while (queue.length) {
    const s = queue.shift();
    for (const e of events) {
      const n = next(s, typeof e === 'string' ? { type: e } : e), key = JSON.stringify(n);
      assert.ok(VOICE_STATES.includes(faceOf(n)));
      assert.ok(!(n.take && n.voice === 'speaking'), `speaks over the person: ${key}`);
      assert.ok(n.take || n.voice !== 'held', `voice held with nobody talking: ${key}`);
      assert.ok(!n.asleep || (!n.take && n.turn === 'none' && n.voice === 'silent' && !n.asking && !n.due), `busy while asleep: ${key}`);
      assert.ok(n.take || !n.open, `an open call with no take: ${key}`);
      assert.ok(n.helper || !n.take, `a take with no microphone: ${key}`);
      assert.ok(n.turn === 'none' || !n.due, `a voice left over from the turn before: ${key}`);
      assert.ok(!n.due || !['idle', 'asleep'].includes(faceOf(n)), `Stop goes away before the voice comes: ${key}`);
      assert.ok(n.turn === 'running' || !n.tool, `a tool with no turn: ${key}`);
      if (!seen.has(key)) { seen.set(key, n); queue.push(n); }
    }
  }
  assert.ok(seen.size > 40 && seen.size < 300, String(seen.size));
});

test('the app passes exactly these states to the page', () => {
  const rust = fs.readFileSync(new URL('../../src-tauri/src/hydra.rs', import.meta.url), 'utf8');
  const list = rust.match(/const VOICE_STATES: \[&str; (\d+)\] = \[([^\]]+)\]/);
  assert.deepEqual(JSON.parse(`[${list[2]}]`), VOICE_STATES);
  assert.equal(Number(list[1]), VOICE_STATES.length);
});

test('a request cut off by a restart is told once, and an old or finished one is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-turn-'));
  try {
    let clock = 1_000_000;
    const file = path.join(dir, 'open.json'), open = () => createOpenTurn(file, { now: () => clock });
    open().begin('Plan  my trip');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(open().takeLeftOver(), { said: 'Plan my trip', steps: [] });
    assert.equal(open().takeLeftOver(), null);
    open().begin('Plan my trip'); open().end();
    assert.equal(open().takeLeftOver(), null);
    open().begin('Plan my trip'); clock += 11 * 60_000;
    assert.equal(open().takeLeftOver(), null);
    assert.equal(leftOverLine({ said: 'Plan my trip', steps: [] }), 'I was restarted before I finished: “Plan my trip”. Say “try again” and I\'ll pick it up.');
    fs.writeFileSync(file, 'old', { mode: 0o644 });
    open().begin('Plan my trip');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'an older, wider file is replaced');
    for (const secret of ['Pay with 4242 4242 4242 4242', 'my card is four two four two four two four two four two four two four two four two', 'show me my password', `use ${'x '.repeat(110)} and the key sk-ant-REDACTED`]) {
      open().begin(secret);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).said, '', secret);
      assert.equal(open().takeLeftOver().said, '');
    }
    const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
    assert.match(side, /m\.type === 'app_quit'\) openTurn\.end\(\);/);
    const shell = fs.readFileSync(new URL('../../src-tauri/src/main.rs', import.meta.url), 'utf8');
    assert.match(shell, /sidecar::finish\(app, !restarting\);/, 'quitting on purpose is not a cut-off request, a crash or an update is');
    const quits = fs.readFileSync(new URL('../../src-tauri/src/sidecar.rs', import.meta.url), 'utf8');
    assert.match(quits, /if tell \{\s*to_sidecar\(&app, &json!\(\{ "type": "app_quit" \}\)\);/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('a crash during a step that changes something says it may have happened, and asks before it is done again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-steps-')), file = path.join(dir, 'open.json');
  try {
    const store = createOpenTurn(file), risk = 'The mail to ana may already have gone out.';
    store.steps([risk]);
    assert.ok(!fs.existsSync(file), 'no request, nothing to save');
    store.begin('Email Ana that I am late');
    store.steps([risk]);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(store.takeLeftOver(), null, 'the overlay starting again is no restart of a request that still runs');
    assert.ok(fs.existsSync(file));
    store.begin('Email Ana that I am late', { goesOn: true });
    store.steps([]);
    const left = createOpenTurn(file).takeLeftOver();
    assert.deepEqual(left, { said: 'Email Ana that I am late', steps: [risk] }, 'a request that goes on keeps what it did');
    assert.equal(leftOverLine(left), `I was restarted before I finished: “Email Ana that I am late”. ${risk} Should I check first, or do it again?`);
    store.begin('my pin is forty'); store.steps(['The mail to 4242424242424242 may already have gone out.']);
    assert.equal(leftOverLine(createOpenTurn(file).takeLeftOver()), 'I was restarted before I finished your last request. Part of it may already be done. Should I check?');
    const long = 'Tell Ana about the trip, '.repeat(20).trim();
    store.begin(long);
    const whole = createOpenTurn(file).takeLeftOver();
    assert.equal(whole.said, long, 'try again means all of it');
    assert.ok(leftOverLine(whole).length < 300);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a send is told after a crash however long the request ran or the app stayed closed; a request with no step only while it is fresh', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-long-')), file = path.join(dir, 'open.json'), risk = 'The mail to ana may already have gone out.', minute = 60_000;
  let now = 0;
  const open = () => createOpenTurn(file, { now: () => now });
  try {
    for (const [ran, closed] of [[11 * minute, 5000], [minute, 60 * minute], [minute, -2 * minute]]) {
      const store = open(); store.begin('Email Ana'); now += ran; store.steps([risk]); now += closed;
      assert.deepEqual(open().takeLeftOver(), { said: 'Email Ana', steps: [risk] });
    }
    open().begin('Email Ana'); now += 11 * minute;
    assert.equal(open().takeLeftOver(), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('after a crash the chat gets the request once, and what Hydra said', () => {
  const said = 'Email Ana that I am late', line = { role: 'assistant', content: 'I was restarted.' }, ask = { role: 'user', content: said };
  const call = { role: 'assistant', content: [{ type: 'tool_call', id: 'c1', name: 'send', args: {} }] };
  for (const [name, messages, expected] of [
    ['an empty chat', [], [ask, line]],
    ['another request before it', [{ role: 'user', content: 'Email Ben' }, { role: 'assistant', content: 'Sent.' }], [ask, line]],
    ['the same request, finished earlier', [ask, { role: 'assistant', content: [{ type: 'text', text: 'Sent.' }] }], [ask, line]],
    ['the run saved partway', [{ role: 'user', content: `[Mail is in front]\nEmail Ana  that I am late` }, call], [line]],
    ['the run saved after a step', [ask, call, { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'c1', content: 'Sent.' }] }], [line]],
  ]) assert.deepEqual(leftOverMessages({ said }, 'I was restarted.', messages), expected, name);
  assert.deepEqual(leftOverMessages({ said: '' }, 'I was restarted.', []), [line]);
});

const doc = fs.readFileSync(new URL('../../../../docs/voice-web-contract.md', import.meta.url), 'utf8');
const table = (heading) => {
  const lines = doc.slice(doc.search(new RegExp(`^##+ ${heading}$`, 'm'))).split('\n').slice(1), start = lines.findIndex((l) => l.startsWith('|')), body = lines.slice(start);
  const [head, , ...rows] = body.slice(0, body.findIndex((l) => !l.startsWith('|'))).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h.replaceAll('`', ''), r[i].replaceAll('`', '')])));
};
const { cases, replay: fixture, errorIds } = JSON.parse(fs.readFileSync(new URL('../../../../docs/voice-web-fixture.json', import.meta.url), 'utf8'));

const nameOf = (voice) => voice.state + (voice.hearing ? ' + hearing' : '');

test('the contract names the same states and flash times, and its tables say what the fixture’s cases say', () => {
  assert.deepEqual(doc.match(/type VoiceState = (.+);/)[1].split(' | ').map((s) => s.slice(1, -1)), VOICE_STATES);
  const times = table('When each state comes and goes');
  assert.deepEqual(times.map((r) => [r['voice.state'], Number(r.ms) || undefined]), VOICE_STATES.map((s) => [s, FLASH_MS[s]]));
  for (const deafened of [false, true]) assert.deepEqual(cases.filter((c) => c.deafened === deafened).map((c) => nameOf(c.voice)), VOICE_STATES.flatMap((s) => (s === 'asking' ? [s, 'asking + hearing'] : [s])));
  const yes = (b) => (b ? 'yes' : 'no');
  assert.deepEqual(table('The page\'s own state'), cases.map(({ voice, deafened, want: w }) => ({ 'voice.state': nameOf(voice), 'Call open': 'either', Muted: 'either', Deafened: yes(deafened),
    desktopState: w.desktopState, Phase: w.phase, 'Visible word': w.word, 'Live line': w.line })));
  assert.deepEqual(table('What the orb gets'), cases.map(({ voice, deafened, want: w }) => ({ 'voice.state': nameOf(voice), Deafened: yes(deafened), status: w.orbStatus, takeOpen: yes(w.takeOpen),
    needsYou: yes(w.needsYou), 'Ring look': w.ring, Level: { none: 'none', mic: 'micLevel', output: 'outputLevel' }[w.level] })));
  for (const [line, id] of Object.entries(errorIds)) assert.equal(errorId(line), id, line);
  assert.match(doc, /`Hydra could not send the mail\.` gives `855d12db`/);
});

test('a question waiting for a yes never reads as listening, whatever the page asks', () => {
  for (const { voice, want } of cases.filter((c) => c.voice.state === 'asking')) assert.deepEqual([nameOf(voice), want.desktopState, want.ring, want.stop, want.approvals, want.phrases, want.retry, want.delete],
    [nameOf(voice), 'thinking', 'needs', true, true, false, false, false]);
  const r = rig();
  run(r.v, { type: 'take', open: true }, 'words', { type: 'take_end', words: true }, 'turn', 'tool', { type: 'take', open: true }, 'ask', 'audio', { type: 'take_end', words: false }, 'take', { type: 'take_end', words: true }, 'ask_end');
  const asked = r.shown.filter((m) => m.state === 'asking'), first = r.shown.indexOf(asked[0]);
  assert.deepEqual(asked.map((m) => m.hearing ?? false), [true, false, true, false]);
  assert.ok(r.shown.slice(first, first + 4).every((m) => m.state === 'asking'), 'an open call never hides the question');
  assert.ok(r.shown.every((m) => m.state === 'asking' || !('hearing' in m)));
});

test('a page that reloads is told the state it missed, with the time it began', () => {
  const r = rig();
  assert.deepEqual(r.v.last, { state: 'idle', seq: 2, at: 1600 });
  run(r.v, 'turn', 'tool');
  r.pass(5000);
  assert.deepEqual(r.v.last, r.shown.at(-1));
  assert.equal(r.v.last.state, 'working');
  const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  assert.match(side, /m\.type === 'bridge_voice_state'\) pushWeb\(\{[^\n]*voice: voiceState\.last \}\);/);
});

test('the fixture holds every state, both restarts and a state the page does not know', () => {
  const seen = fixture.map((f) => f.voice);
  assert.deepEqual([...new Set(seen.map((v) => v.state))].filter((s) => VOICE_STATES.includes(s)).sort(), [...VOICE_STATES].sort());
  assert.ok(seen.some((v, i) => i && v.seq < seen[i - 1].seq) && seen.some((v, i) => i && v.seq === seen[i - 1].seq && v.at !== seen[i - 1].at) && seen.some((v) => !VOICE_STATES.includes(v.state)) && seen.some((v, i) => i && JSON.stringify(v) === JSON.stringify(seen[i - 1])) && seen.some((v) => v.hearing));
  for (const v of seen) assert.deepEqual([v.ms, v.error], [FLASH_MS[v.state], v.state === 'failed' ? errorId('Hydra could not send the mail.') : undefined], v.state);
});

const web = path.join(process.env.HYDRA_WEB ?? path.join(os.homedir(), 'hydra-elevate'), 'src/components/agent');
const noWeb = !fs.existsSync(path.join(web, 'rings/engine.ts')) && 'no web code on this Mac';
const webFile = (file) => fs.readFileSync(path.join(web, file), 'utf8');
const ringOf = () => {
  const source = (file, name) => { const all = webFile(file), at = all.indexOf(`export function ${name}`); assert.ok(at >= 0, name); return all.slice(at + 7, all.indexOf('\n}\n', at) + 3); };
  return new Function(`${stripTypeScriptTypes(source('orb-forms.ts', 'formOf') + source('rings/engine.ts', 'ringStateOf'))}; return ringStateOf;`)();
};
const ringInput = (w) => ({ status: w.orbStatus, phase: w.phase, takeOpen: w.takeOpen, needsYou: w.needsYou });

test('every case makes the web’s own ring show what it says, and so does the replay', { skip: noWeb }, () => {
  const ringStateOf = ringOf();
  for (const { voice, want } of cases) for (const work of [false, true]) {
    assert.equal(ringStateOf(ringInput(want), { work }), work && voice.state === 'thinking' ? 'working' : want.ring, nameOf(voice));
  }
  const phases = webFile('types.ts').match(/type AgentPhase = (.+);/)[1], statuses = webFile('types.ts').match(/type AgentStatus = (.+);/)[1];
  for (const { want } of cases) assert.ok(phases.includes(`"${want.phase}"`) && statuses.includes(`"${want.desktopState}"`) && statuses.includes(`"${want.orbStatus}"`));
  const latch = { work: false }, OLD = { Asleep: 'asleep', Listening: 'listening', Thinking: 'thinking', Speaking: 'speaking' };
  for (const { voice, state, ring } of fixture) {
    const want = cases.find((c) => !c.deafened && nameOf(c.voice) === nameOf(voice))?.want, old = OLD[state];
    assert.equal(ringStateOf(want ? ringInput(want) : { status: old, phase: old === 'thinking' ? 'thinking' : 'idle' }, latch), ring, `${voice.state} ${voice.seq}`);
  }
});

test('Stop, approvals, phrases, retry, deletion, word and level follow from desktopState in today’s web code', { skip: noWeb }, () => {
  assert.match(webFile('agent-panel.tsx'), /const running = state\.status === "thinking" \|\| state\.status === "speaking";/);
  assert.match(webFile('controller.ts'), /this\.desktopState === "thinking" && approvals\.some/);
  assert.match(webFile('controller.ts'), /if \(this\.turning \|\| this\.desktopState === "thinking" \|\| this\.desktopState === "speaking"\) return "Wait for Hydra to finish\."/);
  assert.match(webFile('home-stage.tsx'), /state\.status !== "thinking"/);
  const cut = (name) => { const all = webFile('thread/model.ts'), at = all.indexOf(`export function ${name}`); return all.slice(at + 7, all.indexOf('\n}\n', at) + 3); };
  const { retryText, statusWord } = new Function(`${stripTypeScriptTypes(cut('retryText') + cut('statusWord'))}; return { retryText, statusWord };`)();
  const LABEL = { asleep: 'Asleep', listening: 'Listening', speaking: 'Speaking' }, thread = [{ role: 'user', text: 'Email Ana' }, { role: 'hydra', text: 'On it.' }];
  for (const { voice, deafened, want } of cases) {
    const status = want.desktopState, busy = ['thinking', 'speaking'].includes(status), asks = voice.state === 'asking';
    assert.deepEqual([want.stop, want.approvals, want.phrases, want.delete, want.retry], [busy, status === 'thinking', !busy, !busy, !!retryText({ status, confirm: null, thread })], nameOf(voice));
    assert.equal(want.word, asks ? 'Waiting for you' : LABEL[status] ? statusWord({ status, deafened, settings: {} }, LABEL[status]) : '(a thinking word)', nameOf(voice));
    assert.equal(want.level, asks ? (!voice.hearing ? 'output' : deafened ? 'none' : 'mic') : status === 'speaking' ? 'output' : status === 'listening' && !deafened ? 'mic' : 'none', nameOf(voice));
  }
});

test('a failure carries an id made from its own line, and nothing else does', () => {
  const r = rig();
  run(r.v, 'turn', { type: 'turn_end', how: 'failed', line: ' Hydra could not send the mail. ' });
  r.pass(3000, 100);
  run(r.v, 'turn', { type: 'turn_end', how: 'done', acted: true });
  assert.deepEqual(r.shown.filter((m) => 'error' in m).map((m) => [m.state, m.error]), [['failed', errorId('Hydra could not send the mail.')]]);
  assert.notEqual(errorId('Hydra could not send the mail.'), errorId('Hydra could not send the mail'));
  assert.equal(errorId('foobar'), 'bf9cf968');
  const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  assert.match(side, /how: 'failed', voiced: stillToSay\(e\.speech\), line: e\.message \}/);
});

test('done and failed wait for the voice to finish, then show for their whole time', () => {
  const late = rig();
  run(late.v, 'turn', 'tool', 'tool_end', 'audio', { type: 'turn_end', how: 'done', acted: true });
  late.pass(2500, 100);
  late.v.send('audio_end');
  assert.equal(late.v.shown, 'done');
  late.pass(800, 100);
  assert.equal(late.v.shown, 'done');
  late.pass(200, 100);
  assert.equal(late.v.shown, 'idle');

  const after = rig();
  run(after.v, 'turn', { type: 'turn_end', how: 'failed', voiced: true });
  after.pass(100, 100);
  assert.equal(after.v.shown, 'thinking', 'the reason is still to be said');
  run(after.v, 'audio', 'voice_end');
  after.pass(3000, 100);
  after.v.send('audio_end');
  assert.equal(after.v.shown, 'failed');
  after.pass(1700, 100);
  assert.equal(after.v.shown, 'idle');

  const next = rig();
  run(next.v, 'turn', 'audio', { type: 'turn_end', how: 'done', acted: true }, 'take', { type: 'take_end', words: true }, 'turn', { type: 'turn_end', how: 'ended' });
  assert.equal(next.v.shown, 'idle', 'an old result never shows after the next request');
});

function spokenTurn() {
  const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8'), sockets = [], heard = [], r = rig();
  const cut = (start, end) => { const at = side.indexOf(start); return at < 0 ? '' : side.slice(at, side.indexOf(end, at) + end.length); };
  class Voice { constructor(o) { Object.assign(this, o); sockets.push(this); } open() { return this; } say() {} end() {} abort() {} rebind() { return false; } }
  const speech = createSpeaker({ emit: (m) => { if (m.pcm) heard.push(m.id); app.voiceStateFromUi(m); }, FishVoiceImpl: Voice, account: async () => ({ ok: true, credit: 5 }), beatPhrases: [] });
  const app = new Function('voiceState', 'speech', `let voiceMuted = false, turnActed = false, lastFailed = false, lastReply = '', queuedSpeechUntil = 0, saidPending = false, saidCap = null, autoTurn = null, turnVoice = null, turnProgress = null; const config = {}, saveConfig = () => {}, heardTrack = { playing: false }, yesNoOpen = new Map(), syncVoiceApproval = () => {}, stir = () => {}, namedInterruptedVoices = new WeakSet(); const ui = () => {}, pushWeb = () => {}, menu = () => {}, volumeNow = () => 100;
    ${cut('const stillToSay =', ';\n')}${cut('function voiceStateFromUi(msg) {', '\n}\n')}${cut('function setVoiceMuted(on) {', '\n}\n')} return { voiceStateFromUi, setVoiceMuted };`)(r.v, speech);
  speech.setKey('made-up');
  r.v.send('turn');
  const voice = speech.start(), socket = sockets.at(-1);
  const ends = (type = 'done', id = voice.id) => app.voiceStateFromUi({ kind: 'agent', e: { type, speech: id } });
  return { ...r, app, speech, voice, socket, lastSocket: () => sockets.at(-1), ends, sounds: () => heard.length, sound: () => socket.onAudio(new Int16Array(8), 44100) };
}

test('a first sound that comes after the turn has ended: thinking until it plays, never idle between', () => {
  const r = spokenTurn();
  r.voice.say('Your next meeting is at three.'); r.voice.end(); r.ends();
  r.pass(20_000);
  assert.equal(r.v.shown, 'thinking');
  r.sound(); r.socket.onEnd();
  assert.equal(r.v.shown, 'speaking');
  r.v.send('audio_end');
  assert.deepEqual(r.states(), ['thinking', 'speaking', 'idle']);
});

test('thinking never sticks after a turn: Stop, a failed or silent voice and a time-out each end it', async () => {
  const wait = () => new Promise((done) => setImmediate(done));
  for (const [name, end] of Object.entries({
    stop: (r) => r.speech.stop(),
    'nothing to say': (r) => r.socket.onEnd(),
    'the voice failed': async (r) => { for (let i = 0; i < 6 && r.speech.synthesizing; i++) { r.fail(); await wait(); await wait(); } },
    'time-out': (r) => r.pass(LIMITS_MS.firstSound + 2000),
  })) {
    const r = spokenTurn();
    r.fail = () => r.lastSocket().onError(Object.assign(new Error('timed out'), { heard: false }));
    r.voice.end(); r.ends();
    assert.equal(r.v.shown, 'thinking', name);
    await end(r);
    assert.equal(r.v.shown, 'idle', name);
  }
  for (const before of [(r) => r.voice.abort(), (r) => r.socket.onEnd()]) {
    const r = spokenTurn();
    before(r); r.ends();
    assert.deepEqual(r.states(), ['thinking', 'idle'], 'no sound can come any more when the turn ends');
  }
});

test('Stop stays until a late voice is done: a new voice helper does not end the wait, and Stop still ends the sound; mute ends it for good', () => {
  const changes = {
    mute: (r) => r.app.setVoiceMuted(true),
    'mute and unmute': (r) => { r.app.setVoiceMuted(true); r.app.setVoiceMuted(false); },
    'new helper': (r) => { r.v.send('helper_lost'); r.v.send('helper_ready'); },
  };
  for (const [name, change] of Object.entries(changes)) for (const when of ['before the turn ends', 'after the turn ends']) for (const stopped of [false, true]) {
    const r = spokenTurn(), label = `${name} ${when}`;
    r.voice.say('Your next meeting is at three.'); r.voice.end();
    if (when.startsWith('before')) change(r);
    r.ends();
    if (when.startsWith('after')) change(r);
    r.pass(1500);
    if (name.startsWith('mute')) {
      r.sound(); r.socket.onEnd();
      assert.deepEqual([r.v.shown, r.sounds()], ['idle', 0], `${label}: nothing is said, and unmuting says nothing old`);
      continue;
    }
    assert.equal(r.v.shown, 'thinking', label);
    if (stopped) {
      r.speech.stop(); r.sound();
      assert.deepEqual([r.v.shown, r.sounds()], ['idle', 0], `${label}, then Stop`);
      continue;
    }
    r.sound(); r.socket.onEnd();
    assert.deepEqual([r.v.shown, r.sounds()], ['speaking', 1], label);
    r.v.send('audio_end');
    assert.deepEqual(r.states(), ['thinking', 'speaking', 'idle'], label);
  }
});

test('the Mac sleeps while a voice is due: the wait ends, once', () => {
  const r = spokenTurn();
  r.voice.say('Your next meeting is at three.'); r.voice.end(); r.ends();
  r.pass(LIMITS_MS.clockJump + 5000, LIMITS_MS.clockJump + 5000);
  assert.deepEqual(r.recovered, ['mac_slept']);
  assert.equal(r.v.shown, 'idle');
});

test('a turn waits only for the voice of its own reply', () => {
  const r = spokenTurn(), first = r.voice;
  first.say('The first answer.'); first.end();
  r.v.send('turn');
  const second = r.speech.start();
  assert.notEqual(second.id, first.id);
  r.ends('done', first.id);
  assert.equal(r.v.shown, 'idle', 'the first reply was replaced: nothing of it can still be said');
  r.v.send('turn');
  r.ends('done', second.id);
  assert.equal(r.v.shown, 'thinking', 'the second is still to be said');
});

test('a request that may hold a code or a password is never saved or said after a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-secret-')), file = path.join(dir, 'open-turn.json');
  try {
    const store = createOpenTurn(file);
    for (const words of ['the code they texted me is 482913', 'my password is sunshine 1987', 'my card number is 4242', '비밀번호는 고양이야', 'my pin is forty', 'the first half is 42 42', 'my wifi password', 'it is 555 0143']) {
      store.begin(words);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).said, '', words);
      assert.equal(leftOverLine(createOpenTurn(file).takeLeftOver()), 'I was restarted before I finished your last request.');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an ending shows once: over the voice it waits, and once shown nothing brings it back', () => {
  for (const [events, times] of [
    [['turn', { type: 'turn_end', how: 'failed' }, 'audio', 'audio_end'], 1],
    [['turn', { type: 'turn_end', how: 'done', acted: true }, 'ask', 'ask_end'], 1],
    [['turn', { type: 'turn_end', how: 'failed' }, 'take', 'helper_ready'], 1],
    [['turn', { type: 'turn_end', how: 'failed', voiced: true }, 'audio', 'voice_end', 'audio_end'], 1],
    [['turn', 'audio', 'voice_end', 'audio_end', { type: 'turn_end', how: 'done', acted: true }], 1],
    [['turn', 'audio', 'audio_end', { type: 'turn_end', how: 'done', acted: true, voiced: true }, 'audio', 'voice_end', 'audio_end'], 1],
  ]) {
    const r = rig();
    for (const event of events) { r.v.send(event); r.pass(200, 100); }
    r.pass(6000, 100);
    assert.equal(r.states().filter((state) => ['done', 'failed'].includes(state)).length, times, JSON.stringify(events));
  }
  const silent = rig();
  run(silent.v, 'turn', { type: 'turn_end', how: 'failed', voiced: true });
  silent.pass(LIMITS_MS.firstSound, 100);
  assert.equal(silent.v.shown, 'thinking');
  silent.pass(200, 100);
  assert.deepEqual(silent.recovered, ['voice_never_came']);
  assert.equal(silent.v.shown, 'failed', 'the sound never came');
  const talked = rig();
  run(talked.v, 'turn', { type: 'turn_end', how: 'done', voiced: true }, 'audio');
  for (let i = 0; i < 12; i++) { talked.pass(5000); run(talked.v, 'take', { type: 'take_end', words: false }); }
  assert.ok(talked.recovered.includes('voice_never_came'), 'talking over it again and again does not put the limit off');
});

test('a result still waiting for the voice is dropped by Stop, by the next request and by the next words', () => {
  for (const drop of [['stop'], ['turn', { type: 'turn_end', how: 'ended' }, 'audio_end'], ['take', { type: 'take_end', words: true }], ['sleep', 'wake']]) {
    const r = rig();
    run(r.v, 'turn', 'audio', { type: 'turn_end', how: 'done', acted: true }, ...drop);
    r.pass(6000, 100);
    assert.ok(!r.states().includes('done'), JSON.stringify(drop));
  }
});
