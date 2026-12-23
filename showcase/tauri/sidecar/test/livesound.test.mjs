import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createGeminiLive } from '../gemini-live.mjs';
import { createVoiceBrain } from '../voice-brain.mjs';
import { createSecrets, deleteAll, keyRefused, readNewest, saveOver } from '../secrets.mjs';
import { google } from './fakegoogle.mjs';
import { justListening, trackAsk, askForTake, bindAskForTake } from '../voiceturn.mjs';

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms)), PCM = 'AAAA';

function call({ quietMs = 40, tool = async () => 'close Safari. In front now: Notes, window 9.' } = {}) {
  const side = google(), did = [], sounds = [], speech = [], alone = [], state = { on: true };
  const live = createGeminiLive({ key: async () => 'k', WebSocketImpl: side.Socket, quietMs, hearMs: 120, listening: () => state.on, onSpeech: (t) => speech.push(t), onAnswer: (h) => alone.push(h.text) });
  const window = { name: 'window', shows: true, several: true, once: () => true, description: 'A window', parameters: z.object({ do: z.string(), window: z.number().int().optional() }), execute: async (args, ctx) => { did.push(args); return tool(args, ctx); } };
  const brain = createVoiceBrain({ routes: async () => [{ provider: 'gemini-live', model: 'gemini-live-1', live }], tools: [window], context: async () => 'window 12 News in front', system: 'Be Hydra.', run: (route, request) => route.live.turn(request) });
  const awake = async () => { const before = side.links.at(-1), had = before?.frames ?? 0; brain.ready(); await tick(8); live.hear(PCM); live.speaks(); for (let i = 0; i < 200 && !(side.links.at(-1) !== before ? side.links.at(-1).frames : before?.frames > had); i++) await tick(1); return side.links.at(-1); };
  /** This Mac's own recogniser says the sentence is over. */
  const ends = (text, id = 1, on = {}) => { brain.feed(text, true, id); return brain.finish(text, { id, on: { audio: (pcm) => sounds.push(pcm), ...on } }); };
  return { side, live, brain, did, sounds, speech, alone, state, awake, ends };
}

test('asleep, not one frame of sound goes out, and none that came before waking follows later', async () => {
  const { side, live, state, awake } = call();
  state.on = false;
  for (let i = 0; i < 50; i++) live.hear(PCM);
  await tick(5);
  assert.equal(side.links.reduce((n, l) => n + l.frames, 0), 0);
  state.on = true;
  const s = await awake();
  assert.equal(s.frames, 1, 'only what was said awake');
  state.on = false;
  live.hush();
  for (let i = 0; i < 50; i++) live.hear(PCM);
  assert.equal(s.frames, 1);
  assert.equal(s.got.at(-1).event_type, 'input.audio.stop');
  live.close();
});

test('it hears the sentence, answers early, and nothing is done or said before the sentence is over here', async () => {
  const { live, did, sounds, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Close this window.');
  s.calls('window', { do: 'close' });
  await tick(15);
  assert.deepEqual([did, sounds], [[], []], 'the person may still go on');
  const turn = ends('Close this window.');
  await s.result();
  assert.deepEqual(did, [{ do: 'close' }]);
  s.says('Done'); s.ends();
  const result = await turn;
  assert.deepEqual([result.failed, sounds, s.words], [false, [], undefined], 'it says its one word to nobody, and the words were never sent beside the sound');
  live.close();
});

test('a pause in the middle: what it began about the first half is not done, and the whole sentence is', async () => {
  const { live, did, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Close this window');
  s.calls('window', { do: 'close' }, 'half');
  await tick(5);
  s.starts();
  await tick(2);
  assert.deepEqual([s.results.map((r) => [r.call_id, r.is_error]), did], [[['half', true]], []]);
  s.hears(' no, make it full screen.');
  s.calls('window', { do: 'full_screen' });
  const turn = ends('Close this window no make it full screen.');
  await s.result();
  s.says('Done'); s.ends();
  await turn;
  assert.deepEqual(did, [{ do: 'full_screen' }]);
  live.close();
});

test('a pause where Google went idle first does not end the turn empty', async () => {
  const { live, did, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Make the window'); s.status('idle');
  s.starts(); s.hears(' full screen.');
  s.calls('window', { do: 'full_screen' });
  const turn = ends('Make the window full screen.');
  await s.result();
  s.says('Done'); s.ends();
  await turn;
  assert.deepEqual(did, [{ do: 'full_screen' }]);
  live.close();
});

test('"close this window" closes one, however often the model tries again and whatever number it gives', async () => {
  const { live, did, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Close this window.');
  s.calls('window', { do: 'close' });
  const turn = ends('Close this window.');
  for (const next of [{ do: 'close' }, { do: 'close', window: 9 }, { do: 'close', window: 12 }]) { await s.result(); s.calls('window', next); }
  await s.result();
  s.says('Done'); s.ends();
  await turn;
  assert.deepEqual(did, [{ do: 'close' }]);
  live.close();
});

test('"no" to a question is final: the same step does not ask again', async () => {
  const { live, did, awake, ends } = call({ tool: async () => { throw new Error('The person said no, so nothing was changed.'); } }), s = await awake();
  s.starts(); s.hears('Send it.');
  s.calls('window', { do: 'send' });
  const turn = ends('Send it.');
  await s.result(); s.calls('window', { do: 'send' }); await s.result(); s.says('Okay.'); s.ends();
  await turn;
  assert.equal(did.length, 1);
  live.close();
});

test('"mm-hm" over a story lets it go on in the same turn; other words end it', async () => {
  for (const [over, sound] of [['Mm-hm.', 2], ['MMHM', 2], ['Wait, stop.', 1]]) {
    const { live, sounds, awake, ends } = call(), s = await awake();
    s.starts(); s.hears('Tell me a story.'); s.says('Once upon a time,');
    const turn = ends('Tell me a story.');
    await tick(5);
    s.starts(); s.emit({ event_type: 'output.interrupted' }); s.emit({ event_type: 'output.audio.stop' }); s.status('idle');
    await tick(60);
    s.hears(over);
    if (sound === 2) { s.says(' there was a fox.'); await tick(2); s.ends(); }
    const result = await turn;
    assert.equal(sounds.length, sound, over);
    if (sound === 2) assert.match(result.reply, /Once upon a time, there was a fox/);
    live.close();
  }
  assert.equal(justListening('yeah', 'Shall I send it?'), false, 'after a question it is an answer');
  assert.equal(justListening('yeah send it'), false);
});

test('they go to sleep or lose the line: the conversation is taken up again, and never a new one', async () => {
  const side = google();
  const live = createGeminiLive({ key: async () => 'k', WebSocketImpl: side.Socket, idleMs: 15, listening: () => true }), setup = { system: 's', tools: [], earlier: '' };
  await live.warm(setup);
  await tick(5);
  assert.equal(side.links.length, 0, 'awake alone is no reason for a new one');
  live.speaks();
  for (let i = 0; i < 100 && !live.open; i++) await tick(1);
  await tick(60);
  assert.equal(live.open, false);
  await live.warm(setup);
  assert.deepEqual([side.links.length, side.links[1].got[0].event_type, side.links[1].got[0].id], [2, 'interaction.connect', 'v1_1']);
  side.links[1].close(1006, '');
  await tick(3);
  await live.warm(setup);
  assert.deepEqual([side.links.length, side.links.flatMap((l) => l.got).filter((e) => e.event_type === 'interaction.create').length], [3, 1]);
  live.close();
});

test('the microphone goes off in the middle of a sentence: nothing of it is done, and the same conversation goes on with the next', async () => {
  const { side, live, brain, did, state, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Close this'); s.calls('window', { do: 'close' });
  state.on = false;
  brain.dropTake(); live.micOff();
  for (let i = 0; i < 20; i++) live.hear(PCM);
  s.hears('window.'); s.calls('window', { do: 'close' }, 'late');
  assert.deepEqual([s.open, did, s.frames], [true, [], 1]);
  assert.equal(s.results.find((r) => r.call_id === 'late').is_error, true);
  state.on = true;
  const next = await awake();
  assert.equal(next, s);
  next.starts(); next.hears('Minimize it.'); next.calls('window', { do: 'minimize' });
  const turn = ends('Minimize it.', 2);
  await next.result(); next.says('Done'); next.ends();
  await turn;
  assert.deepEqual(did, [{ do: 'minimize' }]);
  assert.equal(side.links.length, 1);
  live.close();
});

test('the microphone goes off after the last word: nothing begins, and a step that runs is let finish and takes no other', async () => {
  const early = call(), a = await early.awake();
  a.starts(); a.hears('Close this window.');
  const waiting = early.ends('Close this window.');
  await tick(5);
  early.state.on = false; early.brain.close(); early.live.micOff();
  a.calls('window', { do: 'close' });
  const dropped = await waiting;
  assert.deepEqual([early.did, dropped.closed, dropped.handedOff], [[], true, false]);
  early.live.close();

  const talking = call(), t = await talking.awake();
  t.starts(); t.hears('How is it going? And close this window.'); t.says('It goes well.');
  const answer = talking.ends('How is it going? And close this window.');
  await tick(5);
  talking.state.on = false; talking.brain.close(); talking.live.micOff();
  t.calls('window', { do: 'close' });
  await t.result(); t.says(' Bye.'); t.ends();
  assert.deepEqual([(await answer).reply, talking.did, talking.sounds.length], ['It goes well. Bye.', [], 2], 'what it was saying goes on, and nothing more is done');
  talking.live.close();

  const gate = Promise.withResolvers(), late = call({ tool: async () => { await gate.promise; return 'close Safari.'; } }), b = await late.awake();
  b.starts(); b.hears('Close this window and minimize the other.');
  b.calls('window', { do: 'close' }); b.calls('window', { do: 'minimize', window: 9 });
  const turn = late.ends('Close this window and minimize the other.');
  await tick(5);
  late.state.on = false; late.brain.close(); late.live.micOff();
  gate.resolve();
  const result = await turn;
  assert.deepEqual(late.did, [{ do: 'close' }]);
  assert.deepEqual([result.closed, result.steps.map((x) => [x.name, x.ok])], [true, [['window', true]]]);
  late.live.close();
});

test('muted, a question on the screen takes a spoken yes or no from the moment it shows, and never a link nobody could hear whole', () => {
  for (const said of ['yes', 'no']) {
    let answer;
    const a = trackAsk({ id: 'a1', route: 'm', question: 'Close Safari?', choices: true, voice: null, resolve: (v, by) => { answer = [v, by]; } }), asks = new Map([['a1', { a }]]);
    assert.equal(askForTake(asks, { text: said, takeAt: Date.now() + 1 }), null, 'not before it counts as shown');
    assert.equal(a.shown(), true);
    const asked = askForTake(asks, { text: said, takeAt: Date.now() + 1, binding: bindAskForTake(asks, Date.now() + 1) });
    assert.equal(asked.said, said);
    asked.w.a.answer(said === 'yes' ? 'yes' : null, 'voice');
    assert.deepEqual(answer, [said === 'yes' ? 'yes' : null, 'voice']);
  }
});

/** A Keychain whose first entry another build saved. */
function keychain({ sets = true } = {}) {
  const kept = new Map(), calls = [];
  const exec = async (_cmd, [what, name], input = '') => {
    calls.push([what, name]);
    const refused = { stdout: `{"ok":false,"error":"keychain ${what === 'secret-get' ? 'read' : 'save'} failed (-25293)"}` };
    if (name === 'gemini-live' && (what === 'secret-get' || what === 'secret-set' && !sets) && !kept.has(name)) return refused;
    if (what === 'secret-set') kept.set(name, input);
    if (what === 'secret-delete') kept.delete(name);
    return { stdout: JSON.stringify(what === 'secret-get' ? { ok: true, found: kept.has(name), value: kept.get(name) } : { ok: true }) };
  };
  return { store: createSecrets({ platform: 'darwin', hands: '/x', exec }), calls, kept };
}
test('a key macOS refuses after an update is not "no key", and the pasted one is kept and found again', async () => {
  for (const sets of [true, false]) {
    const { store, kept } = keychain({ sets });
    await assert.rejects(readNewest(store, 'gemini-live'), (error) => keyRefused(error) && !/made-up/.test(error.message));
    await saveOver(store, 'gemini-live', 'made-up-key');
    assert.equal(await readNewest(store, 'gemini-live'), 'made-up-key');
    assert.deepEqual([...kept.keys()], [sets ? 'gemini-live' : 'gemini-live-2']);
  }
  const { store } = keychain();
  await store.set('gemini-live', 'x');
  await deleteAll(store, 'gemini-live');
  const empty = createSecrets({ platform: 'darwin', hands: '/x', exec: async () => ({ stdout: '{"ok":true,"found":false}' }) });
  assert.equal(await readNewest(empty, 'gemini-live'), null, 'no key at all is not an error');
});

test('one request closes only what it named: a second close, asked for after the first one is gone, is refused', async () => {
  const { live, did, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Close the Safari window.');
  s.calls('window', { do: 'close', window: 12 });
  const turn = ends('Close the Safari window.');
  await s.result();
  s.calls('window', { do: 'close', window: 9 });
  await s.result();
  assert.match(JSON.stringify(s.results.at(-1)), /Not done: this request has already closed/);
  s.says('Done'); s.ends();
  await turn;
  assert.deepEqual(did, [{ do: 'close', window: 12 }]);
  s.starts(); s.hears('Now close the other one.');
  s.calls('window', { do: 'close', window: 9 });
  const next = ends('Now close the other one.', 2);
  await s.result(); s.says('Done'); s.ends();
  await next;
  assert.equal(did.length, 2, 'a new request may close again');
  live.close();
});

test('as many close as they asked for, one after the other, also without a number', async () => {
  const { live, did, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Close Safari and Notes.');
  s.calls('window', { do: 'close', window: 12, asked_for: 2 });
  const turn = ends('Close Safari and Notes.');
  await s.result(); s.calls('window', { do: 'close', window: 9, asked_for: 2 });
  await s.result(); s.calls('window', { do: 'close', window: 7, asked_for: 3 });
  await s.result();
  assert.match(JSON.stringify(s.results.at(-1)), /already closed/, 'the first number counts');
  s.says('Done'); s.ends();
  await turn;
  s.starts(); s.hears('Close both windows.');
  s.calls('window', { do: 'close', asked_for: 2 });
  const both = ends('Close both windows.', 2);
  await s.result(); s.calls('window', { do: 'close', asked_for: 2 });
  await s.result(); s.calls('window', { do: 'close', asked_for: 2 });
  await s.result(); s.says('Done'); s.ends();
  await both;
  assert.deepEqual(did, [{ do: 'close', window: 12 }, { do: 'close', window: 9 }, { do: 'close' }, { do: 'close' }]);
  live.close();
});

test('Google goes over the same steps again once they are done (seen for real on 2026-12-23): each is done once, or as often as they asked', async () => {
  const { live, did, awake, ends } = call(), s = await awake(), left = { do: 'left_half', window: 9, asked_for: 2 }, right = { do: 'right_half', window: 12, asked_for: 2 };
  const say = async (words, id, calls) => { did.length = 0; s.starts(); s.hears(words); s.calls('window', calls[0]); const turn = ends(words, id); await s.result(); for (const args of calls.slice(1)) { s.calls('window', args); await s.result(); } s.says('Done'); s.ends(); await turn; return did.map((d) => d.do); };
  assert.deepEqual(await say('Put Notes on the left and Safari on the right.', 1, [left, right, left, right, left, right]), ['left_half', 'right_half']);
  assert.deepEqual(await say('Open a new one.', 2, [{ do: 'new', asked_for: 1 }, { do: 'new', asked_for: 1 }, { do: 'new', asked_for: 1 }]), ['new']);
  assert.deepEqual(await say('Scroll down twice.', 3, [{ do: 'scroll', asked_for: 2 }, { do: 'scroll', asked_for: 2 }, { do: 'scroll', asked_for: 2 }]), ['scroll', 'scroll']);
  live.close();
});

test('Google has to name the tab or window in every call', async () => {
  const { live, side } = call(), named = { name: 'tab', shows: true, several: true, needs: ['tab'], description: 'Tabs', parameters: z.object({ do: z.string(), tab: z.coerce.string().optional() }), execute: async () => 'ok' };
  void live.warm({ system: 's', tools: [named] });
  await tick(2);
  assert.equal(side.links.length, 0, 'no conversation before they speak');
  live.speaks();
  for (let i = 0; i < 50 && !JSON.stringify(side.links.at(-1)?.got ?? '').includes('asked_for'); i++) await tick(2);
  const sent = JSON.stringify(side.links.at(-1).got);
  assert.match(sent, /"required":\["do","tab","asked_for"\]/);
  live.close();
});

test('a second quick sentence Google never heard is not taken for the "um" and "please" of the first', async () => {
  const { live, awake, ends } = call(), s = await awake();
  s.starts(); s.hears('Um, open Notes please.'); s.calls('window', { do: 'open' });
  const first = ends('open Notes');
  await s.result(); s.says('Done'); s.ends(); await first;
  const from = Date.now() - 50;
  assert.equal(live.had(from, 'close it'), false);
  s.starts(); s.hears('Open Mail and close it.'); s.calls('window', { do: 'open' });
  const both = ends('open Mail', 2);
  await s.result(); s.says('Done'); s.ends(); await both;
  assert.equal(live.had(from, 'close it'), true, 'heard as one with the sentence before it');
  live.close();
});
test('"close both windows" closes both, also when Google counts one, and no third', async () => {
  for (const [words, closed] of [['close both windows', 2], ['close this window', 1], ['close window two', 1], ['close three windows', 3]]) {
    const { live, did, awake, ends } = call(), s = await awake();
    s.starts(); s.hears(`${words}.`);
    const turn = ends(words);
    for (const window of [7, 8, 9, 10]) { s.calls('window', { do: 'close', window, asked_for: 1 }); await s.result(); }
    s.says('Done'); s.ends(); await turn;
    assert.equal(did.length, closed, words);
    live.close();
  }
});
test('something private that Google did not hear: it says that it stayed here, nothing about the internet', async () => {
  const { live, brain, awake, side } = call();
  await awake();
  const { failed, reply, signIn } = await brain.finish("That's my wifi password", { id: 1, soundOnly: true, on: {} });
  assert.deepEqual([failed, reply, signIn], [true, 'I kept that on this Mac.', null]);
  assert.equal(side.links.at(-1).words, undefined, 'the words went nowhere');
  live.close();
});
