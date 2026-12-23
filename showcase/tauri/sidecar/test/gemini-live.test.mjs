import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createGeminiLive, testGeminiKey } from '../gemini-live.mjs';
import { createVoiceBrain } from '../voice-brain.mjs';
import { readFirst } from '../leaves-mac.mjs';

readFirst(); // as the app does at its start

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));

/** Google's side, playing the events recorded from gemini-live-1 on 2026-12-22. script(server, n) answers the nth sentence. */
function google(script, { refuse = null } = {}) {
  const links = [];
  let sentences = 0;
  class Socket {
    constructor(url, { headers }) { Object.assign(this, { url, headers, got: [], open: true }); links.push(this); setTimeout(() => this.onopen?.(), 1); }
    emit(event) { if (this.open) this.onmessage?.({ data: JSON.stringify(event) }); }
    close(code = 1000, reason = '') { if (!this.open) return; this.open = false; setTimeout(() => this.onclose?.({ code, reason }), 0); }
    send(raw) {
      const event = JSON.parse(raw);
      assert.doesNotMatch(raw, /"input\.audio\.append"|"inline_data|"data":/, 'no sound when nothing says it may listen');
      this.got.push(event);
      if (event.event_type === 'interaction.create') setTimeout(() => { if (refuse) { this.emit({ event_type: 'error', error: refuse }); this.close(1007, refuse.message); } else this.emit({ event_type: 'interaction.created', interaction_id: 'v1_a' }); }, 1);
      if (event.event_type === 'interaction.connect') setTimeout(() => this.emit({ event_type: 'interaction.connected' }), 1);
      if (event.event_type === 'input') { this.emit({ event_type: 'interaction.status_update', status: 'in_progress' }); void script(this, ++sentences); }
      if (event.event_type === 'function_result') this.onresult?.(event);
    }
    result() { return new Promise((done) => { this.onresult = done; }); }
    says(text, id = 'm') { this.emit({ event_type: 'output.transcript.start', transcript_id: id, source: 'model' }); this.emit({ event_type: 'output.transcript.delta', transcript_id: id, transcription_type: 'final', text }); this.emit({ event_type: 'output.audio.append', data: 'AAAA' }); this.emit({ event_type: 'output.audio.stop' }); }
    calls(name, args, call_id = 'c1') { this.emit({ event_type: 'function_call', call_id, name, arguments: args }); this.emit({ event_type: 'interaction.status_update', status: 'requires_action' }); }
    idle() { this.emit({ event_type: 'interaction.status_update', status: 'idle' }); }
  }
  return { links, Socket, types: (i = 0) => links[i].got.map((e) => e.event_type) };
}
function call(script, { refuse, tools = {}, next = null, thinking } = {}) {
  const side = google(script, { refuse }), did = [], sounds = [];
  let screen = 'window 12 News in front';
  const live = createGeminiLive({ key: async () => 'test-key', WebSocketImpl: side.Socket, quietMs: 25, thinking });
  const window = { name: 'window', description: 'A window', parameters: z.object({ do: z.string().max(20), window: z.number().int().optional() }), execute: async (args, ctx) => { did.push(args); return tools.window ? tools.window(args, ctx) : 'gone'; } };
  const brain = createVoiceBrain({ routes: async () => [{ provider: 'gemini-live', model: 'gemini-live-1', live }, ...(next ? [{ provider: 'openai', model: 'm' }] : [])], tools: [window], context: async () => screen, system: 'Be Hydra.',
    run: (route, request) => (route.live ? route.live.turn(request) : next(request)) });
  const say = async (text, on = {}) => { brain.ready(); await tick(4); brain.feed(text); await tick(4); return brain.finish(text, { on: { audio: (pcm) => sounds.push(pcm), ...on } }); };
  return { side, live, brain, did, sounds, say, look: (text) => { screen = text; } };
}

test('a sentence goes as words with the screen before it, acts, and ends without waiting for the late idle', async () => {
  const { side, did, say, sounds } = call(async (s) => { s.calls('window', { do: 'minimize', window: 12 }); await s.result(); });
  const started = performance.now(), result = await say('Minimize it');
  assert.ok(performance.now() - started < 300);
  assert.deepEqual([result.silent, result.failed, did, sounds], [true, false, [{ do: 'minimize', window: 12 }], []]);
  const got = side.links[0].got, types = side.types();
  assert.equal(side.links[0].headers['x-goog-api-key'], 'test-key');
  assert.doesNotMatch(side.links[0].url, /test-key/);
  assert.deepEqual([got[0].store, got[0].model, got[0].generation_config.thinking_level], [false, 'gemini-live-1', 'minimal']);
  assert.doesNotMatch(JSON.stringify(got[0].tools), /\$schema|additionalProperties|maxLength/);
  assert.deepEqual(types.slice(0, 3), ['interaction.create', 'interaction.update', 'input']);
  assert.match(got[1].system_instruction, /window 12 News/);
  assert.equal(got[2].content[0].text, 'Minimize it');
});

test('the second sentence is the same conversation with a fresh screen, and an answer is its own words and sound', async () => {
  const { side, say, sounds, look } = call(async (s, n) => { s.says(n === 1 ? 'Jane Austen.' : 'In 1813.'); s.idle(); });
  assert.equal((await say('Who wrote Emma')).reply, 'Jane Austen.');
  look('window 14 List in front');
  assert.equal((await say('And when')).reply, 'In 1813.');
  assert.equal(side.links.length, 1);
  assert.match(side.links[0].got.filter((e) => e.event_type === 'interaction.update').at(-1).system_instruction, /window 14 List/);
  assert.equal(sounds.length, 2);
});

test('a drop while it thinks hands the sentence to the next service, and a step already done is not repeated', async () => {
  const asked = [];
  const { say, did } = call(async (s) => { s.calls('window', { do: 'close' }); await s.result(); s.close(1011, ''); }, { next: async function* (request) { asked.push(request); yield { type: 'text_delta', text: 'The rest is done.' }; } });
  assert.equal((await say('Close it and tell me')).reply, 'The rest is done.');
  assert.equal(did.length, 1);
  assert.match(asked[0].content, /never repeat one/);
  assert.equal(asked[0].messages.at(-1).content[0].content, 'gone');
});

test('after a drop between sentences the next one goes on in the same conversation', async () => {
  const { side, say } = call(async (s, n) => { s.says(n === 1 ? 'Hello Sam.' : 'Yes.'); s.idle(); });
  await say('Hi, I am Sam');
  side.links[0].close(1006, '');
  await tick(4);
  assert.equal((await say('Do you know my name')).reply, 'Yes.');
  assert.equal(side.links.length, 2);
  assert.deepEqual(side.links[1].got[0], { event_type: 'interaction.connect', id: 'v1_a' });
});

test('a server restart moves to a new connection of the same conversation, after the sentence and not during it', async () => {
  const { side, say } = call(async (s) => { s.emit({ event_type: 'interaction.requires_reconnection' }); s.says('Fine.'); s.idle(); });
  assert.equal((await say('How are you')).reply, 'Fine.');
  await tick(8);
  assert.deepEqual(side.links[1].got[0], { event_type: 'interaction.connect', id: 'v1_a' });
});

for (const slow of [false, true]) test(`a result that comes after the person moved on acts for nobody, and the next sentence is not mixed up with it${slow ? ', also when Google goes on about it only then' : ''}`, async () => {
  const gate = Promise.withResolvers();
  const { side, brain, say, did } = call(async (s, n) => {
    if (n > 1) { if (slow) goOn(s); s.emit({ event_type: 'interaction.status_update', status: 'in_progress' }); s.says('Second.', 'm2'); s.idle(); return; }
    s.calls('window', { do: 'close' });
    await s.result();
    if (!slow) { goOn(s); s.idle(); }
  }, { tools: { window: () => gate.promise } });
  const goOn = (s) => { s.emit({ event_type: 'interaction.status_update', status: 'in_progress' }); s.says('Leftover of the first.', 'm1'); s.calls('window', { do: 'full_screen' }, 'left'); };
  if (slow) { const send = side.Socket.prototype.send; side.Socket.prototype.send = function (raw) { const e = JSON.parse(raw); if (e.event_type !== 'input' || side.links[0].got.every((x) => x.event_type !== 'input')) return send.call(this, raw); this.got.push(e); goOn(this); this.emit({ event_type: 'interaction.status_update', status: 'in_progress' }); this.says('Second.', 'm2'); this.idle(); }; }
  const first = say('Close it');
  while (!did.length) await tick(1);
  brain.cut();
  await tick(5);
  const result = side.links[0].got.filter((e) => e.event_type === 'function_result' && e.call_id === 'c1');
  assert.equal(result.length, 1, 'Google is not left waiting for the step');
  gate.resolve('late');
  assert.equal((await first).reply, '');
  const second = say('What is next');
  assert.equal((await second).reply, 'Second.');
  assert.deepEqual([side.links.length, did.length], [1, 1], 'the same conversation, and the leftover step is not done');
});

test('the end of the last answer that comes late is not said or done for the next sentence', async () => {
  const { say, did, sounds, side } = call(async (s, n) => {
    if (n === 1) { s.calls('window', { do: 'minimize' }); await s.result(); return; }
    s.says('In 1813.', 'm2'); s.idle();
  });
  await say('Minimize it');
  const [link] = side.links, send = link.send;
  // Recorded: a second after the step it says "Notes is open.", 18 ms after the next sentence went.
  link.send = function (raw) { if (JSON.parse(raw).event_type === 'input') { this.says('Notes is open.', 'm1'); this.calls('window', { do: 'close' }, 'late'); } return send.call(this, raw); };
  const { reply } = await say('And when was that');
  assert.deepEqual([reply, did, sounds.length], ['In 1813.', [{ do: 'minimize' }], 1]);
  assert.equal(link.got.find((e) => e.call_id === 'late').is_error, true);
});

test('Stop ends it at once', async () => {
  const stop = new AbortController();
  const { brain } = call(async () => {});
  brain.ready(); await tick(4); brain.feed('Tell me a story'); await tick(4);
  const done = brain.finish('Tell me a story', { signal: stop.signal });
  await tick(5);
  stop.abort();
  assert.equal((await done).cancelled, true);
});

test('a refused key, a used-up quota and missing billing each say what to do', async () => {
  for (const [refuse, want] of [[{ code: 'unauthenticated', message: 'API key not valid.' }, /Gemini: its sign-in or key isn't working/], [{ code: 'resource_exhausted', message: 'You exceeded your current quota' }, /Gemini: it has reached its usage limit/], [{ code: 'failed_precondition', message: 'Enable billing' }, /Gemini: its account is out of credit/]]) {
    const { say } = call(async () => {}, { refuse });
    assert.match((await say('Hello')).reply, want);
  }
});

test('a sentence with no words before its end goes too', async () => {
  const { side, brain } = call(async (s) => { s.says('Hi.'); s.idle(); });
  assert.equal((await brain.finish('Hello')).reply, 'Hi.');
  assert.deepEqual(side.links[0].got.at(-1), { event_type: 'input', content: [{ type: 'text', text: 'Hello' }] });
});

test('at a higher thinking level only the idle signal ends the turn', async () => {
  const { say } = call(async (s) => { s.says('Let me do that.', 'a'); s.calls('window', { do: 'close' }); await s.result(); await tick(60); s.says(' It is closed.', 'b'); s.idle(); }, { thinking: () => 'low' });
  assert.equal((await say('Close it')).reply, 'Let me do that. It is closed.');
});

test('the key is tested with one free call and never sits in the address', async () => {
  const seen = [];
  const reply = (status, body = '{}') => async (url, options) => { seen.push([url, options.headers]); return new Response(body, { status }); };
  assert.equal(await testGeminiKey('k', { fetch: reply(200) }), 'works');
  assert.equal(await testGeminiKey('k', { fetch: reply(400, 'API_KEY_INVALID') }), 'refused');
  assert.equal(await testGeminiKey('k', { fetch: reply(403, 'billing disabled') }), 'billing');
  assert.equal(await testGeminiKey('k', { fetch: reply(429) }), 'limit');
  assert.equal(await testGeminiKey('k', { fetch: reply(404) }), 'no_model');
  assert.equal(await testGeminiKey('k', { fetch: async () => { throw new TypeError('fetch failed'); } }), 'offline');
  assert.deepEqual(seen[0], ['https://generativelanguage.googleapis.com/v1beta/models/gemini-live-1', { 'x-goog-api-key': 'k' }]);
});

test('a pause in the middle of a sentence: what it began is dropped, untouched, and the whole sentence is asked afresh', async () => {
  const { side, brain, did } = call(async (s) => { const said = s.got.at(-1).content[0].text; s.calls('window', { do: /minimize/.test(said) ? 'minimize' : 'close' }); await s.result(); s.idle(); });
  brain.ready(); await tick(4);
  brain.feed('Close the window'); await tick(190);
  assert.equal(side.types().filter((t) => t === 'input').length, 1, 'it answers before the Mac calls the sentence over');
  assert.deepEqual(did, [], 'and nothing is touched');
  brain.feed('Close the window, no, minimize it'); await tick(4);
  await brain.finish('Close the window, no, minimize it.');
  assert.deepEqual(did, [{ do: 'minimize' }]);
  assert.deepEqual(side.links.at(-1).got.filter((e) => e.event_type === 'input').map((e) => e.content[0].text), ['Close the window', 'Close the window, no, minimize it.'], 'in the one conversation');
  assert.match(side.links.at(-1).got.findLast((e) => e.event_type === 'interaction.update').system_instruction, /taken back or broken off/, 'which is told that the first half does not count');
  assert.equal(side.links.length, 1);
});

test('after an action that shows, chatter is dropped, and an answer they also asked for is kept', async () => {
  const run = async (more) => {
    const side = google(async (s) => { s.calls('window', { do: 'close', ...(more ? { then_answer: true } : {}) }); await s.result(); s.says(more ? 'Shakespeare.' : 'I will remain silent.'); s.idle(); });
    const live = createGeminiLive({ key: async () => 'k', WebSocketImpl: side.Socket, quietMs: 25 }), got = [], did = [];
    const tools = [{ name: 'window', shows: true, description: 'w', parameters: z.object({ do: z.string() }).strict(), execute: async (args) => { did.push(args); return 'gone'; } }];
    for await (const e of live.turn({ system: 's', tools, screen: '', text: 'close it', signal: new AbortController().signal })) if (e.type !== 'tool_call_start') got.push(e.text ?? e.type);
    assert.deepEqual(did, [{ do: 'close' }]);
    assert.equal(side.links[0].got[0].tools[0].parameters.properties.then_answer.type, 'boolean');
    return got;
  };
  assert.deepEqual(await run(false), []);
  assert.deepEqual(await run(true), ['Shakespeare.', 'audio']);
});

test("a call with the model's own thinking in it is not done, and its clean repeat is", async () => {
  const answers = [], { did, say } = call(async (s) => {
    s.calls('window', { do: 'close<ctrl94>thought\nI will close window 12' }); answers.push(await s.result());
    s.calls('window', { do: 'close', window: 12 }, 'c2'); answers.push(await s.result());
  });
  await say('Close it');
  assert.deepEqual(did, [{ do: 'close', window: 12 }]);
  assert.deepEqual(answers.map((a) => a.is_error), [true, false]);
  assert.match(answers[0].result.result, /Nothing was done/);
});

test('a late step of the last answer is not taken for the next sentence, also after Google restarted in between', async () => {
  const { side, say, did } = call(async (s, n) => {
    if (n === 1) { s.emit({ event_type: 'interaction.requires_reconnection' }); s.says('Fine.'); return; }
    s.calls('window', { do: 'minimize' }); await s.result(); s.idle();
  });
  await say('Hello');
  await tick(10);
  const link = side.links.at(-1), send = link.send;
  assert.equal(side.links.length, 2);
  link.send = function (raw) { if (JSON.parse(raw).event_type === 'input') this.calls('window', { do: 'close' }, 'late'); return send.call(this, raw); };
  await say('Minimize it');
  assert.deepEqual(did, [{ do: 'minimize' }]);
});
