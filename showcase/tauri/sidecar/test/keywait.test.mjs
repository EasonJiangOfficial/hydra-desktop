// macOS's own question about a saved key, never answered (a real start on 2026-12-23): the whole sidecar runs as is in an
// empty home folder, with a stand-in hands helper that hangs on that question, a stand-in Ollama, and no other network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createKeyDoor, createSecrets } from '../secrets.mjs';
import { QWEN_TAG } from '../vps-model.mjs';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms, what) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error(`${what} did not happen in ${ms} ms`); await wait(20); } };

/** What the model on this Mac does with each sentence. */
const MODEL = {
  'Set the volume to thirty.': ['mac', { setting: 'volume', level: 30 }],
  'Set the volume to twenty.': ['mac', { setting: 'volume', level: 20 }],
  'Turn the Wi-Fi off.': ['mac', { setting: 'wifi', on: false }],
  'Send it.': ['press', { steps: [{ do: 'click_text', text: 'Send' }] }],
  'Pay now.': ['press', { steps: [{ do: 'click_text', text: 'Pay $20' }] }],
  'Move it to the trash.': ['menu', { path: ['File', 'Move to Trash'] }],
  'What is in my mail?': ['hand_off', {}],
  'What is three plus four?': 'Seven.',
};
async function fakeOllama(t) {
  const asked = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const x of req) body += x;
    const json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/v1/models') return json({ object: 'list', data: [{ id: QWEN_TAG, object: 'model' }] });
    if (req.url === '/api/ps') return json({ models: [] });
    if (req.url === '/api/show') return json({ capabilities: ['completion', 'vision', 'tools', 'thinking'], parameters: 'num_ctx 32768' });
    if (req.url !== '/v1/chat/completions') return json({});
    const { messages } = JSON.parse(body), last = messages.at(-1), said = JSON.stringify(messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
    const does = last.role === 'tool' ? 'Done.' : MODEL[Object.keys(MODEL).find((words) => said.includes(words))] ?? '.';
    asked.push([last.role, said.slice(-80)]);
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: QWEN_TAG, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    res.setHeader('content-type', 'text/event-stream');
    if (typeof does === 'string') { send({ role: 'assistant', content: does }); send({}, 'stop'); }
    else { send({ role: 'assistant', tool_calls: [{ index: 0, id: 'one', type: 'function', function: { name: does[0], arguments: JSON.stringify(does[1]) } }] }); send({}, 'tool_calls'); }
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { port: server.address().port, asked };
}

const KEY = '{"ok":true,"found":true,"value":"synthetic-device-key"}', NONE = '{"ok":true,"found":false}', REFUSED = '{"ok":false,"error":"keychain read failed (-25293)"}';
/** The sidecar as it starts on the owner's Mac. `first`: what macOS's question comes back with (null: nobody has answered). `after`: a silent read. */
async function start(t, { first, after = REFUSED, settings = {} }) {
  const ollama = await fakeOllama(t);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keywait-')), bin = path.join(home, 'bin'), data = path.join(home, 'HydraAgent', 'Data');
  const calls = path.join(home, 'calls'), hands = path.join(home, 'hands'), reply = path.join(home, 'reply'), state = path.join(home, 'mac.json');
  fs.mkdirSync(bin); fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(calls, '');
  for (const b of ['afplay', 'osascript', 'security', 'open', 'screencapture']) fs.writeFileSync(path.join(bin, b), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(state, JSON.stringify({ win: false, frontPid: 70, running: ['Mail'], wins: [{ id: 7, pid: 70, app: 'Mail', title: 'New Message', text: 'Send\nPay $20' }] }));
  const answer = (text) => { fs.writeFileSync(`${reply}.new`, text); fs.renameSync(`${reply}.new`, reply); };
  if (first !== null) answer(first);
  fs.writeFileSync(hands, `#!/bin/sh
printf '%s\\n' "$*" >> '${calls}'
case "$1 $2 $3" in
  "secret-get hydra-device-key ") while [ ! -f '${reply}' ]; do sleep 0.1; done; cat '${reply}';;
  "secret-get "*) echo '${after}';;
  "watch "*) while read -r _; do echo '{"ok":true,"displays":1,"front":{"app":"Mail","window":7,"title":"New Message"},"windows":[{"id":7,"app":"Mail","title":"New Message"}],"minimized":[],"apps":[]}'; done;;
  "mac "*) echo '{"ok":true,"was":50,"is":30,"now":{"volume":50,"muted":false,"wifi":true}}';;
  "menu "*) case "$2" in *confirmed*) echo '{"ok":true,"done":"moved"}';; *) echo '{"ok":false,"needsConfirm":true,"app":"Mail","label":"Move to Trash","target":{"window":7,"title":"New Message","selected":["Letter"]}}';; esac;;
  *) FAKEHANDS_STATE='${state}' FAKEHANDS_LOG='${calls}' exec '${process.execPath}' '${at('./fakehands.mjs')}' "$@";;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ onboarded: true, setupVersion: 99, introDone: true, sound: false, replies: 'voice', voice: true, autoListen: true, liveVoice: 'mac', allowActions: true,
    provider: 'openai', model: 'gpt-6.2-sol', modelMode: 'shared', hydraUrl: 'https://hydra-olive-one.vercel.app', ...settings }));
  const child = spawn(process.execPath, ['--import', at('./onlyhere.mjs'), at('../sidekick.mjs')], {
    cwd: at('..'), stdio: ['pipe', 'pipe', 'pipe'], detached: true,
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, USERPROFILE: home, ROAMIES_DATA_DIR: home, ROAMIES_HANDS: hands, TMPDIR: home, TEST_OLLAMA_PORT: String(ollama.port) },
  });
  let errors = '', id = 0, takes = 0;
  const sent = [], seen = [];
  child.stderr.on('data', (d) => { errors += d; });
  createInterface({ input: child.stdout }).on('line', (line) => { let m; try { m = JSON.parse(line); } catch { return; } sent.push(m); if (m.msg?.kind === 'agent') seen.push(m.msg.e); });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const say = (m) => child.stdin.write(JSON.stringify(m) + '\n');
  const did = () => fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  const story = () => { const d = path.join(data, 'logs'); return [errors.slice(-1500), ...fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), 'utf8').slice(-3500)), did().slice(-12).join('\n'), JSON.stringify(ollama.asked), JSON.stringify(seen.slice(-6))].join('\n---\n'); };
  const see = (f, ms, what) => until(f, ms, what).catch((e) => { throw new Error(`${e.message}\n${story()}`); });
  const app = {
    say, sent, did, see, answer, errors: () => errors, asked: ollama.asked,
    questions: () => did().filter((c) => /^secret-get \S+$/.test(c)),
    setup: async () => { const n = ++id; say({ type: 'bridge_req', id: n, cmd: 'setup' }); return (await see(() => sent.find((m) => m.msg?.res?.id === n), 8_000, 'setup')).msg.res.result; },
    wake: async () => { say({ type: 'agent_power', on: true, from: 'phrase' }); await see(() => sent.some((m) => m.msg?.kind === 'power' && m.msg.asleep === false), 5_000, 'waking'); },
    /** Says one sentence, and gives what the person sees and hears of the answer. */
    ask: async (text, over = (e) => e.type === 'done' || e.type === 'error') => {
      const take = `t${++takes}`, from = seen.length, sound = sent.length;
      say({ type: 'voice_take_started', take, via: 'phrase' });
      say({ type: 'voice_state', state: 'listening', take, via: 'phrase', mode: 'wake' });
      say({ type: 'voice_partial', take, text: text.slice(0, -4) });
      say({ type: 'voice', take, text });
      say({ type: 'voice_state', state: 'idle', take });
      await see(() => seen.slice(from).some(over), 12_000, `the end of "${text}"`);
      const events = seen.slice(from);
      return { text: events.map((e) => (e.type === 'text' ? e.text : e.type === 'error' ? e.message : '')).join(''), sounds: () => sent.slice(sound).filter((m) => m.type === 'voice_play' && m.msg?.pcm).length };
    },
  };
  say({ type: 'ui_ready' });
  await see(() => did().some((c) => c === 'secret-get hydra-device-key'), 20_000, 'the first read');
  await see(() => sent.some((m) => m.msg?.localModel?.state === 'ready'), 20_000, "this Mac's model");
  say({ type: 'voice_ready' });
  return app;
}
const volume = (app, to) => app.did().filter((c) => c.startsWith('mac ') && c.includes(`"set":"volume","value":${to}`)).length;

/** Awake by its name, one request on this Mac, one question, and one more request with Hydra's voice off. */
async function works(app) {
  await app.wake();
  await app.ask('Set the volume to thirty.');
  assert.equal(volume(app, 30), 1);
  const answer = await app.ask('What is three plus four?');
  assert.match(answer.text, /Seven/);
  await app.see(() => answer.sounds(), 8_000, 'a spoken answer');
  app.say({ type: 'menu', id: 'voice:mute' });
  const muted = await app.ask('Set the volume to twenty.');
  assert.equal(volume(app, 20), 1);
  await wait(300);
  assert.equal(muted.sounds(), 0, 'muted: done, and not a sound');
}
const STATES = {
  'the question is still open': { first: null, setup: { ok: false, error: 'keychain' } },
  'the question was refused': { first: REFUSED, setup: { ok: false, error: 'keychain' } },
  'the question went away without an answer': { first: '', setup: { ok: false, error: 'keychain' } },
  'there is no key': { first: NONE, after: NONE, paired: false },
  'the key was allowed': { first: KEY, after: NONE, paired: true },
};
describe('the pairing key', { concurrency: 3 }, () => {
  for (const [name, { setup, paired, ...how }] of Object.entries(STATES)) test(name, { timeout: 60_000 }, async (t) => {
    const app = await start(t, how);
    await works(app);
    const now = await app.setup();
    if (setup) assert.deepEqual(now, setup); else assert.equal(now.paired, paired);
    assert.equal(app.questions().length, 1, 'macOS asked once in this start');
  });

  test('answered late, it links by itself', { timeout: 60_000 }, async (t) => {
    const app = await start(t, { first: null });
    await app.wake();
    await app.ask('Set the volume to thirty.');
    app.answer(KEY);
    let now;
    for (let i = 0; i < 20 && !now?.paired; i++) { now = await app.setup(); await wait(100); }
    assert.equal(now.paired, true);
    await app.ask('Set the volume to twenty.');
    assert.deepEqual([volume(app, 30), volume(app, 20), app.questions().length], [1, 1, 1]);
  });

  test('a request for Hydra itself says why it can not be done and what to press, and the next request works', { timeout: 60_000 }, async (t) => {
    const app = await start(t, { first: REFUSED });
    await app.wake();
    assert.match((await app.ask('What is in my mail?')).text, /isn’t linked to Hydra.*Allow.*Settings/);
    await app.ask('Set the volume to thirty.');
    assert.equal(volume(app, 30), 1);
  });
  test('while the question is open, that line names the question', { timeout: 60_000 }, async (t) => {
    const app = await start(t, { first: null });
    await app.wake();
    assert.match((await app.ask('What is in my mail?')).text, /isn’t linked to Hydra.*Always Allow/);
  });

  test("Google's key unread: this Mac's model answers, one line says so once, and the key is left alone", { timeout: 60_000 }, async (t) => {
    const app = await start(t, { first: KEY, settings: { liveVoice: 'google' } });
    await app.wake();
    const one = await app.ask('What is three plus four?'), two = await app.ask('What is three plus four?');
    assert.match(one.text, /Seven.*can’t read its saved key/);
    assert.doesNotMatch(two.text, /saved key/);
    assert.equal(app.did().filter((c) => c === 'secret-get gemini-live --no-ui').length, 1);
    assert.equal(app.questions().length, 1);
  });
});

describe('while the key is unread, what always asks still asks', { concurrency: 2 }, () => {
  const asks = (e) => e.type === 'ask' || e.type === 'done' || e.type === 'error';
  for (const [what, words, done] of [['sending', 'Send it.', /^act |^\["act"/], ['paying', 'Pay now.', /^act |^\["act"/], ['deleting', 'Move it to the trash.', /^menu .*confirmed/], ['a setting that cuts Hydra off', 'Turn the Wi-Fi off.', /"set":"wifi"/]])
    test(what, { timeout: 60_000 }, async (t) => {
      const app = await start(t, { first: null, settings: { approveAll: true } });
      await app.wake();
      await app.ask(words, () => app.sent.some((m) => JSON.stringify(m).includes("Don't allow")) || app.did().some((c) => done.test(c)));
      await wait(300);
      assert.deepEqual(app.did().filter((c) => done.test(c)), [], 'nothing is done before the yes');
      assert.ok(app.sent.some((m) => JSON.stringify(m).includes("Don't allow")), 'a yes or no question is on screen');
    });
});

const quiet = { front: 'hydra-device-key', others: ['gemini-live', 'fish-audio'] };
/** A Keychain from another build: silent reads are refused, and `answer` is what the person says to macOS's own question. */
function foreign(answer) {
  const asked = [], silent = [];
  const store = createSecrets({ platform: 'darwin', hands: '/x', exec: async (_cmd, [, name, still]) => {
    (still ? silent : asked).push(name);
    return { stdout: !still && answer(name) ? '{"ok":true,"found":true,"value":"made-up"}' : '{"ok":false,"error":"keychain read failed (-25293)"}' };
  } });
  return { store, asked, silent };
}
const door = (store) => {
  const logged = [], later = [], got = new Map();
  const d = createKeyDoor({ log: (key, why) => logged.push(`${key}: ${why}`), schedule: (f) => { later.push(f); } });
  const load = (name) => d.load(name, async (how) => { if (!got.has(name)) got.set(name, await store.get(name, how)); });
  return { d, load, logged, later, got };
};

test('a refused key is told once and never asked for again, until the person says so', async () => {
  let yes = false;
  const { store, asked, silent } = foreign(() => yes), { d, load, logged, later, got } = door(store);
  await Promise.all(quiet.others.map(load));
  assert.deepEqual([asked, silent.length, logged.length, later.length, d.shut], [[], 2, 2, 0, quiet.others]);
  await d.allow();
  assert.deepEqual([asked, d.shut, got.size], [quiet.others, quiet.others, 0], 'they said no: it stays shut');
  yes = true;
  await Promise.all([d.allow(), d.allow()]);
  assert.deepEqual([asked.length, d.shut, [...got.keys()], d.asking], [4, [], quiet.others, false], 'two presses are one question each');
  await d.allow();
  assert.equal(asked.length, 4);
});

test('the pairing key asks once at the start; unanswered and then refused, it waits for the person', async () => {
  let yes = false;
  const { store, asked, silent } = foreign(() => yes), { d, load, later, got } = door(store);
  await load(quiet.front);
  assert.deepEqual([asked, silent, later.length, d.shut], [[quiet.front], [], 0, [quiet.front]]);
  yes = true;
  await d.allow();
  assert.deepEqual([asked.length, d.shut, got.get(quiet.front)], [2, [], 'made-up']);
});

test('a locked keychain is tried again, and says the same thing only once', async () => {
  let locked = true;
  const store = createSecrets({ platform: 'darwin', hands: '/x', exec: async () => ({ stdout: locked ? '{"ok":false,"error":"keychain read failed (-25308)"}' : '{"ok":true,"found":true,"value":"made-up"}' }) });
  const { d, load, logged, later, got } = door(store);
  await load('fish-audio');
  for (let i = 0; i < 3; i++) await later.shift()();
  assert.deepEqual([logged.length, d.shut, later.length], [1, [], 1]);
  locked = false;
  await later.shift()();
  assert.equal(got.get('fish-audio'), 'made-up');
});

test('the link to Hydra is asked about first', async () => {
  const { store, asked } = foreign(() => true), { d, load } = door(store);
  await store.get(quiet.front, { ask: false });
  asked.length = 0;
  for (const name of [...quiet.others]) await load(name);
  await d.load(quiet.front, async ({ ask }) => { if (!ask) throw new Error('keychain read failed (-25293)'); await store.get(quiet.front, { ask }); });
  await d.allow();
  assert.deepEqual(asked, [quiet.front, ...quiet.others]);
});

test('a key pasted again opens the door without a question', async () => {
  const { store, asked } = foreign(() => false), { d, load } = door(store);
  await load('fish-audio');
  d.opened('fish-audio');
  await d.allow();
  assert.deepEqual([d.shut, asked], [[], []]);
});
