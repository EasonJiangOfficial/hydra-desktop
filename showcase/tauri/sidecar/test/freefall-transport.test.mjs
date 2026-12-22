import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveReply } from '../live-reply.mjs';
import { streamFreefall, subscriptionStream } from '../freefall-transport.mjs';

const image = { type: 'image', mediaType: 'image/jpeg', data: 'YWJj' };
const plan = { accessToken: 'fixture-token', accountId: 'fixture-account', baseUrl: 'https://api.openai.com/v1' };
const route = {
  provider: 'openai', model: 'gpt-6.2-sol', system: 'Return one action.', text: 'Open a synthetic dashboard',
  chatgptPlan: true, credsFor: async () => plan,
};
const read = (...args) => Array.fromAsync(streamFreefall(...args));
const chunk = (event) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
function responsesFixture(t) {
  const calls = [];
  const item = { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', text: 'show panel' }] };
  const delta = (text) => ({ type: 'response.output_text.delta', item_id: item.id, content_index: 0, delta: text });
  const fetch = async (url, init) => {
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body), signal: init.signal,
      async finish() {
        await writer.write(chunk(delta(' panel')));
        await writer.write(chunk({ type: 'response.output_item.done', output_index: 0, item }));
        await writer.write(chunk({ type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', usage: { input_tokens: 5, output_tokens: 1 }, output: [item] } }));
        await writer.close();
      },
    });
    void writer.write(chunk({ type: 'response.output_item.added', output_index: 0, item }));
    void writer.write(chunk(delta('show')));
    return new Response(readable, { headers: { 'content-type': 'text/event-stream' } });
  };
  t.mock.method(globalThis, 'fetch', fetch);
  return { calls };
}

test('ChatGPT streams a decision before the response ends with no tools or conversation state', async (t) => {
  const http = responsesFixture(t);
  const stream = streamFreefall({ ...route, images: [image], priorMessages: [{ role: 'user', content: 'private' }] });
  assert.deepEqual(await stream.next(), { value: 'show', done: false });
  const [call] = http.calls;
  assert.equal(call.url, 'https://api.openai.com/v1/responses');
  assert.equal(call.headers.get('authorization'), 'Bearer fixture-token');
  assert.equal(call.body.model, route.model);
  assert.equal(call.body.store, false);
  assert.equal(call.body.stream, true);
  assert.equal(call.body.instructions, route.system);
  assert.match(JSON.stringify(call.body.input), /Open a synthetic dashboard/);
  assert.deepEqual(call.body.tools ?? [], []);
  assert.doesNotMatch(JSON.stringify(call.body), /private/);
  assert.match(JSON.stringify(call.body), /data:image\/jpeg;base64,YWJj/);
  await call.finish();
  assert.deepEqual(await Array.fromAsync(stream), [' panel']);
  assert.equal(http.calls.length, 1);
});

test('ending early aborts only that stream and leaves the shared voice signal alive', async (t) => {
  const http = responsesFixture(t);
  const session = new AbortController();
  const streams = [1, 2].map(() => streamFreefall({ ...route, signal: session.signal }));
  for (const stream of streams) assert.equal((await stream.next()).value, 'show');
  await streams[0].return();
  assert.equal(http.calls[0].signal.aborted, true);
  assert.equal(http.calls[1].signal.aborted, false);
  const pending = streams[1].next();
  session.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(http.calls[1].signal.aborted, true);
});

test('superseding a request while resolving credentials never starts inference', async (t) => {
  const controller = new AbortController();
  const credentials = Promise.withResolvers();
  const http = responsesFixture(t);
  const waiting = read({ ...route, credsFor: () => credentials.promise, signal: controller.signal });
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  credentials.resolve(plan);
  await new Promise(setImmediate);
  assert.deepEqual(http.calls, []);
});

test('a signed-out or exhausted plan cannot fall back to an API key, leak diagnostics or send images to a text model', async (t) => {
  const http = responsesFixture(t);
  for (const overrides of [
    { credsFor: async () => ({ accessToken: 'paid' }) },
    { credsFor: async () => ({ ...plan, usageExhaustedUntil: Date.now() + 60_000 }) },
    { credsFor: async () => { throw new Error('private'); } },
    { images: [{ ...image, type: 'text', text: 'bad' }] },
    { images: [image], model: 'unknown-model' },
    { cc: { executable: '/invalid' } },
  ]) await assert.rejects(read({ ...route, ...overrides }), /^Error: Freefall request unavailable$/);
  assert.deepEqual(http.calls, []);
});

test('the caller can consume a complete action and interrupt Claude before the final assistant message', async () => {
  const pause = Promise.withResolvers();
  let interrupts = 0;
  const query = () => ({
    close() {},
    async interrupt() { interrupts++; pause.resolve(); },
    async *[Symbol.asyncIterator]() {
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'ignore' } } };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'focus' } } };
      await pause.promise;
      yield { type: 'result', subtype: 'success' };
    },
  });
  const session = new AbortController();
  const request = streamFreefall({ provider: 'anthropic', model: 'claude-haiku-5-5', system: route.system, text: route.text,
    cc: { executable: '/fixture/claude', env: {} }, signal: session.signal }, { query });
  for await (const chunk of request) {
    assert.equal(chunk, 'focus');
    break;
  }
  assert.equal(interrupts, 1);
  assert.equal(session.signal.aborted, false);
});

test('the native Claude login gets a single isolated turn with no bridge tools or connectors', async () => {
  const cc = { executable: '/fixture/claude', env: { ANTHROPIC_API_KEY: 'other-account', HOME: '/fixture' } };
  const calls = [];
  const query = ({ options, prompt }) => ({
    close() {},
    async interrupt() {},
    async *[Symbol.asyncIterator]() {
      calls.push({ options, input: (await prompt[Symbol.asyncIterator]().next()).value.message.content });
      const event = (event) => ({ type: 'stream_event', event, parent_tool_use_id: null, session_id: 'fixture' });
      yield event({ type: 'message_start', message: { id: 'msg_fixture', usage: {} } });
      yield event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'act' } });
      yield { type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_fixture', content: [{ type: 'text', text: 'act' }] } };
      yield event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} });
      yield event({ type: 'message_stop' });
      yield { type: 'result', subtype: 'success', is_error: false, result: 'act', session_id: 'fixture' };
    },
  });
  for (const text of ['first', 'second']) {
    const output = await read({ provider: 'anthropic', model: 'claude-haiku-5-5', system: route.system, text, cc, images: [image] }, { query });
    assert.deepEqual(output, ['act']);
    const { options, input } = calls.at(-1);
    assert.equal(options.persistSession, false);
    assert.equal(options.resume, undefined);
    assert.equal(options.maxTurns, 1);
    assert.equal(options.thinking.type, 'disabled');
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
    assert.deepEqual(options.tools, []);
    assert.deepEqual(options.allowedTools, []);
    assert.equal(options.strictMcpConfig, true);
    assert.deepEqual(input, [{ type: 'text', text }, { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } }]);
  }
});

test('a Claude reply from another model id is read, and one that is withdrawn is never used', async () => {
  const script = (stop) => () => ({ close() {}, async interrupt() {}, async *[Symbol.asyncIterator]() {
    const event = (event) => ({ type: 'stream_event', event, parent_tool_use_id: null, session_id: 'fixture' });
    yield event({ type: 'message_start', message: { id: 'msg', model: 'claude-haiku-5-5-20261001', usage: {} } });
    yield event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'act' } });
    yield { type: 'assistant', parent_tool_use_id: null, message: { id: 'msg', content: [{ type: 'text', text: 'act' }] } };
    yield event({ type: 'message_delta', delta: { stop_reason: stop }, usage: {} });
    yield event({ type: 'message_stop' });
    yield { type: 'result', subtype: 'success', is_error: false, result: 'act', session_id: 'fixture' };
  } });
  const ask = { provider: 'anthropic', model: 'claude-haiku-5-5', system: route.system, text: 'first', cc: { executable: '/fixture/claude', env: {} }, images: [] };
  assert.deepEqual(await read(ask, { query: script('end_turn') }), ['act']);
  await assert.rejects(read(ask, { query: script('refusal') }), /Freefall request unavailable/);
});

test('native Stop returns before an unresponsive Claude process finishes interrupting', async () => {
  const controller = new AbortController();
  const stalled = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let interrupted = false;
  const query = () => ({
    close() {},
    async interrupt() { interrupted = true; },
    async *[Symbol.asyncIterator]() { entered.resolve(); await stalled.promise; yield { type: 'result', subtype: 'success' }; },
  });
  const waiting = read({ provider: 'anthropic', model: 'claude-haiku-5-5', system: route.system, text: route.text,
    cc: { executable: '/fixture/claude', env: {} }, signal: controller.signal }, { query });
  await entered.promise;
  controller.abort();
  const result = await Promise.race([waiting.catch(e => e.name), new Promise(resolve => setImmediate(() => resolve('pending')))]);
  stalled.resolve();
  assert.equal(interrupted, true);
  assert.equal(result, 'AbortError');
});

test('a provider refusal, failed stream or tool request fails closed and never retries', async (t) => {
  let count = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    count++;
    if (count === 1) return Response.json({ error: { message: 'private' } }, { status: 401 });
    const item = { type: 'function_call', id: 'call_fixture', name: 'test', arguments: '{}' };
    const events = count === 2 ? [] : [
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
    ];
    events.push({ type: 'response.completed', response: { status: 'completed', output: count === 2 ? [] : [item] } });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  });
  for (let i = 1; i <= 3; i++) {
    await assert.rejects(read(route), /^Error: Freefall request unavailable$/);
    assert.equal(fetch.mock.callCount(), i);
  }
});


const claudePlan = { provider: 'anthropic', model: 'claude-opus-5-5', cc: { executable: '/fixture/claude' } };
const limit = new Error("You've hit your weekly limit");
test('a limited Claude voice gets a ChatGPT answer and stays on that plan until recovery', async () => {
  let now = 1;
  const calls = [];
  const stream = subscriptionStream({
    now: () => now, alternate: async () => route,
    async *request(r) {
      calls.push(r.provider);
      if (r.cc) throw limit;
      assert.equal(r.chatgptPlan, true);
      assert.equal(r.cc, undefined);
      yield 'reply Four.\n';
    },
  });
  for (const t of [1, 2, 86400002]) {
    now = t;
    const answer = await liveReply({ model:claudePlan, text:'What is two plus two?', stream });
    assert.deepEqual(answer,{kind:'reply',reply:'Four.'});
  }
  assert.deepEqual(calls,['anthropic','openai','openai','anthropic','openai']);
});

test('ChatGPT quota failure uses only Claude login and preserves fast decisions and frames', async () => {
  const calls = [];
  const stream = subscriptionStream({
    alternate:async () => claudePlan,
    async *request(r) {
      calls.push(r.provider);
      if (r.chatgptPlan) throw Object.assign(new Error('blocked'),{code:'mac_chatgpt_limit'});
      assert.equal(r.model,'claude-haiku-5-5');
      assert.equal(r.credsFor,undefined);
      assert.equal(r.credentials,undefined);
      assert.deepEqual(r.images,[image]);
      yield 'decision';
    },
  });
  assert.deepEqual(await Array.fromAsync(stream({...route,model:'gpt-6-luna',images:[image]})),['decision']);
  assert.deepEqual(calls,['openai','anthropic']);
});

test('never replay a started stream, stopped turn, invalid response, unsigned or paid route', async () => {
  for (const mode of ['partial','abort','invalid','unsigned','paid','both']) {
    const controller = new AbortController();
    let calls = 0;
    const stream = subscriptionStream({
      alternate:async () => mode==='unsigned'?null:claudePlan,
      async *request() {
        calls++;
        if (mode==='partial') yield 'click 1 2\n';
        if (mode==='abort') controller.abort();
        if (mode==='invalid') throw new Error('bad response');
        throw limit;
      },
    });
    await assert.rejects(Array.fromAsync(stream({...route,chatgptPlan:mode!=='paid',signal:controller.signal})));
    assert.equal(calls,mode==='both'?2:1);
  }
});

test('a real Claude Code limit event falls through the transport to a plan response', async t => {
  const http = responsesFixture(t);
  const query = () => ({
    close() {}, async interrupt() {},
    async *[Symbol.asyncIterator]() {
      yield { type:'result', subtype:'success', is_error:true, result:"You've hit your weekly limit", session_id:'fixture' };
    },
  });
  const stream = subscriptionStream({ alternate:async () => route, request:r => streamFreefall(r,{query}) });
  const out = stream({...claudePlan,system:route.system,text:route.text});
  assert.equal((await out.next()).value,'show');
  await out.return();
  assert.equal(http.calls.length,1);
});

test('the exhausted ChatGPT plan falls back once through the actual Claude transport', async () => {
  let calls = 0;
  const query = () => ({
    close() {}, async interrupt() {},
    async *[Symbol.asyncIterator]() {
      calls++;
      yield { type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'reply Ready.\n'}} };
      yield { type:'result',subtype:'success', is_error:false, result:'reply Ready.' };
    },
  });
  const stream = subscriptionStream({ alternate:async () => claudePlan, request:r => streamFreefall(r,{query}) });
  const model = {...route,credsFor:async () => ({...plan,usageExhaustedUntil:Date.now()+10000})};
  assert.deepEqual(await liveReply({model,stream,text:'Hello'}), {kind:'reply',reply:'Ready.'});
  assert.equal(calls,1);
});

test('a complete Claude reply without deltas is spoken only after a matching successful result', async () => {
  const text = 'reply I am doing well.';
  async function reply({ stop = 'end_turn', result = text, error = false, finish = true, mixed = false, partial = false } = {}) {
    const query = () => ({
      close() {}, async interrupt() {},
      async *[Symbol.asyncIterator]() {
        if (partial) yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'reply ' } } };
        const content = [{ type: 'text', text }];
        if (mixed) content.push({ type: 'tool_use', id: 'a', name: 'act', input: {} });
        yield { type: 'assistant', message: { id: 'msg_fixture', role: 'assistant', content, stop_reason: stop } };
        if (finish) yield { type: 'result', subtype: 'success', is_error: error, result };
      },
    });
    const stream = subscriptionStream({ alternate: async () => claudePlan, request: r => streamFreefall(r, { query }) });
    const model = { ...route, credsFor: async () => ({ ...plan, usageExhaustedUntil: Date.now() + 10000 }) };
    return liveReply({ model, stream, text: 'Hello' });
  }
  assert.deepEqual(await reply(), { kind: 'reply', reply: 'I am doing well.' });
  for (const input of [{ stop: 'max_tokens' }, { result: 'reply Different' }, { error: true }, { finish: false }, { mixed: true }, { partial: true }]) {
    assert.deepEqual(await reply(input), { kind: 'unavailable' });
  }
});
