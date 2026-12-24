// The voice settings as Hydra's Settings page changes them, on the real sidecar with a stand-in for Google and its own empty home.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { face } from '../faces.mjs';
import { createMacVoice } from '../macvoice.mjs';

const view = { voice: 'google', key: 'works', saved: true, asking: false, thinking: 'minimal', answers: 'Claude', mac: null };
const voice = (over = {}) => createMacVoice({ state: () => ({ ...view, value: 'fixture-key', liveKey: 'fixture-key' }), voices: ['google', 'mac'], thinking: ['minimal'], pick() {}, think() {}, save: async () => 'works', test: async () => {}, remove: async () => {}, allow() {}, ...over });

test('only the named changes, with known values, and nothing at all while the phone holds the screen', async () => {
  const no = { ok: false, error: 'not_changed' }, never = () => assert.fail('changed');
  const v = voice({ pick: never, think: never });
  for (const bad of [undefined, {}, { do: 'approveEverything', value: true }, { do: 'constructor' }, { do: 'voice', value: 'openai' }, { do: 'thinking', value: 'max' }, { do: 'key', value: ' ' }, { do: 'key', value: { a: 1 } }]) assert.deepEqual(await v.change(bad), no);
  const held = voice({ held: () => true, save: never, remove: never, pick: never });
  for (const change of [{ do: 'key', value: 'k' }, { do: 'remove' }, { do: 'voice', value: 'mac' }]) assert.deepEqual(await held.change(change), no);
});
test('a key that could not be saved says so without its words, and the next change still runs', async () => {
  const v = voice({ save: async (key) => { throw new Error(`no room for ${key}`); } });
  assert.deepEqual(await v.change({ do: 'key', value: 'AIza-fixture' }), { ok: false, error: 'not_changed' });
  assert.deepEqual(await v.change({ do: 'test' }), view);
});

const mac = process.platform === 'darwin' ? test : test.skip;
const home = mkdtempSync(path.join(os.tmpdir(), 'hydra-mac-voice-'));
const KEYS = { good: 'AIza-good-fixture', other: 'AIza-other-fixture', wrong: 'AIza-wrong-fixture', bill: 'AIza-billing-fixture', away: 'AIza-offline-fixture', full: 'AIza-limit-fixture', down: 'AIza-failing-fixture' };
let child, all = '', next = 0;
const waiting = new Map(), menus = [], pushes = [];
const ask = (cmd, extra = {}) => new Promise((resolve, reject) => {
  const id = ++next, late = setTimeout(() => reject(new Error(`${cmd}: no answer`)), 20_000);
  waiting.set(id, (result) => { clearTimeout(late); resolve(result); });
  child.stdin.write(`${JSON.stringify({ type: 'bridge_req', id, cmd, ...extra })}\n`);
});
const change = (change) => ask('setMacVoice', { change });
before(() => {
  if (process.platform !== 'darwin') return;
  const preload = `const K = ${JSON.stringify(KEYS)};
    globalThis.fetch = async (url, init = {}) => {
      const key = init.headers?.['x-goog-api-key'];
      if (!String(url).startsWith('https://generativelanguage.googleapis.com/') || String(url).includes('AIza')) throw new Error('no network in this test');
      if (key === K.good || key === K.other) return new Response('{}', { status: 200 });
      if (key === K.away) throw new TypeError('fetch failed');
      if (key === K.full || key === K.down) return new Response('later', { status: key === K.full ? 429 : 503 });
      return new Response(key === K.bill ? 'enable billing' : 'API key not valid', { status: 403 });
    };`;
  child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: home, USERPROFILE: home, TMPDIR: home, ROAMIES_DATA_DIR: home, ROAMIES_HANDS: '', ROAMIES_REMOTE: '' },
  });
  child.stderr.on('data', (chunk) => { all += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    all += `${line}\n`;
    const m = JSON.parse(line);
    if (m.type === 'menu') menus.push(m.items);
    if (m.type !== 'hydra_push') return;
    pushes.push(m.msg);
    const res = m.msg.res;
    if (res) { waiting.get(res.id)?.(res.result); waiting.delete(res.id); }
  });
});
after(async () => { if (child) { const gone = new Promise((r) => child.once('close', r)); child.kill('SIGKILL'); await gone; } rmSync(home, { recursive: true, force: true }); });

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : f.name.endsWith('.tmp') ? [] : [path.join(dir, f.name)]));
const stored = () => JSON.parse(readFileSync(files(home).find((f) => f.endsWith('test-secrets.json')), 'utf8'));
const settings = () => { const file = files(home).find((f) => f.endsWith('settings.json')); return file ? JSON.parse(readFileSync(file, 'utf8')) : {}; };
const until = async (what) => { for (let i = 0; i < 80; i++) { const got = what(); if (got) return got; await new Promise((r) => setTimeout(r, 50)); } return assert.fail(String(what)); };

mac('a key Google could not check never takes the place of one that works; with none before it, it is kept and not tested yet', async () => {
  for (const value of [KEYS.away, KEYS.full, KEYS.down]) {
    const first = await change({ do: 'key', value });
    assert.deepEqual([first.key, first.saved, (await ask('macVoice')).key], ['untested', true, 'untested'], value);
    assert.ok(Object.values(stored()).includes(value));
    await until(() => settings().liveKeyUntested === true);
    await change({ do: 'remove' });
  }
  await change({ do: 'key', value: KEYS.good });
  await until(() => settings().liveKeyUntested === false);
  for (const value of [KEYS.away, KEYS.full, KEYS.down]) {
    const next = await change({ do: 'key', value });
    assert.deepEqual([next.key, next.saved, (await ask('macVoice')).key], ['unchecked', true, 'works'], value);
    assert.ok(Object.values(stored()).includes(KEYS.good) && !Object.values(stored()).includes(value));
  }
  await change({ do: 'remove' });
});
mac('a key is added, tested, changed and removed for real', async () => {
  const start = await ask('macVoice');
  assert.deepEqual([start.voice, start.key, start.saved, start.thinking], ['google', 'missing', false, 'minimal']);
  const wrong = await change({ do: 'key', value: KEYS.wrong });
  assert.deepEqual([wrong.key, wrong.saved], ['refused', false]);
  const added = await change({ do: 'key', value: ` ${KEYS.good}\n` });
  assert.deepEqual([added.key, added.saved], ['works', true]);
  assert.ok(Object.values(stored()).includes(KEYS.good));
  const again = await change({ do: 'key', value: KEYS.wrong });
  assert.deepEqual([again.key, again.saved], ['refused', true]);
  assert.equal((await ask('macVoice')).key, 'works', 'the saved key goes on working');
  assert.ok(Object.values(stored()).includes(KEYS.good));
  assert.equal((await change({ do: 'test' })).key, 'works');
  assert.equal((await change({ do: 'key', value: KEYS.bill })).key, 'billing');
  assert.equal((await change({ do: 'key', value: KEYS.other })).key, 'works');
  assert.ok(Object.values(stored()).includes(KEYS.other) && !Object.values(stored()).includes(KEYS.good));
  const gone = await change({ do: 'remove' });
  assert.deepEqual([gone.key, gone.saved], ['missing', false]);
  assert.ok(!JSON.stringify(stored()).includes('AIza'));
});
mac('the voice and how long it thinks are changed once and read back from the app’s own settings', async () => {
  assert.equal((await change({ do: 'thinking', value: 'high' })).thinking, 'high');
  const picked = await change({ do: 'voice', value: 'mac' });
  assert.deepEqual([picked.voice, typeof picked.mac], ['mac', 'string'], 'and it says this Mac is not ready');
  await until(() => settings().liveVoice === 'mac' && settings().liveThinking === 'high');
  assert.equal((await change({ do: 'voice', value: 'google' })).voice, 'google');
});
mac('a click on an agent opens its conversation once, and the menu is sent again only when it changed', async () => {
  const items = await until(() => menus.at(-1));
  assert.deepEqual(items.filter((i) => i.rings).map((i) => i.label), ['Hydra', 'Scout', 'Builder', 'Writer', 'Reviewer', 'Tidier']);
  child.stdin.write(`${JSON.stringify({ type: 'menu', id: 'agent:scout' })}\n`);
  const asked = await until(() => pushes.find((p) => p.openAgent)?.openAgent);
  assert.equal(asked.id, 'scout');
  assert.deepEqual(await ask('agentTalk', { agent: 'scout' }), { id: 'scout', name: 'Scout', rings: face('scout'), jobs: [] });
  assert.ok(pushes.some((p) => p.openAgent === null), 'a reload does not open it again');
  assert.equal(await ask('agentTalk', { agent: '../../x' }), null);
  for (let i = 1; i < menus.length; i++) assert.notDeepEqual(menus[i], menus[i - 1]);
});
mac('no key is ever in an answer, a log, a file but the key store, or anything sent to the app', () => {
  assert.ok(!all.includes('AIza'), 'nothing that left the process');
  for (const file of files(home)) assert.ok(file.endsWith('test-secrets.json') || !readFileSync(file).includes('AIza'), file);
});
test('a choice that could not be saved is not answered as made, and goes back', async () => {
  for (const [save, saved, picks] of [[false, true, []], [true, false, ['mac', 'google']]]) {
    const picked = [], thought = [];
    const v = voice({ state: () => ({ ...view, voice: 'google', thinking: 'minimal' }), pick: (x) => picked.push(x), think: (x) => thought.push(x), disk: { save: async () => save, saved: async () => saved } });
    assert.deepEqual(await v.change({ do: 'voice', value: 'mac' }), { ok: false, error: 'not_changed' });
    assert.deepEqual(await v.change({ do: 'thinking', value: 'minimal' }), { ok: false, error: 'not_changed' });
    assert.deepEqual([picked, thought.length], [picks, picks.length]);
  }
});
