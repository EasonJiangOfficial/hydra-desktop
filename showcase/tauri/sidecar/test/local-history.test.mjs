import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { Agent } from '@kenkaiiii/gg-agent';
import { ClaudeCodeAgent } from '../claudecode.mjs';
import { matchesLocalHistory, replaceLocalHistory } from '../local-history.mjs';
import { createLocalSync } from '../relay.mjs';
import { hydraApi } from '../hydramcp.mjs';
import { CAPABILITIES_HEADER, capabilitiesSchema, localTurnSchema } from '../relayschema.mjs';

const first = 'aaaabbbb-0000-4000-8000-000000000001';
const second = 'aaaabbbb-0000-4000-8000-000000000002';
const snapshot = (threadId = first, historyRevision = 3) => ({
  threadId, historyRevision, history: [{ role: 'user', text: 'Surviving message' }],
});

test('a direct turn reads the canonical snapshot and posts with the exact destination and revision', async () => {
  const calls = [];
  const sync = createLocalSync({ pairing: () => 'pair', api: {
    async req(path, opts) {
      calls.push({ path, opts });
      return opts.method === 'POST'
        ? Response.json({ threadId: first })
        : Response.json(snapshot());
    },
  } });
  sync.rememberThread(first, 'pair');
  assert.equal(typeof sync.readHistory, 'function', 'direct turns can fetch a versioned canonical snapshot');
  const history = await sync.readHistory({ pairBinding: 'pair' });
  assert.deepEqual(history, snapshot());
  sync.rememberThread(second, 'pair');
  await sync.record({ user: 'Next', assistant: 'Reply', turnId: second, pairBinding: 'pair', history });
  assert.deepEqual(calls.map(({ path, opts }) => [path, opts.pairBinding, opts.body?.threadId, opts.body?.historyRevision]), [
    ['/api/agent/relay/local/history?threadId=' + first, 'pair', undefined, undefined],
    ['/api/agent/relay/local', 'pair', first, 3],
  ]);
  assert.equal(sync.threadId, second);
});

test('a stale response cannot retry into another thread, and a transport retry keeps the same receipt ID', async () => {
  const calls = [];
  const sync = createLocalSync({ pairing: () => 'pair', sleep: async () => {}, api: {
    async req(path, opts) {
      if (opts.method !== 'POST') return Response.json(snapshot());
      calls.push(opts.body);
      return new Response(null, { status: calls.length === 1 ? 503 : 409 });
    },
  } });
  const history = await sync.readHistory({ pairBinding: 'pair' });
  assert.deepEqual(await sync.record({ user: 'Next', turnId: second, pairBinding: 'pair', history }), { ok: false });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[1].turnId, second);
  assert.equal(calls[1].threadId, first);
  assert.equal(calls[1].historyRevision, 3);
});

test('a deleted thread is distinguished from an older server and a failed authenticated read', async () => {
  const calls = [];
  const sync = createLocalSync({ pairing: () => 'pair', api: {
    async req(path) {
      calls.push(path);
      return path.includes('?threadId=')
        ? Response.json({ error: 'thread_not_found' }, { status: 404 })
        : Response.json(snapshot(second));
    },
  } });
  sync.rememberThread(first, 'pair');
  assert.equal((await sync.readHistory({ pairBinding: 'pair' })).threadId, second);
  await assert.rejects(sync.readHistory({ pairBinding: 'pair', threadId: first, exact: true }), { code: 'local_history_unavailable' });
  assert.equal(calls.length, 3);

  const get = (response) => createLocalSync({ pairing: () => 'pair', api: { req: async () => response } })
    .readHistory({ pairBinding: 'pair' });
  assert.equal(await get(new Response('<html>Not found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } })), undefined);
  await assert.rejects(get(Response.json({ error: 'not_owner' }, { status: 403 })), { code: 'local_history_unavailable' });
  assert.equal((await get(Response.json(snapshot(first, 2_147_483_647)))).historyRevision, 2_147_483_647);
  for (const revision of [-1, 1.5, 2_147_483_648]) {
    await assert.rejects(get(Response.json(snapshot(first, revision))), { code: 'local_history_unavailable' });
  }
  await assert.rejects(get(Response.json({ threadId: null, historyRevision: 1, history: [] })), { code: 'local_history_unavailable' });
  await assert.rejects(get(Response.json({ ...snapshot(), history: [{ role: 'system', text: 'Unexpected' }] })), { code: 'local_history_unavailable' });
});

test('an intentionally fresh native conversation can only write to a new thread', async () => {
  let sent;
  const sync = createLocalSync({ pairing: () => 'pair', api: {
    async req(path, opts) {
      if (opts.method !== 'POST') return Response.json(snapshot());
      sent = opts.body;
      return Response.json({ threadId: second });
    },
  } });
  sync.rememberThread(first, 'pair');
  const history = await sync.readHistory({ pairBinding: 'pair', fresh: true });
  assert.deepEqual(history, { threadId: null, historyRevision: 0, history: [] });
  assert.deepEqual(await sync.record({ user: 'New chat', turnId: second, pairBinding: 'pair', history }), { ok: true, threadId: second });
  assert.equal(sent.threadId, undefined);
  assert.equal(sent.historyRevision, 0);
});

test('a stopped turn does not wait for an unrelated outstanding local write', async () => {
  const gate = Promise.withResolvers();
  const sync = createLocalSync({ pairing: () => 'pair', api: { req: async () => gate.promise } });
  const written = sync.record({ user: 'Prior turn', pairBinding: 'pair' });
  const controller = new AbortController();
  const pending = sync.readHistory({ pairBinding: 'pair', signal: controller.signal });
  controller.abort();
  try { await assert.rejects(pending, { name: 'AbortError' }); }
  finally {
    gate.resolve(Response.json({ threadId: first }));
    await written;
  }
});


const sidekick = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
function sidekickFunction(name, next, scope) {
  const start = sidekick.indexOf(name);
  const end = sidekick.indexOf(next, start);
  assert.ok(start >= 0 && end > start);
  return new Function('scope', `with (scope) { ${sidekick.slice(start, end)}; return ${name.match(/function (\w+)/)[1]}; }`)(scope);
}

test('the Mac rebuilds both provider families on a revision advance, clears derived content, and preserves other chats', async () => {
  const oldStamp = { pairBinding: 'pair', threadId: first, historyRevision: 2 };
  const oldSession = { id: 'direct', sharedHistory: oldStamp,
    messages: [{ role: 'assistant', content: 'old summary of deleted words' }],
    contextFold: { count: 1 }, contextUsage: { model: 'old' } };
  let available = snapshot();
  let closed = 0;
  const fn = () => {};
  const scope = {
    resumed: Promise.resolve(), notePairing: () => 'pair', localSync: { readHistory: async () => available },
    localRequestPair: { getStore: () => ({ pairBinding: 'pair', history: snapshot() }) },
    session: oldSession, needsHistoryRefresh: false,
    ccResume: { session: 'direct', state: { sessionId: 'closed-claude', count: 1 } }, agent: { cached: true },
    liveBlocks: new Map(), foldImages: ['screenshot from the deleted turn'], pendingFold: {},
    lastInput: {}, lastRequest: {}, closeSpare: () => { closed++; }, dropLearn: fn, saveSession: fn, contextChanged: fn,
    freshSession: () => { scope.session = { id: 'new' }; }, replaceLocalHistory, matchesLocalHistory,
    config: { model: 'claude-opus-4-6', provider: 'anthropic', lite: true },
    AbortController, forProvider: (messages) => messages, system: () => 'System',
    tools: [], LITE_TOOLS: new Set(), LITE_TURNS: 4,
    routed: null, thinkingFor: fn, fitContext: (msgs) => msgs, requestBudget: fn, withLive: (msgs) => msgs,
    touchFacts: fn, lastFactIds: [], WORKDIR: '/fictional', connectorGate: fn,
    controller: null, agentRoute: null, ClaudeCodeAgent, Agent, credsBaseUrl: undefined,
  };
  const checkLocalHistory = sidekickFunction('async function checkLocalHistory(', '// The low-priority', scope);
  const makeAgent = sidekickFunction('function makeAgent(', 'let credsBaseUrl;', scope);
  assert.deepEqual(await checkLocalHistory('pair'), available);
  assert.equal(scope.ccResume, null);
  assert.equal(scope.agent, null);
  assert.equal(scope.pendingFold, null);
  assert.equal(scope.foldImages, null);
  assert.equal(oldSession.contextFold, undefined);
  assert.equal(oldSession.contextUsage, undefined);
  assert.equal(closed, 1);
  const survivors = [{ role: 'system', content: 'System' }, { role: 'user', content: 'Surviving message' }];
  makeAgent({ executable: '/fictional/claude' });
  assert.equal(scope.agent.resume, null);
  assert.deepEqual(scope.agent.getMessages(), survivors);
  await assert.doesNotReject(scope.agent.options.transformContext(survivors));
  scope.config = { ...scope.config, model: 'gpt-5.5', provider: 'openai' };
  makeAgent();
  assert.deepEqual(scope.agent.getMessages(), survivors);
  assert.match(scope.agent.options.transportSessionId, /0001-3$/);
  assert.match(scope.agent.options.promptCacheKey, /0001-3$/);

  available = snapshot(first, 4);
  await assert.rejects(scope.agent.options.transformContext(survivors), /conversation changed/i);
  assert.equal(oldSession.needsHistoryRefresh, true);

  available = snapshot(second, 0);
  await checkLocalHistory('pair');
  assert.equal(scope.session.sharedHistory.threadId, second);
  assert.equal(oldSession.sharedHistory.threadId, first);
  assert.deepEqual(oldSession.messages, survivors.slice(1));
});

test('a legacy cache with no stamp is rebuilt as empty when its deleted chat has no survivors', async () => {
  const session = { id: 'legacy', messages: [{ role: 'user', content: 'Deleted old words' }], contextFold: { count: 1 } };
  const empty = { threadId: first, historyRevision: 1, history: [] };
  replaceLocalHistory(session, empty, 'pair');
  assert.deepEqual(session.messages, []);
  assert.equal(session.contextFold, undefined);
  assert.ok(matchesLocalHistory(session.sharedHistory, empty, 'pair'));
  assert.equal(matchesLocalHistory(session.sharedHistory, empty, 'other device'), false);
});

test('unbound, quiet-expired and deleted destination checks cannot adopt an unrelated revision-zero thread', async () => {
  const calls = [];
  let now = 1_000;
  let missing = false;
  const sync = createLocalSync({ pairing: () => 'pair', now: () => now, quietMs: 300, api: {
    async req(path) {
      calls.push(path);
      if (path.endsWith(first)) {
        return missing ? Response.json({ error: 'thread_not_found' }, { status: 404 }) : Response.json(snapshot(first, 0));
      }
      return Response.json(snapshot(second, 0));
    },
  } });
  const opts = { pairBinding: 'pair', independentIfUnbound: true };
  const empty = { threadId: null, historyRevision: 0, history: [] };
  assert.deepEqual(await sync.readHistory(opts), empty);
  sync.rememberThread(first, 'pair'); // Qwen or another sender is not the unstamped local transcript's provenance
  assert.deepEqual(await sync.readHistory({ ...opts, requireLocalOrigin: true }), empty);
  sync.rememberThread(first, 'pair', true);
  assert.deepEqual(await sync.readHistory({ ...opts, requireLocalOrigin: true }), snapshot(first, 0));
  now += 300;
  assert.deepEqual(await sync.readHistory({ ...opts, threadId: first, lastAt: 1_000 }), empty);
  missing = true;
  assert.deepEqual(await sync.readHistory({ ...opts, threadId: first, lastAt: now }), empty);
  assert.deepEqual(calls.map((path) => path.split('?')[1] ?? null), [null, null, `threadId=${first}`, null, `threadId=${first}`, null]);
});

test('the Mac archives an uncertain legacy transcript and keeps it in an active unmodified thread', async () => {
  const original = () => ({ id: 'legacy', lastActiveAt: 1, messages: [{ role: 'user', content: 'Existing native context' }] });
  const initial = original();
  let available = { threadId: null, historyRevision: 0, history: [] };
  const saved = new Map();
  const fn = () => {};
  const scope = {
    resumed: Promise.resolve(), notePairing: () => 'pair',
    localSync: { readHistory: async (options) => { assert.ok(options.independentIfUnbound); return available; } },
    session: initial, agent: {}, ccResume: null, closeSpare: fn, dropLearn: fn, contextChanged: fn,
    liveBlocks: new Map(), foldImages: null, pendingFold: null, lastInput: null, lastRequest: null,
    freshSession: () => { scope.session = { id: 'independent', messages: [] }; },
    saveSession: (s) => saved.set(s.id, structuredClone(s)), matchesLocalHistory, replaceLocalHistory,
  };
  const check = sidekickFunction('async function checkLocalHistory(', '// The low-priority', scope);
  await check('pair');
  assert.deepEqual(saved.get('legacy'), initial);
  assert.deepEqual(scope.session.messages, []);
  assert.equal(scope.session.id, 'independent');

  available = snapshot(first, 0);
  const established = original();
  scope.session = established;
  await check('pair');
  assert.deepEqual(scope.session.messages, [{ role: 'user', content: 'Existing native context' }]);
  assert.equal(scope.session.sharedHistory.threadId, first);

  available = snapshot(first, 3);
  scope.session = original();
  await check('pair');
  assert.deepEqual(saved.get('legacy').messages, [{ role: 'user', content: 'Existing native context' }]);
  assert.deepEqual(scope.session.messages, [{ role: 'user', content: 'Surviving message' }]);
  assert.equal(scope.session.sharedHistory.historyRevision, 3);
});


test('Stop releases a guarded receipt wait and never sends that queued turn late', async () => {
  const gate = Promise.withResolvers();
  const calls = [];
  const sync = createLocalSync({ pairing: () => 'pair', api: { async req(_path, options) {
    if (options.method !== 'POST') return Response.json(snapshot());
    calls.push(options.body.user);
    return gate.promise;
  } } });
  const history = await sync.readHistory({ pairBinding: 'pair' });
  const earlier = sync.record({ user: 'Prior background turn', pairBinding: 'pair' });
  const controller = new AbortController();
  const guarded = sync.record({ user: 'Stopped guarded turn', turnId: second, pairBinding: 'pair', history, signal: controller.signal });
  controller.abort();
  assert.deepEqual(await guarded, { ok: false });
  gate.resolve(Response.json({ threadId: first }));
  await earlier;
  await sync.readHistory({ pairBinding: 'pair' });
  assert.deepEqual(calls, ['Prior background turn']);
});


test('the native request schema retains a bound revision and requires the logical turn ID', () => {
  const words = { user: 'Question', assistant: 'Reply' };
  assert.deepEqual(localTurnSchema.parse(words), words);
  assert.deepEqual(localTurnSchema.parse({ ...words, threadId: first }), { ...words, threadId: first });
  for (const threadId of [undefined, null, first]) {
    const bound = { ...words, ...(threadId !== undefined && { threadId }), historyRevision: 0, turnId: second };
    assert.deepEqual(localTurnSchema.parse(bound), bound);
  }
  for (const bad of [
    { threadId: null }, { historyRevision: 0 }, { historyRevision: -1, turnId: second },
    { historyRevision: 1.5, turnId: second }, { historyRevision: 2_147_483_648, turnId: second },
  ]) assert.equal(localTurnSchema.safeParse({ ...words, ...bad }).success, false);
});

test('the shared Finder capability decoder is passive on the native deletion build', async () => {
  assert.equal(capabilitiesSchema.parse('{"ownerFinderOpen":1}').ownerFinderOpen, 1);
  assert.equal(capabilitiesSchema.parse('{"ownerFinderOpen":true}').ownerFinderOpen, undefined);
  let advertised;
  const api = hydraApi({
    base: 'http://fixture.invalid', getKey: async () => 'synthetic-key',
    fetchImpl: async (_, { headers }) => {
      advertised = JSON.parse(headers[CAPABILITIES_HEADER]);
      return new Response(null, { status: 204 });
    },
  });
  await api.req('/api/agent/relay/next', { modelRoute: true, relayFiles: true, ownerFinderOpen: true });
  assert.equal(advertised.ownerFinderOpen, undefined);
  assert.equal(advertised.modelRoute, 1);
});
