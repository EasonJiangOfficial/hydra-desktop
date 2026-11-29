import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { CAPABILITIES_HEADER, capabilitiesSchema, relayEventSchema } from '../relayschema.mjs';
import { hydraApi, setCapabilities } from '../hydramcp.mjs';
import { BILLING_MODES, EFFORTS, FALLBACKS } from '../models';
import { fetchRoutineXaiKey, routineModelPick } from '../routine-model.mjs';

test('sidecar and Linux opt into receipts without dropping existing capability values', async () => {
  const sent = [];
  setCapabilities({ signedIn: ['chatgpt'] });
  try {
    const req = hydraApi({ getKey: async () => 'synthetic-token', moviePlayback: true, routineModels: true,
      fetchImpl: async (_, { headers }) => { sent.push(headers[CAPABILITIES_HEADER]); return new Response(null, { status: 204 }); } }).req;
    await req('/api/agent/relay/next?slot=routine', { modelRoute: true, relayFiles: true });
    assert.deepEqual(capabilitiesSchema.parse(sent[0]), {
      approveAllDeletionTags: 1, hardTags: 1, signedIn: ['chatgpt'], moviePlayback: 1, attachments: 1, modelRoute: 1, routineModels: 1,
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
  const declarations = { BILLING_MODES, EFFORTS, FALLBACKS };
  for (const [name, values] of Object.entries(declarations)) {
    const match = web.match(new RegExp(`^export const ${name} = (\\[.*\\]) as const;`, 'm'));
    assert.ok(match, name);
    assert.deepEqual(values, JSON.parse(match[1]));
  }
  assert.deepEqual(await readFile(new URL('../relayschema.mjs', import.meta.url)), await readFile(schemaPath));
});
