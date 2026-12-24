import { voiceChoices, voiceLabel } from '../voicepick.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { approveAllSays, goesUnasked, isYes } from '../safety.mjs';
import { createVoiceFloor } from '../voiceturn.mjs';

const source = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
function part(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return source.slice(i, j);
}
const fixture = (mac = true) => {
  const sent = [], prompts = [];
  const env = {
    MAC: mac, approveAllSays, goesUnasked, isYes, hydraKey: 'k', hydraRevoked: false, randomUUID, changingPairing: false, pairingLife: new AbortController(),
    notePairing: () => env.pair, pair: 'pair-a', viewGate: { owner: () => env.remote }, remote: false,
    relayAsk: { getStore: () => env.relay }, localRequestPair: { getStore: () => env.request },
    controller: new AbortController(), localMcpTurn: { receipt: { turnId: 't1', pairBinding: 'pair-a' } },
    voiceFloor: createVoiceFloor(), agentSettings: { current: { approveEverything: false } },
    oneYesNoAtATime: fn => fn, showAsk: async opts => { prompts.push(opts); return null; },
    menuModel: () => ({ model: 'fixture' }), contextModel: 'fixture', VPS_QWEN_MODEL: 'vps', OPENAI_ORG_PROVIDER: 'openai',
    stepAsks() {}, getModel: () => null, phoneConsent: { state: () => ({}) }, power: { asleep: false }, config: {}, update: {},
    lookName: () => 'Hydra', busy: false, loggingIn: false, voiceMuted: false, liveVoiceNow: () => 'google', voiceLabel, voicesNow: () => voiceChoices([{ id: 'google', name: 'Google Gemini' }], { google: env.liveState }), liveState: 'missing', orbDetached: () => false,
    HOTKEYS_OK: false, SNAP_OK: false, phoneViewAvailable: () => false, diagnosing: false,
    send: msg => sent.push(msg), menuItems: () => sent.at(-1).items, macModelChanged() {}, logLine() {}, panel() {}, askDesktopSetting() {},
  };
  const app = runInNewContext([
    part('const approveEverything =', 'const previewFile ='),
    part('let askSeq =', '// While the orb lives'),
    part('function menu()', '// ---------- panel'),
    part('async function onMenu(', '\n}\n') + '\n}',
    '({ menu, onMenu, ask, sessionApproves })',
  ].join('\n'), env);
  const item = () => sent.at(-1).items.find(it => it.id?.startsWith('approve-session:'));
  const begin = () => {
    env.busy = true;
    env.request = { submitted: true, turnId: 't1', pairBinding: env.pair, pairingSignal: env.pairingLife.signal };
  };
  const toggle = async (...args) => {
    const request = env.request;
    env.request = null;
    await app.onMenu(item().id, ...args);
    env.request = request;
  };
  app.menu();
  return { ...app, env, begin, item, toggle, prompts };
};

const f = fixture();
assert.equal(fixture(false).item(), undefined);
assert.equal(f.item()?.checked, false, 'native Mac session starts off');
assert.match(f.item().label, /Approve everything \(including deletions\).*this session/i);
const id = f.item().id;
const deletion = { choices: ['Allow', "Don't allow"], deletion: true, always: true };
const ordinary = { ...deletion, deletion: false };
const signal = f.env.controller.signal;
{ const voice = () => { f.menu(); return f.env.menuItems().find((it) => it.id === 'livevoice').label; };
  assert.equal(voice(), 'Voice: Google Gemini (needs a key)'); f.env.liveState = 'works'; assert.equal(voice(), 'Voice: Google Gemini'); f.env.liveState = 'limit'; assert.equal(voice(), 'Voice: Google Gemini (at its limit)');
  const labels = f.env.menuItems().map((it) => it.label); assert.ok(labels.includes('Mute Hydra') && labels.includes('Mic off')); }
assert.equal(f.sessionApproves(deletion), false);
await f.onMenu('approve-session:forged');
await f.onMenu(id, 'desktop-settings');
await f.onMenu(id, 'voice');
assert.equal(f.item().checked, false);
f.env.remote = true;
await f.toggle();
assert.equal(f.item().checked, false);
f.env.remote = false;
f.begin();
assert.equal(await f.ask(deletion, signal), null);
f.env.agentSettings.current.approveEverything = true;
assert.equal(await f.ask(ordinary, signal), 'yes');
assert.equal(await f.ask(deletion, signal), null, 'shared setting alone cannot authorize deletion');
f.env.agentSettings.current.approveEverything = false;
await f.onMenu(f.item().id);
assert.equal(f.item().checked, false, 'agent context cannot opt in');
const first = f.item().id;
const primary = f.env.request;
f.env.request = null;
await Promise.all([f.onMenu(first), f.onMenu(first)]);
assert.equal(f.item().checked, true);
await f.onMenu(first);
assert.equal(f.item().checked, true);
f.env.request = primary;
assert.equal(f.env.agentSettings.current.approveEverything, false);
assert.equal(f.sessionApproves(deletion), true);
assert.equal(f.sessionApproves({ ...deletion, pay: true }), false);
assert.equal(await f.ask(ordinary, signal), 'yes');
assert.equal(await f.ask(deletion, signal), 'yes');
assert.equal(await f.ask(deletion, AbortSignal.abort()), null);
for (const tags of [{ pay: true }, { secret: true }, { hard: 'money' }, { hard: 'credential' }, { mask: true },
  { prompt: 'Type' }, { choices: ['Attach', 'Stay'] }, { guideEpoch: 'guide' }]) {
  assert.equal(await f.ask({ ...deletion, ...tags }, signal), null);
}
const owner = f.env.request;
for (const request of [null, { ...owner, submitted: false }, { ...owner, guide: {} }, { ...owner, turnId: 't2' },
  { ...owner, pairBinding: 'pair-b' }, { ...owner, pairingSignal: AbortSignal.abort() },
  { ...owner, pairingSignal: new AbortController().signal }]) {
  f.env.request = request;
  assert.equal(await f.ask(deletion, signal), null);
}
f.env.request = owner;
f.env.remote = true;
assert.equal(await f.ask(deletion, signal), null);
f.env.remote = false;
f.env.relay = { live: true, ask: async () => 'server' };
assert.equal(await f.ask(deletion, signal), 'server');
f.env.relay = null;
f.env.busy = false;
assert.equal(await f.ask(deletion, signal), null);
f.env.busy = true;
f.env.voiceFloor.speaking(true);
const pending = f.ask(deletion, signal);
await new Promise(setImmediate);
await f.toggle();
await f.toggle();
f.env.voiceFloor.speaking(false);
assert.equal(await pending, null, 'a new grant cannot resume work under a revoked one');
assert.equal(await f.ask(deletion, signal), 'yes');
const stale = f.item().id;
f.env.pairingLife.abort();
assert.equal(f.sessionApproves(deletion), false);
f.env.pairingLife = new AbortController();
f.env.pair = null;
f.menu();
assert.equal(f.item().enabled, false);
assert.equal(f.item().checked, false);
f.env.pair = 'pair-a';
f.env.request = null;
f.menu();
await f.onMenu(stale);
f.begin();
assert.equal(await f.ask(deletion, signal), null, 're-pairing the same owner requires a fresh opt-in');
assert.equal(fixture().item().checked, false, 'restart forgets the grant');

const shell = readFileSync(new URL('../../src-tauri/src/main.rs', import.meta.url), 'utf8');
const send = shell.slice(shell.indexOf('fn sidecar_send('), shell.indexOf('\n}', shell.indexOf('fn sidecar_send(')));
assert.match(send, /msg\["type"\] == "menu" && msg\["id"\].*starts_with\("approve-session:"\).*return;/);
assert.match(shell, /\.on_menu_event\([\s\S]*?id => to_sidecar\(app, &json!\(\{ "type": "menu", "id": id \}\)\)/);
assert.match(shell, /CheckMenuItem::with_id\(app, id, label, enabled, checked/);
