// The Mac's settings as Hydra's Settings page changes them: the rules on their own, then the real sidecar in an empty home.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHANGES, createMacSettings } from '../macsettings.mjs';
import { createLimits } from '../limits.mjs';

const NO = { ok: false, error: 'not_changed' };
const fail = () => assert.fail('ran');

test('the Mac app lets through exactly the changes the sidecar knows', () => {
  const rust = readFileSync(new URL('../../src-tauri/src/hydra.rs', import.meta.url), 'utf8');
  const names = [...rust.match(/const MAC_CHANGES[^=]*= \[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names.toSorted(), CHANGES.toSorted());
});
test('nothing runs for an unknown name or value, and nothing at all while the phone holds the screen', async () => {
  const s = { mics: [], models: [], textModels: [], langs: ['auto'], waits: [8], shortcuts: [{ id: 'talk', keys: 'control+option', pairs: ['control+option'] }], accounts: [], apps: [], servers: [], jobs: [], agents: [], speech: { key: 'missing', models: [] }, keep: 'talk', keys: 'open' };
  const parts = { view: () => s, run: fail, saveKey: fail, server: { connect: fail, remove: fail } };
  const m = createMacSettings(parts);
  for (const bad of [undefined, null, {}, { do: 'constructor' }, { do: 'toString', value: 'on' }, { do: 'approveEverything', value: 'on' }, { do: 'volume', value: 40 }, { do: 'volume', value: '101' }, { do: 'volume', value: '-1' },
    { do: 'effects', value: 'true' }, { do: 'mic', value: 'x' }, { do: 'keep', value: 'constructor' }, { do: 'lang', value: 'xx' }, { do: 'wait', value: '9' }, { do: 'shortcut', value: 'talk:off' }, { do: 'shortcut', value: 'talk:command' },
    { do: 'place', value: 'toString' }, { do: 'job', value: 'x:y' }, { do: 'effort', value: 'sub_x:low' }, { do: 'effort', value: ':' }, { do: 'backupModel', value: '3:' }, { do: 'signIn', value: 'x' }, { do: 'app', value: 'remove:x' },
    { do: 'allow' }, { do: 'forgetSpeechKey' }, { do: 'server', value: 'connect:x' }, { do: 'server', value: 'constructor:x' }]) assert.deepEqual(await m.change(bad), NO, JSON.stringify(bad));
  const held = createMacSettings({ ...parts, held: () => true });
  for (const change of [{ do: 'effects', value: 'on' }, { do: 'key', for: 'fish', value: 'k' }]) assert.deepEqual(await held.change(change), { ok: false, error: 'phone_view' });
});
test('a change the Mac did not take is never answered as done, and one that failed says nothing of why', async () => {
  const s = { effects: false }, ran = [];
  const m = createMacSettings({ view: () => ({ ...s }), run: (id) => { ran.push(id); }, saveKey: async (_, v) => { throw new Error(`no room for ${v}`); }, server: {} });
  assert.deepEqual(await m.change({ do: 'effects', value: 'on' }), { ok: false, error: 'not_taken' });
  assert.deepEqual(await m.change({ do: 'key', for: 'fish', value: 'fixture-secret' }), NO);
  assert.deepEqual(await m.change({ do: 'effects', value: 'off' }), { effects: false });
  assert.deepEqual(ran, ['sound'], 'asking for what is already so runs nothing');
});
test('two changes at once land one after the other, each on what the one before left', async () => {
  const s = { effects: false, lite: false }, order = [];
  const m = createMacSettings({ view: () => ({ ...s }), server: {}, saveKey: fail, run: async (id) => { order.push(`${id}+`); await new Promise((r) => setTimeout(r, 5)); if (id === 'sound') s.effects = !s.effects; else s.lite = !s.lite; order.push(`${id}-`); } });
  const [a, b, c] = await Promise.all([m.change({ do: 'effects', value: 'on' }), m.change({ do: 'effects', value: 'on' }), m.change({ do: 'lite', value: 'on' })]);
  assert.deepEqual([a.effects, b.effects, c.lite, order], [true, true, true, ['sound+', 'sound-', 'lite+', 'lite-']]);
});
test('a limit keeps when it began, so its ring can empty', () => {
  let t = 1000;
  const limits = createLimits({ now: () => t });
  limits.mark('a', 5000); t = 2000; limits.mark('a', 9000);
  assert.deepEqual(limits.list(), [{ key: 'a', until: 9000, since: 1000, kind: 'limit' }]);
});

const mac = process.platform === 'darwin' ? test : test.skip;
const home = mkdtempSync(path.join(os.tmpdir(), 'hydra-mac-settings-'));
const FISH = { good: 'SECRET-fish-good', wrong: 'SECRET-fish-wrong', away: 'SECRET-fish-away' };
const SERVER = 'http://127.0.0.1:59871/v1', SERVER_KEY = 'SECRET-server', ACCOUNT_KEY = 'SECRET-account-fixture';
let child, all = '', next = 0;
const waiting = new Map(), pushes = [];
const ask = (cmd, extra = {}) => new Promise((resolve, reject) => {
  const id = ++next, late = setTimeout(() => reject(new Error(`${cmd}: no answer`)), 20_000);
  waiting.set(id, (result) => { clearTimeout(late); resolve(result); });
  child.stdin.write(`${JSON.stringify({ type: 'bridge_req', id, cmd, ...extra })}\n`);
});
const change = (what, value, slot) => ask('setMacSettings', { change: { do: what, value, ...(slot ? { for: slot } : {}) } });
const read = () => ask('macSettings');
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : f.name.endsWith('.tmp') ? [] : [path.join(dir, f.name)]));
const stored = () => readFileSync(files(home).find((f) => f.endsWith('test-secrets.json')), 'utf8');
before(() => {
  if (process.platform !== 'darwin') return;
  const preload = `const F = ${JSON.stringify(FISH)};
    globalThis.fetch = async (url, init = {}) => {
      const to = String(url?.url ?? url), key = new Headers(init.headers ?? url?.headers).get('authorization') ?? '';
      if (to.includes('SECRET')) throw new Error('a key in an address');
      if (to.startsWith('https://api.fish.audio/')) {
        if (key.includes(F.away)) throw new TypeError('fetch failed');
        return new Response(key.includes(F.good) ? '{"credit":"1"}' : '{}', { status: key.includes(F.good) ? 200 : 401 });
      }
      if (to.startsWith('http://127.0.0.1:59871/')) return key.includes('SECRET-server') ? Response.json({ data: [{ id: 'fixture-vision', object: 'model' }] }) : new Response('{}', { status: 401 });
      throw new TypeError('no network in this test');
    };`;
  child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: home, USERPROFILE: home, TMPDIR: home, ROAMIES_DATA_DIR: home, ROAMIES_HANDS: '', ROAMIES_REMOTE: '' },
  });
  child.stderr.on('data', (chunk) => { all += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    all += `${line}\n`;
    const m = JSON.parse(line);
    if (m.type !== 'hydra_push') return;
    pushes.push(m.msg);
    const res = m.msg.res;
    if (res) { waiting.get(res.id)?.(res.result); waiting.delete(res.id); }
  });
});
after(async () => { if (child) { const gone = new Promise((r) => child.once('close', r)); child.kill('SIGKILL'); await gone; } rmSync(home, { recursive: true, force: true }); });

mac('every switch and choice is changed once and read back from the Mac', async () => {
  const start = await read();
  const flip = (on) => (on ? 'off' : 'on');
  for (const [what, field] of Object.entries({ effects: 'effects', voice: 'voiceOn', wake: 'wakeOn', clap: 'clapOn', interrupt: 'interrupt', reminders: 'reminders', point: 'point', lite: 'lite', jobs: 'jobsOn', agents: 'agentsOn', backup: 'backupOn' })) {
    const to = flip(start[field]), answer = await change(what, to);
    assert.equal(answer[field], to === 'on', what);
    assert.equal((await read())[field], to === 'on', `${what} read back`);
    assert.equal((await change(what, flip(to === 'on')))[field], start[field], `${what} back`);
  }
  for (const [what, value, field] of [['volume', '35', 'volume'], ['replies', 'text', 'replies'], ['replies', 'voice', 'replies'], ['lang', start.langs.find((l) => l !== start.lang), 'lang'], ['wait', String(start.waits.at(-1)), 'wait'],
    ['keep', 'every', 'keep'], ['keep', 'off', 'keep'], ['keep', 'talk', 'keep'], ['place', 'capsule', 'place'], ['place', 'cursor', 'place'], ['size', 'large', 'size'], ['handOff', 'auto', 'handOff'], ['handOff', 'ask', 'handOff']]) {
    const answer = await change(what, value);
    assert.equal(String(answer[field]), value, `${what} ${JSON.stringify(answer.error ?? '')}`);
    assert.equal(String((await read())[field]), value, `${what} read back`);
  }
  if (start.game !== null) assert.equal((await change('game', flip(start.game))).game, !start.game);
});
mac('the shortcuts take a new pair and never one that another uses', async () => {
  const { shortcuts } = await read(), talk = shortcuts.find((s) => s.id === 'talk'), write = shortcuts.find((s) => s.id === 'write');
  const free = talk.pairs.find((p) => p !== talk.keys && p !== write.keys);
  assert.equal((await change('shortcut', `talk:${free}`)).shortcuts.find((s) => s.id === 'talk').keys, free);
  assert.equal((await change('shortcut', 'write:off')).shortcuts.find((s) => s.id === 'write').keys, null);
  assert.equal((await change('shortcut', 'summon:Control+Alt+KeyJ')).shortcuts.find((s) => s.id === 'summon').keys, 'Control+Alt+KeyJ');
  assert.equal((await change('shortcut', 'snap:Control+Alt+KeyJ')).error, 'not_taken');
});
mac('a Fish Audio key works only once Fish took it, and a bad one never replaces it', async () => {
  assert.equal((await read()).speech.key, 'missing');
  assert.equal((await change('key', FISH.wrong, 'fish')).error, 'refused');
  assert.equal((await read()).speech.key, 'missing');
  const good = await change('key', FISH.good, 'fish');
  assert.deepEqual([good.speech.key, good.speech.by], ['works', 'fish'], JSON.stringify(good.error));
  for (const [key, why] of [[FISH.wrong, 'refused'], [FISH.away, 'offline']]) {
    assert.equal((await change('key', key, 'fish')).error, why);
    assert.equal((await read()).speech.key, 'works');
    assert.ok(stored().includes(FISH.good) && !stored().includes(key));
  }
  const other = good.speech.models.find((m) => m.id !== good.speech.model);
  assert.equal((await change('quality', other.id)).speech.model, other.id);
  assert.equal((await change('forgetSpeechKey', '')).speech.key, 'missing');
  assert.ok(!stored().includes('SECRET-fish'));
});
mac('an account key is saved for a known account only, and signing out takes it away', async () => {
  const account = (await read()).accounts.find((a) => a.key && !a.on);
  assert.deepEqual(await change('key', ACCOUNT_KEY, 'not-an-account'), NO);
  const on = await change('key', ACCOUNT_KEY, account.id);
  assert.equal(on.accounts?.find((a) => a.id === account.id).on, true, JSON.stringify(on.error));
  assert.ok(on.models.length, 'the account brings models');
  {
    const model = on.models.at(-1), job = on.jobs[0].id, agent = on.agents[0].id;
    assert.equal((await change('job', `${job}:${model.id}`)).jobs[0].model, model.id);
    assert.equal((await change('agent', `${agent}:${model.id}`)).agents[0].model, model.id);
    assert.ok((await change('allJobs', model.id)).jobs.every((j) => j.model === model.id));
    if (model.efforts.length) assert.equal((await change('effort', `${job}:${model.efforts.at(-1)}`)).jobs[0].effort, model.efforts.at(-1));
    const backup = on.models.find((m) => m.id !== on.main) ?? model;
    assert.equal((await change('backupModel', `1:${backup.id}`)).backups[0], backup.id);
    assert.equal((await change('job', `${job}:`)).jobs[0].model, '');
  }
  assert.equal((await change('signOut', account.id)).accounts.find((a) => a.id === account.id).on, false);
});
mac('a server is kept only once it answers, and says why when it is not', async () => {
  const add = (given) => change('key', JSON.stringify({ name: 'Studio', address: SERVER, key: SERVER_KEY, pictures: true, ...given }), 'server');
  assert.equal((await add({ name: ' ' })).error, 'name');
  assert.equal((await add({ address: 'ftp://x' })).error, 'address');
  assert.equal((await add({ address: 'http://127.0.0.1:59872' })).error, 'offline');
  assert.equal((await add({ key: 'SECRET-wrong' })).error, 'refused');
  assert.deepEqual(await change('key', 'not json', 'server'), NO);
  assert.ok((await read()).servers.every((s) => !s.custom));
  const added = (await add()).servers?.find((s) => s.custom);
  assert.deepEqual([added?.name, added?.on], ['Studio', true]);
  assert.equal((await add()).error, 'there');
  assert.ok((await change('server', `remove:${added.id}`)).servers.every((s) => !s.custom));
});
mac('the page is told once when something it was shown moved, and not again until it has read', async () => {
  const revs = () => pushes.filter((p) => 'macRev' in p).length;
  await read();
  await new Promise((r) => setTimeout(r, 400));
  await read();
  const from = revs();
  child.stdin.write(`${JSON.stringify({ type: 'menu', id: 'sound' })}\n`);
  await new Promise((r) => setTimeout(r, 500));
  child.stdin.write(`${JSON.stringify({ type: 'menu', id: 'sound' })}\n`);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(revs(), from + 1);
});
mac('no key or address is ever in an answer, a log or anything sent out', () => {
  assert.ok(!all.includes('SECRET'), 'nothing that left the process');
  assert.ok(!pushes.some((p) => JSON.stringify(p).includes('59871')), 'nor a server’s address in an answer');
});
