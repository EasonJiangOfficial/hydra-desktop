import test from 'node:test';
import assert from 'node:assert/strict';
import { createFreefallPlanner } from '../freefall-plan.mjs';
import { freefallWorker } from '../freefall.mjs';
import { otherScreenWindow, screenOf } from '../otherscreen.mjs';

const displays = [[0, 0, 1512, 982], [-1920, -100, 1920, 1080]];
const notes = { id: 7, app: 'Notes', bounds: [100, 100, 600, 500] }, mail = { id: 9, app: 'Mail', bounds: [-1500, 50, 900, 700] };
const vault = { id: 8, app: '1Password', bounds: [-1800, 0, 500, 500] };
const mac = ({ windows = [notes, vault, mail], front = notes, screens = displays } = {}) =>
  async (kind) => kind === 'windows' ? { ok: true, displays: screens, windows } : { ok: true, window: front };

test('the words pick the top window of the screen they name, never a password app', async () => {
  for (const words of ['Click Archive on my other screen', 'scroll down on the second monitor', 'press reply on the left display', 'the LEFT-HAND screen']) {
    assert.deepEqual(await otherScreenWindow(words, mac()), { id: 9, app: 'Mail' }, words);
  }
  assert.deepEqual(await otherScreenWindow('click New on the right screen', mac({ front: mail })), { id: 7, app: 'Notes' });
  assert.deepEqual([screenOf(mail, displays), screenOf(notes, displays), screenOf({}, displays)], [1, 2, 0]);
});

test('nothing is brought forward when no screen is named, only one is connected, or it is that screen already', async () => {
  for (const words of ['Click the left side of the screen', 'click the button on the right', 'close this screen', 'the right screen side panel', '']) assert.equal(await otherScreenWindow(words, mac()), null, words);
  assert.equal(await otherScreenWindow('on my other screen', mac({ screens: displays.slice(0, 1) })), null);
  assert.equal(await otherScreenWindow('on the left screen', mac({ front: mail })), null);
  assert.equal(await otherScreenWindow('on my other screen', async () => ({ ok: true, windows: [notes] })), null);
  assert.deepEqual(await otherScreenWindow('on my other screen', mac({ windows: [notes, vault] })), { none: true });
});

const installed = { skip: !process.env.FREEFALL_TEST_HOME, timeout: 40_000 };
async function run(t, { rises = true, hands = mac() } = {}) {
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME), ctl = new AbortController(), did = [];
  t.after(() => { ctl.abort(); worker.close(); });
  let front = 7, pressed = 0;
  const observe = () => ({ matches: async () => true, observe: async () => ({ stamp: `${front}-${pressed}`, app: front === 9 ? 'Mail' : 'Notes', changed: true, target: 'window:' + front,
    text: pressed ? 'Archived' : 'Inbox', images: [], elementIds: [2], controls: [{ id: 2, label: 'Archive', role: 'AXButton' }] }) });
  const stream = async function* ({ system, text }) {
    if (!system.includes('Evaluate each question')) { yield pressed ? 'done "It is archived."\n' : 'press #2\n'; return; }
    yield JSON.stringify({ answers: JSON.parse(text).questions.map((q) => q.type === 'score' ? { name: q.name, score: 0 } : { name: q.name, probability: q.name === 'step_done' ? pressed : 1 }) });
  };
  const plan = createFreefallPlanner({ worker, local: { hands }, home: '/fixture', allowImages: () => false, observe, stream, route: async () => ({ chatgptPlan: true }) });
  const result = await plan({ text: 'Press Archive on my other screen', screen: true, signal: ctl.signal, current: () => true, committed: () => true, final: Promise.resolve(true),
    execute: async (action) => {
      did.push(action.name === 'manage_app' ? action.args : action.args.target);
      if (action.name === 'manage_app') { if (rises) front = 9; return 'Done: switched to Mail.'; }
      pressed = 1;
      return 'In Mail: Clicked.';
    } });
  return { result, did };
}

test('the other screen’s window comes forward first, and only it is pressed', installed, async (t) => {
  const { result, did } = await run(t);
  assert.equal(result.failed, false);
  assert.deepEqual(did, [{ do: 'switch', window: 9 }, 'window:9']);
});

test('a window that does not come forward, or an empty screen, ends it before anything is pressed', installed, async (t) => {
  const stuck = await run(t, { rises: false });
  assert.deepEqual([stuck.result.failed, stuck.did.length], [true, 1]);
  assert.match(stuck.result.reply, /before touching anything/);
  const empty = await run(t, { hands: mac({ windows: [notes] }) });
  assert.deepEqual([empty.result.reply, empty.did], ['There’s no window open on that screen.', []]);
});

test('"the right screen" meaning the correct one is not the right-hand monitor', async () => {
  const hands = async (kind) => kind === 'windows' ? { displays: [[0, 0, 100, 100], [100, 0, 100, 100]], windows: [{ id: 1, app: 'Notes', bounds: [0, 0, 100, 100] }, { id: 2, app: 'Mail', bounds: [100, 0, 100, 100] }] }
    : { window: { id: 1, bounds: [0, 0, 100, 100] } };
  for (const words of ['Is this the right screen for my settings?', 'is this the right screen', 'Am I on the right screen?', 'I think that’s the right monitor', 'find the right screen to change my name']) assert.equal(await otherScreenWindow(words, hands), null, words);
  for (const words of ['press Archive on the right screen', 'what is this on the right screen', 'close the window on my right monitor', 'what is on the right-hand screen']) assert.deepEqual(await otherScreenWindow(words, hands), { id: 2, app: 'Mail' }, words);
});
