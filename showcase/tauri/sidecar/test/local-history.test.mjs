import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { Agent } from '@kenkaiiii/gg-agent';
import { ClaudeCodeAgent } from '../claudecode.mjs';
import { matchesLocalHistory, replaceLocalHistory } from '../local-history.mjs';
import { createLocalSync } from '../relay.mjs';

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
  await assert.rejects(get(Response.json(snapshot(first, -1))), { code: 'local_history_unavailable' });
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
