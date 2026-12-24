// docs/fixtures/mac-settings.json is what this sidecar really answered. The web app keeps the same bytes and builds its fake Mac from
// them, so a changed field, name, value or refusal fails here first. Record it again with HYDRA_RECORD=1, then copy it to the web app.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CHANGES, macSettingsView } from '../macsettings.mjs';
import { startSidecar } from './macsidecar.mjs';

const FILE = new URL('../../../../docs/fixtures/mac-settings.json', import.meta.url);
// The web app's mac-contract.test.ts holds the same sum: change both together.
const SUM = 'b2354c9e3687fe1c521f590e6e7b82bd7406b12637954dbd3a436d6c416a3a21';
// These open a browser, a prompt or a connection, so they are named here and never run.
const UNTRIED = ['allow', 'connectApp', 'signIn'];
const GPT = 'openai:gpt-6.2-sol', FLASH = 'gemini:gemini-3.8-flash';
const STEPS = [
  ['replies', 'loud'], ['volume', '35'], ['volume', '101'], ['effects', 'off'], ['effects', 'true'], ['mic', 'pods'], ['mic', 'nobody'], ['mic', ''],
  ['voice', 'off'], ['voice', 'on'], ['wake', 'off'], ['clap', 'off'], ['interrupt', 'off'], ['reminders', 'on'], ['point', 'off'],
  ['lang', 'ar-SA'], ['lang', 'xx'], ['lang', 'auto'], ['keep', 'every'], ['keep', 'off'], ['keep', 'talk'], ['wait', '15'], ['wait', '9'], ['quality', 's2.1-pro'], ['quality', 'none'],
  ['shortcut', 'talk:option+command'], ['shortcut', 'talk:control+shift'], ['shortcut', 'talk:off'], ['shortcut', 'write:off'], ['shortcut', 'summon:Alt+Space'], ['shortcut', 'snap:Alt+Space'],
  ['place', 'notch'], ['place', 'capsule'], ['place', 'menu'], ['orb', 'desktop'], ['orb', 'dock'], ['size', 'large'], ['game', 'off'], ['lite', 'on'],
  ['jobs', 'on'], ['allJobs', ''], ['allJobs', GPT], ['effort', 'code:xhigh'], ['effort', 'code:none'], ['job', `web:${FLASH}`], ['effort', 'web:medium'], ['job', 'web:'], ['job', 'web:google:x'], ['job', `nap:${GPT}`],
  ['agents', 'on'], ['agent', `scout:${FLASH}`], ['effort', 'sub_scout:high'], ['agent', 'scout:'], ['handOff', 'auto'], ['backup', 'on'], ['backupModel', `1:${FLASH}`], ['backupModel', `3:${FLASH}`], ['backupModel', '1:'],
  ['key', 'fixture-key', 'xai'], ['key', 'fixture-key', 'kimi-code'], ['key', 'fixture-key', 'google'], ['signOut', 'xai'], ['signOut', 'xai'],
  ['key', 'fixture-wrong', 'fish'], ['key', 'fixture-key', 'fish'], ['forgetSpeechKey', ''], ['forgetSpeechKey', ''], ['replies', 'voice'],
  ['key', '{"name":"","address":"http://127.0.0.1:59871","key":"","pictures":false}', 'server'], ['key', '{"name":"Studio","address":"nowhere","key":"","pictures":false}', 'server'],
  ['key', '{"name":"Studio","address":"http://127.0.0.1:59872","key":"","pictures":false}', 'server'], ['key', '{"name":"Studio","address":"http://127.0.0.1:59871","key":"","pictures":true}', 'server'],
  ['key', '{"name":"Studio","address":"http://127.0.0.1:59871","key":"","pictures":true}', 'server'], ['server', 'connect:ollama'], ['server', 'remove:nobody'], ['server', 'remove:{custom}'],
  ['app', 'off:slack'], ['app', 'remove:notion'], ['app', 'off:notion'], ['approveEverything', 'on'],
];

const PRELOAD = `globalThis.fetch = async (url, init = {}) => {
  const to = String(url?.url ?? url), key = new Headers(init.headers ?? url?.headers).get('authorization') ?? '';
  if (to.startsWith('https://api.fish.audio/')) return new Response(key.includes('fixture-key') ? '{"credit":"1"}' : '{}', { status: key.includes('fixture-key') ? 200 : 401 });
  if (to.startsWith('http://127.0.0.1:59871/')) return Response.json({ data: [{ id: 'fixture-vision', object: 'model' }] });
  throw new TypeError('no network in this test');
};`;

async function record() {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hydra-mac-fixture-')));
  const sidecar = startSidecar(home, PRELOAD);
  try {
    await sidecar.read();
    const data = path.join(home, 'HydraAgent', 'Data');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'mcp.json'), JSON.stringify({ mcpServers: { notion: { url: 'https://fixture.invalid/mcp', enabled: false }, slack: { url: 'https://fixture.invalid/mcp', enabled: false } } }));
    sidecar.tell({ type: 'voice_mics', list: [{ id: 'built', name: 'MacBook Pro' }, { id: 'pods', name: 'AirPods Pro' }], auto: 'built' });
    sidecar.tell({ type: 'notch_screen', on: true });
    for (const id of ['anthropic', 'openai', 'gemini']) await sidecar.change('key', 'fixture-key', id);
    const start = await sidecar.read(), steps = [];
    let was = start;
    for (const [what, value, slot] of STEPS) {
      const given = value.replace('{custom}', was.servers.find((s) => s.custom)?.id);
      const answer = await sidecar.change(what, given, slot);
      const change = { do: what, value: given, ...(slot ? { for: slot } : {}) };
      if (answer.ok === false) { steps.push({ change, error: answer.error }); continue; }
      steps.push({ change, moved: Object.fromEntries(Object.entries(answer).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k]))) });
      was = answer;
    }
    const limited = macSettingsView({ providers: [], fishModels: [], localServers: [], connections: [], model: { provider: 'openai', id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' } },
      { face: () => [], limits: [{ key: 'openai', until: 1_800_000_000_000, since: 1_799_990_000_000 }] }).limited;
    return { changes: [...CHANGES], untried: UNTRIED, answer: start, limited, steps };
  } finally { await sidecar.stop(); rmSync(home, { recursive: true, force: true }); }
}

(process.platform === 'darwin' ? test : test.skip)('the saved answer and every step after it are what the sidecar says today', async () => {
  const now = await record();
  assert.ok(!JSON.stringify(now.answer).includes('fixture-key') && now.steps.every(({ moved }) => !JSON.stringify(moved ?? '').includes('fixture-key')), 'no key in an answer');
  if (process.env.HYDRA_RECORD) writeFileSync(FILE, `${JSON.stringify(now, null, 1)}\n`);
  assert.deepEqual(now, JSON.parse(readFileSync(FILE, 'utf8')));
  assert.equal(createHash('sha256').update(readFileSync(FILE)).digest('hex'), SUM, 'copy the new recording to the web app and update the sum there and here');
  const tried = new Set([...now.steps.map(({ change }) => change.do), ...UNTRIED]);
  assert.deepEqual(CHANGES.filter((what) => !tried.has(what)), [], 'every change is in the fixture');
  assert.deepEqual(Object.keys(now.answer).filter((k) => now.answer[k] === undefined), []);
});
