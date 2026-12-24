// The rings fly to an open window as soon as this Mac hears its name. They only point.
import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNamedRings, windowNamed } from '../namedrings.mjs';
import { createVoiceBrain } from '../voice-brain.mjs';

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));
const NOTES = { id: 9, app: 'Notes', title: 'List', bounds: [0, 0, 800, 600] }, SAFARI = { id: 7, app: 'Safari', title: 'Inbox', bounds: [5, 0, 900, 700] };
const CHROME = { id: 3, app: 'Google Chrome', title: 'Alpha document', bounds: [9, 0, 700, 700] }, WORD = { id: 4, app: 'Microsoft Word', title: 'Letter', bounds: [1, 1, 700, 700] };
const HYDRA = { id: 5, app: 'Hydra', title: 'Hydra', bounds: [2, 2, 300, 300] };
const SCREEN = { windows: [SAFARI, NOTES, CHROME, WORD, HYDRA], minimized: [{ id: 6, app: 'Mail', title: 'Drafts' }], apps: [{ app: 'Music' }] };

for (const [words, id] of [
  ['Bring up notes', 9], ['Close Safari and open Notes', 9], ['bring Notes next to Safari.', 7], ['Bring up the alpha document', 3], ['Go to Chrome', 3],
  ['把 Safari 放到左边', 7], ['Hydra, close Safari', 7], ['Hey Hydra bring up Hydra', 5],
  ['Hydra, what time is it', null], ['Hey Hydra', null], ['Now make it bigger', null], ['Change the word to blue', null], ['Open Mail', null], ['Play Music', null], ['Take a notebook', null], ['Open Spotify', null], ['', null], [null, null],
]) test(`the window named in ${JSON.stringify(words)}`, () => assert.equal(windowNamed(words, SCREEN, { called: 'Hey Hydra' })?.id ?? null, id));
// Windows named by everyday words: only a sentence about a window or app sends the rings, and a title of one word waits for the model.
const EVERYDAY = { windows: [['Safari', 'Home'], ['Finder', 'Work'], ['Messages', 'Mom'], ['Notes', 'Weather'], ['Music', 'Music'], ['Mail', 'Plan for work']].map(([app, title], i) => ({ id: i + 1, app, title, bounds: [i, 0, 800, 600] })) };
for (const [words, app] of [
  ['Hydra take me home', null], ['what is the plan for the day at work today', null], ['I like this music', null], ['call mom', null], ['Call Mom', null], ['the weather', null], ['I got mail and messages', null], ['my notes are a mess', null],
  ['close music', 'Music'], ['please bring up messages', 'Messages'], ['Put Safari on the left', 'Safari'], ['I meant Safari', 'Safari'], ['open plan for work', 'Mail'],
]) test(`everyday words: ${words}`, () => assert.equal(windowNamed(words, EVERYDAY, { called: 'Hey Hydra' })?.app ?? null, app));
// A language whose requests this Mac can't tell: no name counts by itself, and the model's step sends the rings.
for (const words of ['mets safari à gauche', 'przesuń safari w lewo', 'sett safari til venstre']) test(`falls back to the step: ${words}`, () => assert.equal(windowNamed(words, SCREEN), null));
test('German writes every noun with a capital: that makes none of them a name', () => {
  const screen = { windows: [{ id: 1, app: 'Musik', title: 'Musik', bounds: [0, 0, 5, 5] }] };
  assert.equal(windowNamed('Ich mag Musik', screen, { capitals: false }), null);
  assert.equal(windowNamed('Schließ Musik', screen, { capitals: false }).id, 1);
});
test('two windows of one app: the one nearest the front', () => assert.equal(windowNamed('Close Notes', { windows: [SAFARI, NOTES, { ...NOTES, id: 10 }] }).id, 9));
test('a private title is never matched, the app still is', () => {
  const bank = { id: 1, app: 'Safari', title: 'Log in to Chase bank', url: 'https://chase.com/login', bounds: [0, 0, 5, 5] };
  assert.equal(windowNamed('log in to chase bank', { windows: [bank] }), null);
  assert.equal(windowNamed('close safari', { windows: [bank] }).id, 1);
});
test('no screen known: nothing', () => assert.equal(windowNamed('Close Notes', undefined), null));

function flights(options) {
  const log = [];
  return { log, rings: createNamedRings({ homeMs: 30, lostMs: 90, point: (bounds) => { log.push(bounds.join()); return () => log.push('home'); }, ...options }) };
}
const A = [0, 0, 8, 6], B = [5, 0, 9, 7];
test('nothing follows the sentence: home on their own, not before', async () => {
  const { log, rings } = flights();
  rings.hears(1, A); rings.hears(1, A); rings.ends(1);
  await tick(8); assert.deepEqual(log, ['0,0,8,6']);
  await tick(60); assert.deepEqual(log, ['0,0,8,6', 'home']);
});
test('the step at that very window takes them over: one flight, home when it is done', async () => {
  const { log, rings } = flights();
  rings.hears(1, A);
  const done = rings.step(1, A);
  rings.ends(1); await tick(60);
  assert.deepEqual(log, ['0,0,8,6']);
  done(true); done(true); assert.deepEqual(log, ['0,0,8,6', 'home']);
});
test('a step without a window of its own keeps them where they are', async () => {
  const { log, rings } = flights();
  rings.hears(1, A); const done = rings.step(1, null); rings.ends(1); await tick(60);
  assert.deepEqual(log, ['0,0,8,6']); done(true); assert.equal(log.at(-1), 'home');
});
test('a guess that was dropped gives them back to the name, and after the wait they go home', async () => {
  const { log, rings } = flights();
  rings.hears(1, A); const done = rings.step(1, B);
  assert.deepEqual(log, ['0,0,8,6', '5,0,9,7', 'home']); // the first flight is over: the shell ignores a home under an older number
  done(false); assert.equal(log.at(-2), '0,0,8,6');
  const late = rings.step(1, B); rings.ends(1); await tick(60); late(false);
  assert.equal(log.at(-1), 'home'); const all = log.length; await tick(60); assert.equal(log.length, all);
});
test('they change their mind: the rings follow, and leave when the name is gone', () => {
  const { log, rings } = flights();
  rings.hears(1, A); rings.hears(1, B); rings.hears(1, null);
  assert.deepEqual(log, ['0,0,8,6', '5,0,9,7', 'home', 'home']);
});
test('the next sentence does not take them from what Hydra is doing', () => {
  const { log, rings } = flights();
  const done = rings.step(1, A); rings.hears(2, B); assert.deepEqual(log, ['0,0,8,6']);
  done(true); rings.hears(2, B); assert.equal(log.at(-1), '5,0,9,7');
  rings.drop((id) => id === 1); assert.equal(log.at(-1), '5,0,9,7');
  rings.drop(); assert.equal(log.at(-1), 'home');
});
test('work that takes longer than any wait keeps them there', async () => {
  const { log, rings } = flights({ lostMs: 10 });
  rings.hears(1, A); rings.works(1); await tick(50); assert.deepEqual(log, ['0,0,8,6']);
  rings.ends(1); await tick(80); assert.deepEqual(log, ['0,0,8,6', 'home']);
});
test('a sentence that nobody ends does not keep them out', async () => {
  const { log, rings } = flights({ lostMs: 20 });
  rings.hears(1, A); await tick(60); assert.deepEqual(log, ['0,0,8,6', 'home']);
});
test('nowhere to point: nothing breaks', () => { const rings = createNamedRings({ point: () => null }); rings.hears(1, A); rings.ends(1); rings.step(1, A)(true); rings.drop(); });

// In the whole brain, with a model that says when it is asked.
function brainWith({ says = () => [], route = { provider: 'openai', model: 'm' }, on = () => true, ms = 1 } = {}) {
  const log = [], done = [];
  async function* run(_route, { content, tools, signal }) {
    await tick(ms); signal.throwIfAborted(); yield { type: 'message_start' };
    for (const args of says(content.split('They said: ').at(-1)) ?? []) await tools.find((t) => t.name === 'window').execute(args, { signal });
    yield { type: 'message_start' }; yield { type: 'text_delta', text: '.' }; yield { type: 'agent_done' };
  }
  const tools = [{ name: 'window', description: '', parameters: { parse: (x) => x }, points: ({ id }) => SCREEN.windows.find((w) => w.id === id)?.bounds ?? null, execute: async ({ id }) => { done.push(id); return 'Done.'; } }];
  const brain = createVoiceBrain({ routes: async () => [route], tools, context: async () => ({ text: 'screen', screen: SCREEN }), names: () => ['Notes'], system: '', run, warm() {}, homeMs: 40, settleMs: 5,
    point: (bounds) => { log.push(bounds.join()); return () => log.push('home'); }, named: (text) => windowNamed(text, SCREEN), pointEarly: on });
  return { brain, log, done };
}
test('half a sentence: the rings are there before any model was asked, and nothing was touched', () => {
  const { brain, log, done } = brainWith();
  brain.feed('Bring up notes', true, 1); assert.deepEqual([log, done], [['0,0,800,600'], []]);
  brain.dropTake(1); assert.deepEqual(log, ['0,0,800,600', 'home']);
});
test('words that may not leave this Mac still point: it is this Mac that points', () => {
  const { brain, log } = brainWith();
  brain.feed('Bring up notes', false, 1); assert.deepEqual(log, ['0,0,800,600']); brain.clear(); assert.equal(log.at(-1), 'home');
});
test('a short command said in one go: one flight, then the step, then home', async () => {
  const { brain, log, done } = brainWith({ says: () => [{ id: 9 }] });
  await brain.finish('Close notes', { id: 1 });
  assert.deepEqual([log, done], [['0,0,800,600', 'home'], [9]]);
});
test('a slow model: they wait at the window for the step, in one flight', async () => {
  const { brain, log, done } = brainWith({ ms: 120, says: () => [{ id: 9 }] });
  const over = brain.finish('Close notes', { id: 1 });
  await tick(90); assert.deepEqual([log, done], [['0,0,800,600'], []]);
  await over; assert.deepEqual([log, done], [['0,0,800,600', 'home'], [9]]);
});
test('a slow answer without a step: they wait for it, stay a moment, then home', async () => {
  const { brain, log } = brainWith({ ms: 120 });
  const over = brain.finish('What is in Notes', { id: 1 });
  await tick(90); assert.deepEqual(log, ['0,0,800,600']);
  await over; assert.deepEqual(log, ['0,0,800,600']);
  await tick(90); assert.deepEqual(log, ['0,0,800,600', 'home']);
});
test('Stop: home at once', async () => {
  const { brain, log } = brainWith({ ms: 30 }), stop = new AbortController(), over = brain.finish('Close notes', { id: 1, signal: stop.signal });
  stop.abort(); await over.catch(() => {}); assert.equal(log.at(-1), 'home');
});
// "Point as you speak" off: every way the rings can leave before the sentence is over. The last one, an early act's own hands, is in early.test.mjs.
const OFF = {
  'a name in half a sentence': (brain) => brain.feed('Bring up notes', true, 1),
  'a name in words that stay on this Mac': (brain) => brain.feed('Bring up notes', false, 1),
  'a name before a pause': (brain) => brain.feed('Bring up notes', true, 1, { paused: true, request: true }),
  'the step of a guess': (brain) => brain.feed('Close it', true, 1, { paused: true, request: true }),
  'the step of a guess that more words overtook': async (brain) => { brain.feed('Close it', true, 1, { paused: true, request: true }); await tick(5); brain.feed('Close it and then', true, 1); },
};
for (const [path, speak] of Object.entries(OFF)) {
  test(`off: ${path} leaves them home`, async () => {
    const { brain, log } = brainWith({ on: () => false, says: () => [{ id: 9 }] });
    await speak(brain); await tick(60); assert.deepEqual(log, []);
    brain.dropTake(1);
  });
  test(`on: ${path} sends them`, async () => {
    const { brain, log } = brainWith({ says: () => [{ id: 9 }] });
    await speak(brain); await tick(60); assert.equal(log[0], '0,0,800,600');
    brain.dropTake(1);
  });
}
test('no name found, in any language: the step of the guess sends them', async () => {
  const { brain, log } = brainWith({ says: () => [{ id: 7 }] });
  brain.feed('mets safari à gauche', true, 1, { paused: true, request: true }); assert.deepEqual(log, []);
  await tick(60); assert.deepEqual(log, ['5,0,900,700']);
  brain.dropTake(1);
});
test('off: once the sentence is over, the step of the guess has them, one flight', async () => {
  const { brain, log, done } = brainWith({ on: () => false, says: () => [{ id: 9 }] });
  brain.feed('Close it', true, 1, { paused: true, request: true }); await tick(40); assert.deepEqual(log, []);
  await brain.finish('Close it', { id: 1 }); assert.deepEqual([log, done], [['0,0,800,600', 'home'], [9]]);
});
test('a sentence that was stopped before its turn began: home at once', async () => {
  const { brain, log, done } = brainWith({ says: () => [{ id: 9 }] });
  brain.feed('Close notes', true, 1); assert.deepEqual(log, ['0,0,800,600']);
  await assert.rejects(brain.finish('Close notes', { id: 1, signal: AbortSignal.abort() }));
  assert.deepEqual([log.at(-1), done], ['home', []]);
});
test('switched off in Settings: they stay home until a step', async () => {
  const { brain, log } = brainWith({ on: () => false });
  brain.feed('Bring up notes', true, 1); await brain.finish('Bring up notes', { id: 1 }); assert.deepEqual(log, []);
});
