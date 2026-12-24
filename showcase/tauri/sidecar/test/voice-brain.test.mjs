import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createLimits } from '../limits.mjs';
import { createVoiceBrain, brainSystem, fellBackLine, unavailableLine } from '../voice-brain.mjs';
import { OFFLINE_LINE, SLOW_LINE } from '../ollama-live.mjs';
import { runTextModel } from '../voice-models.mjs';

const openai = { provider: 'openai', model: 'gpt-6.2-sol' }, claude = { provider: 'anthropic', model: 'claude-opus-5-5' };
const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));
const down = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });

/** A model that plays a script, one entry per call: words to say, [tool, args] to call, or an error to throw. */
function rig({ script, tools = {}, reads = [], routes = [openai, claude], ...options }) {
  const calls = [], did = [], limits = createLimits();
  const make = (name, hand) => ({ name, description: name, parameters: z.any(), hand, execute: async (args, ctx) => { did.push([name, args]); return tools[name] ? tools[name](args, ctx) : `${name} is done`; } });
  async function* run(route, request) {
    const at = calls.push({ route: route.provider, ...request, system: undefined, tools: undefined }) - 1;
    for (const part of [script[at]].flat(1)) {
      await tick();
      request.signal.throwIfAborted();
      if (part instanceof Error) throw part;
      if (typeof part === 'function') await part(request);
      else if (typeof part === 'string') yield { type: 'text_delta', text: part };
      else if (part) {
        yield { type: 'message_start' };
        await request.tools.find((t) => t.name === part.tool).execute(part.args ?? {}, { signal: request.signal }).catch((error) => { if (request.signal.aborted) throw error; });
      }
    }
    yield { type: 'agent_done' };
  }
  const brain = createVoiceBrain({ routes: async () => routes, tools: [make('window'), make('tab'), make('press', true), make('open'), ...reads.map((name) => ({ ...make(name), outside: () => name }))], context: async () => 'In front: TextEdit, window 7 "Notes"',
    system: brainSystem('Sam'), limits, run, warm: () => {}, settleMs: 5, ...options });
  return { brain, calls, did, limits };
}

test('a follow-up goes to the same model, with what was done before it', async () => {
  const { brain, calls, did } = rig({ script: [[{ tool: 'open', args: { target: 'TextEdit' } }, '.'], [{ tool: 'window', args: { do: 'close' } }, '.'], [{ tool: 'window', args: { do: 'close', window: 9 } }, '.']] });
  for (const words of ['Open TextEdit', 'now close it', 'no, the other one']) assert.equal((await brain.finish(words)).silent, true);
  assert.deepEqual(did.map(([name]) => name), ['open', 'window', 'window']);
  assert.match(calls[1].content, /In front: TextEdit, window 7[^]*They said: now close it$/);
  assert.deepEqual(calls[2].messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'tool', 'assistant']);
  assert.equal(calls[2].messages[4].content, 'now close it');
  assert.equal(calls[2].messages[6].content[0].content, 'window is done');
});

test('thinking starts on the words so far, and nothing is touched or said until they are the whole sentence', async () => {
  const { brain, calls, did } = rig({ script: [[{ tool: 'window', args: { do: 'close' } }, 'Closed.']] }), said = [];
  brain.feed('Close it');
  await tick(30);
  assert.equal(calls.length, 1);
  assert.deepEqual(did, []);
  const result = await brain.finish('Close it.', { on: { text: (piece) => said.push(piece) } });
  assert.equal(calls.length, 1);
  assert.deepEqual(did, [['window', { do: 'close' }]]);
  assert.equal(result.reply, 'Closed.');
  assert.deepEqual(said, ['Closed.']);
});

test('words that went on drop the early guess, and its late call can never act', async () => {
  let late;
  const { brain, calls, did } = rig({ script: [[async ({ tools, signal }) => { late = () => tools.find((t) => t.name === 'window').execute({ do: 'close' }, { signal }); await tick(40); }], [{ tool: 'window', args: { do: 'minimize' } }, '.']] });
  brain.feed('Close the window');
  await tick(20);
  const done = brain.finish('Close the window, no, minimize it');
  await assert.rejects(async () => late());
  await done;
  assert.equal(calls.length, 2);
  assert.deepEqual(did, [['window', { do: 'minimize' }]]);
  assert.equal(brain.turns.length, 1);
});

test('words that may hold a secret are not sent before the sentence is whole', async () => {
  const { brain, calls } = rig({ script: [['Okay.']] });
  brain.feed('my card number is four one', false);
  await tick(20);
  assert.equal(calls.length, 0);
});

test('any request is thought about as soon as the voice pauses, and held until the sentence is whole', async () => {
  const { brain, calls, did } = rig({ script: [[{ tool: 'open', args: {} }, 'You have two things tomorrow.']] }), said = [], text = "What's on my calendar tomorrow and who invited me";
  brain.feed(text);
  await tick(30);
  assert.equal(calls.length, 0, 'words still coming wait on the Mac');
  brain.feed(text, true, undefined, { paused: true, request: true });
  await tick(30);
  assert.equal(calls.length, 1);
  assert.deepEqual([did, said], [[], []]);
  const result = await brain.finish(`${text}?`, { on: { text: (piece) => said.push(piece) } });
  assert.equal(calls.length, 1, 'the same thinking, not a second one');
  assert.equal(result.reply, 'You have two things tomorrow.');
});

test('half a sentence that is no request yet goes to no cloud model, however many there are, and the model on this Mac starts on it', async () => {
  for (const [half, whole] of [['Purple monkey dishwasher', 'Purple monkey dishwasher is my wifi password'], ['Correct horse battery staple', 'Correct horse battery staple is the passphrase'], ['El mono morado', 'El mono morado es mi contraseña'], ['紫色猴子洗碗机', '紫色猴子洗碗机是我的密码'], ['القرد البنفسجي', 'القرد البنفسجي هي كلمة المرور'], ['बैंगनी बंदर', 'बैंगनी बंदर मेरा पासवर्ड है'], ['Tell Ana purple monkey', 'Tell Ana purple monkey is the password']]) {
    for (const [first, starts] of [['openai', 0], ['anthropic', 0], ['local', 1]]) {
      const asked = [], brain = createVoiceBrain({ routes: async () => [first, 'openai', 'anthropic'].map((provider) => ({ provider, model: 'm' })), tools: [], context: async () => 'screen', system: '', warm() {}, settleMs: 2,
        run: async function* (route, request) { asked.push([route.provider, request.content]); if (route.provider === 'local') throw new Error('gone'); yield { type: 'text_delta', text: 'Okay.' }; yield { type: 'agent_done' }; } });
      brain.feed(half, true, 1, { paused: true });
      await tick(40);
      assert.equal(asked.filter(([provider]) => provider !== 'local').length, 0, `${first}: ${half}`);
      assert.equal(asked.length > 0, starts > 0, `${first}: ${half}`);
      brain.feed(whole, true, 1);
      await tick(20);
      assert.equal(asked.filter(([provider]) => provider !== 'local').length, 0, 'also when they go on, and when the one on this Mac fails');
      brain.dropTake(1);
      const text = 'Who wrote Hamlet';
      brain.feed(text, true, 2, { paused: true });
      await tick(20);
      assert.equal((await brain.finish(text, { id: 2 })).reply, 'Okay.', 'the end of a sentence lets it go');
    }
  }
});

test('a pause never lets words out that may hold a secret, and words after a pause drop the guess', async () => {
  const { brain, calls } = rig({ script: [['Okay.'], ['Sure.']] });
  brain.feed('my password is purple monkey', false, 1, { paused: true });
  await tick(20);
  assert.equal(calls.length, 0);
  brain.dropTake(1);
  brain.feed('Tell me about whales', true, 2, { paused: true, request: true });
  await tick(20);
  brain.feed('Tell me about whales and dolphins', true, 2);
  const result = await brain.finish('Tell me about whales and dolphins', { id: 2 });
  assert.equal(calls.length, 2);
  assert.equal(result.reply, 'Sure.');
});

test('one dropped connection is tried again at once and shuts nothing out', async () => {
  const { brain, calls, limits } = rig({ script: [[down()], ['Paris.']] });
  assert.equal((await brain.finish('What is the capital of France')).reply, 'Paris.');
  assert.deepEqual(calls.map((c) => c.route), ['openai', 'openai']);
  assert.deepEqual(limits.list(), []);
});

test('a service that stays down hands the same sentence to the next one', async () => {
  const { brain, calls } = rig({ script: [[down()], [down()], ['Paris.']] });
  assert.equal((await brain.finish('What is the capital of France')).reply, 'Paris.');
  assert.deepEqual(calls.map((c) => c.route), ['openai', 'openai', 'anthropic']);
  assert.match(calls[2].content, /They said: What is the capital of France$/);
});

test('a reached limit is remembered, so the next sentence goes straight to the other service', async () => {
  const { brain, calls } = rig({ script: [[new Error('usage limit reached')], ['One.'], ['Two.']] });
  await brain.finish('first');
  await brain.finish('second');
  assert.deepEqual(calls.map((c) => c.route), ['openai', 'anthropic', 'anthropic']);
});

test('a service that never answers is left for the next one', async () => {
  const { brain, calls } = rig({ firstMs: 20, script: [[({ signal }) => new Promise((_, fail) => signal.addEventListener('abort', () => fail(signal.reason)))], ['Here.']] });
  assert.equal((await brain.finish('hello there')).reply, 'Here.');
  assert.deepEqual(calls.map((c) => c.route), ['openai', 'anthropic']);
});

test('when a service fails after a step, the next one goes on and the step is not repeated', async () => {
  const { brain, calls, did } = rig({ script: [[{ tool: 'open', args: { target: 'Notes' } }, down()], [down()], [{ tool: 'window', args: { do: 'maximize' } }, '.']] });
  await brain.finish('Open Notes and make it big');
  assert.deepEqual(did.map(([name]) => name), ['open', 'window']);
  assert.match(calls[2].content, /never repeat one/);
  assert.equal(calls[2].messages.at(-1).content[0].content, 'open is done');
});

test('with nothing reachable it names each connection and what to do', async () => {
  const { brain } = rig({ script: [[Object.assign(new Error('Sign in'), { code: 'mac_signed_out' })], [down()], [down()]] });
  const result = await brain.finish('What time is it in Tokyo');
  assert.equal(result.failed, true);
  assert.equal(result.reply, "I can't reach a model. ChatGPT: its sign-in or key isn't working. Claude: it can't be reached. I opened Settings so you can sign in again.");
  assert.equal(result.signIn, 'openai');
  assert.equal(unavailableLine([]), 'No AI model is connected. Sign in to ChatGPT or Claude in Settings, under Model.');
  assert.equal(unavailableLine([{ provider: 'local', kind: 'down' }]), OFFLINE_LINE);
  assert.equal(unavailableLine([{ provider: 'local', kind: 'busy' }]), SLOW_LINE, 'slow is not the same as not running');
});

test('Stop ends a step and the turn, says nothing, and the next sentence works', async () => {
  const stop = new AbortController();
  let seen;
  const { brain } = rig({ script: [[{ tool: 'window' }, 'Closed.'], ['Hello.']], tools: { window: (_, { signal }) => new Promise((_, fail) => { seen = signal; signal.addEventListener('abort', () => fail(new Error('Stopped.'))); }) } });
  const done = brain.finish('Close it', { signal: stop.signal });
  await tick(20);
  stop.abort();
  const result = await done;
  assert.equal(result.cancelled, true);
  assert.equal(seen.aborted, true);
  assert.equal(result.reply, '');
  assert.equal(brain.busy, false);
  assert.equal((await brain.finish('Hi')).reply, 'Hello.');
});

test('the next words cut the talking, a window step that has begun still finishes', async () => {
  const step = Promise.withResolvers();
  const { brain, calls } = rig({ script: [[{ tool: 'window' }, 'All closed.'], ['.']], tools: { window: () => step.promise } });
  const done = brain.finish('Close them');
  await tick(20);
  brain.cut();
  step.resolve('window "A" is gone');
  const result = await done;
  assert.equal(result.reply, '');
  assert.deepEqual(result.steps.map((x) => [x.result, x.ok]), [['window "A" is gone', true]]);
  await brain.finish('no, only that one');
  assert.match(JSON.stringify(calls[1].messages), /window \\"A\\" is gone/);
});

test('taking the mouse stops clicking and typing without a word, and never a window step', async () => {
  const held = (_, { signal }) => new Promise((done, fail) => { signal.addEventListener('abort', () => fail(new Error('Stopped.'))); setTimeout(done, 60, 'done'); });
  const { brain } = rig({ script: [[{ tool: 'press' }, 'Typed it.'], [{ tool: 'window' }, 'Closed.'], ['.']], tools: { press: held, window: held } });
  let done = brain.finish('Type hello');
  await tick(20);
  assert.equal(brain.takeover(), true);
  let result = await done;
  assert.deepEqual([result.silent, result.failed, result.reply], [true, false, '']);
  done = brain.finish('Close it');
  await tick(20);
  assert.equal(brain.takeover(), false);
  result = await done;
  assert.equal(result.reply, 'Closed.');
});

test('what was read goes along with the job, in the first request and after a long pause too', async () => {
  let clock = 1_000_000_000;
  const both = [{ tool: 'read_mail' }, { tool: 'hand_off' }];
  const { brain } = rig({ script: [both, both], now: () => clock, tools: { read_mail: () => `Jane Doe, letter ${clock}.` }, reads: ['read_mail'] });
  for (const pause of [0, 11 * 60_000]) {
    clock += pause;
    assert.equal((await brain.finish('Read my last mail and answer it')).handedOff, true);
    clock += 2_000;
    assert.ok(brain.read.read.some((r) => r.result.includes(`letter ${clock - 2_000}.`)), `after ${pause} ms`);
  }
});

test('a job for the full agent leaves with the steps already done, and its answer is remembered', async () => {
  const { brain, calls, did } = rig({ script: [[{ tool: 'open' }, { tool: 'hand_off' }, 'I will.'], ['.']] });
  const result = await brain.finish('Open Notes and tell me what I spent');
  assert.equal(result.handedOff, true);
  assert.equal(result.reply, '');
  assert.deepEqual(result.steps.map((x) => x.name), ['open']);
  assert.equal(did.length, 1);
  brain.note('Open Notes and tell me what I spent', 'Forty dollars.');
  await brain.finish('and last week');
  assert.deepEqual(calls[1].messages.map((m) => m.content), ['Open Notes and tell me what I spent', 'Forty dollars.']);
});

test('a failed step is told to the model as it was', async () => {
  const { brain, calls } = rig({ script: [[{ tool: 'tab' }, "That tab isn't there."], ['.']], tools: { tab: async () => { throw new Error('There is no tab 9.'); } } });
  await brain.finish('close tab nine');
  await brain.finish('okay');
  assert.deepEqual(calls[1].messages[2].content[0], { type: 'tool_result', toolCallId: 'v1_1', content: 'There is no tab 9.', isError: true });
});

test('several things in one sentence run one after the other', async () => {
  const order = [];
  const slow = (name, ms) => async () => { order.push(`${name}+`); await tick(ms); order.push(`${name}-`); return 'ok'; };
  const { brain } = rig({ script: [[({ tools, signal }) => Promise.all(['open', 'window'].map((name) => tools.find((t) => t.name === name).execute({}, { signal }))), '.']], tools: { open: slow('open', 20), window: slow('window', 1) } });
  await brain.finish('Open Notes and put it on the left');
  assert.deepEqual(order, ['open+', 'open-', 'window+', 'window-']);
});

test('the conversation is let go after ten minutes, on request, and where it held a secret', async () => {
  let at = 0;
  const { brain } = rig({ now: () => at, script: [['One.'], ['Two is a longer line.']] });
  await brain.finish('first');
  await brain.finish('second');
  brain.heard('Two is');
  assert.equal(brain.turns.at(-1).reply, 'Two is (cut off here)');
  brain.forget(['first']);
  assert.deepEqual(brain.turns.map((t) => t.text), ['second']);
  at = 11 * 60_000;
  assert.deepEqual(brain.turns, []);
});

test('a turn on Claude Code calls the same tools over its own protocol, twice and late, and is over at its last word', async () => {
  const did = [], sdk = { closed: 0 };
  const ev = (event) => ({ type: 'stream_event', parent_tool_use_id: null, event });
  const query = ({ prompt, options }) => {
    const inputs = prompt[Symbol.asyncIterator]();
    const rpc = async (method, params) => { const reply = Promise.withResolvers(), transport = { send: async (m) => reply.resolve(m) }; await options.mcpServers.gg.instance.connect(transport); transport.onmessage({ jsonrpc: '2.0', id: 1, method, params }); return reply.promise; };
    return Object.assign((async function* () {
      sdk.said = (await inputs.next()).value.message.content;
      sdk.model = options.model;
      yield { type: 'system', subtype: 'init', session_id: 'x' };
      for (const [n, args] of [[1, { do: 'close' }], [2, { do: 'minimize', window: 9 }]]) {
        yield ev({ type: 'message_start', message: { id: `m${n}`, usage: {} } });
        yield { type: 'assistant', parent_tool_use_id: null, message: { id: `m${n}`, content: [{ type: 'tool_use', id: `t${n}`, name: 'mcp__gg__window', input: args }] } };
        yield ev({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: {} });
        yield ev({ type: 'message_stop' });
        const { result } = await rpc('tools/call', { name: 'window', arguments: args, _meta: { 'claudecode/toolUseId': `t${n}` } });
        yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: result.content }] } };
      }
      yield ev({ type: 'message_start', message: { id: 'm3', usage: {} } });
      yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Both are done.' } });
      yield { type: 'assistant', parent_tool_use_id: null, message: { id: 'm3', content: [{ type: 'text', text: 'Both are done.' }] } };
      yield ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} });
      yield ev({ type: 'message_stop' });
      await new Promise(() => {});
    })(), { interrupt: async () => {}, close: () => { sdk.closed++; } });
  };
  const window = { name: 'window', description: 'A window', parameters: z.object({ do: z.string(), window: z.number().optional() }), execute: async (args) => { did.push(args); await tick(5); return 'gone'; } };
  const brain = createVoiceBrain({ routes: async () => [{ ...claude, cwd: '/', cc: { executable: '/bin/claude', env: {} } }], tools: [window], context: async () => 'In front: Notes', system: 's', warm: () => {}, run: (route, request) => runTextModel(route, { ...request, query }) });
  const result = await brain.finish('Close it and minimize the other one');
  assert.equal(result.reply, 'Both are done.');
  assert.deepEqual(did, [{ do: 'close' }, { do: 'minimize', window: 9 }]);
  assert.equal(sdk.model, 'claude-haiku-5-5');
  assert.match(sdk.said.at(-1).text, /In front: Notes[^]*They said: Close it/);
});

test('a sign-in that ran out is named, so the person knows what to do', async () => {
  const { brain } = rig({ routes: [claude], script: [[new Error('Login expired · Run /login to sign in again')]] });
  assert.equal((await brain.finish('hello')).reply, "I can't reach a model. Claude: its sign-in or key isn't working. I opened Settings so you can sign in again.");
});

test('a service that was down for one sentence is tried first again on the next', async () => {
  const { brain, calls } = rig({ script: [[down()], [down()], ['Hi.'], ['Back.']] });
  await brain.finish('one');
  await brain.finish('two');
  assert.deepEqual(calls.map((c) => c.route), ['openai', 'openai', 'anthropic', 'openai']);
});

test('a service that ran out says so once, another one answers the same sentence, and it is then left alone', async () => {
  const live = { provider: 'gemini-live', model: 'gemini-live-1' };
  for (const [message, code, why] of [['quota', 'gemini_quota', "Google's free limit is used up for now"], ['billing', 'gemini_billing', "Google wants billing on for that key, so I don't use it"]]) {
    const told = [], failing = { ...live, onFailure: (error, kind) => told.push([error.code, kind]) };
    const { brain, calls } = rig({ routes: [failing, openai], script: [[Object.assign(new Error(message), { code })], ['Four.'], ['Five.']] });
    const first = await brain.finish('What is two plus two?');
    assert.equal(first.reply, 'Four.');
    assert.equal(fellBackLine(first.fellBack), `${why}. ChatGPT answers for now.`);
    const second = await brain.finish('And one more?');
    assert.deepEqual([second.reply, second.fellBack], ['Five.', null]);
    assert.deepEqual(calls.map((c) => c.route), ['gemini-live', 'openai', 'openai']);
    assert.equal(told.length, 1);
  }
});
