import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { AuthStorage, NotLoggedInError, OPENAI_CHATGPT_KEY, dualAuthProvider } from '@kenkaiiii/gg-core';
import { unavailableLine } from '../voice-brain.mjs';

const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const slice = (start, close = '\n}') => { const at = side.indexOf(start), end = side.indexOf(`${close}\n`, at); assert.ok(at >= 0 && end > at, start); return side.slice(at, end + close.length); };
const HELPERS = ['function macRoute(', 'async function brainRoutes(', 'function onPlan(', 'function keepOnPlan(', 'function planCredentials(', 'function signedOutOf(', 'function spokenOnPlan(', 'async function chatgptCredentials(', 'function credentialsForModel('];
const code = [...HELPERS.map((h) => slice(h)), slice('const liveUp =', ';'), slice('const ways =', '));'), "const liveVoiceNow = () => 'google';"].join('\n');
const app = (env, extra = [], names = []) => new Function(...Object.keys(env), `${[code, ...extra].join('\n')}\nreturn { brainRoutes, onPlan, keepOnPlan, spokenOnPlan, ${names.join(', ')} };`)(...Object.values(env));
const PAID = 'paid by use', PLAN = 'plan';
const common = { GEMINI_LIVE: 'gemini-live-1', geminiLive: {}, liveFailed() {}, MAC_QWEN_MODEL: 'qwen', WORKDIR: '', CHAT_THINKING: '', SETTINGS_DEFAULTS: { model: 'claude-opus-5-5' }, agentSettings: { current: {} }, panelNote() {}, PANEL: 'Settings',
  PROVIDER_LABELS: { openai: 'OpenAI', anthropic: 'Anthropic' }, SIGNIN_NAMES: { openai: 'ChatGPT', anthropic: 'Claude' }, OAUTH: { openai: 1, anthropic: 1 }, OPENAI_CHATGPT_KEY, NotLoggedInError, localRequestPair: new AsyncLocalStorage(), saveConfig() {} };

test('no mix of picks, sign-ins, Google key and settings lets the voice spend on a key that was not picked', async () => {
  const yes = [true, false], live = [...['works', 'refused', 'billing', 'limit', 'no_model', 'offline', 'testing', 'unreadable'].map((s) => ['k', s]), [null, 'missing'], [null, 'unreadable']];
  let states = 0; const spent = [];
  for (const provider of ['openai', 'anthropic', 'gemini', 'xai', 'openrouter', 'openai-org', 'local']) for (const chatgpt of yes) for (const claude of yes) for (const [liveKey, liveState] of live) for (const fallback of yes) for (const mac of ['ready', 'waking']) for (const hosted of yes) for (const shared of provider === 'openai' ? yes : [false]) for (const remembered of ['openai', 'anthropic'].includes(provider) ? yes : [false]) for (const late of provider === 'anthropic' && claude ? yes : [false]) {
    states++;
    const cc = provider === 'anthropic' && claude && !late ? {} : null;
    const env = { ...common, liveKey, liveState, hostedLiveModel: () => hosted, macModel: { state: mac }, localPick: () => (provider === 'local' ? 'qwen' : null), oauthOn: new Map([['openai', chatgpt], ['anthropic', claude]]),
      config: { provider, model: 'm', voiceSubscriptionFallback: fallback, onPlan: remembered ? { [provider]: true } : undefined }, claudeCodeRoute: async () => (claude && !late ? {} : null), credsFor: async (p) => ({ accessToken: p === 'local' ? 'this Mac' : PAID }),
      auth: { getCredentials: async () => ({}), resolveCredentials: async () => (chatgpt ? { accessToken: PLAN, accountId: 'a' } : {}) },
      sideRoute: async () => ({ provider, model: 'm', cc, chatgptPlan: shared, credsFor: async () => ({ accessToken: shared ? PLAN : provider === 'local' ? 'this Mac' : PAID }) }) };
    for (const r of await app(env).brainRoutes()) {
      if (r.live || r.cc) continue;
      const key = (await r.credsFor('m').catch(() => null))?.accessToken;
      const picked = !liveKey && !hosted && r.provider === provider && !remembered && !(provider === 'openai' ? chatgpt : provider === 'anthropic' && claude);
      if (key === PAID && !picked) spent.push({ provider, chatgpt, claude, liveKey, liveState, remembered, late });
    }
  }
  assert.ok(states >= 2560, `${states} states`);
  assert.deepEqual(spent.slice(0, 3), [], `${spent.length} of ${states} spend on a saved key`);
});

/** The app's own sign-in check, pick and routes, on real saved logins. No server is asked: a refresh is refused, as OpenAI refuses a deleted sign-in. */
async function signedInApp(t, { config = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.homedir(), 'plan-')), auth = new AuthStorage(path.join(dir, 'auth.json')), asked = [], state = { claude: true }, saved = [];
  t.mock.method(globalThis, 'fetch', async (url) => { asked.push(String(url)); return new Response('{"error":"invalid_grant"}', { status: 400 }); });
  auth.hasClaudeCodeLogin = async () => state.claude;
  await auth.setCredentials(OPENAI_CHATGPT_KEY, { accessToken: PLAN, accountId: 'a', clientId: 'c', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 });
  for (const p of ['openai', 'anthropic']) await auth.setCredentials(p, { accessToken: PAID, refreshToken: '', expiresAt: Date.now() + 86_400_000 });
  const start = (kept) => {
    const env = { ...common, auth, config: kept, saveConfig: () => saved.push(JSON.stringify(kept)), liveKey: null, liveState: 'missing', hostedLiveModel: () => false, macModel: { state: 'off' }, localPick: () => null, oauthOn: new Map(), keyOn: new Map(), storedKeys: new Set(), signedIn: new Map(),
      MENU_PROVIDERS: ['anthropic', 'openai'], AUTH_PROVIDERS: [], dualAuthProvider, servers: () => [], setCapabilities() {}, keyKinds: () => [], apiKeyStorageKeys: () => [],
      claudeCodeRoute: async (p = kept.provider) => (p === 'anthropic' && state.claude ? {} : null), credsFor: (p = kept.provider) => auth.resolveCredentials(p),
      pendingNativeModel: null, notePairing: () => null, canRun: () => true, routeBack() {}, preferAccountModel: false, agent: null, menu() {}, macSelected: () => false, isSmallModel: () => false,
      sideRoute: async () => ({ provider: kept.provider, model: kept.model, cc: kept.provider === 'anthropic' && state.claude ? {} : null, chatgptPlan: false, credsFor: () => auth.resolveCredentials(kept.provider) }) };
    const running = app(env, [slice('async function refreshAuthNow('), slice('function settleNativeModel('), 'function pick(provider, model) { pendingNativeModel = { provider, model, pair: null }; settleNativeModel(); }'], ['refreshAuthNow', 'pick']);
    return { ...running, key: async () => { const [r] = await running.brainRoutes(); if (r.cc) return 'Claude plan'; try { return (await r.credsFor(kept.model)).accessToken; } catch (error) { return { code: error.code, provider: r.provider }; } } };
  };
  return { auth, state, saved, asked, start, config: { modelMode: 'native', ...config } };
}

test('a pick made on the ChatGPT plan stays on it after OpenAI deletes the sign-in, also after a restart, until a new pick', async (t) => {
  const f = await signedInApp(t, { config: { provider: 'openai', model: 'gpt-6.2-sol' } });
  let app1 = f.start(f.config);
  await app1.refreshAuthNow();
  assert.equal(await app1.key(), PLAN);
  await f.auth.setCredentials(OPENAI_CHATGPT_KEY, { accessToken: PLAN, accountId: 'a', clientId: 'c', refreshToken: 'r', expiresAt: 1 });
  assert.equal((await app1.key()).provider, 'openai');
  assert.equal(f.asked.length, 1, 'the refresh was tried and refused');
  assert.equal(await f.auth.hasCredentials(OPENAI_CHATGPT_KEY), false, 'the sign-in is gone');
  assert.equal((await f.auth.resolveCredentials('openai')).accessToken, PAID, 'the plain slot would hand out the key');
  await app1.refreshAuthNow();
  const refused = await app1.key();
  assert.deepEqual([refused.code, refused.provider], ['mac_signed_out', 'openai']);
  assert.match(unavailableLine([{ provider: 'openai', kind: 'auth' }]), /sign|Settings|Model/i);
  app1 = f.start(JSON.parse(f.saved.at(-1)));
  await app1.refreshAuthNow();
  assert.equal((await app1.key()).code, 'mac_signed_out', 'remembered on disk');
  app1.pick('openai', 'gpt-6.2-astra');
  assert.equal(await app1.key(), PAID, 'a pick made while signed out, with a key there, is a yes to that key');
});

test('a plan at its limit does not move the voice to the key either', async (t) => {
  const f = await signedInApp(t, { config: { provider: 'openai', model: 'gpt-6.2-sol' } }), running = f.start(f.config);
  await running.refreshAuthNow();
  await f.auth.setCredentials(OPENAI_CHATGPT_KEY, { accessToken: PLAN, accountId: 'a', clientId: 'c', refreshToken: 'r', expiresAt: Date.now() + 3_600_000, usageExhaustedUntil: Date.now() + 60_000 });
  assert.equal((await running.key()).code, 'mac_chatgpt_limit');
  assert.equal((await f.auth.resolveCredentials('openai')).accessToken, PAID);
});

test('a pick made on the Claude plan never moves to a saved Anthropic key', async (t) => {
  const f = await signedInApp(t, { config: { provider: 'anthropic', model: 'claude-opus-5-5' } }), running = f.start(f.config);
  await running.refreshAuthNow();
  assert.equal(await running.key(), 'Claude plan');
  f.state.claude = false;
  assert.equal((await running.key()).code, 'mac_signed_out', 'before the next sign-in check');
  await running.refreshAuthNow();
  assert.equal((await running.key()).code, 'mac_signed_out');
  running.pick('anthropic', 'claude-opus-5-5');
  assert.equal(await running.key(), PAID);
});

test('a background agent the voice starts keeps to the plan too', () => {
  const { localRequestPair } = common, running = app({ ...common, config: { onPlan: { openai: true } }, auth: {}, credsFor() {}, liveKey: null, liveState: '' });
  const at = (byVoice) => localRequestPair.run({ byVoice }, () => running.spokenOnPlan('openai'));
  assert.deepEqual([at(true), at(false), running.spokenOnPlan('openai')], [true, false, false]);
  for (const guard of ['(sharedChatGPT(provider) || spokenOnPlan(provider))', "cand.provider === 'anthropic' && spokenOnPlan('anthropic')) throw"]) assert.ok(slice('async function agentModel(').includes(guard), guard);
});
