// Spoken replies' playback (showcase/roamies/voice-out.js): on Linux, chunks that come just late grow the cushion
// (#80); elsewhere scheduling is unchanged. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {};
const src = fs.readFileSync(new URL('../../../roamies/voice-out.js', import.meta.url), 'utf8');
const chunk = Buffer.alloc(4410 * 2).toString('base64'); // 0.1 s at 44.1 kHz
// A player with its own clock; starts: when each chunk was scheduled to play.
function player(linux) {
  const clock = { t: 0 }, starts = [], sources = [], timers = [], gains = [];
  let suspended = 0;
  class AudioContext {
    constructor() { this.state = 'running'; this.destination = {}; }
    get currentTime() { return clock.t; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    suspend() { suspended++; this.state = 'suspended'; return Promise.resolve(); }
    createGain() {
      const node = { gain: { value: 1, cancelScheduledValues: noop, setValueAtTime: noop, linearRampToValueAtTime: noop }, connect: noop };
      gains.push(node);
      return node;
    }
    createAnalyser() { return { connect: noop, getFloatTimeDomainData: noop }; }
    createBuffer(_c, n, rate) { return { duration: n / rate, getChannelData: () => new Float32Array(n) }; }
    createBufferSource() {
      const source = { connect: noop, stop(at) { this.stoppedAt = at; }, start(at) { starts.push({ at, d: this.buffer.duration }); } };
      sources.push(source);
      return source;
    }
  }
  const window = { Roamie: {}, ...(linux ? { ROAMIE_LINUX: 'x11' } : {}) };
  vm.runInNewContext(src, { window, AudioContext, Float32Array, Math, Set, setTimeout: (fn, ms) => timers.push({ fn, ms }), atob: (s) => Buffer.from(s, 'base64').toString('latin1') });
  const out = window.Roamie.voiceOut;
  const at = (t, id, nameEcho) => { clock.t = t; out.handle({ id, rate: 44100, pcm: chunk, nameEcho }); return starts.at(-1).at - t; };
  // Silence between chunks, from the nth one on.
  const gaps = (from) => { let g = 0; for (let i = from + 1; i < starts.length; i++) g += Math.max(0, starts[i].at - (starts[i - 1].at + starts[i - 1].d)); return g; };
  return { out, at, gaps, starts, clock, sources, timers, gains, get suspended() { return suspended; } };
}
const bursty = (p, id, t0) => { for (let i = 0; i < 40; i++) p.at(t0 + i * 0.1 + (i % 2 ? 0.25 : 0), id); };

{ // On time, back to back: no gaps, and the cushion stays small.
  const p = player(true);
  for (let i = 0; i < 10; i++) p.at(i * 0.1, 'a');
  assert.ok(p.gaps(0) < 1e-9); assert.equal(p.out.lead(), 0.12);
}
{ // Linux, in bursts (real time on average, every other chunk 0.25 s late): the cushion grows, so most of it joins up.
  const p = player(true);
  bursty(p, 'b', 0);
  assert.ok(p.gaps(0) < 0.8, `bursty stream: ${p.gaps(0).toFixed(2)} s of gaps in 4 s`); // a fixed 0.12 s cushion leaves ~7 s
  assert.ok(p.out.lead() > 0.12 && p.out.lead() <= 1);
  // A new reply's first chunk still starts on the usual cushion; a long pause (a tool running) doesn't grow it.
  const grown = p.out.lead();
  assert.ok(Math.abs(p.at(20, 'c') - 0.12) < 1e-9, 'first chunk on the usual cushion');
  assert.ok(Math.abs(p.at(23, 'c') - 0.12) < 1e-9, 'after a long pause too');
  assert.equal(p.out.lead(), grown);
  // Replies with nothing late ease it back down.
  for (const [i, id] of ['d', 'e', 'f'].entries()) p.at(30 + i * 5, id);
  assert.ok(p.out.lead() < grown);
}
{ // Elsewhere: the same bursts are scheduled exactly as before (a fixed 0.12 s cushion).
  const p = player(false);
  let end = 0;
  for (let i = 0; i < 40; i++) {
    const t = i * 0.1 + (i % 2 ? 0.25 : 0), want = Math.max(end, t + 0.12);
    assert.ok(Math.abs(p.at(t, 'b') + t - want) < 1e-9, `chunk ${i} as before`);
    end = want + 0.1;
  }
  assert.equal(p.out.lead(), 0.12);
}
{ // Only actual non-muted, non-native Web Audio reports an owned reply and its sounding echo risk.
  const { out, at, clock, gains } = player(false);
  at(0, 'reply', false);
  assert.equal(typeof out.interruptionAudio, 'function');
  assert.equal(out.interruptionAudio(), null, 'scheduled audio has not begun');
  clock.t = 0.13;
  assert.equal(out.interruptionAudio().id, 'reply');
  assert.equal(out.interruptionAudio().nameEcho, false);
  at(0.135, 'reply'); // An untagged incoming chunk must block before it starts.
  assert.equal(out.interruptionAudio().nameEcho, true);
  const heardBeforeNative = out.played();
  out.setNative(true);
  assert.equal(gains[1].gain.value, 0, 'the local shadow PCM must be inaudible during native playback');
  clock.t = 0.17;
  assert.ok(out.played() > heardBeforeNative, 'the silent overlay clock still advances');
  assert.equal(out.interruptionAudio(), null, 'shadow PCM is not Web Audio playback');
  out.setNative(false);
  assert.equal(gains[1].gain.value, 1, 'only a return to Web Audio restores its configured gain');
  out.setVolume(0);
  assert.equal(out.interruptionAudio(), null, 'mute is silent');
  out.setVolume(1);
  clock.t = 0.26;
  assert.equal(out.interruptionAudio().nameEcho, true);
  out.handle({ stop: true });
  assert.equal(out.interruptionAudio(), null, 'a stopped reply has no playback owner');
  at(0.28, 'next', false);
  clock.t = 0.41;
  assert.equal(out.interruptionAudio().id, 'next');
  assert.equal(out.interruptionAudio().nameEcho, true, 'the prior name can still be audible into a new reply');
  for (let i = 0; i < 11; i++) at(0.42 + 0.03 * i, 'next', false);
  clock.t = 1;
  assert.equal(out.interruptionAudio().nameEcho, false, 'the known safe reply becomes eligible after the old echo drains');
}
{
  const { out, at, clock, sources, timers } = player(false);
  const acknowledged = [];
  out.onInterrupted = ({ id, take }) => acknowledged.push([id, take]);
  at(0, 'reply', false); at(0.06, 'reply', false);
  clock.t = 0.14;
  out.handle({ stop: true, playback: 'old', take: 'old-take' });
  out.handle({ stop: true, playback: 'reply' });
  assert.equal(sources[0].stoppedAt, undefined, 'stale or incomplete scope leaves the current reply untouched');
  out.handle({ stop: true, playback: 'reply', take: 'current-take' });
  assert.equal(out.interruptionAudio(), null);
  assert.deepEqual(sources.map((s) => s.stoppedAt), [0.14, 0.14]);
  assert.deepEqual(timers, [], 'control receipt alone never starts the output-drain timer');
  out.handle({ id: 'reply', pcm: chunk, rate: 44100, nameEcho: false });
  assert.equal(sources.length, 2, 'late queued PCM cannot restart the interrupted reply');
  sources[0].onended();
  assert.deepEqual(timers, [], 'one still-unacknowledged audio node prevents capture');
  sources[1].onended();
  sources[1].onended();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 50, 'wait for the hardware pipeline after the audio nodes are stopped');
  assert.deepEqual(acknowledged, []);
  timers.shift().fn();
  assert.deepEqual(acknowledged, [['reply', 'current-take']]);
  out.handle({ stop: true, playback: 'reply', take: 'current-take' });
  assert.deepEqual(timers, []);
  at(1, 'next', false);
  out.handle({ stop: true, playback: 'next', take: 'next-take' });
  sources.at(-1).onended();
  at(1.01, 'successor', false);
  timers.shift().fn();
  assert.deepEqual(acknowledged, [['reply', 'current-take']], 'a replacement starting during drain suppresses the old acknowledgement');
}
{
  const p = player(false);
  p.out.pause(true);
  p.at(0, 'first-pcm', false);
  p.clock.t = 0.13;
  assert.equal(p.suspended, 1, 'a context created during the hold must suspend immediately');
  assert.equal(p.gains[1].gain.value, 0, 'output is silent even while the context is suspending');
  assert.equal(p.out.playing(), false);
  p.out.setVolume(0.5);
  p.out.setNative(false);
  assert.equal(p.gains[1].gain.value, 0, 'volume and route changes cannot unmute a hold');
  p.out.pause(false);
  assert.equal(p.gains[1].gain.value, 0.5);
  assert.equal(p.out.interruptionAudio().id, 'first-pcm', 'resume retains the original reply and queued PCM');
}
console.log('voiceout tests: passed');
