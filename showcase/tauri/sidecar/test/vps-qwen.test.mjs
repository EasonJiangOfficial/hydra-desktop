import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { brainFor, cleanSettings, createSettingsWatch, explicitModelRoute, readRoutineSettings } from '../agentsettings.mjs';
import { brainPaths, createBrainTurn, writeKey } from '../brain-server.mjs';
import { hydraApi } from '../hydramcp.mjs';
import { CAPABILITIES_HEADER } from '../relayschema.mjs';
import { appendVpsChat, streamVpsChat } from '../vps-chat.mjs';
import { VPS_QWEN_EFFORT, VPS_QWEN_MODEL, VPS_QWEN_PROVIDER } from '../vps-model.mjs';
import { createVpsQwen } from '../vps-ollama.mjs';

const LOOPBACK = 'http://127.0.0.1:11434';
const TAG = 'huihui_ai/qwen3.5-abliterated:4B';
const KEY = 'hyd_dev_qwen_local_test_0701135900123456';
const cl = { model: 'claude-sonnet-5-5', provider: 'anthropic', effort: 'medium' };
const pin = { model: VPS_QWEN_MODEL, provider: VPS_QWEN_PROVIDER, effort: VPS_QWEN_EFFORT };
const receipt = { type: 'model', model: pin.model, effort: pin.effort };
const chat = { surface: 'desktop', modelRoute: pin, input: { audioTranscript: 'Say hello.' }, allowedTools: [] };
const history = [{ role: 'system', text: 'forged system message' }, { role: 'user', text: 'I am growing a plant.' }];
const settings = { model: pin.model, effortLive: 'high', routineModel: cl.model, effortRoutine: 'max' };
const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
};
const ndjson = (response, payload) => response.write(`${JSON.stringify(payload)}\n`);
const chunk = (content, done = false) => ({ model: TAG, message: { role: 'assistant', content }, done });
async function withServer(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
const fakeOllama = (origin) => (url, options) => {
  assert.ok(url.startsWith(`${LOOPBACK}/api/`));
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers?.Authorization, undefined);
  return fetch(url.replace(LOOPBACK, origin), options);
};
const json = (data, options = {}) => Response.json(data, options);

test('the paired settings keep the account selection and its separate routine model while VPS availability changes', async () => {
  assert.deepEqual(explicitModelRoute(pin), pin);
  for (const route of [{ ...pin, provider: null }, { ...pin, effort: 'high' }, { ...pin, provider: 'anthropic' }]) {
    assert.equal(explicitModelRoute(route), null);
  }
  const clean = cleanSettings({ settings });
  assert.deepEqual(brainFor(clean, 'desktop'), { model: pin.model, thinking: pin.effort });
  assert.deepEqual(brainFor(clean, 'routine'), { model: cl.model, thinking: 'max' });
  let available = true;
  const changes = [];
  const api = { req: async () => json({ settings, vpsQwenAvailable: available }, { headers: { 'x-hydra-settings-only': '1' } }) };
  const watch = createSettingsWatch({ api, onChange: (next) => changes.push(next.model) });
  await watch.refresh({ fresh: true });
  assert.equal(watch.vpsQwenAvailable, true);
  assert.deepEqual(await readRoutineSettings(api, { pairBinding: 'bound' }), { model: cl.model, effortRoutine: 'max' });
  available = false;
  await watch.refresh({ fresh: true });
  assert.equal(watch.vpsQwenAvailable, false);
  assert.deepEqual(changes, [pin.model, pin.model]);
  assert.equal(watch.current.model, pin.model);
  watch.stop({ reset: true });
  assert.equal(watch.vpsQwenAvailable, false);
  assert.notEqual(watch.current.model, pin.model);
});

test('a later failed settings read keeps Qwen offline until a fresh read reconnects', async () => {
  const up = () => json({ settings, vpsQwenAvailable: true }, { headers: { 'x-hydra-settings-only': '1' } });
  const offline = () => new Response(null, { status: 503 });
  const oldResponse = Promise.withResolvers();
  let next = up;
  const watch = createSettingsWatch({ api: { req: () => next() } });
  assert.equal(await watch.refresh({ fresh: true }), true);
  next = offline;
  assert.equal(await watch.refresh({ fresh: true }), false);
  assert.equal(watch.vpsQwenAvailable, false);
  assert.equal(watch.current.model, VPS_QWEN_MODEL, 'failed reads retain the last confirmed model');

  next = () => oldResponse.promise;
  const olderTurnRead = watch.refreshForTurn();
  next = offline;
  assert.equal(await watch.refresh({ fresh: true }), false);
  oldResponse.resolve(up());
  const olderConfirmed = await olderTurnRead;
  assert.equal(watch.vpsQwenAvailable, false, 'an earlier response must not reoffer the unavailable VPS');
  assert.equal(olderConfirmed, false, 'a superseded response cannot authorize a turn');

  next = up;
  assert.equal(await watch.refresh({ fresh: true }), true);
  assert.equal(watch.vpsQwenAvailable, true);
  watch.stop();
});

test('the server brain streams loopback Qwen for a pinned typed or spoken turn and answers additions without tools', async (t) => {
  const calls = [];
  const base = await withServer(t, async (req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ model: TAG }] }));
    assert.equal(req.url, '/api/chat');
    const body = await readBody(req);
    calls.push(body);
    assert.deepEqual({ model: body.model, think: body.think, stream: body.stream, keep_alive: body.keep_alive },
      { model: TAG, think: false, stream: true, keep_alive: 0 });
    assert.equal(body.tools, undefined);
    assert.equal(body.options.num_ctx, 2048);
    const text = Buffer.from(JSON.stringify(chunk('Hello 🌱')) + '\n');
    const cut = text.indexOf(Buffer.from('🌱')) + 2;
    res.write(text.subarray(0, cut));
    await delay(5);
    res.write(text.subarray(cut));
    ndjson(res, chunk('', true));
    res.end();
  });
  let checkRounds = 0;
  const run = createBrainTurn({
    vpsQwen: createVpsQwen({ fetchImpl: fakeOllama(base) }),
    hydraTools: { tools: () => assert.fail('Qwen entered the tool path') }, query: () => assert.fail('Qwen called a paid provider'),
    findClaude: () => assert.fail('Qwen requires Claude'), settings: () => assert.fail('Qwen consulted the settings after pinning'),
  });
  const events = [];
  await run({ ...chat, history }, {
    emit: (event) => events.push(event),
    done: async () => checkRounds++ === 0 ? ['And goodbye.'] : [],
  });
  assert.deepEqual(calls[0].messages.slice(1), [{ role: 'user', content: 'I am growing a plant.' }, { role: 'user', content: 'Say hello.' }]);
  assert.deepEqual(calls[1].messages.slice(-2), [{ role: 'assistant', content: 'Hello 🌱' }, { role: 'user', content: 'And goodbye.' }]);
  assert.deepEqual(events, [receipt, { type: 'text', delta: 'Hello 🌱' }, { type: 'text', delta: 'Hello 🌱' }]);
  await run({ ...chat, surface: 'web', input: { text: 'Typed' } }, { emit() {} });
  assert.deepEqual(calls[2].messages.at(-1), { role: 'user', content: 'Typed' });
  await assert.rejects(run({ ...chat, input: { text: 'read it', attachmentIds: [randomUUID()] } }, {}), { code: 'vps_qwen_unsupported' });
  await assert.rejects(run({ ...chat, allowedTools: ['mac'] }, {}), { code: 'vps_qwen_unsupported' });
  assert.equal(calls.length, 3);
});

test('pinned Qwen receives an explicit no-write instruction for typed, spoken, and appended requests', async () => {
  const instructions = [];
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/api/tags')) return json({ models: [{ model: TAG }] });
    const { messages, tools } = JSON.parse(options.body);
    assert.equal(tools, undefined);
    assert.equal(messages[0].role, 'system');
    instructions.push(messages[0].content);
    return new Response(JSON.stringify(chunk('I cannot update your lunch log from this chat.', true)) + '\n');
  };
  const run = createBrainTurn({
    vpsQwen: createVpsQwen({ fetchImpl }),
    hydraTools: { tools: () => assert.fail('Qwen entered the tool path') },
  });
  let round = 0;
  const request = 'Add coffee to my lunch log.';
  await run({ ...chat, input: { audioTranscript: request } }, {
    emit() {},
    done: async () => round++ === 0 ? ['Save it now.'] : [],
  });
  await run({ ...chat, surface: 'web', input: { text: request } }, { emit() {} });
  assert.equal(instructions.length, 3);
  for (const instruction of instructions) {
    assert.match(instruction, /food and meal logs/);
    assert.match(instruction, /say you cannot make that change from this chat/);
    assert.match(instruction, /Never say or imply you completed an action/);
  }
});

test('an incomplete stream, stopped reply, timeout, and offline model produce a specific terminal error', async (t) => {
  let behavior = 'broken', connected = true, clock = 10, start, closed;
  const base = await withServer(t, async (req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: connected ? [{ name: TAG }] : [] }));
    await readBody(req);
    res.on('close', () => closed?.());
    ndjson(res, chunk('partial'));
    start?.();
    if (behavior === 'broken') res.end();
  });
  const vpsQwen = createVpsQwen({ fetchImpl: fakeOllama(base), now: () => clock, turnLimitMs: 120 });
  const run = createBrainTurn({ vpsQwen });
  await assert.rejects(run(chat, { emit() {} }), { code: 'vps_qwen_failed' });
  behavior = 'stall';
  const ctrl = new AbortController();
  const whenClosed = new Promise((resolve) => { closed = resolve; });
  const gotText = new Promise((resolve) => { start = resolve; });
  const stopped = assert.rejects(run(chat, { emit() {}, signal: ctrl.signal }), { code: 'vps_qwen_stopped' });
  await gotText;
  ctrl.abort();
  await stopped;
  await whenClosed;
  await assert.rejects(run(chat, { emit() {} }), { code: 'vps_qwen_timeout' });
  connected = false; clock += 6000;
  await assert.rejects(run(chat, { emit: () => assert.fail('offline turn emitted a model receipt') }), { code: 'vps_qwen_offline' });
  await assert.rejects(createBrainTurn({})(chat, {}), { code: 'vps_qwen_offline' });
});

test('the native client binds the pinned turn and additions to the ordinary paired device route', async (t) => {
  const turnId = randomUUID(), threadId = randomUUID();
  const firstTurn = Promise.withResolvers();
  let earlyTurn = false;
  let mode = 'ordinary', dropped;
  const requests = [];
  const base = await withServer(t, async (req, res) => {
    const body = await readBody(req);
    assert.equal(req.headers.authorization, `Bearer ${KEY}`);
    requests.push({ path: req.url, body });
    if (req.url.endsWith('/append')) {
      res.writeHead(409);
      return res.end(JSON.stringify({ error: 'turn_over' }));
    }
    assert.equal(req.url, '/api/agent/turn/pinned');
    assert.equal(req.headers.accept, 'text/event-stream');
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\r\n\r\n`);
    send({ type: 'thread', threadId });
    send({ type: 'turn', turnId });
    if (requests.length === 1) {
      earlyTurn = await Promise.race([firstTurn.promise, delay(1000, false, { ref: false })]);
    }
    send(mode === 'fallback' ? { ...receipt, fallback: 'server_claude_only' } : receipt);
    send({ type: 'text', delta: 'A private reply 🌱' });
    if (mode === 'cancel') return res.on('close', () => dropped?.());
    send({ type: 'done' });
    res.end();
  });
  const api = hydraApi({ base, getKey: async () => KEY });
  const pairBinding = await api.pairBinding();
  const callbacks = [];
  const call = {
    api, text: 'test text', pairBinding, threadId,
    onThread: (id) => callbacks.push(id), onTurn: (id) => { callbacks.push(id); firstTurn.resolve(true); },
    onText: (text) => callbacks.push(text),
  };
  await streamVpsChat(call);
  assert.equal(earlyTurn, true, 'ordinary Qwen can accept additions before a model receipt');
  await streamVpsChat({ ...call, byVoice: true });
  assert.deepEqual(requests.map(({ body: { foodLogRequestId, ...body } }) => body), [
    { input: { text: 'test text' }, surface: 'desktop', threadId, expectedModel: { model: pin.model, effort: pin.effort } },
    { input: { audioTranscript: 'test text' }, surface: 'desktop', threadId, expectedModel: { model: pin.model, effort: pin.effort } },
  ]);
  assert.deepEqual(callbacks, [threadId, turnId, 'A private reply 🌱', threadId, turnId, 'A private reply 🌱']);
  assert.equal(await appendVpsChat({ ...call, turnId }), 'closed');
  mode = 'fallback';
  await assert.rejects(streamVpsChat({ ...call, onText: () => assert.fail('an incorrect route reached the native reply') }), { code: 'vps_qwen_failed' });
  mode = 'cancel';
  const ctrl = new AbortController();
  const closed = new Promise((resolve) => { dropped = resolve; });
  await assert.rejects(streamVpsChat({ ...call, signal: ctrl.signal, onText: () => ctrl.abort() }), { name: 'AbortError' });
  await closed;
  const before = requests.length;
  await assert.rejects(streamVpsChat({ ...call, pairBinding: '' }), { code: 'vps_qwen_offline' });
  assert.equal(requests.length, before);
});

test('native pinned chat opts in and requires a distinct server food log receipt', async () => {
  const threadId = randomUUID();
  const thread = { type: 'thread', threadId };
  const turn = (id) => ({ type: 'turn', turnId: id });
  const saved = (id) => ({ type: 'food_log', entryId: id });
  const text = { type: 'text', delta: 'Added coffee to your lunch log.' };
  const done = { type: 'done' };
  const valid = (id, existingThreadId) => [{ type: 'thread', threadId: existingThreadId ?? id }, turn(id), saved(id), text, done];
  let events = valid;
  let truncate = false;
  let missingSeparator = false;
  let marked = true;
  let unfinished;
  const requests = [];
  const seen = [];
  const threads = [];
  const turns = [];
  const api = hydraApi({
    base: 'https://hydra.example',
    getKey: async () => KEY,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ url, headers: init.headers, body });
      const frames = events(body.foodLogRequestId, body.threadId).map((event) => `data: ${JSON.stringify(event)}\n\n`);
      if (missingSeparator) frames[0] = frames[0].slice(0, -1);
      const wire = frames.join('');
      const stream = unfinished;
      const responseBody = stream ? new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(wire));
          stream.written.resolve();
        },
        cancel() { stream.canceled.resolve(); },
      }) : (truncate ? wire.slice(0, -2) : wire);
      return new Response(responseBody, {
        headers: { 'content-type': 'text/event-stream', ...(marked && { 'x-hydra-food-log': '1' }) },
      });
    },
  });
  const session = {
    api, text: 'Add coffee to my lunch log.', byVoice: true, threadId, pairBinding: await api.pairBinding(),
    onThread: (id) => threads.push(id), onTurn: (id) => turns.push(id), onText: (value) => seen.push(value),
  };
  await streamVpsChat(session);
  assert.deepEqual(seen.splice(0), [text.delta]);
  assert.deepEqual(threads.splice(0), [threadId]);
  assert.deepEqual(turns, [], 'a food write is already committed and has no appendable turn');
  const previousId = requests[0].body.foodLogRequestId;
  const unconfirmed = { code: 'vps_qwen_failed', message: "Hydra couldn't confirm a saved meal entry. Check Fitness before trying again." };
  const rejectedEvents = [
    () => [text, done],
    (id) => [thread, turn(id), saved('forged'), text, done],
    (id) => [thread, turn(id), saved(previousId), text, done],
    (id) => [thread, turn(previousId), saved(id), text, done],
    (id) => [thread, saved(id), text, done],
    (id) => [turn(id), saved(id), text, done],
    (id) => [{ type: 'thread', threadId: randomUUID() }, turn(id), saved(id), text, done],
    (id) => [thread, turn(id), turn(previousId), saved(id), text, done],
    (id) => [thread, { ...turn(id), attachmentRequestId: previousId }, saved(id), text, done],
    (id) => [thread, turn(id), saved(id), saved(id), text, done],
    (id) => [thread, turn(id), saved(id), text, { type: 'text', delta: 'a'.repeat(600) }, done],
    (id) => [thread, turn(id), saved(id), text, receipt, done],
    (id) => [thread, turn(id), receipt, saved(id), text, done],
    (id) => [thread, turn(id), saved(id), text],
    (id) => [...valid(id, threadId), receipt],
  ];
  for (const rejected of rejectedEvents) {
    events = rejected;
    await assert.rejects(streamVpsChat(session), unconfirmed);
    assert.deepEqual(seen, []);
    assert.deepEqual(threads, []);
  }
  events = valid;
  truncate = true;
  await assert.rejects(streamVpsChat(session), unconfirmed);
  truncate = false;
  missingSeparator = true;
  await assert.rejects(streamVpsChat(session), unconfirmed);
  missingSeparator = false;
  marked = false;
  events = (id) => [saved(id), text, done];
  await assert.rejects(streamVpsChat(session), { code: 'vps_qwen_failed' });
  marked = true;
  events = valid;
  unfinished = { written: Promise.withResolvers(), canceled: Promise.withResolvers() };
  const controller = new AbortController();
  const stopped = assert.rejects(streamVpsChat({ ...session, signal: controller.signal }), { name: 'AbortError' });
  await unfinished.written.promise;
  await delay(0);
  assert.deepEqual(seen, [], 'a framed done must still wait for clean EOF');
  controller.abort();
  await stopped;
  await unfinished.canceled.promise;
  unfinished = undefined;
  assert.deepEqual(seen, []);
  assert.deepEqual(threads, []);
  for (const code of ['food_log_unavailable', 'food_log_busy']) {
    const error = { type: 'error', code, message: 'Hydra could not save your food log.' };
    events = () => [error, done];
    await assert.rejects(streamVpsChat(session), { code, message: error.message });
    assert.deepEqual(seen, []);
  }
  events = valid;
  await streamVpsChat({ ...session, byVoice: false });
  assert.deepEqual(seen, [text.delta]);
  assert.deepEqual(threads, [threadId]);
  await streamVpsChat({ ...session, byVoice: false, threadId: undefined });
  assert.deepEqual(seen, [text.delta, text.delta]);
  assert.deepEqual(threads, [threadId, requests.at(-1).body.foodLogRequestId]);
  assert.deepEqual(turns, []);
  assert.equal(requests.length, rejectedEvents.length + 9, 'a malformed or failed response never replays the request');
  assert.equal(new Set(requests.map(({ body }) => body.foodLogRequestId)).size, requests.length);
  for (const [i, request] of requests.entries()) {
    const { foodLogRequestId, ...body } = request.body;
    assert.match(foodLogRequestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(request.url, 'https://hydra.example/api/agent/turn/pinned');
    assert.equal(request.headers['x-hydra-food-log'], '1');
    assert.deepEqual(body, {
      input: i >= requests.length - 2 ? { text: session.text } : { audioTranscript: session.text },
      surface: 'desktop',
      ...(i < requests.length - 1 && { threadId }),
      expectedModel: { model: pin.model, effort: pin.effort },
    });
  }
});

test('explicit native Stop sends a single scoped meal cancellation without waiting for it', { timeout: 5_000 }, async () => {
  for (const [marked, threadId] of [[true, randomUUID()], [true, undefined], [false, randomUUID()]]) {
    const calls = [];
    const open = Promise.withResolvers();
    const stopReply = Promise.withResolvers();
    const controller = new AbortController();
    const api = {
      async req(route, options) {
        calls.push({ route, options });
        if (route === '/api/agent/turn/stop') return stopReply.promise;
        return new Response(new ReadableStream({ pull() { open.resolve(); } }), {
          headers: { 'content-type': 'text/event-stream', ...(marked && { 'x-hydra-food-log': '1' }) },
        });
      },
    };
    const stopped = assert.rejects(streamVpsChat({
      api, text: 'Log coffee for lunch.', threadId, pairBinding: 'paired-test', signal: controller.signal,
      onThread: () => assert.fail('Stop must retire the thread update'),
      onTurn: () => assert.fail('Stop must retire the turn update'),
      onText: () => assert.fail('Stop must retire the voice confirmation'),
    }), (reason) => reason === 'stop');
    await open.promise;
    await delay(0);
    controller.abort('stop');
    // A delayed or unavailable Stop endpoint must never hold native Stop open.
    await stopped;
    assert.equal(calls.length, marked ? 2 : 1);
    if (marked) {
      const turnId = calls[0].options.body.foodLogRequestId;
      assert.deepEqual(calls[1], {
        route: '/api/agent/turn/stop',
        options: { method: 'POST', body: { turnId, threadId: threadId ?? turnId }, pairBinding: 'paired-test', timeout: 5_000, redirect: 'error' },
      });
      stopReply.resolve(Response.json({ status: threadId ? 'stopped' : 'finished' }));
    }
  }
});

test('the actual paired Linux startup polls without Claude when enabled and keeps Claude-only startup gated', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-qwen-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const observed = new Map();
  const base = await withServer(t, (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${KEY}`);
    const slot = new URL(req.url, 'http://fake').searchParams.get('slot');
    const caps = JSON.parse(req.headers[CAPABILITIES_HEADER]);
    observed.set(slot, caps);
    res.writeHead(204); res.end();
  });
  const env = { ...process.env, HOME: temp, XDG_CONFIG_HOME: path.join(temp, 'config'), XDG_STATE_HOME: path.join(temp, 'state'), CLAUDE_CONFIG_DIR: path.join(temp, 'claude'), HYDRA_BRAIN_URL: base };
  delete env.HYDRA_CLAUDE_BIN;
  delete env.HYDRA_VPS_QWEN;
  writeKey(brainPaths(env), KEY);
  const file = new URL('../brain-server.mjs', import.meta.url).href;
  const start = (enabled) => spawn(process.execPath, [
    '--input-type=module', '-e',
    `import { main } from ${JSON.stringify(file)};
      process.exitCode = await main(['run', '--once'], { vpsFetchImpl: async () => Response.json({models: [{model: ${JSON.stringify(TAG)}}]}) });`,
  ], { env: { ...env, ...(enabled && { HYDRA_VPS_QWEN: '1' }) }, stdio: ['ignore', 'ignore', 'pipe'] });
  const old = start(false);
  const errors = [];
  old.stderr.on('data', (value) => errors.push(String(value)));
  assert.deepEqual(await once(old, 'exit'), [1, null]);
  assert.match(errors.join(''), /Claude Code was not found/);
  assert.equal(observed.size, 0);
  const child = start(true);
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });
  const exit = once(child, 'exit');
  for (let i = 0; i < 150 && observed.size !== 2; i++) await delay(20);
  assert.deepEqual([...observed.keys()].sort(), ['live', 'routine']);
  for (const caps of observed.values()) assert.deepEqual({ modelRoute: caps.modelRoute, vpsQwen: caps.vpsQwen, vpsQwenOnly: caps.vpsQwenOnly },
    { modelRoute: 1, vpsQwen: 1, vpsQwenOnly: 1 });
  child.kill('SIGTERM');
  assert.deepEqual(await exit, [0, null]);
});

test('Qwen privately prepares an owner-requested workbook on the same provider and publishes its bounded recipe', async (t) => {
  const file = { name: 'inventory.xlsx', recipe: { format: 'xlsx', sheets: [{ name: 'Inventory', rows: [['Count'], [7]] }] } };
  const schema = { type: 'object', properties: { name: { type: 'string' }, recipe: { type: 'object' } } };
  const chats = [], posts = [], events = [];
  const base = await withServer(t, async (req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: TAG }] }));
    assert.equal(req.url, '/api/chat');
    const body = await readBody(req);
    chats.push(body);
    assert.equal(body.model, TAG);
    assert.equal(body.tools, undefined);
    if (!body.format && body.messages.at(-1).content === 'What is a workbook?') {
      ndjson(res, chunk('A workbook contains sheets.'));
    } else if (!body.format) {
      ndjson(res, chunk('[HYDRA_'));
      ndjson(res, chunk('XLSX]'));
    } else {
      assert.deepEqual(body.format, schema);
      assert.equal(body.options.temperature, 0);
      ndjson(res, chunk(JSON.stringify(file)));
    }
    ndjson(res, chunk('', true));
    res.end();
  });
  const id = randomUUID(), claimId = randomUUID();
  const brain = createBrainTurn({ vpsQwen: createVpsQwen({ fetchImpl: fakeOllama(base) }),
    query: () => assert.fail('a different provider started'),
    hydraTools: { tools: () => assert.fail('Qwen entered unrestricted MCP') },
    api: { req: async (url, options) => {
      assert.equal(url, '/api/agent/relay/document-output');
      assert.equal(options.redirect, 'error');
      posts.push(options.body);
      return options.body.file ? json({ id: randomUUID() }, { status: 201 }) : json({ format: 'xlsx', schema });
    } },
  });
  const request = { ...chat, id, claimId, input: { text: 'Put these six items plus one spare into a workbook for me.' } };
  await brain(request, { emit: (event) => events.push(event), done: async () => [], alive: async () => true });
  assert.deepEqual(events, [receipt, { type: 'text', delta: 'I prepared the Excel workbook.' }]);
  assert.deepEqual(posts, [{ turnId: id, claimId, format: 'xlsx' }, { turnId: id, claimId, format: 'xlsx', file }]);
  assert.equal(chats.length, 2);
  assert.equal(chats[1].messages.at(-1).content, request.input.text);
  posts.length = 0;
  events.length = 0;
  await assert.rejects(brain(request, { emit: (event) => events.push(event), alive: async () => false }), { code: 'vps_qwen_document_failed' });
  assert.deepEqual(posts, [{ turnId: id, claimId, format: 'xlsx' }]);
  assert.deepEqual(events, [receipt]);
  posts.length = 0;
  events.length = 0;
  await brain({ ...request, input: { text: 'What is a workbook?' } }, { emit: (event) => events.push(event) });
  assert.deepEqual(posts, []);
  assert.deepEqual(events, [receipt, { type: 'text', delta: 'A workbook contains sheets.' }]);
});
