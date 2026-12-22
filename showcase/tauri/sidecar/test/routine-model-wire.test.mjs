import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { CAPABILITIES_HEADER, capabilitiesSchema, relayEventSchema } from '../relayschema.mjs';
import { hydraApi, setCapabilities } from '../hydramcp.mjs';
import { MODELS, cleanSettings, explicitModelRoute, createSettingsWatch, readRoutineSettings } from '../agentsettings.mjs';
import { BILLING_MODES, EFFORTS, FALLBACKS } from '../models';
import { fetchRoutineXaiKey, routineModelPick } from '../routine-model.mjs';

test('sidecar and Linux opt into receipts without dropping existing capability values', async () => {
  const sent = [];
  setCapabilities({ signedIn: ['chatgpt'] });
  try {
    const req = hydraApi({ getKey: async () => 'synthetic-token', moviePlayback: true, routineModels: true,
      fetchImpl: async (_, { headers }) => { sent.push(headers[CAPABILITIES_HEADER]); return new Response(null, { status: 204 }); } }).req;
    await req('/api/agent/relay/next?slot=routine', { modelRoute: true, relayFiles: true });
    assert.equal(JSON.parse(sent[0]).approveAllDeletionTags, 1, 'older servers still get the deletion guard');
    assert.deepEqual(capabilitiesSchema.parse(sent[0]), {
      hardTags: 1, signedIn: ['chatgpt'], moviePlayback: 1, attachments: 1, modelRoute: 1, claude56: 1, routineModels: 1,
    });
    assert.ok(sent[0].length < 500);
  } finally { setCapabilities({}); }
});

test('live picks and old Default claims remain outside the routine receipt protocol', () => {
  assert.equal(routineModelPick({ surface: 'desktop', model: 'gpt-6.2-sol' }, {}), null);
  assert.equal(routineModelPick({ surface: 'routine' }, {}), null);
  assert.throws(() => routineModelPick({ surface: 'routine', model: 'claude-unknown', effort: 'invalid', ifUnavailable: 'stop' }, {}), {
    code: 'model_not_configured',
  });
  const old = { type: 'model', model: 'claude-opus-5-5', effort: 'high' };
  assert.deepEqual(relayEventSchema.parse(old), old);
  assert.deepEqual(relayEventSchema.parse({ ...old, billing: 'plan', fallback: 'quota' }), { ...old, billing: 'plan', fallback: 'quota' });
});

test('Grok connection errors are bounded and do not carry response data', async () => {
  for (const status of [404, 403, 429, 500]) {
    const failure = fetchRoutineXaiKey({ req: async () => Response.json({ key: 'synthetic-secret' }, { status }) }, {});
    await assert.rejects(failure, { code: status === 404 ? 'model_not_connected' : 'model_provider_unavailable' });
  }
  await assert.rejects(fetchRoutineXaiKey({ req: async () => { throw new Error('synthetic-secret'); } }, {}), {
    message: 'Hydra could not reach the Grok connection. Try again.',
  });
});

test('relay schema and its imported vocabulary match the pinned web sources', async () => {
  const schemaPath = process.env.HYDRA_RELAY_SCHEMA;
  if (!schemaPath) return;
  const web = await readFile(new URL('./models.ts', `file://${schemaPath}`), 'utf8');
  const cloud = JSON.parse(web.match(/const CLOUD_MODEL_IDS = (\[.*\]) as const/)[1]);
  assert.deepEqual(MODELS.filter(id => id.startsWith('claude-')), cloud.filter(id => id.startsWith('claude-')));
  const declarations = { BILLING_MODES, EFFORTS, FALLBACKS };
  for (const [name, values] of Object.entries(declarations)) {
    const match = web.match(new RegExp(`^export const ${name} = (\\[.*\\]) as const;`, 'm'));
    assert.ok(match, name);
    assert.deepEqual(values, JSON.parse(match[1]));
  }
  assert.deepEqual(await readFile(new URL('../relayschema.mjs', import.meta.url)), await readFile(schemaPath));
});


test('routine settings require an exact scoped response with both selected values', async () => {
  const good = { model: 'gpt-6.2-sol', effortRoutine: 'high' };
  const scoped = { 'X-Hydra-Settings-Only': '1' };
  const reqs = [];
  for (const [body, options, expected] of [
    [{ settings: good }, { status: 503, headers: scoped }, null],
    [{ settings: good }, {}, null],
    [{ settings: { model: good.model } }, { headers: scoped }, null],
    [{ settings: { ...good, effortRoutine: 'max' } }, { headers: scoped }, null],
    [{ settings: good }, { headers: scoped }, good],
  ]) {
    const api = { req: async (path, request) => { reqs.push([path, request]); return Response.json(body, options); } };
    assert.deepEqual(await readRoutineSettings(api, { pairBinding: 'fixture-actual-claim-device' }), expected);
  }
  for (const [path, options] of reqs) {
    assert.equal(path, '/api/agent/state?settingsOnly=1');
    assert.equal(options.redirect, 'error');
    assert.equal(options.pairBinding, 'fixture-actual-claim-device');
  }
  assert.equal(await readRoutineSettings({ req: () => assert.fail('unbound settings request') }, {}), null);
});

test('a routine settings response from a retired pairing cannot seed the new pairing', async () => {
  const pending = Promise.withResolvers();
  let observedSignal;
  const watch = createSettingsWatch({ api: { req: async (_, { signal }) => {
    observedSignal = signal;
    return pending.promise;
  } } });
  const read = watch.readRoutineForTurn({ pairBinding: 'old-routine-device' });
  watch.stop({ reset: true });
  assert.equal(observedSignal.aborted, true);
  pending.resolve(Response.json({ settings: { model: 'gpt-6.2-sol', effortRoutine: 'high' } }, { headers: { 'X-Hydra-Settings-Only': '1' } }));
  assert.equal(await read, null);
  assert.equal(watch.modelServed, false);
});

test('both Claude 5.6 routes preserve the selected id and max effort', () => {
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
    assert.equal(cleanSettings({ model }).model, model);
    assert.equal(explicitModelRoute({ model, effort: 'max', provider: 'anthropic' }).model, model);
    const { route } = routineModelPick({ surface: 'routine', model, effort: 'max', ifUnavailable: 'stop' }, {});
    assert.deepEqual(route, { model, provider: 'anthropic', thinking: 'max' });
  }
});

test('every shared Claude model has a usable context, output limit and price tier', async () => {
  const { getModel } = await import('@kenkaiiii/gg-core');
  for (const id of MODELS.filter(id => id.startsWith('claude-'))) {
    const model = getModel(id);
    assert.ok(model.contextWindow > 0 && model.maxOutputTokens > 0 && model.costTier, id);
  }
});

test('retention failure reaches chat and routine without changing the chosen model', async () => {
  const { explain, opusRetention } = await import('../errors.mjs');
  const { runRoutineModel } = await import('../routine-model.mjs');
  const failure = new Error('API Error: 400 In order to access this model, your organization or workspace must have data retention enabled.');
  assert.equal(explain('reply', failure).text, 'Opus 5.6 needs 30-day data retention turned on for this Claude account.');
  if (process.env.HYDRA_RELAY_SCHEMA) assert.ok((await readFile(new URL('./models.ts', 'file://' + process.env.HYDRA_RELAY_SCHEMA), 'utf8')).includes(opusRetention));
  for (const policy of ['stop', 'claude']) {
    const routes = [];
    await assert.rejects(runRoutineModel({ route: { model: 'claude-opus-5-6', provider: 'anthropic', thinking: 'max' }, policy },
      { recordRoutineModel: async () => true }, { prepare: async route => routes.push(route.model), run: async () => { throw failure; } }),
      { message: opusRetention });
    assert.deepEqual(routes, ['claude-opus-5-6']);
  }
});

test('a Claude answer identifies its actual model in chat and the closing routine receipt', async () => {
  const { relaySession, cleanEvent } = await import('../relay.mjs');
  const model = 'claude-opus-4-8';
  for (const routine of [true, false]) {
    const events = [];
    const agent = { prompt: () => Object.assign((async function* () { yield { type: 'model', model }; })(), { then() {} }) };
    await relaySession({ agent, text: 'hi', h: { emit: event => events.push(...cleanEvent(event)) }, claudeRoute: { routine, claude56: 1, effort: 'high' } });
    if (routine) assert.equal(events.at(-1).claudeAnswer, model);
    else assert.deepEqual(events[0], { type: 'model', model, effort: 'high' });
  }
});

test('Fable retention names the route in the receipt and chat', async () => {
  const { explain } = await import('../errors.mjs');
  const { runRoutineModel } = await import('../routine-model.mjs');
  const route = { model: 'claude-fable-5-2', provider: 'anthropic', thinking: 'high' };
  const failure = new Error('API Error: 400 In order to access this model, your organization or workspace must have data retention enabled.');
  const message = 'Fable 5.2 needs 30-day data retention turned on for this Claude account.';
  await assert.rejects(runRoutineModel({ route, policy: 'claude' },
    { recordRoutineModel: async () => true }, { prepare: async () => {}, run: async () => { throw failure; } }),
    error => error.message === message && explain('reply', error).text === message);
});
