import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createScreenWatch, screenText, shownTitle } from '../voice-context.mjs';
import { createVoiceTools } from '../voice-tools.mjs';

const inbox = { app: 'Safari', window: 7, title: 'Inbox', url: 'https://example.org/', tabs: [{ title: 'Inbox', selected: true }, { title: 'News', selected: false }] };
const desk = { displays: 1, front: inbox, windows: [{ id: 7, app: 'Safari', title: 'Inbox' }, { id: 9, app: 'Notes', title: 'List' }], minimized: [{ id: 12, app: 'TextEdit', title: 'Draft' }], apps: [] };
const ctx = () => ({ signal: new AbortController().signal });

function rig({ screen = desk, answers = {}, yes = false, allowed = true } = {}) {
  const did = [], asked = [];
  const tools = createVoiceTools({
    tool: (name) => ({ execute: async (args, context) => { did.push([name, args, !!context.saidIt]); return answers[name] ?? 'Done: it is done.'; } }),
    hands: async (kind, json) => { did.push([kind, kind === 'media-key' ? json : JSON.parse(json)]); const a = answers[kind]; return typeof a === 'function' ? a(JSON.parse(json)) : a ?? { ok: true, done: 'it is done', front: 'List' }; },
    look: async () => screen, latest: () => screen, show: () => ({ execute: async (args) => { did.push(['show', args]); return 'Shown.'; } }),
    confirm: async (question, _ctx, kind) => { asked.push([question, kind]); return yes; }, allowed: () => allowed, runCommand: async (_, [, script]) => { did.push(['osascript', script]); return '55'; },
  });
  return { did, asked, call: (name, args) => tools.find((t) => t.name === name).execute(args, ctx()) };
}

test('a window with no number is the one in front, and the plain words of the Mac come back', async () => {
  const { did, asked, call } = rig({ answers: { manage_app: 'Done: the Safari window “Inbox” is gone.' } });
  assert.equal(await call('window', { do: 'close' }), 'the Safari window “Inbox” is gone.');
  await call('window', { do: 'left_half', window: 9 });
  await call('window', { do: 'full_screen' });
  await call('window', { do: 'restore', window: 12 });
  assert.deepEqual(did.map(([, args]) => args), [{ do: 'close', window: 7 }, { do: 'arrange', layout: 'left', window: 9 }, { do: 'fullscreen', window: 7 }, { do: 'restore', window: 12 }]);
  assert.ok(did.every(([, , said]) => said), 'they just said it, so nothing asks');
  assert.deepEqual(asked, []);
});

test("an app's own question is said and waits, and is not answered for the person", async () => {
  const asking = { text: 'Save changes?', buttons: ['Save', "Don't Save", 'Cancel'] };
  const { call } = rig({ answers: { manage_app: { app: 'Notes', asking }, tab: { ok: false, asking } } });
  for (const line of [await call('window', { do: 'close' }), await call('app', { do: 'quit', name: 'Notes' }), await call('tab', { do: 'close' })]) assert.match(line, /^WAITING: .*Save changes\?.*wait for the answer/);
});

test('a tab is named by its number and by the title it had in the list', async () => {
  const { did, call } = rig();
  await call('tab', { do: 'switch', tab: 2 });
  assert.deepEqual(did, [['tab', { do: 'switch', window: 7, index: 2, title: 'News' }]]);
  await assert.rejects(call('tab', { do: 'switch' }), /Which tab/);
  await assert.rejects(call('tab', { do: 'close', window: 9 }), /not a browser/);
  await assert.rejects(call('tab', { do: 'close', window: 99 }), /isn't open any more/);
});

test('the tabs that changed between the look and the press stop it', async () => {
  const { call } = rig({ answers: { tab: ({ title }) => { throw new Error(`The tabs changed. Tab 2 is “Bank” now, not ${title}, so nothing was done.`); } } });
  await assert.rejects(call('tab', { do: 'close', tab: 2 }), /nothing was done/);
});

test('a menu item that deletes, sends or pays asks, and so does everything in the Apple menu', async () => {
  for (const path of [['File', 'Move to Trash'], ['Message', 'Send'], ['Apple', 'Sleep'], ['Shop', 'Pay now']]) {
    const { did, asked, call } = rig();
    await assert.rejects(call('menu', { path }), /said no/, path.join(' > '));
    assert.deepEqual([did, asked.length], [[], 1]);
  }
  const { did, asked, call } = rig({ yes: true });
  await call('menu', { path: ['File', 'Move to Trash'] });
  await call('menu', { path: ['File', 'New'] });
  assert.deepEqual(did.map(([, args]) => args.confirmed), [true, undefined]);
  assert.equal(asked.length, 1);
  const helper = rig({ answers: { menu: ({ confirmed }) => (confirmed ? { ok: true, done: 'x' } : { ok: false, needsConfirm: true }) } });
  await assert.rejects(helper.call('menu', { path: ['Edit', 'Zzz'] }), /said no/, 'the helper can stop it too');
  await assert.rejects(rig().call('menu', { app: '1Password', path: ['File', 'New'] }), /password manager/);
});

test('with acting turned off nothing on the Mac is touched', async () => {
  const { did, call } = rig({ allowed: false });
  for (const [name, args] of [['open', { target: 'Notes' }], ['app', { do: 'quit', name: 'Notes' }], ['window', { do: 'close' }], ['tab', { do: 'new' }], ['menu', { path: ['File', 'New'] }], ['press', { steps: [{ do: 'key', key: 'return' }] }], ['media', { do: 'pause' }]]) {
    await assert.rejects(call(name, args), /turned off/, name);
  }
  assert.deepEqual(did, []);
});

test('the volume is set from where it was and read back, and a media key claims no more than a press', async () => {
  const { did, call } = rig({ answers: { 'media-key': { ok: true, done: 'pressed the next key' } } });
  assert.equal(await call('media', { do: 'volume', change: -10 }), 'the volume is 55 percent, it was 55.');
  assert.ok(did.some(([, script]) => script === 'set volume output volume 45'));
  assert.match(await call('media', { do: 'next' }), /pressed the next key.*don't claim more/);
});

test("Hydra's pages open by name", async () => {
  const { did, call } = rig();
  assert.equal(await call('hydra_page', { page: 'Budgets' }), 'Hydra shows Budgets.');
  assert.deepEqual(did, [['show', { kind: 'navigate', href: '/money/budgets' }]]);
});

test('the screen lines name every window, and never what a vault, a bank or a sign-in page shows', () => {
  const text = screenText({ displays: 2, front: { ...inbox, url: 'https://example.org/a?access_token=abc', asking: null }, windows: [{ id: 7, app: 'Safari', title: 'Inbox', screen: 1 }, { id: 3, app: '1Password', title: 'Chase login', screen: 2 }], minimized: [{ id: 12, app: 'TextEdit', title: 'Draft' }], apps: [{ app: 'Music', hidden: false }] });
  assert.match(text, /In front: Safari, window 7 "Inbox", at example\.org\/a\n/);
  assert.match(text, /Its tabs: 1 "Inbox" \(this one\), 2 "News"/);
  assert.match(text, /3 1Password "\(private window\)", display 2/);
  assert.match(text, /Minimized: 12 TextEdit "Draft"/);
  assert.match(text, /no window showing: Music/);
  assert.doesNotMatch(text, /abc|Chase login/);
  assert.equal(shownTitle({ app: 'Safari', title: 'Sign in to GitHub' }), '(private window)');
  assert.match(screenText(null), /Use read to look/);
});

test('the watch answers a look with what is there now, survives a slow or dead helper, and ends with the call', async () => {
  const children = [];
  const watch = createScreenWatch({ command: 'hands', waitMs: 20, launch: () => { const c = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() }); children.push(c); return c; } });
  const first = watch.refresh();
  children[0].stdout.write('{"front":{"app":"Old"}}\nnot json\n{"asked":1,"front":{"app":"Notes"}}\n');
  assert.equal((await first).front.app, 'Notes');
  assert.equal((await watch.refresh()).front.app, 'Notes', 'a slow helper: what was last known');
  children[0].emit('exit', 1);
  assert.equal(watch.latest, null);
  const again = watch.soon();
  assert.equal(children.length, 2, 'a dead helper is started again');
  children[1].stdout.write('{"asked":3,"front":{"app":"Mail"}}\n');
  assert.equal((await again).front.app, 'Mail');
  watch.stop();
  assert.equal(children[1].stdin.writableEnded, true);
});
