import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Agent, setStreamDiagnostic } from '@kenkaiiii/gg-agent';
import { z } from 'zod';
import { agentEvents } from '../agentstream.mjs';
import { createHydraTools } from '../hydramcp.mjs';
import { explain, openAIResponseSummary, responseFailureDiagnostic, responseFailureFields } from '../errors.mjs';
import { limitFrom } from '../limits.mjs';
import { retryGate } from '../voiceturn.mjs';

const model = 'gpt-6.2-sol';
const thinking = 'high';
const planToken = 'synthetic-plan-token';

const jsonFailure = (status, message, code, retryAfter) => (reply) => {
  reply.writeHead(status, { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': retryAfter } : {}) });
  reply.end(JSON.stringify({ error: { message, code, request_id: 'synthetic-private-id' } }));
};

const sse = (events, headers = {}) => (reply) => {
  reply.writeHead(200, { 'content-type': 'text/event-stream', ...headers });
  reply.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
};

const completed = (output) => ({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 1, output_tokens: 1 }, output } });
const message = { id: 'msg_fixture', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Synthetic reply.' }] };
const textStart = (text) => [
  { type: 'response.output_item.added', output_index: 0, item: message },
  { type: 'response.output_text.delta', item_id: message.id, content_index: 0, delta: text },
];
const asSse = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
const succeeded = sse([
  { type: 'response.output_item.added', output_index: 0, item: message },
  { type: 'response.output_text.delta', item_id: message.id, content_index: 0, delta: message.content[0].text },
  { type: 'response.output_item.done', output_index: 0, item: message },
  completed([message]),
]);

async function withResponses(responses, check) {
  const requests = [], encrypted = [];
  const listener = createServer(async (req, reply) => {
    const request = await Array.fromAsync(req);
    const body = JSON.parse(Buffer.concat(request));
    requests.push({ url: req.url, authorization: req.headers.authorization, model: body.model, effort: body.reasoning?.effort, store: body.store });
    encrypted.push(body.input.some((item) => item.type === 'reasoning' && item.encrypted_content === 'synthetic-history'));
    const send = responses[requests.length - 1] ?? jsonFailure(400, 'Unexpected repeat');
    send(reply, body);
  });
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
  const baseUrl = `http://127.0.0.1:${listener.address().port}/v1`;
  try {
    await check({ baseUrl, requests, encrypted });
    assert.deepEqual(requests, Array(requests.length).fill({ url: '/v1/responses', authorization: `Bearer ${planToken}`, model, effort: thinking, store: false }));
  } finally {
    await new Promise((resolve) => { listener.close(resolve); listener.closeAllConnections(); });
  }
}

function run(baseUrl, { tools = [], cancelOnRetry = true, priorMessages, resolveCredentials, onVisible, onRetry, signal, responsesCapacityTimeLeft = () => 120_000 } = {}) {
  const stop = new AbortController();
  const agent = new Agent({ model, provider: 'openai', thinking, responsesCapacityTimeLeft, apiKey: planToken, accountId: 'synthetic-plan', baseUrl,
    signal: signal ? AbortSignal.any([stop.signal, signal]) : stop.signal, tools, priorMessages, resolveCredentials });
  const attempts = [], visible = [];
  const done = (async () => {
    try {
      for await (const event of agentEvents(agent.prompt('Synthetic probe'))) {
        if (event.type === 'retry') {
          onRetry?.(event);
          if (event.silent !== true) {
            attempts.push(event);
            if (cancelOnRetry) setImmediate(() => stop.abort());
          }
        }
        if (event.type === 'text_delta') { visible.push(event.text); onVisible?.(); }
        if (event.type === 'error') throw event.error;
      }
    } catch (error) {
      if (!stop.signal.aborted) throw error;
    }
  })();
  return { attempts, done, visible, stop };
}

for (const [label, status, message, code] of [
  ['bad request with unrelated 529', 400, 'Invalid value at input[529].'],
  ['bad request with a transport phrase', 400, 'The fetch failed field is invalid.'],
  ['authentication failure with overload in message', 401, 'Check an overloaded credential'],
  ['authentication failure with max_tokens in message', 401, 'max_tokens must be <= 4096'],
  ['billing failure', 402, 'Credit balance off'],
  ['quota with structured code', 429, 'Check allocation', 'insufficient_quota'],
]) {
  test(`Responses stops ${label} after one dispatch`, () => withResponses([jsonFailure(status, message, code)], async ({ baseUrl, requests }) => {
    const { attempts, done } = run(baseUrl);
    await assert.rejects(done, { statusCode: status });
    assert.deepEqual(attempts, []);
    assert.equal(requests.length, 1);
  }));
}

test('Responses terminal display and native fallback ignore request text and provider IDs', () => withResponses([jsonFailure(400, 'Synthetic private payload at input[529]: fetch failed')], async ({ baseUrl }) => {
  const { done } = run(baseUrl);
  await assert.rejects(done, (error) => {
    assert.deepEqual(openAIResponseSummary(error), { status: 400 });
    assert.equal(limitFrom(openAIResponseSummary(error)), null);
    const info = explain('reply', error, { who: 'OpenAI' });
    assert.equal(info.code, 'E20');
    assert.equal(info.raw, ' [status=400]');
    return true;
  });
}));

test('Responses retains only allowlisted HTTP 400 validation codes and structural parameters', () => {
  const reject = (code, param) => (reply) => {
    reply.writeHead(400, { 'content-type': 'text/plain' });
    reply.end(JSON.stringify({ error: { type: 'invalid_request_error', code, param, message: 'Synthetic private text', request_id: 'synthetic-private-id' } }));
  };
  return withResponses([
    reject('invalid_function_parameters', 'tools[0].tools[306].parameters.properties.synthetic_private_field'),
    reject('synthetic-private-code', 'synthetic-private-param'),
    reject(null, 'input[4].content[3].image_url'),
    reject(null, 'model\n'),
    reject(null, 'model'),
  ], async ({ baseUrl, requests }) => {
    for (const [code, param] of [
      ['invalid_function_parameters', 'tools[0].tools[306].parameters'],
      ['invalid_request_error', undefined],
      ['invalid_request_error', 'input[4].content[3].image_url'],
      ['invalid_request_error', undefined],
      ['invalid_request_error', 'model'],
    ]) {
      const { done, attempts } = run(baseUrl);
      await assert.rejects(done, (error) => {
        assert.deepEqual(responseFailureFields(error.openAIResponsesFailure), { source: 'http', status: 400, code, ...(param && { param }) });
        assert.equal(responseFailureDiagnostic(error), `OpenAI Responses http 400 (${code})${param ? ` param ${param}` : ''}`);
        assert.doesNotMatch(JSON.stringify(error) + error.message, /synthetic.private/i);
        assert.equal(explain('reply', error).code, 'E20');
        return true;
      });
      assert.deepEqual(attempts, []);
    }
    assert.equal(requests.length, 5);
  });
});

test('ChatGPT sends hydrated MCP schemas with strict disabled and keeps native tools strict', async (t) => {
  const schema = {
    type: 'object',
    properties: {
      target: { type: 'number', exclusiveMinimum: 0 },
      unit: { type: 'string', enum: ['lb', 'kg'], default: 'lb' },
    },
    required: ['target'],
  };
  const catalog = createHydraTools({ api: { req: async (_path, { body }) => {
    assert.equal(body.method, 'tools/list');
    return Response.json({ id: body.id, result: { tools: [{ name: 'make_fitness_goal', inputSchema: schema }] } });
  } } });
  await catalog.refresh();
  const builtin = { name: 'local_fixture', description: 'Native test tool', parameters: z.object({ question: z.string() }), execute: assert.fail };
  const tools = [builtin, ...catalog.tools()];
  let outbound;
  await withResponses([(reply, body) => { outbound = body.tools[0].tools; succeeded(reply); }], async ({ baseUrl }) => {
    const { done, visible } = run(baseUrl, { tools });
    await done;
    assert.deepEqual(visible, ['Synthetic reply.']);
  });
  assert.deepEqual(outbound.map(({ name, strict }) => ({ name, strict })), [
    { name: 'local_fixture', strict: true },
    { name: 'hydra_make_fitness_goal', strict: false },
  ]);
  assert.deepEqual(outbound[1].parameters, schema);

  let apiWireTools;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(String(input), 'https://api.openai.com/v1/responses');
    apiWireTools = JSON.parse(init.body).tools;
    return new Response(asSse([...textStart('Synthetic reply.'), completed([message])]), {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const apiAgent = new Agent({ model, provider: 'openai', apiKey: 'synthetic-api-key', tools });
  for await (const event of agentEvents(apiAgent.prompt('Synthetic API sibling'))) {
    if (event.type === 'error') throw event.error;
  }
  assert.deepEqual(apiWireTools.map(({ name, strict }) => ({ name, strict })), [
    { name: 'local_fixture', strict: true },
    { name: 'hydra_make_fitness_goal', strict: true },
  ]);
});

for (const [status, reason] of [[429, 'rate_limit'], [503, 'provider_error'], [529, 'overloaded']]) {
  test(`Responses honors Retry-After for ${status} and Stop prevents a second dispatch`, () => withResponses([jsonFailure(status, 'Synthetic error body', undefined, '7'), succeeded], async ({ baseUrl, requests }) => {
    const { attempts, done } = run(baseUrl);
    await done;
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].reason, reason);
    assert.equal(attempts[0].delayMs, 7_000);
    assert.deepEqual(attempts[0].responseFailure, { source: 'http', status, retryAfterMs: 7_000 });
    assert.equal(requests.length, 1);
    const next = run(baseUrl);
    await next.done;
    assert.deepEqual(next.attempts, []);
    assert.equal(requests.length, 2);
  }));
}

test('Responses recovers from a structured 529 despite incidental quota words', () => withResponses([jsonFailure(529, 'usage limit reached in the example', 'engine_overloaded'), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl, { cancelOnRetry: false });
  await done;
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].reason, 'overloaded');
  assert.equal(attempts[0].delayMs, 2_000);
  assert.equal(requests.length, 2);
}));

test('Responses stops a code-less stream error without retrying or exposing canaries', () => withResponses([sse([{ type: 'error', error: { message: 'Synthetic private body: overloaded', request_id: 'synthetic-private-id' } }])], async ({ baseUrl, requests }) => {
  const records = [];
  setStreamDiagnostic((phase, fields) => records.push([phase, fields]));
  try {
    const { attempts, done } = run(baseUrl);
    await assert.rejects(done, (error) => {
      assert.deepEqual(openAIResponseSummary(error), { status: 200 });
      assert.equal(error.requestId, undefined);
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(String(error.stack), /Synthetic private body|synthetic-private-id/);
      return true;
    });
    assert.deepEqual(attempts, []);
    assert.equal(requests.length, 1);
    assert.ok(records.some(([phase, fields]) => phase === 'stream_error' && fields?.responseFailure?.status === 200));
    assert.doesNotMatch(JSON.stringify(records), /Synthetic private body|synthetic-private-id/);
  } finally { setStreamDiagnostic(null); }
}));

test('Responses never retries after emitting partial visible text', () => withResponses([sse([
  { type: 'response.output_item.added', output_index: 0, item: message },
  { type: 'response.output_text.delta', item_id: message.id, content_index: 0, delta: 'Synthetic partial reply.' },
  { type: 'error', error: { code: 'engine_overloaded', message: 'Synthetic private body' } },
]), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done, visible } = run(baseUrl);
  await assert.rejects(done, { name: 'ProviderError' });
  assert.deepEqual(visible, ['Synthetic partial reply.']);
  assert.deepEqual(attempts, []);
  assert.equal(requests.length, 1);
}));

test('Responses never replays visible text after a clean SSE EOF', () => withResponses([sse(textStart('Synthetic partial reply.')), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done, visible } = run(baseUrl);
  await assert.rejects(done, { statusCode: 504 });
  assert.deepEqual(visible, ['Synthetic partial reply.']);
  assert.deepEqual(attempts, []);
  assert.equal(requests.length, 1);
}));

test('Responses never replays visible text after a socket drop', () => {
  const firstVisible = Promise.withResolvers();
  const dropped = (reply) => {
    reply.writeHead(200, { 'content-type': 'text/event-stream' });
    reply.write(asSse(textStart('Synthetic partial reply.')));
    firstVisible.promise.then(() => reply.destroy());
  };
  return withResponses([dropped, succeeded], async ({ baseUrl, requests }) => {
    const { attempts, done, visible } = run(baseUrl, { onVisible: firstVisible.resolve });
    await assert.rejects(done, (error) => openAIResponseSummary(error)?.reason === 'network');
    assert.deepEqual(visible, ['Synthetic partial reply.']);
    assert.deepEqual(attempts, []);
    assert.equal(requests.length, 1);
  });
});

test('Responses ends an idle open stream after exactly one visible reply', { timeout: 10_000 }, (t) => {
  const replyText = message.content[0].text;
  const idle = (reply) => {
    reply.writeHead(200, { 'content-type': 'text/event-stream' });
    reply.write(asSse(textStart(replyText)));
    // Keep the first connection open. The complete second fixture makes a replay observable.
  };
  return withResponses([idle, succeeded], async ({ baseUrl, requests }) => {
    const originalTimer = globalThis.setTimeout;
    const watchdog = AbortSignal.timeout(8_000);
    const retries = [];
    let idleAfterOutput = false;
    let preventedReplay = false;
    // Trigger the actual mid-stream idle callback without shortening retry delays or the watchdog.
    const timer = t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => originalTimer(fn, ms === 90_000 ? 80 : ms, ...args));
    setStreamDiagnostic((phase, detail) => {
      if (phase === 'idle_timeout_fired' && detail.eventTypes?.text_delta > 0) idleAfterOutput = true;
    });
    try {
      const { done, visible } = run(baseUrl, { cancelOnRetry: false, signal: watchdog, onRetry: (event) => retries.push(event.reason) });
      await done.catch((error) => { preventedReplay = error?.openAIResponsesFailure?.noReplay === true; });
      assert.deepEqual({ idleAfterOutput, watchdogFired: watchdog.aborted, requests: requests.length, visible, retries, preventedReplay }, {
        idleAfterOutput: true, watchdogFired: false, requests: 1, visible: [replyText], retries: [], preventedReplay: true,
      });
    } finally {
      timer.mock.restore();
      setStreamDiagnostic(null);
    }
  });
});

test('Responses can retry a clean EOF before output', () => withResponses([sse([])], async ({ baseUrl, requests }) => {
  const { attempts, done, visible } = run(baseUrl);
  await done;
  assert.equal(attempts[0].reason, 'provider_error');
  assert.deepEqual(attempts[0].responseFailure, { source: 'stream', status: 200 });
  assert.deepEqual(visible, []);
  assert.equal(requests.length, 1);
}));

for (const code of [undefined, 'invalid_encrypted_content']) {
  test(`Responses history repair requires authoritative code ${code}`, () => withResponses([
    jsonFailure(400, 'The encrypted content could not be verified.', code), succeeded,
  ], async ({ baseUrl, requests, encrypted }) => {
    const priorMessages = [{ role: 'user', content: 'Synthetic previous request.' }, {
      role: 'assistant', content: [{ type: 'raw', data: { id: 'rs_fixture', type: 'reasoning', encrypted_content: 'synthetic-history', summary: [] } }],
    }];
    const { done, attempts } = run(baseUrl, { priorMessages });
    if (code) await done; else await assert.rejects(done, { statusCode: 400 });
    assert.deepEqual(attempts, []);
    assert.deepEqual(encrypted, code ? [true, false] : [true]);
    assert.equal(requests.length, code ? 2 : 1);
  }));
}

for (const [type, code, reason] of [
  ['error', 'engine_overloaded', 'overloaded'],
  ['response.failed', 'rate_limit_exceeded', 'rate_limit'],
]) {
  test(`Responses uses ${type} structured code ${code}`, () => withResponses([sse([{ type, error: { code, message: 'Synthetic error body' } }])], async ({ baseUrl, requests }) => {
    const { attempts, done } = run(baseUrl);
    await done;
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].reason, reason);
    assert.deepEqual(attempts[0].responseFailure, { source: 'stream', status: 200 });
    assert.equal(requests.length, 1);
  }));
}

const upstreamError = (type, error) => type === 'error' ? { type, error } : { type, response: { error } };

for (const type of ['error', 'response.failed']) {
  test(`ChatGPT plan ${type} retries advised capacity and recovers`, () => withResponses([sse([
    upstreamError(type, { type: 'service_unavailable_error', code: 'server_is_overloaded', headers: { 'Retry-After': '0' }, message: 'Synthetic private capacity detail' }),
  ]), succeeded], async ({ baseUrl, requests }) => {
    const { attempts, done, visible } = run(baseUrl, { cancelOnRetry: false });
    await done;
    assert.deepEqual(visible, ['Synthetic reply.']);
    assert.equal(requests.length, 2);
    assert.deepEqual(attempts.map(({ reason, responseFailure }) => ({ reason, responseFailure })), [
      { reason: 'overloaded', responseFailure: { source: 'stream', status: 200, retryAfterMs: 0 } },
    ]);
  }));

  test(`ChatGPT plan ${type} surfaces unadvised capacity without replay or private details`, () => withResponses([sse([
    upstreamError(type, { type: 'service_unavailable_error', code: 'server_is_overloaded', headers: { 'Retry-After': 'malformed' }, message: 'Synthetic private capacity detail', request_id: 'synthetic-private-id' }),
  ], { 'retry-after': '1' }), succeeded], async ({ baseUrl, requests }) => {
    const { attempts, done } = run(baseUrl);
    await assert.rejects(done, (error) => {
      const display = explain('reply', error, { who: 'OpenAI' });
      assert.equal(display.code, 'E27');
      assert.deepEqual(responseFailureFields(error.openAIResponsesFailure), { source: 'stream', status: 200, code: 'server_is_overloaded' });
      assert.doesNotMatch(`${error.stack} ${display.raw}`, /Synthetic private capacity detail|synthetic-private-id/);
      return true;
    });
    assert.deepEqual(attempts, []);
    assert.equal(requests.length, 1);
  }));
}

for (const type of ['error', 'response.failed']) {
  const overload = (advice) => sse([upstreamError(type, {
    code: 'server_is_overloaded', headers: { 'Retry-After': advice },
  })]);

  for (const advice of [30, 60]) {
    test(`ChatGPT plan ${type} retries advised ${advice}s capacity once with time for a reply`, (t) => {
      const timers = [];
      const arm = globalThis.setTimeout;
      t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
        timers.push(ms);
        return arm(fn, ms === advice * 1000 ? 0 : ms, ...args);
      });
      return withResponses([overload(advice), succeeded], async ({ baseUrl, requests }) => {
        const gate = retryGate();
        const { attempts, done, visible } = run(baseUrl, { cancelOnRetry: false });
        const outcome = await done.then(() => 'done', (error) => error.openAIResponsesFailure?.code);
        assert.equal(outcome, 'done');
        assert.equal(requests.length, 2);
        assert.deepEqual(visible, ['Synthetic reply.']);
        assert.equal(attempts.length, 1);
        assert.equal(attempts[0].delayMs, advice * 1000);
        assert.equal(gate.on(attempts[0]), 'announce');
        assert.deepEqual(attempts[0].responseFailure, { source: 'stream', status: 200, retryAfterMs: 30_000 });
        assert.ok(timers.includes(advice * 1000));
        assert.ok(timers.some((ms) => ms > advice * 1000 + 40_000 && ms <= advice * 1000 + 45_000));
      });
    });
  }

  test(`ChatGPT plan ${type} leaves advice above 60s terminal and keeps the true minimum`, () =>
    withResponses([overload(60.001), succeeded], async ({ baseUrl, requests }) => {
      const { attempts, done } = run(baseUrl);
      await assert.rejects(done, (failure) => {
        assert.equal(failure.responseCapacityRetryAfterMs, 60_001);
        const display = explain('reply', failure, { who: 'OpenAI' });
        assert.equal(display.code, 'E27');
        assert.equal(display.text, 'OpenAI is busy. Try again in 61 seconds.');
        assert.deepEqual(responseFailureFields(failure.openAIResponsesFailure), {
          source: 'stream', status: 200, retryAfterMs: 30_000, code: 'server_is_overloaded',
        });
        return true;
      });
      assert.deepEqual(attempts, []);
      assert.equal(requests.length, 1);
    }));

  test(`ChatGPT plan ${type} refuses a retry without time for the reply`, () =>
    withResponses([overload('30'), succeeded], async ({ baseUrl, requests }) => {
      const { attempts, done } = run(baseUrl, { responsesCapacityTimeLeft: () => 74_999 });
      await assert.rejects(done, { responseCapacityRetryAfterMs: 30_000 });
      assert.deepEqual(attempts, []);
      assert.equal(requests.length, 1);
    }));

  test(`ChatGPT plan ${type} never retries advised capacity after text`, () =>
    withResponses([sse([...textStart('Synthetic partial reply.'), upstreamError(type, {
      code: 'server_is_overloaded', headers: { 'retry-after': '30' },
    })]), succeeded], async ({ baseUrl, requests }) => {
      const { attempts, done, visible } = run(baseUrl);
      await assert.rejects(done, (error) => error.openAIResponsesFailure.noReplay === true);
      assert.deepEqual(attempts, []);
      assert.deepEqual(visible, ['Synthetic partial reply.']);
      assert.equal(requests.length, 1);
    }));

  test(`ChatGPT plan ${type} Stop cancels a 30s capacity wait before re-dispatch`, () =>
    withResponses([overload('30'), succeeded], async ({ baseUrl, requests }) => {
      const { attempts, done } = run(baseUrl);
      await done;
      assert.equal(attempts[0].delayMs, 30_000);
      assert.equal(requests.length, 1);
    }));
}

test('ChatGPT plan long capacity retry never crosses accounts or sends a third request', async (t) => {
  const arm = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => arm(fn, ms === 30_000 ? 0 : ms, ...args));
  const capacity = sse([upstreamError('response.failed', {
    code: 'server_is_overloaded', headers: { 'Retry-After': '30' },
  })]);
  await withResponses([capacity, succeeded], async ({ baseUrl, requests }) => {
    let resolutions = 0;
    const { attempts, done } = run(baseUrl, {
      cancelOnRetry: false,
      resolveCredentials: () => ({ apiKey: planToken, accountId: ++resolutions === 1 ? 'synthetic-plan' : 'another-plan' }),
    });
    await assert.rejects(done, { responseCapacityRetryAfterMs: 30_000 });
    assert.equal(resolutions, 2);
    assert.equal(attempts.length, 1);
    assert.equal(requests.length, 1);
  });
  await withResponses([capacity, capacity, succeeded], async ({ baseUrl, requests }) => {
    const { attempts, done } = run(baseUrl, { cancelOnRetry: false });
    await assert.rejects(done, { responseCapacityRetryAfterMs: 30_000 });
    assert.equal(attempts.length, 1);
    assert.equal(requests.length, 2);
  });
});

test('long ChatGPT capacity recovery and encrypted history repair cannot each resend', async (t) => {
  const arm = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => arm(fn, ms === 30_000 ? 0 : ms, ...args));
  const capacity = sse([upstreamError('response.failed', {
    code: 'server_is_overloaded', headers: { 'Retry-After': '30' },
  })]);
  const history = jsonFailure(400, 'Synthetic private ciphertext metadata', 'invalid_encrypted_content');
  const priorMessages = [{ role: 'user', content: 'Synthetic previous request.' }, {
    role: 'assistant', content: [{ type: 'raw', data: { id: 'rs_fixture', type: 'reasoning', encrypted_content: 'synthetic-history', summary: [] } }],
  }];
  await withResponses([capacity, history, succeeded], async ({ baseUrl, requests, encrypted }) => {
    const { attempts, done } = run(baseUrl, { cancelOnRetry: false, priorMessages });
    const outcome = await done.then(() => 'unexpected success', (error) => {
      const display = explain('reply', error, { who: 'OpenAI' });
      assert.doesNotMatch(display.raw, /Synthetic private|synthetic-history/);
      return error.statusCode;
    });
    assert.equal(outcome, 400);
    assert.deepEqual(encrypted, [true, true]);
    assert.equal(attempts.length, 1);
    assert.equal(requests.length, 2);
  });
  await withResponses([history, capacity, succeeded], async ({ baseUrl, requests, encrypted }) => {
    const { attempts, done } = run(baseUrl, { cancelOnRetry: false, priorMessages });
    await assert.rejects(done, { responseCapacityRetryAfterMs: 30_000 });
    assert.deepEqual(encrypted, [true, false]);
    assert.deepEqual(attempts, []);
    assert.equal(requests.length, 2);
  });
});

test('a long capacity resend cannot trigger an empty-response resend', async (t) => {
  const arm = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => arm(fn, ms === 30_000 ? 0 : ms, ...args));
  const capacity = sse([upstreamError('response.failed', {
    code: 'server_is_overloaded', headers: { 'Retry-After': '30' },
  })]);
  const empty = sse([completed([])]);
  await withResponses([capacity, empty, succeeded], async ({ baseUrl, requests }) => {
    const { done, attempts, visible } = run(baseUrl, { cancelOnRetry: false });
    await done;
    assert.equal(requests.length, 2);
    assert.equal(attempts.length, 1);
    assert.deepEqual(visible, []);
  });
  await withResponses([empty, succeeded], async ({ baseUrl, requests }) => {
    const { done, visible } = run(baseUrl, { cancelOnRetry: false });
    await done;
    assert.equal(requests.length, 2);
    assert.deepEqual(visible, ['Synthetic reply.']);
  });
});

test('ChatGPT plan slow_down is a rate limit and Stop prevents re-dispatch', () => withResponses([sse([
  upstreamError('response.failed', { code: 'slow_down', headers: { 'Retry-After': '7' }, message: 'Synthetic private rate limit detail' }),
]), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await done;
  assert.equal(requests.length, 1);
  assert.deepEqual(attempts.map(({ reason, delayMs, responseFailure }) => ({ reason, delayMs, responseFailure })), [
    { reason: 'rate_limit', delayMs: 7_000, responseFailure: { source: 'stream', status: 200, retryAfterMs: 7_000 } },
  ]);
}));

test('ChatGPT plan capacity uses event advice when the inner header is invalid', () => withResponses([sse([{
  ...upstreamError('error', { code: 'server_is_overloaded', headers: { 'Retry-After': 'invalid' }, message: 'Synthetic private capacity detail' }),
  headers: { 'rEtRy-AfTeR': 7 },
}], { 'retry-after': '40' }), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await done;
  assert.equal(requests.length, 1);
  assert.deepEqual(attempts.map(({ reason, delayMs }) => [reason, delayMs]), [['overloaded', 7_000]]);
}));

test('ChatGPT plan response.failed ignores event-level and HTTP capacity advice', () => withResponses([sse([{
  ...upstreamError('response.failed', { code: 'server_is_overloaded', headers: { 'Retry-After': 'invalid' }, message: 'Synthetic private capacity detail' }),
  headers: { 'Retry-After': '7' },
}], { 'retry-after': '8' }), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await assert.rejects(done, (error) => {
    assert.deepEqual(responseFailureFields(error.openAIResponsesFailure), { source: 'stream', status: 200, code: 'server_is_overloaded' });
    return true;
  });
  assert.deepEqual(attempts, []);
  assert.equal(requests.length, 1);
}));

const detailedThrottle = (seconds) => `Rate limit reached for gpt-6.2-sol in organization synthetic-fixture on tokens per min (TPM): Limit 30000, Used 22999, Requested 12528. Please try again in ${seconds}s.\nVisit https://platform.openai.com/account/rate-limits to learn more.`;

test('ChatGPT plan rate_limit_exceeded honors the precise clause in a full provider message', () => withResponses([sse([
  upstreamError('response.failed', { code: 'rate_limit_exceeded', message: detailedThrottle('11.054') }),
]), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await done;
  assert.equal(requests.length, 1);
  assert.deepEqual(attempts.map(({ reason, delayMs, responseFailure }) => [reason, delayMs, responseFailure.retryAfterMs]), [['rate_limit', 11_054, 11_054]]);
  assert.doesNotMatch(JSON.stringify(attempts), /synthetic-fixture|Requested 12528/);
}));

test('ChatGPT plan rate_limit_exceeded never retries before over-budget advice in a full message', () => withResponses([sse([
  upstreamError('response.failed', { code: 'rate_limit_exceeded', message: detailedThrottle('45.000') }),
]), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await assert.rejects(done, (error) => {
    assert.equal(responseFailureFields(error.openAIResponsesFailure).retryAfterMs, 30_000);
    assert.doesNotMatch(error.stack, /synthetic-fixture|Requested 12528/);
    return true;
  });
  assert.deepEqual(attempts, []);
  assert.equal(requests.length, 1);
}));

test('ChatGPT plan slow_down respects bounded precise advice and suppresses provider text', () => withResponses([sse([
  upstreamError('response.failed', { code: 'slow_down', message: 'Please try again in 45.000s.' }),
]), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await assert.rejects(done, (error) => {
    const { code, text, raw } = explain('reply', error, { who: 'OpenAI' });
    assert.equal(code, 'E27');
    assert.equal(text, 'OpenAI is having trouble right now. Try again soon.');
    assert.deepEqual(responseFailureFields(error.openAIResponsesFailure), { source: 'stream', status: 200, code: 'slow_down', retryAfterMs: 30_000 });
    assert.doesNotMatch(`${error.stack} ${raw}`, /Please try again in 45\.000s/);
    return true;
  });
  assert.deepEqual(attempts, []);
  assert.equal(requests.length, 1);
}));

test('ChatGPT plan slow_down trusts the inner numeric header before event, transport and message advice', () => withResponses([sse([{
  ...upstreamError('error', { code: 'slow_down', headers: { 'Retry-After': 7 }, message: 'Please try again in 45.000s.' }),
  headers: { 'Retry-After': '8' },
}], { 'retry-after': '9' }), succeeded], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await done;
  assert.equal(requests.length, 1);
  assert.deepEqual(attempts.map(({ reason, delayMs }) => [reason, delayMs]), [['rate_limit', 7_000]]);
}));

test('ChatGPT plan slow_down ignores unrelated words around retry advice', () => withResponses([sse([
  upstreamError('error', { code: 'slow_down', message: 'Synthetic private text. Please try again in 45.000s.' }),
])], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await done;
  assert.equal(requests.length, 1);
  assert.deepEqual(attempts.map(({ reason, delayMs }) => [reason, delayMs]), [['rate_limit', 2_000]]);
}));

test('Responses leaves a tool that completed before an overload alone', () => {
  const item = { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'apply_fixture', arguments: '{}' };
  const first = sse([{ type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item }, completed([item])]);
  return withResponses([first, jsonFailure(529, 'Overloaded')], async ({ baseUrl, requests }) => {
    let actions = 0;
    const tools = [{ name: 'apply_fixture', description: 'Record one probe action.', parameters: z.object({}), execute: async () => { actions++; return 'Done'; } }];
    const { attempts, done } = run(baseUrl, { tools });
    await assert.rejects(done, { statusCode: 529 });
    assert.deepEqual(attempts, []);
    assert.equal(actions, 1);
    assert.equal(requests.length, 2);
  });
});

test('Responses stops when a structured streaming failure follows a partial tool call', () => {
  const item = { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'apply_fixture', arguments: '' };
  const partial = sse([
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.function_call_arguments.delta', item_id: item.id, delta: '{' },
    { type: 'error', error: { code: 'engine_overloaded', message: 'Synthetic error body' } },
  ]);
  return withResponses([partial], async ({ baseUrl, requests }) => {
    const { attempts, done } = run(baseUrl);
    await assert.rejects(done, { name: 'ProviderError' });
    assert.deepEqual(attempts, []);
    assert.equal(requests.length, 1);
  });
});

test('Responses ends before retry when server advice is outside the SDK budget', () => withResponses([jsonFailure(503, 'Synthetic error body', undefined, '120')], async ({ baseUrl, requests }) => {
  const { attempts, done } = run(baseUrl);
  await assert.rejects(done, { statusCode: 503 });
  assert.deepEqual(attempts, []);
  assert.equal(requests.length, 1);
  const failure = { source: 'http', status: 503, retryAfterMs: 30_000, body: 'Synthetic private body', id: 'synthetic-private-id', arbitraryReason: 'Synthetic private text' };
  assert.deepEqual(responseFailureFields(failure), { source: 'http', status: 503, retryAfterMs: 30_000 });
  assert.deepEqual(responseFailureFields({ source: 'http', status: 429, retryAfterMs: '1500' }), { source: 'http', status: 429 });
  assert.deepEqual(responseFailureFields({ source: 'invalid', status: 400 }), {});
}));

async function closeToRetryDeadline(check) {
  const now = performance.now.bind(performance);
  const original = Object.getOwnPropertyDescriptor(performance, 'now');
  let offset = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now() + offset });
  setStreamDiagnostic((phase) => { if (phase === 'retry') offset = 27_000; });
  try { await check(); } finally {
    setStreamDiagnostic(null);
    if (original) Object.defineProperty(performance, 'now', original); else delete performance.now;
  }
}

test('Responses aborts an in-flight retry when its shared deadline expires', { timeout: 10_000 }, () => withResponses([
  jsonFailure(503, 'Synthetic private body'),
  (reply) => { reply.writeHead(200, { 'content-type': 'text/event-stream' }); reply.flushHeaders(); },
], ({ baseUrl, requests }) => closeToRetryDeadline(async () => {
    const { attempts, done } = run(baseUrl, { cancelOnRetry: false });
    await assert.rejects(done, (error) => openAIResponseSummary(error)?.reason === 'network');
    assert.equal(attempts.length, 1);
    assert.equal(requests.length, 2);
})));

test('Responses lets a healthy recovered stream finish after the retry deadline', { timeout: 10_000 }, () => withResponses([
  jsonFailure(503, 'Synthetic private body'),
  (reply) => {
    reply.writeHead(200, { 'content-type': 'text/event-stream' });
    reply.write(asSse(textStart('Synthetic reply.')));
    const timer = setTimeout(() => reply.end(asSse([completed([message])])), 1_250);
    reply.on('close', () => clearTimeout(timer));
  },
], ({ baseUrl, requests }) => closeToRetryDeadline(async () => {
  const { attempts, done, visible } = run(baseUrl, { cancelOnRetry: false });
  await done;
  assert.equal(attempts.length, 1);
  assert.equal(requests.length, 2);
  assert.deepEqual(visible, ['Synthetic reply.']);
})));

test('Responses Stop interrupts pending credentials before dispatch', { timeout: 2_000 }, () => withResponses([succeeded], async ({ baseUrl, requests }) => {
  const pending = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const { done, stop } = run(baseUrl, { resolveCredentials: (signal) => { entered.resolve(signal); return pending.promise; } });
  const signal = await entered.promise;
  stop.abort();
  const timedOut = Symbol('waiting');
  const outcome = await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 150, timedOut))]);
  pending.resolve({ apiKey: planToken, accountId: 'synthetic-plan' });
  assert.notEqual(outcome, timedOut);
  assert.equal(signal.aborted, true);
  assert.equal(requests.length, 0);
}));

test('Responses retry deadline interrupts pending credentials before any resend', { timeout: 10_000 }, () => withResponses([jsonFailure(503, 'Try again')], ({ baseUrl, requests }) => closeToRetryDeadline(async () => {
  let refreshes = 0, retrySignal;
  const pending = Promise.withResolvers();
  const { done } = run(baseUrl, { cancelOnRetry: false, resolveCredentials: (signal) => {
    if (refreshes++ === 0) return Promise.resolve({ apiKey: planToken, accountId: 'synthetic-plan' });
    retrySignal = signal;
    return pending.promise;
  } });
  try {
    await assert.rejects(done, (error) => openAIResponseSummary(error)?.reason === 'network');
    assert.equal(retrySignal.aborted, true);
    assert.equal(requests.length, 1);
  } finally { pending.resolve({ apiKey: planToken, accountId: 'synthetic-plan' }); }
})));
