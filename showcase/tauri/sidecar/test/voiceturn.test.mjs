// Tenth review R10-13, R10-14, R10-15, R10-17: the voice side of a turn, tested by behavior (voiceturn.mjs,
// agentsettings.mjs) with a fake clock, fake voice and fake agent. Run: npm test
import assert from 'node:assert/strict';
import { FILLER_MS, createEarlyFront, addOnTo, createSpokenTrack, createVoiceFloor, voiceInstruction, isStandaloneApprovalAnswer, startProgress } from '../voiceturn.mjs';
import { createSettingsWatch, hydraModelPick, wakePhraseFor } from '../agentsettings.mjs';
import { INPUT_PREFIX } from '../relay.mjs';

// ---- What the owner heard when he talked over the reply (R10-13): played time, not chunks handed on.
{
  let t = 0;
  const track = createSpokenTrack({ now: () => t, cps: 10 });
  const pcm = (secs, rate = 1000) => Buffer.alloc(Math.round(secs * rate * 2)).toString('base64');
  track.start('s1');
  track.line('[warm] '); // a cue tag alone makes no audio: never counted as said
  track.line('Hello there.'); // 12 chars = 1.2 s at 10 a second
  track.line('Your total is five dollars.'); // 27 chars = 2.7 s
  track.audio({ id: 's1', pcm: pcm(0.5), rate: 1000, filler: true }); // the filler plays first
  for (let i = 0; i < 8; i++) track.audio({ id: 's1', pcm: pcm(1), rate: 1000 }); // all rendered at once, ahead of playback
  t = 2000; // 2 s played: the filler (0.5 s) and 1.5 s of the answer
  assert.equal(track.interrupted(), 'Hello there.', 'only the sentence that has played; chunks rendered ahead are not heard');
  assert.equal(track.interrupted(), '', 'noted once');

  t = 0; track.start('s2'); track.line('One.'); track.audio({ id: 's2', pcm: pcm(5), rate: 1000 });
  t = 300;
  assert.equal(track.interrupted(), '', 'nothing whole heard yet');
  track.start('s3'); track.line('Done now.'); track.audio({ id: 's3', pcm: pcm(1), rate: 1000 }); track.finished();
  t = 99_000;
  assert.equal(track.interrupted(), '', 'all of it was said: no cut');
  track.start('s4'); track.line('Ignored.'); track.audio({ id: 'other', pcm: pcm(1), rate: 1000 });
  assert.equal(track.interrupted(), '', 'another reply\'s audio does not count');
}

// ---- The filler (R10-17): after 1.1 s with no answer, never muted, never after the answer started.
{ // The opener (build 4 E1: startProgress, which also says the progress lines; those are in build4e1.test.mjs).
  let t = 0;
  const timers = [];
  const setTimer = (f, ms) => { const x = { f, ms, at: t + ms, on: true }; timers.push(x); return x; };
  const clearTimer = (x) => { x.on = false; };
  const fire = () => { const x = timers.filter((y) => y.on).sort((a, b) => a.at - b.at)[0]; if (x) { x.on = false; t = Math.max(t, x.at); x.f(); } };
  let beats = 0, live = true, muted = false;
  const voice = { beat: () => { beats++; }, progress: () => true };
  const opts = () => ({ voice, live: () => live, muted: () => muted, setTimer, clearTimer, now: () => t });
  let p = startProgress(opts());
  assert.equal(timers[0].ms, FILLER_MS); assert.equal(FILLER_MS, 1100);
  fire(); assert.equal(beats, 1, 'a filler when nothing started');
  p.stop();
  p = startProgress(opts());
  p.touch(); fire(); assert.equal(beats, 1, 'the answer started: no filler'); p.stop();
  p = startProgress(opts()); p.stop(); fire(); assert.equal(beats, 1, 'stopped: no filler');
  muted = true; p = startProgress(opts()); fire(); p.stop();
  assert.equal(beats, 1, 'never while muted');
  muted = false; live = false; p = startProgress(opts()); fire();
  assert.equal(beats, 1, 'the turn is over: no filler');
  assert.doesNotThrow(() => startProgress({ voice: null, live: () => true }).stop(), 'no voice: nothing');
}

// ---- Words added while thinking (R10-17): into the running session, else the next request; idle: a new request.
{
  const sent = [], queued = [];
  assert.equal(addOnTo('and Rome', { busy: true, addInput: (t) => { sent.push(t); return true; }, enqueue: (...a) => queued.push(a) }), 'turn');
  assert.deepEqual(sent, [`${INPUT_PREFIX}and Rome`]); assert.equal(queued.length, 0);
  assert.equal(addOnTo('and Paris', { busy: true, addInput: () => false, enqueue: (...a) => queued.push(a) }), 'next');
  assert.deepEqual(queued, [['and Paris', { byVoice: true }]]);
  assert.equal(addOnTo('hi', { busy: false, addInput: () => true, enqueue: () => assert.fail('not queued') }), false);
}

// ---- The wake phrase (R10-14): sent only once Hydra has answered, so the Mac's own wake name works unpaired.
{
  let ok = false;
  const api = { req: async () => (ok ? { ok: true, json: async () => ({ settings: { wake_phrase: 'Hey Jarvis' } }) } : { ok: false, status: 401 }) };
  const w = createSettingsWatch({ api, setTimer: () => null, clearTimer: () => {} });
  assert.equal(wakePhraseFor(w), undefined, 'not read yet: no phrase (the default would override the wake name)');
  await w.start();
  assert.equal(wakePhraseFor(w), undefined, 'unpaired (401): still none');
  ok = true; await w.refresh();
  assert.equal(wakePhraseFor(w), 'Hey Jarvis', "Hydra's own once it answered");
  w.stop();
  assert.equal(wakePhraseFor(w), undefined, 'stopped (unpaired): none again');
  assert.equal(JSON.parse(JSON.stringify({ wakePhrase: wakePhraseFor(w) })).wakePhrase, undefined, 'left out of voice_config');
}

// ---- Hydra's model (R10-15): only when the owner's provider is Claude or none; his pick of another stays.
{
  const canRun = (p) => p === 'anthropic';
  const want = 'claude-opus-5-5';
  assert.equal(hydraModelPick({ provider: 'openai', model: 'gpt-6', want, canRun }), null, 'OpenAI stays picked');
  assert.equal(hydraModelPick({ provider: 'gemini', model: 'g', want, canRun }), null);
  assert.equal(hydraModelPick({ provider: 'local', model: 'l', want, canRun }), null);
  assert.deepEqual(hydraModelPick({ provider: null, model: null, want, canRun }), { provider: 'anthropic', model: want });
  assert.deepEqual(hydraModelPick({ provider: 'anthropic', model: 'old', want, canRun }), { provider: 'anthropic', model: want });
  assert.deepEqual(hydraModelPick({ provider: 'anthropic', model: want, want, canRun }), { same: true });
  assert.equal(hydraModelPick({ provider: null, model: null, want, routed: true, canRun }), null, 'a routed turn keeps its model');
  assert.equal(hydraModelPick({ provider: null, model: null, want, canRun: () => false }), null, 'not signed in with Claude');
}

// Whole approval responses stay out of the model when they have no witnessed approval.
for (const answer of ['yes', 'Ｙｅｓ！', '“Yes, please.”', 'do it', 'go ahead', 'approved', 'decline', 'no thanks', 'Don’t.', 'stop']) {
  assert.equal(isStandaloneApprovalAnswer(answer), true, answer);
}
for (const command of ['okay', 'maybe', 'Yes, list all.', 'yes, open Finder', 'no, close the tab', 'approve my draft']) {
  assert.equal(isStandaloneApprovalAnswer(command), false, command);
}

{
  let t = 0;
  const track = createSpokenTrack({ now: () => t, cps: 10 });
  const chunk = { id: 'take', pcm: Buffer.alloc(2000).toString('base64'), rate: 1000 };
  track.start('take');
  track.line('One.');
  track.line('Another line.');
  track.audio(chunk);
  t = 8_000;
  track.audio(chunk);
  t += 150;
  assert.equal(track.interrupted(), 'One.', 'a gap waiting for audio is not time spent hearing the next sentence');
}

{
  let t = 0;
  const track = createSpokenTrack({ now: () => t, cps: 10 });
  const chunk = { id: 'pause', pcm: Buffer.alloc(2000).toString('base64'), rate: 1000 };
  track.start('pause');
  track.line('One.');
  track.line('Another line.');
  track.audio(chunk);
  t = 300;
  track.pause(true);
  t = 6_000;
  track.audio(chunk);
  track.pause(false);
  t += 200;
  assert.equal(track.interrupted(), 'One.');
}

for (const text of ['Actually, change the date.', 'Play the live version instead.', 'No, use the green one.', 'Don’t click that.']) {
  assert.equal(voiceInstruction(text), 'redirect');
}
for (const text of ['and Rome', 'also check Friday', 'What does stop mean?', 'stopwatch', '', null, '查看明天的天气']) {
  assert.equal(voiceInstruction(text), 'add');
}
for (const text of ['Stop.', 'Hydra, stop now.', 'Cancel that!', 'Never mind.']) assert.equal(voiceInstruction(text), 'stop');

{
  const floor = createVoiceFloor(), sends = [];
  const first = new AbortController(), second = new AbortController();
  const late = Promise.withResolvers();
  const before = floor.dispatch(first.signal, () => { sends.push('first'); return late.promise; });
  floor.speaking(true);
  const held = floor.dispatch(first.signal, () => sends.push('cancelled'));
  first.abort();
  await assert.rejects(held, { name: 'AbortError' });
  const next = floor.dispatch(second.signal, () => sends.push('replacement'));
  floor.speaking(false);
  floor.speaking(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sends, ['first']);
  floor.speaking(false);
  await next;
  late.resolve('late answer');
  await assert.rejects(before, { name: 'AbortError' });
  await assert.rejects(floor.dispatch(first.signal, () => sends.push('stale')), { name: 'AbortError' });
  assert.deepEqual(sends, ['first', 'replacement']);
}

{
  const spoken = [];
  let now = 0, muted = true, waiting = false;
  const progress = startProgress({ voice: { progress: (...args) => spoken.push(args) }, live: () => true,
    muted: () => muted, waiting: () => waiting, setTimer: () => null, now: () => now });
  assert.equal(progress.action('youtube_search'), false);
  muted = false; waiting = true;
  assert.equal(progress.action('youtube_search'), false);
  waiting = false;
  assert.equal(progress.action('youtube_search'), true);
  assert.equal(progress.action('type'), false);
  progress.touch(1);
  assert.equal(progress.action('scroll'), false);
  now += 1100;
  assert.equal(progress.action('youtube_search'), false);
  assert.equal(progress.action('untrusted tool name'), false);
  assert.equal(progress.action('type'), true);
  progress.stop();
  assert.equal(progress.action('open'), false);
  assert.deepEqual(spoken, [['I’m searching YouTube.', 'action'], ['I’m typing it in.', 'action']]);
}
{
  const timers = new Set(), reads = [];
  const create = () => createEarlyFront({
    signals: [], read: async (signal) => { reads.push(signal); return 'App'; },
    setTimer: (fn, ms) => { assert.equal(ms, 250); timers.add(fn); return fn; },
    clearTimer: (fn) => timers.delete(fn),
  });
  const early = create();
  for (const word of ['', null, '   ', 'Stop', 'yes', 'approve']) early.feed(word);
  early.processing();
  assert.equal(reads.length, 0);
  early.feed('Open');
  early.feed(' Open ');
  assert.equal(reads.length, 1);
  early.feed('Open the');
  assert.ok(reads[0].aborted);
  early.feed('Open the document');
  assert.equal(timers.size, 1);
  assert.equal(reads.length, 1);
  [...timers][0]();
  early.processing();
  assert.equal(reads.length, 2);
  assert.equal(await early.take('Open the document').p, 'App');
  assert.equal(early.take('Open the document'), null);
  assert.equal(timers.size, 0);
  const cancelled = create();
  cancelled.feed('Read');
  cancelled.feed('Read this');
  cancelled.cancel();
  assert.equal(timers.size, 0);
  cancelled.processing();
  assert.equal(reads.length, 3);
  assert.ok(reads[2].aborted);
  const legacy = create();
  legacy.processing();
  assert.equal(await legacy.take('No partial delivered').p, 'App');
}
{
  const said = [];
  let talking = false, alive = true;
  const progress = startProgress({ voice: { beat() {}, progress: (line) => (said.push(line), 'mark') }, live: () => alive, muted: () => talking, setTimer: () => ({}), clearTimer() {} });
  progress.touch(5);
  assert.equal(progress.aside('It’s 4:05.'), true, 'queued behind what is still being said');
  talking = true;
  assert.equal(progress.aside('No.'), false, 'never over the person');
  talking = false; alive = false;
  assert.equal(progress.aside('No.'), false, 'never after its turn');
  assert.deepEqual(said, ['It’s 4:05.']);
}
console.log('voice turn: passed');
