import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createHydraTools, relayLayoutUi, watchHydraTools } from '../hydramcp.mjs';
import { LAYOUT_TURN_META } from '../layout-turn-context.mjs';
import { createMoviePlayerBridge } from '../movieplayback.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const claimId = '00000000-0000-4000-8000-000000000002';
const approvalId = '00000000-0000-4000-8000-000000000003';
const input = { page: 'current', ops: [{ op: 'resize', id: 'main', w: 3 }] };
const ui = [
  { kind: 'navigate', href: '/content/brand' },
  { kind: 'highlight', selector: '[data-layout-page="brand"] [data-block="main"]' },
];

async function fixture({ result = () => ({ structuredContent: { ui } }), surface = 'desktop', turn = {}, beforeRun, waitFor } = {}) {
  const calls = [], events = [], confirmations = [];
  const ac = new AbortController();
  const hydra = createHydraTools({ api: { req: async (_path, options) => {
    const { body } = options;
    const names = ['get_app_map', 'edit_layout', 'list_views'];
    if (body.method === 'tools/list') {
      return Response.json({ id: body.id, result: { tools: names.map((name) => ({ name, annotations: { readOnlyHint: name !== 'edit_layout' } })) } });
    }
    calls.push(options);
    const value = await result(body, ac);
    return Response.json({ id: body.id, result: value });
  } } });
  await hydra.refresh();
  const layout = relayLayoutUi({ id, claimId, surface, ...turn }, { emit: (event) => events.push(event), signal: ac.signal }, 'paired-device-binding');
  const list = hydra.tools({ layout, beforeRun, onConfirm: (approval) => confirmations.push(approval), waitFor });
  return { calls, events, confirmations, ac, run: (name, args = input) => list.find((tool) => tool.name === `hydra_${name}`).execute(args) };
}

for (const surface of ['desktop', 'web', 'phone']) {
  test(`the paired ${surface} turn forwards the original claim and ordered edit feedback`, async () => {
    const f = await fixture({ surface });
    for (const name of ['get_app_map', 'edit_layout', 'list_views']) {
      await f.run(name, { ...input, _meta: { [LAYOUT_TURN_META]: { claimId: 'forged' } } });
    }
    const metadata = { [LAYOUT_TURN_META]: { turnId: id, claimId } };
    assert.deepEqual(f.calls.map(({ body, pairBinding, redirect }) => [body.params.name, body.params._meta, pairBinding, redirect]), [
      ['get_app_map', metadata, 'paired-device-binding', 'error'],
      ['edit_layout', metadata, 'paired-device-binding', 'error'],
      ['list_views', undefined, undefined, undefined],
    ]);
    for (const { body } of f.calls) assert.equal(body.params.arguments._meta, undefined);
    assert.deepEqual(f.events, ui.map((action) => ({ type: 'ui', action })));
  });
}

test('approved replay reuses the claim and feedback waits for the completed save', async () => {
  const before = [];
  const f = await fixture({
    result: ({ params }) => params.arguments.approvalId
      ? { structuredContent: { ui }, _meta: { writeSummary: 'Edited the layout on Studio', actionId: id } }
      : { structuredContent: { needsApproval: true, danger: true, approvalId } },
    waitFor: async (id) => { assert.equal(id, approvalId); assert.deepEqual(f.events, []); return 'approved'; },
    beforeRun: (name) => { before.push(name); return true; },
  });
  const saved = await f.run('edit_layout', { ...input, approvalId: 'forged' });
  assert.deepEqual(saved.details, { writeSummary: 'Edited the layout on Studio', actionId: id });
  assert.equal(f.confirmations.length, 1);
  assert.deepEqual(f.calls[0].body.params._meta, f.calls[1].body.params._meta);
  assert.equal(f.calls[0].body.params.arguments.approvalId, undefined);
  assert.equal(f.calls[1].body.params.arguments.approvalId, approvalId);
  assert.deepEqual(before, Array(3).fill('edit_layout'));
  assert.equal(f.events.length, 2);
});

test('failed, stale and unsupported actions cannot manipulate a window', async () => {
  const statuses = [
    { turn: { parentTurnId: 'different' } },
    { turn: { claimId: undefined } },
    { turn: { allowedTools: ['mac'] } },
    { surface: 'routine' },
    { beforeRun: (() => { let checks = 0; return () => ++checks === 1; })() },
    { result: (_, ac) => { ac.abort(); return { structuredContent: { ui } }; } },
    { result: () => ({ structuredContent: { ui: [ui[0], { kind: 'openPanel', param: 'task', value: 'a' }] } }) },
    { result: () => ({ structuredContent: { ui: [ui[1], ui[0]] } }) },
    { result: () => ({ structuredContent: { ui: [{ kind: 'navigate', href: '//example.test' }] } }) },
    { result: () => ({ structuredContent: { ui: [ui[0], { kind: 'highlight', selector: 'x'.repeat(201) }] } }) },
  ];
  for (const options of statuses) {
    const f = await fixture(options);
    await f.run('edit_layout');
    assert.deepEqual(f.events, [], JSON.stringify(options));
  }
  const f = await fixture({ result: () => ({ isError: true, structuredContent: { ui } }) });
  await assert.rejects(f.run('edit_layout'), /failed/);
  assert.deepEqual(f.events, []);
});

test('an aborted pairing cannot install a late catalogue after another pairing', async () => {
  const response = Promise.withResolvers();
  const ac = new AbortController();
  const hydra = createHydraTools({ api: { req: () => response.promise } });
  const watching = watchHydraTools({ refresh: hydra.refresh, signal: ac.signal, pairBinding: 'old' });
  const inFlight = watching();
  await Promise.resolve();
  ac.abort();
  hydra.clear();
  response.resolve(Response.json({ result: { tools: [{ name: 'edit_layout' }] } }));
  await inFlight;
  assert.equal(hydra.hasLayout, false);
});

test('the native window reports only the current approved pathname and retains movie detail context', async () => {
  const reply = ['/content/brand', '/entertainment/movie/42', '/settings?key=fixture', 'https://example.test/', '/login'];
  const send = ({ type, id }) => bridge.answer({ request: type, id, pathname: reply.shift() });
  const bridge = createMoviePlayerBridge(send);
  assert.deepEqual(await bridge.context(), { path: '/content/brand', movie: null });
  assert.deepEqual(await bridge.context(), { path: '/entertainment/movie/42', movie: { path: '/entertainment/movie/42', id: 42 } });
  for (let i = 0; i < 3; i++) assert.deepEqual(await bridge.context(), { path: null, movie: null });
  const file = process.env.HYDRA_LAYOUT_TURN_SOURCE;
  if (file) assert.equal(await readFile(new URL('../layout-turn-context.mjs', import.meta.url), 'utf8'), await readFile(file, 'utf8'));
});
