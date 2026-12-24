// Hydra's server voice is heard while the sentence is still arriving, and its short lines are made ahead.
import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HydraVoice, SERVER_RATE } from '../hydravoice.mjs';
import { FILLERS, PROGRESS, createSpeaker } from '../speaker.mjs';

const mp3 = fs.readFileSync(new URL('./fixtures/sentence.mp3', import.meta.url)), mac = process.platform !== 'darwin' && 'macOS only';
const tick = (ms) => new Promise((done) => setTimeout(done, ms));
/** A server that sends the sentence in pieces. breaks: the connection drops after so many of them. */
const server = ({ pieces = 10, gap = 20, breaks = Infinity } = {}) => {
  const asked = [];
  const req = async (path, { body }) => {
    asked.push(body.text);
    const step = Math.ceil(mp3.length / pieces);
    return new Response(new ReadableStream({
      async start(line) {
        for (let i = 0; i < pieces; i++) {
          if (i >= breaks) return line.error(new Error('dropped'));
          line.enqueue(new Uint8Array(mp3.subarray(i * step, (i + 1) * step)));
          await tick(gap);
        }
        line.close();
      },
    }));
  };
  return { asked, api: { req }, paired: () => true };
};
const speak = (text) => new Promise((resolve, reject) => {
  const parts = [], t0 = performance.now(), v = new HydraVoice({ onAudio: (pcm, rate, said, { more } = {}) => parts.push({ at: performance.now() - t0, bytes: pcm.length, rate, said, more: !!more }), onEnd: () => resolve(parts), onError: (e) => reject(new Error(e.message)) });
  v.say(text); v.end();
});

test('after the first sentence of a voice, sound starts long before the last of it has arrived', { skip: mac }, async () => {
  HydraVoice.resetForTests(); HydraVoice.voiceId = 'a'; HydraVoice.server = server({ gap: 60 });
  const whole = await speak('You have two things tomorrow.'), parts = await speak('A call and dinner.');
  assert.equal(whole.length, 1);
  assert.ok(parts.length > 3);
  assert.deepEqual(parts.map((p) => p.more), [false, ...Array(parts.length - 1).fill(true)]);
  assert.ok(parts[0].at < 300 && parts.at(-1).at > 500, `first ${parts[0].at}, last ${parts.at(-1).at}`);
  const sum = parts.reduce((n, p) => n + p.bytes, 0);
  assert.ok(Math.abs(sum - whole[0].bytes) < SERVER_RATE * 2 * 0.1, `${sum} against ${whole[0].bytes}`);
});

test('a line that breaks off ends there and is not said again by another voice; one that never starts is', { skip: mac }, async () => {
  HydraVoice.resetForTests(); HydraVoice.voiceId = 'a'; HydraVoice.listVoices = async () => ''; HydraVoice.server = server();
  await speak('First.');
  HydraVoice.server = server({ breaks: 6 });
  const cut = await speak('Second.');
  assert.ok(cut.length > 1 && cut.every((p) => p.rate === SERVER_RATE));
  HydraVoice.server = server({ breaks: 0 });
  const other = await speak('Third.');
  assert.deepEqual(other.map((p) => p.rate), [22050]);
});

test('Stop in the middle of a sentence ends its sound', { skip: mac }, async () => {
  HydraVoice.resetForTests(); HydraVoice.voiceId = 'a'; HydraVoice.server = server({ gap: 40 });
  await speak('First.');
  let parts = 0;
  const v = new HydraVoice({ onAudio: () => { if (++parts === 2) v.abort(); }, onEnd: () => assert.fail('it was stopped') });
  v.say('Second.'); v.end();
  await tick(700);
  assert.equal(parts, 2);
});

test('the short lines are made once per voice, kept, and picked first when it has to think', { skip: mac }, async () => {
  HydraVoice.resetForTests(); HydraVoice.voiceId = 'a'; const disk = {};
  HydraVoice.store = { read: async (name) => disk[name] ?? null, write: async (name, data) => { disk[name] = JSON.parse(JSON.stringify(data)); } };
  const first = HydraVoice.server = server({ gap: 0 });
  await HydraVoice.warm({ gap: 0 });
  assert.deepEqual(first.asked, [...FILLERS, ...PROGRESS]);
  const store = HydraVoice.store;
  HydraVoice.resetForTests(); HydraVoice.voiceId = 'a'; HydraVoice.store = store;
  const second = HydraVoice.server = server({ gap: 0 });
  await HydraVoice.warm({ gap: 0 });
  assert.deepEqual(second.asked, []);
  const [line] = await speak(FILLERS[2]);
  assert.ok(line.at < 40, `${line.at}`);
  assert.deepEqual(second.asked, []);
});

test('in a reply, the parts of one sentence count as one: a filler stays a filler and the answer is whole', async () => {
  const sent = [];
  class Voice {
    static ready(line) { return FILLERS.slice(0, 2).includes(line); }
    constructor(on) { this.on = on; }
    open() { return this; }
    say(text) { for (const more of [false, true, true]) this.on.onAudio(Buffer.alloc(8), 44100, text, { more }); }
    end() { this.on.onEnd(); }
    abort() {}
  }
  const speaker = createSpeaker({ LocalVoiceImpl: Voice, localStatus: async () => ({ ok: true }), emit: (m) => sent.push(m), fillers: FILLERS });
  await speaker.useProvider?.('voicestudio');
  await speaker.setProvider?.('voicestudio');
  const reply = speaker.start();
  reply.beat(); reply.say('Two things.'); reply.end();
  assert.deepEqual(sent.filter((m) => m.pcm).map((m) => !!m.filler), [true, true, true, false, false, false]);
});
