import assert from 'node:assert/strict';
import { createTalk, heldIn, withTalk } from '../talk.mjs';
import { test } from 'node:test';
import { mkdtempSync, statSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@kenkaiiii/gg-agent';
import { ClaudeCodeAgent } from '../claudecode.mjs';
import { matchesLocalHistory, replaceLocalHistory } from '../local-history.mjs';
import { createTakenOut } from '../leaves-mac.mjs';
import { createVoiceFloor, startProgress } from '../voiceturn.mjs';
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
function sidekickFunction(name, next, scope, close = '') {
  const start = sidekick.indexOf(name);
  const end = sidekick.indexOf(next, start);
  assert.ok(start >= 0 && end > start);
  scope.takenOut ??= createTakenOut();
  scope.knowsItsStep ??= (tool) => tool;
  Object.assign(scope, { withTalk, createTalk, heldIn });
  scope.talkNow ??= () => null;
  scope.talks ??= new WeakMap();
  if (!/resetAgentFromSession/.test(name)) scope.resetAgentFromSession ??= sidekickFunction('function resetAgentFromSession(', '\n}\n', scope, '\n}');
  return new Function('scope', `with (scope) { ${sidekick.slice(start, end)}${close}; return ${name.match(/function (\w+)/)[1]}; }`)(scope);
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
    MAC: true, voiceFloor: createVoiceFloor(), tools: [], LITE_TOOLS: new Set(), LITE_TURNS: 4,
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

test('the shared Finder capability is advertised only by callers that opt in', async () => {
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
  await api.req('/api/agent/relay/next', { modelRoute: true, relayFiles: true });
  assert.equal(advertised.ownerFinderOpen, undefined);
  assert.equal(advertised.modelRoute, 1);
  await api.req('/api/agent/relay/next', { modelRoute: true, relayFiles: true, ownerFinderOpen: true });
  assert.equal(advertised.ownerFinderOpen, 1);
  assert.equal(advertised.modelRoute, 1);
});


test('two healthy history reads can follow an expired background POST without bypassing write order', async () => {
  const longPost = Promise.withResolvers();
  const firstPostStarted = Promise.withResolvers();
  const seen = [];
  const sync = createLocalSync({ pairing: () => 'pair', backgroundTimeoutMs: 20, api: {
    async req(path, opts) {
      if (opts.method !== 'POST') { seen.push('GET'); return Response.json(snapshot()); }
      seen.push(opts.body.user);
      if (opts.body.user === 'Stopped turn') {
        firstPostStarted.resolve();
        return longPost.promise; // Even a transport that fails to settle on abort cannot block history reads.
      }
      return Response.json({ threadId: first });
    },
  } });
  const timer = setTimeout(() => {}, 300);
  try {
    const stopped = sync.record({ user: 'Stopped turn', pairBinding: 'pair' });
    await firstPostStarted.promise;
    const original = await sync.readHistory({ pairBinding: 'pair', signal: AbortSignal.timeout(200) });
    const next = await sync.readHistory({ pairBinding: 'pair', signal: AbortSignal.timeout(200) });
    assert.deepEqual([original, next], [snapshot(), snapshot()]);
    assert.deepEqual(await stopped, { ok: false });
    const signal = AbortSignal.timeout(200);
    const firstFollow = sync.record({ user: 'First follow-up', pairBinding: 'pair', history: original, turnId: first, signal });
    const nextFollow = sync.record({ user: 'Second follow-up', pairBinding: 'pair', history: next, turnId: second, signal });
    assert.deepEqual(seen, ['Stopped turn', 'GET', 'GET']);
    longPost.resolve(Response.json({ threadId: second }));
    assert.ok((await firstFollow).ok);
    assert.ok((await nextFollow).ok);
    assert.deepEqual(seen, ['Stopped turn', 'GET', 'GET', 'First follow-up', 'Second follow-up']);
    assert.equal(sync.threadId, first, 'the expired receipt cannot select a different thread');
  } finally {
    longPost.resolve(Response.json({ threadId: second }));
    clearTimeout(timer);
  }
});

test('an empty native installation uses the eligible recent chat; New and expired destinations stay independent', async () => {
  const empty = { threadId: null, historyRevision: 0, history: [] };
  const revisionZero = snapshot(first, 0), afterDeletion = snapshot(first, 9);
  let latest = revisionZero, macPair = 'current', now = 1_000;
  const scopes = [];
  const sync = createLocalSync({ pairing: () => macPair, now: () => now, quietMs: 300, api: {
    async req(path, { pairBinding }) {
      assert.equal(pairBinding, macPair);
      scopes.push(new URL(path, 'http://fixture.invalid').searchParams.get('threadId'));
      return Response.json(latest);
    },
  } });
  const fn = () => {};
  const scope = {
    resumed: Promise.resolve(), notePairing: () => macPair, localSync: sync,
    session: null, agent: null, ccResume: null, closeSpare: fn, dropLearn: fn, contextChanged: fn,
    liveBlocks: new Map(), foldImages: null, pendingFold: null, lastInput: null, lastRequest: null,
    freshSession: () => { scope.session = { id: 'initial', messages: [] }; },
    saveSession: fn, matchesLocalHistory, replaceLocalHistory,
  };
  const check = sidekickFunction('async function checkLocalHistory(', '// The low-priority', scope);
  assert.deepEqual(await check(macPair), revisionZero);
  assert.equal(scope.session.sharedHistory.threadId, first);
  assert.deepEqual(scope.session.messages, [], 'revision zero preserves the empty native conversation');

  scope.session = null;
  latest = afterDeletion;
  assert.deepEqual(await check(macPair), afterDeletion);
  assert.deepEqual(scope.session.messages, [{ role: 'user', content: 'Surviving message' }]);

  latest = revisionZero;
  scope.session = { id: 'fresh', messages: [], startsIndependent: true };
  assert.deepEqual(await check(macPair), empty);

  scope.session = { id: 'foreign', messages: [], sharedHistory: { pairBinding: 'old', threadId: second, historyRevision: 0 } };
  assert.deepEqual(await check(macPair), empty);

  scope.session = { id: 'quiet', messages: [], sharedHistory: { pairBinding: macPair, threadId: second, historyRevision: 2, lastAt: now } };
  now += 300;
  latest = empty; // The server supplies null when no shared thread was active in the last 30 minutes.
  assert.deepEqual(await check(macPair), empty);
  assert.deepEqual(scopes, [null, null, null, null, null]);
});

test('local agent holds every tool family across both providers and drops interrupted calls, including future tools', async () => {
  const sends = [];
  const make = (name) => ({ name, executionMode: 'sequential', execute: async ({ id }, ctx) => {
    sends.push([name, id, ctx.toolCallId]);
    return id;
  } });
  const capture = class { constructor(options) { this.options = options; } };
  const scope = {
    MAC: true, voiceFloor: createVoiceFloor(), config: { provider: 'openai', model: 'fixture' },
    controller: null, session: { id: 'example' }, agent: null, agentRoute: null, ccResume: null, credsBaseUrl: undefined,
    forProvider: () => [], system: () => '', thinkingFor: () => undefined, routed: null, WORKDIR: '/fictional',
    ClaudeCodeAgent: capture, Agent: capture, connectorGate: async () => { sends.push('connector'); return true; },
    tools: [make('write_file'), make('send_agent'), make('future_tool')],
    hydraLink: { tools: () => [make('remember_commitment')] }, leanTools: (items) => items,
    localHydraTools: () => [make('hydra_show')], LITE_TOOLS: new Set(['write_file']), LITE_TURNS: 4,
  };
  const build = sidekickFunction('function makeAgent(', 'let credsBaseUrl;', scope);
  for (const cc of [null, { executable: 'fixture' }]) for (const lite of [true, false]) {
    scope.config.lite = lite;
    build(cc);
    const { tools, gate } = scope.agent.options;
    assert.equal(tools.length, lite ? 1 : 5);
    const stale = new AbortController(), current = new AbortController();
    const call = (tool, signal) => tool.execute({ id: 1 }, { toolCallId: 'request', signal });
    scope.voiceFloor.speaking(true);
    const cancelled = tools.map((t) => call(t, stale.signal));
    const permission = cc && gate('fixture', {}, stale.signal);
    const held = tools.map((t) => call(t, current.signal));
    await new Promise(setImmediate);
    assert.deepEqual(sends, []);
    stale.abort();
    await Promise.all(cancelled.map((done) => assert.rejects(done, { name: 'AbortError' })));
    if (cc) assert.equal(await permission, false);
    scope.voiceFloor.speaking(false);
    scope.voiceFloor.speaking(true);
    await new Promise(setImmediate);
    assert.deepEqual(sends, []);
    scope.voiceFloor.speaking(false);
    assert.deepEqual(await Promise.all(held), tools.map(() => 1));
    assert.deepEqual(sends.splice(0), tools.map((t) => [t.name, 1, 'request']));
    assert.ok(tools.every((t) => t.executionMode === 'sequential'));
    if (cc) {
      assert.equal(await gate('fixture', {}, current.signal), true);
      assert.deepEqual(sends.splice(0), ['connector']);
    }
  }
});

test('voice covers native and in-app actions without reading arbitrary tool names or arguments aloud', () => {
  for (const name of ['click', 'manage_app', 'write_file', 'list_windows', 'web_fetch', 'remember_commitment', 'schedule_job', 'start_focus', 'hydra_show', 'hydra_update_task']) {
    const spoken = [];
    const progress = startProgress({ live: () => true, voice: { progress(line) { spoken.push(line); return true; } } });
    try {
      assert.equal(progress.action(name), true, name);
      assert.equal(spoken.length, 1);
      assert.doesNotMatch(spoken[0], /_|hydra_update_task|fixture/i);
    } finally { progress.stop(); }
  }
});

test('an approval during dictation cannot resume a superseded local write, remote asks retain their own owner', async () => {
  const ctl = new AbortController();
  const next = Promise.withResolvers();
  const floor = createVoiceFloor();
  const scope = { relayAsk: { getStore: () => null }, autoYes: () => false, askQueued: () => next.promise, stepAsks() {}, MAC: true,
    voiceFloor: floor, isYes: (answer) => answer === 'yes' };
  const ask = sidekickFunction('function ask(opts, signal)', '// While the orb', scope);
  const opts = { choices: ['Allow', "Don’t allow"] };
  const value = ask(opts, ctl.signal);
  floor.speaking(true);
  next.resolve('yes');
  await new Promise(setImmediate);
  scope.relayAsk.getStore = () => ({ live: true, ask: async () => 'remote' });
  assert.equal(await ask(opts, ctl.signal), 'remote');
  ctl.abort();
  floor.speaking(false);
  assert.equal(await value, null);
});

test('words taken out of this chat on the Mac stay out when the server copy is loaded again', async () => {
  const fn = () => {}, half = 'my card number is 4111 1111', kept = createTakenOut();
  kept.add([half]);
  const available = { threadId: first, historyRevision: 4, history: [{ role: 'user', text: half }, { role: 'user', text: 'Surviving message' }] };
  const scope = {
    resumed: Promise.resolve(), notePairing: () => 'pair', localSync: { readHistory: async () => available },
    session: { id: 'direct', messages: [], sharedHistory: { pairBinding: 'pair', threadId: first, historyRevision: 3 } },
    needsHistoryRefresh: false, agent: null, ccResume: null, closeSpare: fn, dropLearn: fn, contextChanged: fn,
    liveBlocks: new Map(), foldImages: null, pendingFold: null, lastInput: null, lastRequest: null,
    freshSession: fn, saveSession: fn, matchesLocalHistory, replaceLocalHistory, takenOut: kept,
  };
  await sidekickFunction('async function checkLocalHistory(', '// The low-priority', scope)('pair');
  assert.doesNotMatch(JSON.stringify(scope.session.messages), /4111/);
  assert.match(JSON.stringify(scope.session.messages), /Surviving message/);
});

test('after a restart the server copy still comes back without the half, and the file holds no words or digits', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'kept-')), file = path.join(dir, 'kept-here.json'), half = 'it starts with 4111 1111';
  createTakenOut(file).add([half]);
  const disk = readFileSync(file, 'utf8');
  assert.doesNotMatch(disk, /4111|starts/);
  assert.ok(JSON.parse(disk).marks.every((mark) => /^\d+:[0-9a-f]{5}$/.test(mark)), 'length and 20 bits only');
  const history = [{ role: 'user', content: `book a table\n${half}` }, { role: 'assistant', content: [{ type: 'text', text: 'Got 4111 1111, go on.' }] },
    { role: 'user', content: 'the year 2026' }, { role: 'assistant', content: [{ type: 'text', text: 'Yes, 2026.' }] }];
  assert.equal(statSync(file).mode & 0o777, 0o600, 'only this person can read the marks');
  const back = createTakenOut(file).clean(history);
  assert.match(sidekick, /createTakenOut\(path\.join\(DATA_DIR, 'kept-here\.json'\)\)/, 'the app keeps its marks on disk');
  assert.doesNotMatch(JSON.stringify(back), /4111/);
  assert.match(back[0].content, /^book a table\n/);
  assert.deepEqual(back.slice(2), history.slice(2));
  rmSync(dir, { recursive: true });
});

test('digits said as words are also taken out of the answer that wrote them as numbers', () => {
  const kept = createTakenOut(), half = 'it starts with four two four two four two four two';
  kept.add([half]);
  assert.doesNotMatch(JSON.stringify(kept.clean([{ role: 'user', content: half }, { role: 'assistant', content: 'Got 4242 4242, go on.' }])), /4242|four two/);
});
