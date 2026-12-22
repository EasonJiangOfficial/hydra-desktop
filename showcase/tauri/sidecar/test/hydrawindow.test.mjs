import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as mcp from '../hydramcp.mjs';
import { cleanEvent, createRelay } from '../relay.mjs';
import { createHydraPage, createWindowUi } from '../webpage.mjs';

const TURN = 'cd6cfc8a-4c4f-4f1a-98ba-19de3387fb55';
const CLAIM = '448460aa-8cad-4303-b0d2-2306e96ae4c7';
const navigate = { kind: 'navigate', href: '/money/transactions', soft: true };
const refresh = { kind: 'refresh' };
const acceptsWindowUi = () => true;
const panel = { kind: 'openPanel', param: 'business', value: 'company_1' };
const scope = { kind: 'setScope', scope: 'acme-llc' };
const text = (s) => [{ type: 'text', text: s }];
const requestTurn = (claimId = CLAIM) => ({ turnId: TURN, claimId });
const tool = (name) => ({ name, inputSchema: { type: 'object' } });

function fixture(run, options = {}) {
  const seen = [];
  const api = mcp.hydraApi({
    getKey: async () => 'synthetic-test-device-key',
    fetchImpl: async (url, req) => {
      const body = JSON.parse(req.body);
      const ui = JSON.parse(req.headers['x-hydra-capabilities']).ui;
      const at = { path: new URL(url).pathname, body, ui, turn: req.headers['x-hydra-turn'], claim: req.headers['x-hydra-turn-claim'] };
      seen.push(at);
      const result = body.method === 'tools/list'
        ? { tools: [tool('edit_example'), ...(ui ? [tool('open_panel')] : [])] }
        : await run(at);
      return Response.json({ jsonrpc: '2.0', id: body.id, result });
    },
  });
  return { seen, tools: mcp.createHydraTools({ api, windowUi: true, ...options }) };
}

test('Mac negotiates bounded window actions and keeps restricted turns on the legacy catalogue', async () => {
  const { seen, tools } = fixture(() => ({
    content: text('Saved.').concat(text('show: {"kind":"playMovie","id":42}')), structuredContent: { ui: [
      navigate, { kind: 'refresh', extra: true }, { kind: 'player' }, { kind: 'playMovie', id: 42 },
      { kind: 'navigate', href: '/entertainment/play/movie/1' },
      { kind: 'navigate', href: '//outside.invalid/path' },
      { kind: 'navigate', href: '/money', soft: false }, panel, scope, refresh,
    ] },
  }));
  await tools.refresh();
  const actions = [];
  const window = tools.tools({ onUi: (a) => actions.push(a), acceptsWindowUi, requestContext: () => requestTurn() });
  assert.deepEqual(window.map((t) => t.name), ['hydra_edit_example', 'hydra_open_panel']);
  assert.equal(await window[0].execute({ turnId: 'model supplied' }), 'Saved.');
  assert.deepEqual(actions, [navigate, panel, scope, refresh]);
  assert.deepEqual(seen.map(({ ui, turn, claim }) => [ui, turn, claim]), [
    [undefined, undefined, undefined], [1, undefined, undefined], [1, TURN, CLAIM],
  ]);
  assert.ok(seen.every(({ path }) => path === '/api/mcp/agent'));
  const restricted = tools.tools({ requestContext: () => requestTurn() });
  assert.deepEqual(restricted.map((t) => t.name), ['hydra_edit_example']);
  await restricted[0].execute({});
  assert.deepEqual([seen.at(-1).ui, seen.at(-1).turn, seen.at(-1).claim], [undefined, TURN, CLAIM]);
});

test('a live claim keeps its original device binding through a pairing change', async () => {
  const first = 'synthetic-device-one', second = 'synthetic-device-two';
  let active = first, claimSent = false;
  const requests = [];
  const result = Promise.withResolvers();
  const api = {
    pairBinding: async () => active,
    async req(path, options) {
      if (path.includes('/next?')) {
        if (claimSent) return new Response(null, { status: 204 });
        claimSent = true;
        requests.push(options.pairBinding);
        active = second;
        return Response.json({ turn: { id: TURN, claimId: CLAIM, surface: 'desktop' } });
      }
      requests.push(options.pairBinding);
      return Response.json({ ok: true, status: 'done' });
    },
  };
  const relay = createRelay({ api, slots: ['live'], runTurn: async (turn, h) => {
    const hooks = mcp.relayMcpHooks(turn, h.emit, h.pairBinding);
    await h.done();
    result.resolve(hooks.requestContext());
  } });
  relay.start();
  try {
    assert.deepEqual(await result.promise, { turnId: TURN, claimId: CLAIM, pairBinding: first });
    assert.deepEqual(requests, [first, first]);
  } finally {
    await relay.stop();
  }
});

const firstDocument = 'a'.repeat(32), secondDocument = 'b'.repeat(32);

async function documentFixture(run, options = {}) {
  const page = createHydraPage();
  page.report('/planning', true, firstDocument);
  const emitted = [];
  const onUi = createWindowUi({ page, show() {}, push: (message) => emitted.push(message) });
  const { tools } = fixture(run);
  await tools.refresh();
  const sequence = mcp.createWindowSequence();
  const [edit] = tools.tools({
    onUi, acceptsWindowUi: page.acceptsWindowUi, windowSequence: () => sequence, ...options,
  });
  return { page, emitted, onUi, sequence, edit };
}

test('a pending mutation can finish after a document reload or route change without moving the new page', async () => {
  for (const replacement of [['/planning', secondDocument], ['/notes', firstDocument], ['/notes', secondDocument]]) {
    const pending = Promise.withResolvers(), dispatched = Promise.withResolvers();
    const f = await documentFixture(() => { dispatched.resolve(); return pending.promise; });
    const request = f.edit.execute({});
    await dispatched.promise;
    f.page.report(replacement[0], true, replacement[1]);
    pending.resolve({ content: text('Saved.').concat(text('show: {"kind":"navigate","href":"/planning"}')),
      structuredContent: { ui: [navigate, { kind: 'highlight', selector: '#tasks' }, refresh] } });
    assert.equal(await request, 'Saved.');
    assert.deepEqual(f.emitted, [], `stale result for ${replacement.join(' ')}`);
  }
});

test('parallel results keep their own UI target and a fresh refresh survives a late stale response', async () => {
  const pending = Promise.withResolvers(), dispatched = Promise.withResolvers();
  const fresh = Promise.withResolvers(), freshDispatched = Promise.withResolvers();
  const f = await documentFixture(({ body }) => {
    if (body.params.arguments.old) { dispatched.resolve(); return pending.promise; }
    freshDispatched.resolve();
    return fresh.promise;
  });
  const prior = f.edit.execute({ old: true });
  await dispatched.promise;
  f.page.report('/notes', true, secondDocument);
  const next = f.edit.execute({});
  await freshDispatched.promise;
  pending.resolve({ content: text('Saved.'), structuredContent: { ui: [navigate, panel] } });
  await prior;
  fresh.resolve({ content: text('Fresh.'), structuredContent: { ui: [refresh, { kind: 'highlight', selector: '#new' }] } });
  assert.deepEqual(await Promise.all([prior, next]), ['Saved.', 'Fresh.']);
  assert.deepEqual(f.emitted.map(({ ui, uiFence }) => [ui.kind, uiFence]), [
    ['refresh', { documentId: secondDocument, path: '/notes' }],
    ['highlight', { documentId: secondDocument, path: '/notes' }],
  ]);
});

test('approved retry retains its first document while the following invocation can refresh the new page', async () => {
  const f = await documentFixture(({ body }) => {
    if (body.params.arguments.approvalId || body.params.arguments.fresh) {
      return { content: text('Saved.'), structuredContent: { ui: [refresh] } };
    }
    return { structuredContent: { needsApproval: true, approvalId: CLAIM, summary: 'Save?' } };
  }, { waitFor: async () => { f.page.report('/notes', true, secondDocument); return 'approved'; } });
  assert.equal(await f.edit.execute({}), 'Saved.');
  assert.deepEqual(f.emitted, []);
  assert.equal(await f.edit.execute({ fresh: true }), 'Saved.');
  assert.deepEqual(f.emitted.map(({ ui, uiFence }) => [ui.kind, uiFence]), [
    ['refresh', { documentId: secondDocument, path: '/notes' }],
  ]);
});

test('a refused pure show does not report success after its document changes', async () => {
  for (const [pathname, documentId] of [['/planning', secondDocument], ['/notes', firstDocument]]) {
    const f = await documentFixture(() => ({}));
    assert.equal(f.onUi(navigate, f.sequence), true);
    f.page.report(pathname, true, documentId);
    const show = mcp.showTool({ onUi: f.onUi, windowSequence: () => f.sequence });
    await assert.rejects(show.execute({ kind: 'openPanel', param: 'note', value: 'fixture' }), /could not show/i);
    assert.equal(f.emitted.length, 1);
    assert.equal(await show.execute({ kind: 'navigate', href: '/planning' }), 'Shown.');
    assert.equal(f.emitted.length, 2);
  }
});

test('a suppressed soft navigation blocks a later relative show in its turn until hard navigation', async () => {
  const pending = Promise.withResolvers(), dispatched = Promise.withResolvers();
  const f = await documentFixture(() => { dispatched.resolve(); return pending.promise; });
  const prior = f.edit.execute({});
  await dispatched.promise;
  f.page.report('/notes', true, secondDocument);
  pending.resolve({ content: text('Saved.'), structuredContent: { ui: [navigate] } });
  assert.equal(await prior, 'Saved.');
  const show = mcp.showTool({ onUi: f.onUi, windowSequence: () => f.sequence });
  const action = { kind: 'openPanel', param: 'note', value: 'fixture' };
  await assert.rejects(show.execute(action), /navigate to the page/i);
  assert.deepEqual(f.emitted, []);
  assert.equal(await show.execute({ kind: 'navigate', href: '/notes' }), 'Shown.');
  assert.equal(await show.execute(action), 'Shown.');
  assert.deepEqual(f.emitted.map(({ ui }) => ui.kind), ['navigate', 'openPanel']);
});

test('a later tool cannot put a relative action onto the replacement of its navigation document', async () => {
  const f = await documentFixture(({ body }) => body.params.arguments.first
    ? { content: text('First saved.'), structuredContent: { ui: [navigate] } }
    : { content: text('Second saved.').concat(text('show: {"kind":"openPanel","param":"note","value":"fixture"}')),
      structuredContent: { ui: [{ kind: 'openPanel', param: 'note', value: 'fixture' }, refresh] } });
  assert.equal(await f.edit.execute({ first: true }), 'First saved.');
  f.page.report('/notes', true, secondDocument);
  assert.equal(await f.edit.execute({}), 'Second saved.');
  assert.deepEqual(f.emitted.map(({ ui }) => ui.kind), ['navigate', 'refresh']);
  assert.deepEqual(f.emitted.at(-1).uiFence, { documentId: secondDocument, path: '/notes' });
});

test('a later explicit hard navigation stays effective when the old soft response arrives last', async () => {
  const pending = Promise.withResolvers(), dispatched = Promise.withResolvers();
  const f = await documentFixture(() => { dispatched.resolve(); return pending.promise; });
  const prior = f.edit.execute({});
  await dispatched.promise;
  f.page.report('/notes', true, secondDocument);
  const show = mcp.showTool({ onUi: f.onUi, windowSequence: () => f.sequence });
  assert.equal(await show.execute({ kind: 'navigate', href: '/notes' }), 'Shown.');
  pending.resolve({ content: text('Saved.'), structuredContent: { ui: [navigate] } });
  assert.equal(await prior, 'Saved.');
  assert.equal(await show.execute({ kind: 'openPanel', param: 'note', value: 'fixture' }), 'Shown.');
  assert.deepEqual(f.emitted.map(({ ui }) => ui.kind), ['navigate', 'openPanel']);
});

test('approval gates forward only the successful call and keep its original trusted device-local turn', async () => {
  const { seen, tools } = fixture(({ body }) => body.params.arguments.approvalId
    ? { content: text('Saved.'), structuredContent: { ui: [refresh] } }
    : { content: text('Needs your yes.'), structuredContent: { needsApproval: true, approvalId: CLAIM, summary: 'Save this?', danger: true, ui: [navigate] } });
  await tools.refresh();
  const actions = [], confirms = [], waiting = [];
  let current = TURN;
  const [edit] = tools.tools({
    onUi: (a) => actions.push(a), acceptsWindowUi,
    requestContext: () => ({ turnId: current }),
    onConfirm: (a) => confirms.push(a),
    onWait: (on) => waiting.push(on),
    waitFor: async () => { current = CLAIM; return 'approved'; },
  });
  assert.equal(await edit.execute({ approvalId: 'model supplied' }), 'Saved.');
  assert.deepEqual(confirms, [{ id: CLAIM, summary: 'Save this?', danger: true }]);
  assert.deepEqual(waiting, [true, false]);
  assert.deepEqual(actions, [refresh]);
  assert.deepEqual(seen.slice(2).map(({ body, turn, claim }) => [body.params.arguments.approvalId, turn, claim]), [
    [undefined, TURN, undefined], [CLAIM, TURN, undefined],
  ]);
});

test('a missing relay claim fails closed and error and Stop results cannot move the window', async () => {
  const stop = new AbortController();
  const { seen, tools } = fixture(({ body }) => {
    if (body.params.arguments.stop) stop.abort();
    return { isError: !stop.signal.aborted, content: text('Failed.'), structuredContent: { ui: [navigate, refresh] } };
  });
  await tools.refresh();
  const actions = [];
  const onUi = (a) => actions.push(a);
  const [unclaimed] = tools.tools({ onUi, requestContext: () => ({ turnId: TURN, claimId: undefined }) });
  await assert.rejects(unclaimed.execute({}), /claim/i);
  assert.equal(seen.length, 2);
  const [edit] = tools.tools({ onUi, requestContext: () => requestTurn() });
  await assert.rejects(edit.execute({}), /Failed/);
  await assert.rejects(edit.execute({ stop: true }, { signal: stop.signal }), { name: 'AbortError' });
  assert.deepEqual(actions, []);
});

test('catalogue lists refresh on start, after 10 minutes, and on wake, coalescing and stopping on unpair', async (t) => {
  assert.equal(typeof mcp.watchHydraTools, 'function');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pair = new AbortController();
  const seen = [];
  let complete;
  const wake = mcp.watchHydraTools({
    signal: pair.signal, pairBinding: 'synthetic-pair-binding',
    refresh: (signal, options) => new Promise((resolve) => { seen.push([signal, options.pairBinding]); complete = resolve; }),
  });
  await Promise.resolve();
  assert.deepEqual(seen, [[pair.signal, 'synthetic-pair-binding']]);
  const first = wake();
  assert.equal(wake(), first);
  complete();
  await first;
  t.mock.timers.tick(10 * 60_000 - 1);
  await Promise.resolve();
  assert.equal(seen.length, 1);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(seen.length, 2);
  const second = wake();
  complete();
  await second;
  const third = wake();
  await Promise.resolve();
  assert.equal(seen.length, 3);
  pair.abort();
  complete();
  await third;
  t.mock.timers.tick(20 * 60_000);
  await wake();
  assert.equal(seen.length, 3);
});

test('relay events carry permitted window changes with the exact accepted schema', () => {
  for (const action of [navigate, panel, scope, refresh]) {
    const e = { type: 'ui', action };
    assert.deepEqual(cleanEvent(e), [e]);
  }
});

test('legacy hydra_show uses the same in-app route checks and keeps its four existing actions', async () => {
  const shown = [];
  const show = mcp.showTool({ onUi: (a) => shown.push(a) });
  assert.ok(show.parameters.safeParse({ kind: 'navigate', href: '/planning' }).success);
  assert.equal(show.parameters.safeParse(navigate).success, false, 'a legacy argument parser must never strip the soft flag');
  await show.execute({ kind: 'navigate', href: '/planning' });
  await assert.rejects(show.execute({ kind: 'navigate', href: '/dev/entertainment/play/movie/1' }));
  await assert.rejects(show.execute(navigate));
  await assert.rejects(show.execute(refresh));
  await assert.rejects(show.execute(panel));
  assert.deepEqual(shown, [{ kind: 'navigate', href: '/planning' }]);
});

test('claim context comes from the relay and only live sessions can forward a window action', async () => {
  assert.equal(typeof mcp.relayMcpHooks, 'function');
  const events = [];
  const emit = (e) => events.push(e);
  const source = { id: TURN, claimId: CLAIM, surface: 'web', context: { windowUi: 1 } };
  for (const context of [undefined, {}, { windowUi: 0 }, { windowUi: '1' }]) {
    assert.equal(mcp.relayMcpHooks({ ...source, context }, emit).acceptsWindowUi(), false);
  }
  const live = mcp.relayMcpHooks(source, emit, 'synthetic-pair-binding');
  source.id = source.claimId = 'later data';
  assert.deepEqual(live.requestContext(), { turnId: TURN, claimId: CLAIM, pairBinding: 'synthetic-pair-binding' });
  assert.equal(live.acceptsWindowUi(), true);
  live.onUi(refresh);
  assert.deepEqual(events, [{ type: 'ui', action: refresh }]);
  for (const extra of [{ surface: 'routine' }, { parentTurnId: CLAIM }, { allowedTools: ['hydra'] }]) {
    const hooks = mcp.relayMcpHooks({ ...source, ...extra }, emit);
    assert.equal(hooks.onUi, undefined);
  }
});

test('a lost window delivery does not rerun or change the status of a successful save', async () => {
  const { seen, tools } = fixture(() => ({ content: text('Saved.'), structuredContent: { ui: [navigate, refresh] } }));
  const tried = [];
  await tools.refresh();
  const [edit] = tools.tools({ acceptsWindowUi, onUi: async (a) => {
    tried.push(a.kind);
    if (a === navigate || a.kind === 'navigate') throw new Error('window closed');
  } });
  assert.equal(await edit.execute({}), 'Saved.');
  assert.equal(seen.filter(({ body }) => body.method === 'tools/call').length, 1);
  assert.deepEqual(tried, ['navigate', 'refresh']);
});

test('an older server with no negotiated UI still exposes the regular tools and legacy show line', async () => {
  const shown = [], seen = [];
  const path = { kind: 'navigate', href: '/planning' };
  const legacy = `show: ${JSON.stringify(path)}`;
  const api = mcp.hydraApi({
    getKey: async () => 'synthetic-test-device-key',
    fetchImpl: async (_url, req) => {
      const { id, method } = JSON.parse(req.body);
      const ui = JSON.parse(req.headers['x-hydra-capabilities']).ui;
      seen.push(ui);
      if (ui) return new Response(null, { status: 400 });
      const result = method === 'tools/list' ? { tools: [tool('edit_example')] } : { content: text(legacy) };
      return Response.json({ jsonrpc: '2.0', id, result });
    },
  });
  const tools = mcp.createHydraTools({ api, windowUi: true });
  await tools.refresh();
  const [edit] = tools.tools({ onUi: (a) => shown.push(a) });
  assert.equal(await edit.execute({}), legacy);
  assert.deepEqual(shown, []);
  assert.deepEqual(seen, [undefined, 1, undefined]);
  await mcp.showTool({ onUi: (a) => shown.push(a) }).execute(path);
  assert.deepEqual(shown, [path]);
});

test('an existing pairing cannot refresh the catalogue with its replacement device key', async () => {
  const { seen, tools } = fixture(() => {});
  const previous = mcp.pairingBinding('previous-test-device-key');
  await assert.rejects(tools.refresh(undefined, { pairBinding: previous }), { code: 'pair_changed' });
  assert.equal(seen.length, 0);
  assert.equal(tools.count, 0);
});

test('a reply for another RPC id cannot be delivered to the current window', async () => {
  const api = mcp.hydraApi({
    getKey: async () => 'synthetic-test-device-key',
    fetchImpl: async (_url, req) => {
      const { id, method } = JSON.parse(req.body);
      return method === 'tools/list'
        ? Response.json({ jsonrpc: '2.0', id, result: { tools: [tool('edit_example')] } })
        : Response.json({ jsonrpc: '2.0', id: id + 1, result: { content: text('Other request.'), structuredContent: { ui: [refresh] } } });
    },
  });
  const tools = mcp.createHydraTools({ api });
  await tools.refresh();
  const shown = [];
  const [edit] = tools.tools({ onUi: (a) => shown.push(a) });
  await assert.rejects(edit.execute({}), /answer I could not read/);
  assert.deepEqual(shown, []);
});

test('a matching legacy show line is kept only when its structured action was not delivered', async () => {
  const path = { kind: 'navigate', href: '/planning' };
  const shadow = `show: ${JSON.stringify(path)}`;
  const { tools } = fixture(() => ({
    content: [...text('Saved.'), ...text(shadow)],
    structuredContent: { ui: [path] },
  }));
  await tools.refresh();
  const [edit] = tools.tools({ onUi: () => {} });
  assert.equal(await edit.execute({}), 'Saved.');
  const [offlineWindow] = tools.tools({ onUi: () => { throw Error('window closed'); } });
  assert.equal(await offlineWindow.execute({}), `Saved.\n${shadow}`);
});

test('catalogue revisions preserve newer data through a late response, a failed refresh and a pairing reset', async () => {
  const replies = [];
  const api = mcp.hydraApi({
    getKey: async () => 'synthetic-test-device-key',
    fetchImpl: async (_url, req) => new Promise((resolve) => {
      const { id } = JSON.parse(req.body);
      replies.push((catalogue) => resolve(catalogue
        ? Response.json({ jsonrpc: '2.0', id, result: { tools: catalogue } })
        : new Response(null, { status: 503 })));
    }),
  });
  const tools = mcp.createHydraTools({ api });
  const older = tools.refresh(), newer = tools.refresh();
  await Promise.resolve();
  replies[1]([tool('newer')]);
  await newer;
  assert.equal(tools.revision, 1);
  replies[0]([tool('older')]);
  await older;
  assert.equal(tools.revision, 1);
  assert.deepEqual(tools.tools().map((t) => t.name), ['hydra_newer']);
  const bad = tools.refresh();
  await Promise.resolve();
  replies[2](null);
  await assert.rejects(bad, /503/);
  assert.equal(tools.revision, 1);
  assert.equal(tools.count, 1);
  const sameName = tools.refresh();
  await Promise.resolve();
  replies[3]([{ ...tool('newer'), description: 'Updated schema.' }]);
  await sameName;
  assert.equal(tools.revision, 2);
  assert.match(tools.tools()[0].description, /^Updated schema/);
  const stale = tools.refresh();
  await Promise.resolve();
  tools.clear();
  replies[4]([tool('stale_pairing')]);
  await stale;
  assert.equal(tools.count, 0);
  assert.equal(tools.revision, 3);
});

test('unnegotiated structured output keeps the legacy hard action and drops extended actions', async () => {
  const hard = { kind: 'navigate', href: '/planning' };
  const { seen, tools } = fixture(() => ({
    content: [...text('Saved.'), ...text(`show: ${JSON.stringify(navigate)}`)],
    structuredContent: { ui: [navigate, refresh, panel, hard] },
  }));
  await tools.refresh();
  const shown = [];
  const window = tools.tools({ onUi: (action) => shown.push(action) });
  assert.deepEqual(window.map((t) => t.name), ['hydra_edit_example']);
  assert.equal(await window[0].execute({}), 'Saved.');
  assert.equal(seen.at(-1).ui, undefined);
  assert.deepEqual(shown, [hard]);
});

test('the receiving page can lose capability while a negotiated request is running', async () => {
  let ready = true;
  const hard = { kind: 'navigate', href: '/planning' };
  const { seen, tools } = fixture(() => {
    ready = false;
    return { content: text('Saved.'), structuredContent: { ui: [navigate, refresh, panel, hard] } };
  });
  await tools.refresh();
  const shown = [];
  const [edit] = tools.tools({ onUi: (action) => shown.push(action), acceptsWindowUi: () => ready });
  assert.equal(await edit.execute({}), 'Saved.');
  assert.equal(seen.at(-1).ui, 1);
  assert.deepEqual(shown, [hard]);
});

test('an unmarked turn drops relative steps after a suppressed soft navigation until a hard navigation reaches the window', async () => {
  const before = { kind: 'openPanel', param: 'note', value: 'wrong-page' };
  const after = { kind: 'openPanel', param: 'account', value: 'right-page' };
  const highlight = { kind: 'highlight', selector: '#row' };
  const hard = { kind: 'navigate', href: '/money/accounts' };
  const seen = [];
  const results = [
    { content: [...text('Saved.'), ...text(`show: ${JSON.stringify(before)}`)], structuredContent: { ui: [navigate, before, scope] } },
    { content: text('Next step.'), structuredContent: { ui: [highlight, scope] } },
    { content: text('Next page.'), structuredContent: { ui: [hard, after] } },
  ];
  const { tools } = fixture(() => results.shift());
  await tools.refresh();
  const [edit] = tools.tools({ onUi: (action) => seen.push(action) });
  assert.equal(await edit.execute({}), 'Saved.');
  assert.equal(await edit.execute({}), 'Next step.');
  assert.deepEqual(seen, []);
  assert.equal(await edit.execute({}), 'Next page.');
  assert.deepEqual(seen, [hard, after]);
});

test('an independent refresh continues and legacy hard navigation clears a turn’s blocked relative steps', async () => {
  const hard = { kind: 'navigate', href: '/planning' };
  const sequence = mcp.createWindowSequence();
  const windowSequence = () => sequence;
  const shown = [];
  const onUi = (action) => shown.push(action);
  const results = [
    { content: text('Saved.'), structuredContent: { ui: [navigate] } },
    { content: text('Updated.'), structuredContent: { ui: [refresh, scope] } },
    { content: text('Done.'), structuredContent: { ui: [scope] } },
  ];
  const { tools } = fixture(() => results.shift());
  await tools.refresh();
  const [unknown] = tools.tools({ onUi, windowSequence });
  assert.equal(await unknown.execute({}), 'Saved.');
  const [known] = tools.tools({ onUi, windowSequence, acceptsWindowUi });
  assert.equal(await known.execute({}), 'Updated.');
  assert.deepEqual(shown, [refresh]);

  const show = mcp.showTool({ onUi, windowSequence });
  await assert.rejects(show.execute(scope), /Navigate to the page/);
  await show.execute(hard);
  assert.equal(await known.execute({}), 'Done.');
  assert.deepEqual(shown, [refresh, hard, scope]);
});

test('a call that still needs a yes after the approval is never called done', async () => {
  const { tools } = fixture(() => ({ content: [], structuredContent: { needsApproval: true, approvalId: CLAIM, summary: 'Send this?', danger: true } }));
  await tools.refresh();
  const [edit] = tools.tools({ requestContext: () => ({ turnId: TURN }), onConfirm: () => {}, onWait: () => {}, waitFor: async () => 'approved' });
  await assert.rejects(edit.execute({}), /^Error: It is still waiting for a yes, so it was not done\.$/);
});
