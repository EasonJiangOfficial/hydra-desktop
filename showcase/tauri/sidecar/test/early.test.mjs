// Hydra acts while they are still speaking, only with what it can put back. The paths come from the model (Early.tla, 2026-12-24).
import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceBrain } from '../voice-brain.mjs';
import { createVoiceTools } from '../voice-tools.mjs';

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));
const NOTES = { id: 9, app: 'Notes', title: 'List', pid: 2, bounds: [0, 0, 800, 600] }, SAFARI = { id: 7, app: 'Safari', title: 'Inbox', pid: 1, bounds: [0, 0, 900, 700] };

/** A Mac that remembers: windows front to back, what is put away, hidden and running, and its settings. */
function mac({ slow = 0, media = 'it is quiet now' } = {}) {
  const at = { shown: [SAFARI, NOTES], minimized: [], hidden: [], running: ['Safari', 'Notes', 'Music'], volume: 60, muted: false, brightness: 50, dark_mode: false, playing: true, tab: 0, tabs: ['Inbox', 'News', 'Weather'], closed: [] }, log = [];
  const front = () => at.shown.find((w) => !at.hidden.includes(w.app));
  const screen = () => { const f = front(); return { displays: 1, front: f && { app: f.app, window: f.id, title: f.title, ...(f.app === 'Safari' ? { tabs: at.tabs.map((title, i) => ({ title, selected: i === at.tab })) } : {}) },
    windows: at.shown.filter((w) => !at.hidden.includes(w.app)).map((w) => ({ ...w })), minimized: at.minimized.map((w) => ({ ...w })), apps: at.running.map((app) => ({ app, hidden: at.hidden.includes(app) })) }; };
  const copy = () => JSON.stringify([at.shown, at.minimized, at.hidden, at.running]);
  const raise = (w) => { at.shown = [w, ...at.shown.filter((x) => x.id !== w.id)]; at.minimized = at.minimized.filter((x) => x.id !== w.id); at.hidden = at.hidden.filter((x) => x !== w.app); };
  const find = (id) => [...at.shown, ...at.minimized].find((w) => w.id === id);
  const manage = async ({ do: what, app, window, layout }) => {
    log.push(`${what} ${layout ?? ''}${app ?? window}`.trim()); await tick(slow);
    const w = window != null ? find(window) : [...at.shown, ...at.minimized].find((x) => x.app === app);
    if (what === 'switch') raise(w);
    else if (what === 'restore') raise(w);
    else if (what === 'minimize') { at.shown = at.shown.filter((x) => x !== w); at.minimized = [...at.minimized, w]; }
    else if (what === 'hide') at.hidden.push(app);
    else if (what === 'close') { at.shown = at.shown.filter((x) => x !== w); at.minimized = at.minimized.filter((x) => x !== w); at.closed.push(w.id); }
    else if (what === 'quit') { at.running = at.running.filter((x) => x !== app); at.shown = at.shown.filter((x) => x.app !== app); at.hidden = at.hidden.filter((x) => x !== app); }
    else if (what === 'arrange') { raise({ ...w, bounds: [0, 0, 450, 700] }); }
    return `Done: ${what}.`;
  };
  const opens = async ({ target }) => {
    log.push(`open ${target}`); await tick(slow);
    const w = at.shown.find((x) => x.app === target) ?? { id: 40, app: target, title: 'New', pid: 4, bounds: [0, 0, 500, 500] };
    if (!at.running.includes(target)) at.running.push(target);
    raise(w); return `Opened ${target}.`;
  };
  const other = (name) => async () => { log.push(name); return 'Done.'; };
  // The real one is hands/place.swift, tested by the helper itself. Here: back when it still is as Hydra left it, and theirs otherwise.
  const looks = new Map();
  const hands = async (kind, json) => {
    if (kind === 'place') {
      const { before, after } = JSON.parse(json); log.push('place'); await tick(slow);
      if (JSON.stringify(looks.get(JSON.stringify(after))) !== JSON.stringify(copy())) { log.push('left as theirs'); return { ok: true }; }
      [at.shown, at.minimized, at.hidden, at.running] = JSON.parse(looks.get(JSON.stringify(before))); return { ok: true };
    }
    if (kind === 'mac') { const o = JSON.parse(json); if (o.get) return { now: { ...at } }; const was = at[o.set]; at[o.set] = o.value; log.push(`${o.set} ${o.value}`); return { is: o.value, was, now: { ...at } }; }
    if (kind === 'media') { log.push(json); if (json === 'play') at.playing = true; else if (media === 'it is quiet now') at.playing = false; return { done: json === 'play' ? 'sound is playing now' : media }; }
    if (kind === 'tab') { const o = JSON.parse(json); if (o.do === 'list') return { tabs: at.tabs.map((title, i) => ({ title, selected: i === at.tab })) }; log.push(`tab ${o.title}`); at.tab = o.index - 1; return { done: `tab “${o.title}” is in front` }; }
    return {};
  };
  const look = async () => { const s = screen(); looks.set(JSON.stringify(s), copy()); return s; };
  const asked = [];
  const tools = createVoiceTools({ tool: (name) => ({ execute: { manage_app: manage, open: opens }[name] ?? other(name) }), hands, look, latest: screen, show: () => ({ execute: other('show') }), allowed: () => true,
    confirm: async (question) => { asked.push(question); return false; }, hydra: { state: () => ({}), apply: other('hydra') }, apps: () => ['Safari', 'Notes', 'Music', 'Spotify', 'Google Chrome', '1Password'], lookup: async () => [{ address: '93.184.216.34' }], stillMs: 1 });
  return { at, log, asked, tools, look, copy, raise };
}
/** says: what the model asks for, by the words it was given. ms: how long it thinks. */
function rig(says, { ms = 5, line = () => '.', route = { provider: 'openai', model: 'm' }, ...options } = {}) {
  const m = mac(options), calls = [];
  async function* run(_route, { text, content, tools, signal }) {
    const words = content.split('They said: ').at(-1); calls.push(words);
    await tick(typeof ms === 'function' ? ms(words) : ms); signal.throwIfAborted();
    yield { type: 'message_start' };
    for (const [name, args] of says(words) ?? []) await tools.find((t) => t.name === name).execute(args, { signal }).catch((error) => { if (signal.aborted) throw error; });
    yield { type: 'message_start' }; yield { type: 'text_delta', text: line(words) }; yield { type: 'agent_done' };
  }
  const logged = [], rings = [];
  const point = (bounds) => { rings.push(bounds.join()); return () => rings.push('home'); };
  const brain = createVoiceBrain({ routes: async () => [route], tools: m.tools, context: async () => ({ text: 'screen', screen: await m.look() }), names: () => ['Spotify', 'Notes', 'Safari', 'Music', 'News', 'Weather'], system: '', run, warm() {}, point, settleMs: 5, log: (what, data) => logged.push([what, data]) });
  // Without a given wait: until nothing more happens, however busy this Mac is.
  const quiet = async () => { for (let seen = -1, same = 0, i = 0; same < 3 && i < 200; i++) { await tick(15); const now = calls.length ? calls.length + m.log.length : -i; same = now === seen ? same + 1 : 0; seen = now; if (!calls.length && i > 20) return; } };
  const half = async (text, id = 1, wait = null) => { brain.feed(text, true, id, { paused: true, request: true }); await (wait == null ? quiet() : tick(wait)); };
  const whole = (text, more = {}) => brain.finish(text, { id: 1, on: {}, ...more });
  return { ...m, brain, calls, logged, rings, half, whole };
}
const open = (app) => ['open', { target: app }];
const naming = (words) => (/never mind/i.test(words) ? [] : /notes/i.test(words) ? [open('Notes')] : /spotify/i.test(words) ? [open('Spotify')] : []);

test('an app is in front before the sentence is over, and opened once', async () => {
  const r = rig(naming);
  await r.half('Open Spotify');
  assert.deepEqual(r.log, ['open Spotify']);
  const steps = [], done = await r.whole('Open Spotify', { on: { step: (s) => steps.push(s.name) } });
  assert.deepEqual([r.log, done.steps.map((s) => s.ok), steps], [['open Spotify'], [true], ['open']], 'kept, not done again, and told as a step');
});
test('the sentence goes on and asks for the same: it stands, and nothing flickers', async () => {
  const r = rig(naming);
  await r.half('Open Spotify'); await r.half('Open Spotify for me');
  await r.whole('Open Spotify for me please');
  assert.deepEqual(r.log, ['open Spotify']);
});
test('the sentence turns: the first is put back and the right one is there', async () => {
  const r = rig(naming);
  await r.half('Open Spotify'); await r.whole('Open Spotify no Notes');
  assert.deepEqual(r.log, ['open Spotify', 'place', 'open Notes']);
  assert.equal(r.at.shown[0].app, 'Notes'); assert.ok(!r.at.running.includes('Spotify'));
});
for (const [how, end] of [['never mind', (r) => r.whole('Open Spotify never mind')], ['no words after all', (r) => r.brain.dropTake()], ['another person', (r) => r.brain.clear()],
  ['Stop as the sentence ends', (r) => { const stop = new AbortController(); const done = r.whole('Open Spotify and Notes', { signal: stop.signal }); stop.abort(); return done; }]]) {
  test(`${how}: everything is as it was`, async () => {
    const r = rig(naming, { ms: (words) => (/ and /.test(words) ? 30 : 5) }), was = r.copy();
    await r.half('Open Spotify'); assert.notEqual(r.copy(), was);
    await end(r); await tick(20);
    assert.equal(r.copy(), was);
  });
}
test('a guess that is answered when the sentence is long over does nothing', async () => {
  const r = rig(naming, { ms: (words) => (words === 'Open Spotify' ? 40 : 5) });
  await r.half('Open Spotify', 1, 5); await r.half('Open Spotify no', 1, 5);
  await r.whole('Open Spotify no Notes'); await tick(60);
  assert.deepEqual(r.log, ['open Notes']);
});
test('the sentence ends while the early step is still running: it is finished, then put back', async () => {
  const r = rig(naming, { slow: 30 });
  await r.half('Open Spotify', 1, 20); assert.deepEqual(r.log, ['open Spotify']);
  await r.whole('Open Spotify no Notes');
  assert.deepEqual(r.log, ['open Spotify', 'place', 'open Notes']);
});
test('two early steps, one after the other: only the last stands', async () => {
  const r = rig(naming);
  await r.half('Open Spotify'); await r.half('Open Spotify no Notes'); 
  assert.deepEqual(r.log, ['open Spotify', 'place', 'open Notes']);
  await r.whole('Open Spotify no Notes'); assert.equal(r.log.length, 3);
});
test('what the person moved since is theirs', async () => {
  const r = rig(naming);
  await r.half('Open Spotify'); r.raise(NOTES);
  await r.whole('Open Spotify never mind');
  assert.deepEqual([r.log.at(-1), r.at.shown[0].app], ['left as theirs', 'Notes']);
});
test('"close it" is the window they saw, put away at once and closed at the end', async () => {
  const r = rig(() => [['window', { do: 'close', window: 'this' }]]);
  await r.half('Close it');
  assert.deepEqual([r.log, r.at.closed, r.at.shown.map((w) => w.id)], [['minimize 7'], [], [9]]);
  await r.whole('Close it');
  assert.deepEqual([r.log, r.at.closed], [['minimize 7', 'close 7'], [7]]);
  const no = rig((words) => (/no/.test(words) ? [] : [['window', { do: 'close', window: 'this' }]])), was = no.copy();
  await no.half('Close it'); await no.whole('Close it no');
  assert.deepEqual([no.copy(), no.at.closed], [was, []]);
});

const EARLY = { // each tool: what it does, and what must be the same again after the way back
  'switch to an app': [['app', { do: 'switch', name: 'Notes' }]], 'hide an app': [['app', { do: 'hide', name: 'Safari' }]], 'quit an app': [['app', { do: 'quit', name: 'Safari' }]],
  'bring a window forward': [['window', { do: 'focus', window: 9 }]], 'minimize a window': [['window', { do: 'minimize', window: 'this' }]], 'put a window left': [['window', { do: 'left_half', window: 'Notes' }]],
  'switch the tab': [['tab', { do: 'switch', tab: 'Weather' }]], 'volume down': [['mac', { setting: 'volume', change: -10 }]], mute: [['mac', { setting: 'muted', on: true }]],
  brightness: [['mac', { setting: 'brightness', level: 80 }]], 'dark mode': [['mac', { setting: 'dark_mode', on: true }]], pause: [['media', { do: 'pause' }]],
};
for (const [name, call] of Object.entries(EARLY)) {
  test(`${name}: early, and back exactly as it was`, async () => {
    const r = rig((words) => (/no/.test(words) ? [] : call)), was = JSON.stringify(r.at);
    await r.half('Do it'); assert.notEqual(JSON.stringify(r.at), was, 'it happened early');
    await r.whole('Do it no'); assert.equal(JSON.stringify(r.at), was);
    const kept = rig(() => call); await kept.half('Do it'); const n = kept.log.length; await kept.whole('Do it');
    assert.equal(kept.log.length, n + (name === 'quit an app' ? 1 : 0), 'kept, never done twice');
  });
}
test('a setting or a tab the person changed since is theirs', async () => {
  const r = rig((words) => (/no/.test(words) ? [] : [['mac', { setting: 'volume', change: -10 }]]));
  await r.half('Quieter'); r.at.volume = 20; await r.whole('Quieter no'); assert.equal(r.at.volume, 20);
  const t = rig((words) => (/no/.test(words) ? [] : [['tab', { do: 'switch', tab: 'Weather' }]]));
  await t.half('Weather'); t.at.tab = 1; await t.whole('Weather no'); assert.equal(t.at.tab, 1);
});
test('a pause that found nothing playing starts nothing', async () => {
  const r = rig((words) => (/no/.test(words) ? [] : [['media', { do: 'pause' }]]), { media: 'nothing was playing, so nothing was pressed' });
  await r.half('Pause'); await r.whole('Pause no'); assert.deepEqual(r.log, ['pause']);
});

/** Everything Hydra's voice can do, and what may never happen before the sentence is over. A new tool belongs here until someone decides. */
const NEVER = [
  ['open', { target: 'https://example.org' }], ['open', { target: '~/Documents/a.pdf' }], ['open', { target: '1Password' }], ['open', { target: 'Notes', in_app: 'Safari' }], ['app', { do: 'force_quit', name: 'Safari' }],
  ['window', { do: 'full_screen' }], ['window', { do: 'cancel_question' }], ['window', { do: 'close', window: 99 }], ['tab', { do: 'close', tab: 'this' }], ['tab', { do: 'new' }], ['tab', { do: 'reload' }], ['menu', { path: ['File', 'New'] }], ['read', {}], ['search_web', { query: 'x' }],
  ['press', { steps: [{ do: 'click_text', text: 'Pay' }] }], ['press', { steps: [{ do: 'type', text: 'hi' }] }], ['edit', { do: 'undo' }], ['edit', { do: 'enter' }],
  ['mac', { setting: 'volume', change: 20 }], ['mac', { setting: 'volume', level: 90 }], ['mac', { setting: 'muted', on: false }], ['mac', { setting: 'wifi', on: false }], ['mac', { setting: 'microphone_muted', on: true }], ['mac', { setting: 'output', name: 'TV' }], ['mac', { setting: 'volume' }],
  ['media', { do: 'play' }], ['media', { do: 'next' }], ['menu_bar', { open: 'Control Center', press: ['Focus'] }], ['mac_settings', { page: 'Displays' }], ['hydra_setting', { name: 'Mute', value: 'on' }], ['hydra_page', { page: 'Money' }],
];
test('nothing else is ever early, and every tool has been decided on', async () => {
  const names = mac().tools.map((t) => t.name), decided = new Set([...NEVER, ...Object.values(EARLY).flat()].map(([name]) => name));
  assert.deepEqual(names.filter((name) => !decided.has(name)), []);
  for (const [name, args] of NEVER) {
    const r = rig(() => [[name, args]]), was = JSON.stringify(r.at);
    await r.half('Pay or send or delete', 1, 20);
    assert.equal(r.calls.length, 1, 'it was thought about');
    assert.deepEqual([r.log, r.asked, JSON.stringify(r.at)], [[], [], was], `${name} ${JSON.stringify(args)}`);
    r.brain.dropTake();
  }
});
test('while they go on talking the first guess is let finish, and at most four calls go out', async () => {
  const r = rig(naming, { ms: 30 });
  r.brain.feed('Open Spotify', true, 1); await tick(12);
  r.brain.feed('Open Spotify and', true, 1); await tick(50);
  assert.deepEqual(r.log, ['open Spotify'], 'it landed in the middle of the sentence');
  for (const more of ['a', 'b', 'c', 'd', 'e', 'f']) await r.half(`Open Spotify ${more}`, 1, 10);
  assert.ok(r.calls.length <= 4, `${r.calls.length}`);
  await r.whole('Open Spotify f'); assert.deepEqual(r.log, ['open Spotify']);
});

test('a sentence costs four calls at most, however slowly it is said, and its last name still gets one', async () => {
  const r = rig(naming), words = 'Open Safari or maybe Music or News or Weather no open Spotify'.split(' ');
  for (let i = 1; i <= words.length; i++) await r.half(words.slice(0, i).join(' '), 1, 30);
  await r.whole('Open Spotify after all this');
  assert.ok(r.calls.length <= 4, `${r.calls.length} calls`);
});
test('one word alone waits until the voice rests', async () => {
  const r = rig(naming);
  r.brain.feed('Close', true, 1); await tick(150);
  assert.equal(r.calls.length, 0);
  r.brain.feed('Close this', true, 1); await tick(150);
  assert.equal(r.calls.length, 1);
});

// What happens is seen, so it is not told as well.
const NOTHING_LEFT = { then_answer: false };
async function said(words, says, line, options) {
  const heard = [], r = rig(says, { line: () => line, ...options }), result = await r.whole(words, { on: { text: (t) => heard.push(t) } });
  return { heard: heard.join(''), silent: result.silent, steps: result.steps, log: r.log };
}
test('a finished control says nothing when it can be seen', async () => {
  const r = await said('Open Spotify', () => [['open', { target: 'Spotify', ...NOTHING_LEFT }]], 'Done, Spotify is open now.');
  assert.deepEqual([r.heard, r.silent, r.log], ['', true, ['open Spotify']]);
  assert.deepEqual(r.steps[0].args, { target: 'Spotify' }, 'its own answer is no part of the step');
});
for (const [name, words, says, line] of [
  ['an answer they asked for too', 'Open Spotify, and what is two plus two', [['open', { target: 'Spotify', then_answer: true }]], 'Four.'],
  ['a model that does not say', 'Open Spotify', [['open', { target: 'Spotify' }]], 'Four.'],
  ['a question', 'Open Spotify and the list', [['open', { target: 'Spotify', ...NOTHING_LEFT }]], 'Which list do you mean?'],
  ['a question in Chinese', 'Open Spotify and the list', [['open', { target: 'Spotify', ...NOTHING_LEFT }]], '哪个列表？'],
  ['a failure', 'Close the calculator', [['window', { do: 'close', window: 'Calculator', ...NOTHING_LEFT }]], 'There is no calculator open.'],
  ['one of two that failed', 'Open Spotify and close the calculator', [['open', { target: 'Spotify', ...NOTHING_LEFT }], ['window', { do: 'close', window: 'Calculator', ...NOTHING_LEFT }]], 'There is no calculator open.'],
  ['what the Mac was asked', 'How loud is it', [['mac', { setting: 'volume', ...NOTHING_LEFT }]], 'It is at 60 percent.'],
]) test(`${name}: still said`, async () => assert.equal((await said(words, () => says, line)).heard, line));

test('the rings are at the window before it moves, wait for the end of the sentence, and go home once', async () => {
  const r = rig(() => [['window', { do: 'minimize', window: 'Notes' }]]);
  await r.half('Minimize Notes');
  assert.deepEqual([r.rings, r.log], [['0,0,800,600'], ['minimize 9']]);
  await r.whole('Minimize Notes');
  assert.deepEqual(r.rings, ['0,0,800,600', 'home']);
});
test('the rings go where the last guess points, and home when it was nothing', async () => {
  const r = rig((words) => (/never/.test(words) ? [] : [['app', { do: 'quit', name: /Safari/.test(words) ? 'Safari' : 'Notes' }]]));
  await r.half('Quit Notes'); await r.half('Quit Notes no Safari');
  assert.deepEqual(r.rings.filter((x) => x !== 'home'), ['0,0,800,600', '0,0,900,700']);
  await r.whole('Quit Notes no Safari never mind');
  assert.equal(r.rings.filter((x) => x === 'home').length, 2); assert.equal(r.rings.at(-1), 'home');
});
test('nothing on the screen to point at: the rings stay home', async () => {
  const r = rig(naming);
  await r.whole('Open Spotify');
  assert.deepEqual(r.rings, []);
});
