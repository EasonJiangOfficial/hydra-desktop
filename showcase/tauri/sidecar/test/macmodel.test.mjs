// This Mac's own model (docs/BRIDGE.md), through the whole sidecar: sidekick.mjs runs as is in an empty home folder, asked
// the way the window and the panel ask. Its fetches go to a stand-in Ollama and a stand-in Hydra here, and nowhere else.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createMacModel } from '../mac-model.mjs';
import { MAC_QWEN_MODEL, QWEN_TAG } from '../vps-model.mjs';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const fixture = JSON.parse(fs.readFileSync(at('../../../../docs/fixtures/local-model.json'), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms, what) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error(`${what} did not happen in ${ms} ms`); await wait(20); } };
const ACCOUNT = 'claude-opus-5-5';

/** Ollama as it answers: the list, what's loaded, each model's abilities. `slowFor`: how long the first answers take. */
async function fakeOllama({ slowFor = 0, tags = [QWEN_TAG], port = 0 } = {}) {
  const opened = Date.now(), asked = [];
  const server = http.createServer(async (req, res) => {
    asked.push(req.url);
    for await (const _ of req);
    await wait(opened + slowFor - Date.now());
    const body = req.url === '/v1/models' ? { object: 'list', data: tags.map((id) => ({ id, object: 'model' })) }
      : req.url === '/api/ps' ? { models: [] }
      : req.url === '/api/show' ? { capabilities: ['completion', 'vision', 'tools', 'thinking'], parameters: 'num_ctx 32768' } : {};
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { asked, port: server.address().port, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}

function newHome(t, settings = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'macmodel-')), bin = path.join(home, 'bin'), data = path.join(home, 'HydraAgent', 'Data');
  fs.mkdirSync(bin); fs.mkdirSync(data, { recursive: true });
  for (const b of ['afplay', 'say', 'osascript', 'security', 'open']) fs.writeFileSync(path.join(bin, b), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ onboarded: true, setupVersion: 99, introDone: true, sound: false, ...settings }));
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return { home, bin, data, saved: () => JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')) };
}

/** The sidecar, with the shell's side of the bridge. */
function open(t, place, port) {
  const preload = `const real = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const u = new URL(typeof input === 'string' ? input : input.url ?? input);
      if (u.host === '127.0.0.1:11434') return real('http://127.0.0.1:${port}' + u.pathname + u.search, init);
      if (u.pathname === '/api/agent/state') return Response.json({ ok: true, settings: { model: '${ACCOUNT}', effortLive: 'low' } }, { headers: { 'x-hydra-settings-only': '1' } });
      throw new TypeError('fetch failed: no network in this test');
    };`;
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), at('../sidekick.mjs')], {
    cwd: at('..'), stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: `${place.bin}:/usr/bin:/bin`, HOME: place.home, USERPROFILE: place.home, ROAMIES_DATA_DIR: place.home, ROAMIES_HANDS: '', TMPDIR: place.home },
  });
  let log = '', id = 0, live = true;
  const pushes = [], results = new Map(), notes = [];
  child.stderr.on('data', (d) => { log = (log + d).slice(-4000); });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.type === 'hydra_push' && m.msg.res) results.set(m.msg.res.id, m.msg.res.result);
    if (m.type === 'hydra_push' && m.msg.localModel !== undefined) pushes.push(m.msg.localModel);
    if (JSON.stringify(m).includes('Your model did not change')) notes.push(m);
  });
  const gone = new Promise((r) => child.once('exit', () => { live = false; r(); }));
  const say = (m) => child.stdin.write(JSON.stringify(m) + '\n');
  const app = {
    pushes, notes, say, get log() { return log; },
    ask: async (cmd, more = {}, ms = 4_000) => { const n = ++id; say({ type: 'bridge_req', id: n, cmd, ...more }); await until(() => results.has(n), ms, `an answer to ${cmd}`); return results.get(n); },
    close: async () => { if (live) child.kill('SIGKILL'); await gone; },
  };
  t.after(app.close);
  say({ type: 'ui_ready' });
  return app;
}
/** Paired with the account's model read, as after any launch. */
async function paired(t, place, port) {
  fs.writeFileSync(path.join(place.data, 'test-secrets.json'), JSON.stringify({ 'hydra-device-key': 'synthetic-device-key' }), { mode: 0o600 });
  const app = open(t, place, port);
  await until(() => place.saved().hydraUrl, 20_000, 'pairing');
  return app;
}
const model = (selected, state) => ({ id: MAC_QWEN_MODEL, name: 'Qwen3.5 4B', selected, state });
const pickIt = async (app) => { let r; for (let i = 0; i < 40; i++) { r = await app.ask('useLocalModel', { on: true }); if (!/Wait for Hydra/.test(r.message ?? '')) break; await wait(100); } return r; };

describe('the whole sidecar', { concurrency: 3 }, () => {
test('an Ollama that takes 9 s to answer is waking: shown, picked at once, ready when it answers, never off', { timeout: 60_000 }, async (t) => {
  const place = newHome(t), ollama = await fakeOllama({ slowFor: 9_000 }); t.after(ollama.close);
  const app = await paired(t, place, ollama.port);
  assert.deepEqual(await app.ask('localModel'), model(false, 'waking'));
  assert.deepEqual(await pickIt(app), { ok: true });
  assert.deepEqual(await app.ask('localModel'), model(true, 'waking'));
  await until(() => app.pushes.at(-1)?.state === 'ready', 25_000, 'ready');
  assert.deepEqual(app.pushes.at(-1), model(true, 'ready'));
  assert.ok(!app.pushes.some((p) => p?.state === 'off'));
  assert.equal(place.saved().model, MAC_QWEN_MODEL);
  assert.equal(place.saved().modelMode, 'native');
});

test('the panel takes the pick from a slow Ollama too', { timeout: 60_000 }, async (t) => {
  const place = newHome(t), ollama = await fakeOllama({ slowFor: 9_000 }); t.after(ollama.close);
  const app = open(t, place, ollama.port);
  await wait(1500);
  app.say({ type: 'menu', id: 'model:local:' + MAC_QWEN_MODEL, via: 'panel' });
  await until(() => place.saved().model === MAC_QWEN_MODEL, 6_000, 'the pick');
  assert.deepEqual(app.notes, []);
});

test('an Ollama that refuses is off: nothing changes, the words say what to do, and opening it brings the model back', { timeout: 60_000 }, async (t) => {
  const place = newHome(t), ollama = await fakeOllama(); await ollama.close();
  const app = await paired(t, place, ollama.port);
  assert.deepEqual(await app.ask('localModel'), model(false, 'off'));
  assert.deepEqual(await pickIt(app), fixture.answers.find((a) => !a.value.ok).value);
  assert.deepEqual(await app.ask('localModel'), model(false, 'off'));
  assert.notEqual(place.saved().model, MAC_QWEN_MODEL);
  const back = await fakeOllama({ port: ollama.port }); t.after(back.close);
  await app.ask('localModel');
  await until(() => app.pushes.at(-1)?.state === 'ready', 5_000, 'ready');
  assert.deepEqual(await pickIt(app), { ok: true });
});

test('an Ollama without the model is off, and says so', { timeout: 60_000 }, async (t) => {
  const place = newHome(t), ollama = await fakeOllama({ tags: ['gemma4:12b'] }); t.after(ollama.close);
  const app = await paired(t, place, ollama.port);
  assert.deepEqual(await app.ask('localModel'), model(false, 'off'));
  const r = await pickIt(app);
  assert.equal(r.ok, false);
  assert.match(r.message, /does not have Qwen3\.5 4B yet.*did not change/);
});

test('after a restart the saved pick is still in use while Ollama wakes, and when it is closed', { timeout: 90_000 }, async (t) => {
  const pick = { provider: 'local', model: MAC_QWEN_MODEL, modelMode: 'native', lastSharedModel: ACCOUNT };
  const slow = newHome(t, pick), ollama = await fakeOllama({ slowFor: 9_000 }); t.after(ollama.close);
  const closed = newHome(t, pick), dead = await fakeOllama(); await dead.close();
  const [a, b] = await Promise.all([paired(t, slow, ollama.port), paired(t, closed, dead.port)]);
  assert.deepEqual(await a.ask('localModel'), model(true, 'waking'));
  assert.deepEqual(await b.ask('localModel'), model(true, 'off'));
  await until(() => a.pushes.at(-1)?.state === 'ready', 25_000, 'ready');
  for (const app of [a, b]) assert.ok(app.pushes.every((p) => p === null || p.selected), 'the pick never leaves');
  assert.equal(closed.saved().model, MAC_QWEN_MODEL);
});

test('a double click picks once; the same account model comes back when asked, and a second click changes nothing', { timeout: 60_000 }, async (t) => {
  const place = newHome(t), ollama = await fakeOllama(); t.after(ollama.close);
  const app = await paired(t, place, ollama.port);
  assert.deepEqual(await app.ask('localModel'), model(false, 'ready'));
  assert.deepEqual(await pickIt(app), { ok: true });
  assert.deepEqual(await app.ask('useLocalModel', { on: false }), { ok: true });
  const from = app.pushes.length;
  assert.deepEqual(await Promise.all([app.ask('useLocalModel', { on: true }), app.ask('useLocalModel', { on: true })]), [{ ok: true }, { ok: true }]);
  await wait(300);
  assert.deepEqual(app.pushes.slice(from), [model(true, 'ready')]);
  assert.equal(place.saved().lastSharedModel, ACCOUNT);
  assert.deepEqual(await app.ask('useLocalModel', { on: false }), { ok: true });
  assert.deepEqual(await app.ask('useLocalModel', { on: false }), { ok: true });
  assert.deepEqual(await app.ask('localModel'), model(false, 'ready'));
  assert.deepEqual(app.pushes.slice(from), [model(true, 'ready'), model(false, 'ready')]);
  await until(() => place.saved().modelMode === 'shared', 3_000, 'the account model');
  assert.equal(place.saved().model, ACCOUNT);
  assert.deepEqual(await Promise.all([app.ask('useLocalModel', { on: true }), app.ask('useLocalModel', { on: false })]).then((r) => r[1]), { ok: true });
  assert.deepEqual(await app.ask('localModel'), model(false, 'ready'), 'the last click wins');
});
});

test('one pick is one ask, a busy server keeps a ready model ready, and each miss waits longer', async () => {
  const timers = [], states = [], asks = [];
  let reply = async () => ({ ok: true, models: [{ id: 'm' }] });
  const mac = createMacModel({ id: 'm', ask: (ms) => { asks.push(ms); return reply(); }, onChange: (s) => states.push(s), setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  await Promise.all([mac.look(), mac.look(), mac.look()]);
  assert.deepEqual(asks, [1500]);
  assert.deepEqual(states, ['ready']);
  let end; const slow = async () => ({ ok: false, slow: true, models: [] });
  reply = () => (asks.length % 2 ? new Promise((r) => { end = r; }) : slow());
  assert.equal(await mac.look(), 'ready');
  assert.deepEqual(asks, [1500, 1500, 30_000]);
  reply = slow; end(await slow()); await wait(0);
  assert.equal(mac.state, 'waking');
  const waits = [];
  for (let i = 0; i < 6; i++) { const timer = timers.at(-1); waits.push(timer.ms); timer.fn(); await wait(2); }
  assert.deepEqual(waits, [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  const waiting = mac.wait(5_000);
  await wait(2); timers.findLast((x) => x.ms === 5_000).fn();
  assert.equal(await waiting, 'waking', 'a request waits only so long');
  mac.stop();
});
