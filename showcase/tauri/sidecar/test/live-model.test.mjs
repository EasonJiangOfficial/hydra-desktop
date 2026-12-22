import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createLiveModel, LIVE_MODELS } from '../live-model.mjs';
import { liveReply, liveSystem } from '../live-reply.mjs';
import { streamFreefall } from '../freefall-transport.mjs';

function realtime(script = () => []) {
  const sockets = [];
  class Fake {
    constructor(url, options) { Object.assign(this, { url, options, sent: [] }); sockets.push(this); queueMicrotask(() => this.onopen?.()); }
    push(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
    send(raw) {
      const message = JSON.parse(raw);
      this.sent.push(message);
      queueMicrotask(() => {
        if (message.type === 'session.update') this.push({ type: 'session.updated', session: message.session });
        if (message.type === 'response.create') for (const event of script(this)) this.push(event);
      });
    }
    close() { this.closed = true; this.onclose?.(); }
  }
  return { sockets, Fake };
}
const words = (...parts) => [{ type: 'response.created' }, ...parts.map((delta) => ({ type: 'response.output_text.delta', delta })), { type: 'response.done', response: { status: 'completed', usage: {} } }];
const start = (script, extra = {}) => {
  const fake = realtime(script);
  return { ...fake, live: createLiveModel({ model: LIVE_MODELS[0], key: async () => 'test-key', system: liveSystem, WebSocketImpl: fake.Fake, ...extra }) };
};
const route = (live) => ({ provider: 'live', model: LIVE_MODELS[0], live });

test('it answers through the same path as every other voice model, on one warm connection', async () => {
  const { live, sockets } = start(() => words('reply Otters ', 'hold hands.', '\n'));
  for (let i = 0; i < 2; i++) assert.deepEqual(await liveReply({ model: route(live), text: 'Tell me about otters', stream: streamFreefall }), { kind: 'reply', reply: 'Otters hold hands.' });
  assert.ok(sockets.length <= 2);
  assert.deepEqual(sockets[0].sent[0].session.tools, []);
  assert.equal(sockets[0].sent[0].session.instructions, liveSystem);
});

test('it can only hand work back, and a claim that it did something is never spoken', async () => {
  const screen = start(() => words('screen\n'));
  assert.deepEqual(await liveReply({ model: route(screen.live), text: 'Close this', stream: streamFreefall }), { kind: 'screen' });
  const claim = start(() => words('reply I sent the email.\n'));
  assert.equal((await liveReply({ model: route(claim.live), text: 'Email Sam', stream: streamFreefall })).kind, 'unavailable');
});

test('no key, a refused key and a lost connection all end the turn with a reason, and the next one reconnects', async () => {
  const none = start(() => [], { key: async () => null });
  const why = [];
  assert.equal((await liveReply({ model: route(none.live), text: 'Hi', stream: streamFreefall, onUnavailable: (w) => why.push(w) })).kind, 'unavailable');
  assert.deepEqual([why, none.sockets.length], [['live_no_key'], 0]);
  let lost = true;
  const flaky = start((ws) => { if (lost) { lost = false; ws.close(); return []; } return words('reply Back.\n'); });
  await liveReply({ model: route(flaky.live), text: 'Hi', stream: streamFreefall, onUnavailable: (w) => why.push(w) });
  assert.equal(why.at(-1), 'live_failed');
  assert.deepEqual(await liveReply({ model: route(flaky.live), text: 'Hi', stream: streamFreefall }), { kind: 'reply', reply: 'Back.' });
});

test('stopping ends the wait at once and closes the paid connection', async () => {
  const { live, sockets } = start(() => [{ type: 'response.output_text.delta', delta: 'reply Well' }]);
  const stop = new AbortController();
  const said = liveReply({ model: route(live), text: 'Hi', signal: stop.signal, stream: streamFreefall });
  setTimeout(() => stop.abort(), 20);
  assert.equal((await said).kind, 'unavailable');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sockets[0].closed, true);
});

test('with voice on it takes sound, speaks, and reports being talked over', async () => {
  const seen = [];
  const { live, sockets } = start(() => [], { voice: true, onEvent: (e) => seen.push(e) });
  await live.open();
  live.hear(new Uint8Array([1, 2]));
  const [ws] = sockets;
  assert.deepEqual(ws.sent.at(-1), { type: 'input_audio_buffer.append', audio: 'AQI=' });
  assert.deepEqual(ws.sent[0].session.output_modalities, ['audio']);
  for (const m of [{ type: 'conversation.item.input_audio_transcription.completed', transcript: 'hi' }, { type: 'response.output_audio.delta', delta: 'AAAB' }, { type: 'input_audio_buffer.speech_started' }, { type: 'response.done', response: { status: 'cancelled' } }]) ws.push(m);
  assert.deepEqual(seen.map((e) => e.kind), ['heard', 'audio', 'talking', 'interrupted']);
  live.close();
});

test('it is off until chosen', () => {
  const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  assert.match(side, /^  liveModel: '',/m);
  assert.match(side, /if \(!LIVE_MODELS\.includes\(config\.liveModel\)\) return null;/);
});
