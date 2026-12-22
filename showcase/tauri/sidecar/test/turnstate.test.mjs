import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { createTurnState, errorId, faceOf, FLASH_MS, LIMITS_MS, next, VOICE_STATES } from '../turnstate.mjs';
import { createOpenTurn, leftOverLine } from '../openturn.mjs';

function rig() {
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
  return { v, shown, recovered, pass, jump: (ms) => { clock += ms; v.tick(); }, states: () => shown.map((m) => m.state) };
}
const run = (v, ...events) => { for (const e of events) v.send(e); };

test('one spoken request walks through its states in order, each published once', () => {
  const { v, states, shown, pass } = rig();
  run(v, 'sleep', 'wake', 'take');
  pass(700, 100);
  run(v, 'words', 'words', { type: 'take_end', words: true }, 'turn', 'tool', 'tool_end', 'audio');
  run(v, { type: 'turn_end', how: 'done', acted: true }, 'audio_end');
  pass(1000, 100);
  assert.deepEqual(states(), ['asleep', 'woke', 'hearing', 'idle', 'thinking', 'working', 'thinking', 'speaking', 'done', 'idle']);
  assert.deepEqual(shown.map((m) => m.seq), shown.map((_, i) => i + 1));
  assert.equal(shown.find((m) => m.state === 'done').ms, 900);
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
    'audio', 'audio_end', { type: 'turn_end', how: 'done' }, 'stop', 'helper_lost', 'helper_ready'];
  const first = { asleep: false, take: false, open: false, words: false, asking: false, turn: 'none', tool: false, voice: 'silent', helper: true };
  const seen = new Map([[JSON.stringify(first), first]]), queue = [first];
  while (queue.length) {
    const s = queue.shift();
    for (const e of events) {
      const n = next(s, typeof e === 'string' ? { type: e } : e), key = JSON.stringify(n);
      assert.ok(VOICE_STATES.includes(faceOf(n)));
      assert.ok(!(n.take && n.voice === 'speaking'), `speaks over the person: ${key}`);
      assert.ok(n.take || n.voice !== 'held', `voice held with nobody talking: ${key}`);
      assert.ok(!n.asleep || (!n.take && n.turn === 'none' && n.voice === 'silent' && !n.asking), `busy while asleep: ${key}`);
      assert.ok(n.take || !n.open, `an open call with no take: ${key}`);
      assert.ok(n.helper || !n.take, `a take with no microphone: ${key}`);
      assert.ok(n.turn === 'running' || !n.tool, `a tool with no turn: ${key}`);
      if (!seen.has(key)) { seen.set(key, n); queue.push(n); }
    }
  }
  assert.ok(seen.size > 40 && seen.size < 200, String(seen.size));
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
    assert.equal(open().takeLeftOver(), 'Plan my trip');
    assert.equal(open().takeLeftOver(), null);
    open().begin('Plan my trip'); open().end();
    assert.equal(open().takeLeftOver(), null);
    open().begin('Plan my trip'); clock += 11 * 60_000;
    assert.equal(open().takeLeftOver(), null);
    assert.match(leftOverLine('Plan my trip'), /Plan my trip/);
    fs.writeFileSync(file, 'old', { mode: 0o644 });
    open().begin('Plan my trip');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'an older, wider file is replaced');
    for (const secret of ['Pay with 4242 4242 4242 4242', 'my card is four two four two four two four two four two four two four two four two', 'show me my password', `use ${'x '.repeat(110)} and the key sk-ant-REDACTED`]) {
      open().begin(secret);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).said, '', secret);
      assert.equal(open().takeLeftOver(), '');
    }
    assert.doesNotMatch(leftOverLine(''), /[“”]/);
    const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
    assert.match(side, /m\.type === 'app_quit'\) openTurn\.end\(\);/);
    const shell = fs.readFileSync(new URL('../../src-tauri/src/main.rs', import.meta.url), 'utf8');
    assert.match(shell, /!restarting \{\s*to_sidecar\(app, &json!\(\{ "type": "app_quit" \}\)\);/, 'quitting on purpose is not a cut-off request, a crash or an update is');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

const doc = fs.readFileSync(new URL('../../../../docs/voice-web-contract.md', import.meta.url), 'utf8');
const table = (heading) => {
  const lines = doc.slice(doc.indexOf(`## ${heading}`)).split('\n').slice(1), start = lines.findIndex((l) => l.startsWith('|')), body = lines.slice(start);
  const [head, , ...rows] = body.slice(0, body.findIndex((l) => !l.startsWith('|'))).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  return new Map(rows.map((r) => [r[0].replaceAll('`', ''), Object.fromEntries(head.map((h, i) => [h.replaceAll('`', ''), r[i]]))]));
};
const fixture = JSON.parse(doc.match(/```json\n([^]*?)```/)[1]);

test('the contract the web app reads names the same states and flash times in both tables', () => {
  assert.deepEqual(doc.match(/type VoiceState = (.+);/)[1].split(' | ').map((s) => s.slice(1, -1)), VOICE_STATES);
  assert.deepEqual([...table('What the page shows').keys()], VOICE_STATES);
  const times = table('When each state comes and goes');
  assert.deepEqual([...times.keys()], VOICE_STATES);
  assert.deepEqual(VOICE_STATES.map((s) => Number(times.get(s).ms) || undefined), VOICE_STATES.map((s) => FLASH_MS[s]));
  assert.match(doc, new RegExp(`\`Hydra could not send the mail\\.\` gives \`${errorId('Hydra could not send the mail.')}\``));
});

test('the fixture holds every state, both restarts and a state the page does not know', () => {
  const seen = fixture.map((f) => f.voice);
  assert.deepEqual([...new Set(seen.map((v) => v.state))].filter((s) => VOICE_STATES.includes(s)).sort(), [...VOICE_STATES].sort());
  assert.ok(seen.some((v, i) => i && v.seq < seen[i - 1].seq) && seen.some((v, i) => i && v.seq === seen[i - 1].seq && v.at !== seen[i - 1].at) && seen.some((v) => !VOICE_STATES.includes(v.state)));
  for (const v of seen) assert.deepEqual([v.ms, v.error], [FLASH_MS[v.state], v.state === 'failed' ? errorId('Hydra could not send the mail.') : undefined], v.state);
});

const web = path.join(process.env.HYDRA_WEB ?? path.join(os.homedir(), 'hydra-elevate'), 'src/components/agent');
const noWeb = !fs.existsSync(path.join(web, 'rings/engine.ts')) && 'no web code on this Mac';
const webFile = (file) => fs.readFileSync(path.join(web, file), 'utf8');
const ringOf = () => {
  const source = (file, name) => { const all = webFile(file), at = all.indexOf(`export function ${name}`); assert.ok(at >= 0, name); return all.slice(at + 7, all.indexOf('\n}\n', at) + 3); };
  return new Function(`${stripTypeScriptTypes(source('orb-forms.ts', 'formOf') + source('rings/engine.ts', 'ringStateOf'))}; return ringStateOf;`)();
};
const input = (row) => ({ status: row['state.status'], phase: row.Phase, takeOpen: row.takeOpen === 'yes', needsYou: row.needsYou === 'yes' });

test('every row of the contract makes the web’s own ring show what the row says', { skip: noWeb }, () => {
  const ringStateOf = ringOf(), rows = table('What the page shows');
  for (const [state, row] of rows) for (const work of [false, true]) {
    assert.equal(ringStateOf(input(row), { work }), work && state === 'thinking' ? 'working' : row['Ring look'], state);
  }
  const phases = webFile('types.ts').match(/type AgentPhase = (.+);/)[1], statuses = webFile('types.ts').match(/type AgentStatus = (.+);/)[1];
  for (const [, row] of rows) assert.ok(phases.includes(`"${row.Phase}"`) && statuses.includes(`"${row['state.status']}"`));
  const latch = { work: false }, OLD = { Asleep: 'asleep', Listening: 'listening', Thinking: 'thinking', Speaking: 'speaking' };
  for (const { voice, state, ring } of fixture) {
    const row = rows.get(voice.state), old = OLD[state];
    assert.equal(ringStateOf(row ? input(row) : { status: old, phase: old === 'thinking' ? 'thinking' : 'idle' }, latch), ring, `${voice.state} ${voice.seq}`);
  }
});

test('the level, running, approvals and phrases columns are today’s web code, plus the question that waits', { skip: noWeb }, () => {
  assert.match(webFile('agent-panel.tsx'), /const running = state\.status === "thinking" \|\| state\.status === "speaking";/);
  assert.match(webFile('controller.ts'), /const poll = !!this\.bridge && this\.desktopState === "thinking";/);
  assert.match(webFile('home-stage.tsx'), /state\.status !== "thinking"/);
  assert.match(webFile('controller.ts'), /status === "speaking" \? this\.levels\.out : status === "listening" && !this\.state\.deafened \? this\.levels\.mic : 0/);
  for (const [state, row] of table('What the page shows')) {
    const status = row['state.status'], asks = state === 'asking';
    assert.deepEqual([state, row['Chat counts it as running'], row['Approvals fetched'], row['Home phrases'], row['Level comes from']], [state,
      asks || ['thinking', 'speaking'].includes(status) ? 'yes' : 'no', asks || status === 'thinking' ? 'yes' : 'no', asks || status === 'thinking' ? 'hidden' : 'shown',
      asks ? '`outputLevel` while it is over 0, else `micLevel`' : { speaking: '`outputLevel`', listening: '`micLevel`' }[status] ?? 'none']);
    assert.ok(row['Screen-reader words'], state);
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
  assert.match(side, /how: 'failed', voiced: !!e\.speech, line: e\.message \}/);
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
  assert.equal(after.v.shown, 'idle', 'the reason is still to be said');
  after.v.send('audio');
  after.pass(3000, 100);
  after.v.send('audio_end');
  assert.equal(after.v.shown, 'failed');
  after.pass(1700, 100);
  assert.equal(after.v.shown, 'idle');

  const next = rig();
  run(next.v, 'turn', 'audio', { type: 'turn_end', how: 'done', acted: true }, 'take', { type: 'take_end', words: true }, 'turn', { type: 'turn_end', how: 'ended' });
  assert.equal(next.v.shown, 'idle', 'an old result never shows after the next request');
});

test('a request that may hold a code or a password is never saved or said after a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-secret-')), file = path.join(dir, 'open-turn.json');
  try {
    const store = createOpenTurn(file);
    for (const words of ['the code they texted me is 482913', 'my password is sunshine 1987', 'my card number is 4242', '비밀번호는 고양이야', 'my pin is forty', 'the first half is 42 42', 'my wifi password', 'it is 555 0143']) {
      store.begin(words);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).said, '', words);
      assert.equal(leftOverLine(store.takeLeftOver()), 'I was restarted before I finished your last request.');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an ending shows once: over the voice it waits, and once shown nothing brings it back', () => {
  for (const [events, times] of [
    [['turn', { type: 'turn_end', how: 'failed' }, 'audio', 'audio_end'], 1],
    [['turn', { type: 'turn_end', how: 'done', acted: true }, 'ask', 'ask_end'], 1],
    [['turn', { type: 'turn_end', how: 'failed' }, 'take', 'helper_ready'], 1],
    [['turn', { type: 'turn_end', how: 'failed', voiced: true }, 'audio', 'audio_end'], 1],
    [['turn', 'audio', 'audio_end', { type: 'turn_end', how: 'done', acted: true, voiced: true }], 1],
  ]) {
    const r = rig();
    for (const event of events) { r.v.send(event); r.pass(200, 100); }
    r.pass(6000, 100);
    assert.equal(r.states().filter((state) => ['done', 'failed'].includes(state)).length, times, JSON.stringify(events));
  }
  const silent = rig();
  run(silent.v, 'turn', { type: 'turn_end', how: 'failed', voiced: true });
  silent.pass(LIMITS_MS.firstSound - 100, 100);
  assert.equal(silent.v.shown, 'idle');
  silent.pass(200, 100);
  assert.equal(silent.v.shown, 'failed', 'the sound never came');
});

test('a result still waiting for the voice is dropped by Stop, by the next request and by the next words', () => {
  for (const drop of [['stop'], ['turn', { type: 'turn_end', how: 'ended' }, 'audio_end'], ['take', { type: 'take_end', words: true }], ['sleep', 'wake']]) {
    const r = rig();
    run(r.v, 'turn', 'audio', { type: 'turn_end', how: 'done', acted: true }, ...drop);
    r.pass(6000, 100);
    assert.ok(!r.states().includes('done'), JSON.stringify(drop));
  }
});
