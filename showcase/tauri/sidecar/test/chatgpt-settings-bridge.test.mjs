import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const copy = (value) => JSON.parse(JSON.stringify(value));
const call = (f, id) => f({ cmd: 'signInChatGPT', id });

function bridgeFixture({ initial = false, finish = async () => true, refresh, failure } = {}) {
  const events = [];
  const app = source.slice(source.indexOf('let bridgeChatGPTSignIn ='), source.indexOf('async function pairHere('));
  const oauthOn = new Map([['openai', initial]]);
  const bridge = vm.runInNewContext(app + '\nonBridge', {
    oauthOn, MAC: false,
    async refreshAuth() { events.push('refresh'); await refresh?.(); },
    async oauthLogin(provider) { events.push(provider); oauthOn.set(provider, await finish()); return failure; },
    pushWeb({ res }) { events.push(copy(res)); },
  });
  return { bridge, events };
}

test('sign-in uses fresh app auth and shares one official login across overlapping bridge requests', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const called = Promise.withResolvers();
  const { bridge, events } = bridgeFixture({ finish: () => { called.resolve(); return promise; } });
  const first = call(bridge, 7);
  const second = call(bridge, 8);
  await called.promise;
  assert.deepEqual(events, ['refresh', 'openai']);
  resolve(true);
  await Promise.all([first, second]);
  assert.deepEqual(events, ['refresh', 'openai', 'refresh',
    { id: 7, result: { ok: true } }, { id: 8, result: { ok: true } }]);
  await call(bridge, 9);
  assert.deepEqual(events.slice(-2), ['refresh', { id: 9, result: { ok: true } }]);
});

test('only a confirmed login succeeds and failed or cancelled requests can retry', async () => {
  let attempts = 0;
  const { bridge, events } = bridgeFixture({ finish: async () => ++attempts > 1 });
  await call(bridge, -1);
  assert.deepEqual(events, []);
  await call(bridge, 7);
  assert.deepEqual(events.at(-1), { id: 7, result: { ok: false, error: 'ChatGPT sign-in did not finish.' } });
  await call(bridge, 8);
  assert.deepEqual(events.at(-1), { id: 8, result: { ok: true } });
});

test('provider failure only returns the fixed sign-in error', async () => {
  const { bridge, events } = bridgeFixture({ refresh: () => { throw new Error('fixture private transport details'); } });
  await call(bridge, 7);
  assert.deepEqual(events, ['refresh', { id: 7, result: { ok: false, error: 'ChatGPT sign-in did not finish.' } }]);
});

test('the safe callback guidance reaches the Models row and sharing still works on retry', async () => {
  let tries = 0;
  const failure = { ok: false, error: 'Local ChatGPT sign-in listener failed. Try again.' };
  const { bridge, events } = bridgeFixture({ finish: async () => ++tries > 1, failure });
  await Promise.all([call(bridge, 7), call(bridge, 8)]);
  assert.equal(tries, 1);
  assert.deepEqual(events.slice(-2), [{ id: 7, result: failure }, { id: 8, result: failure }]);
  await call(bridge, 9);
  assert.equal(tries, 2);
  assert.deepEqual(events.at(-1), { id: 9, result: { ok: true } });
});
