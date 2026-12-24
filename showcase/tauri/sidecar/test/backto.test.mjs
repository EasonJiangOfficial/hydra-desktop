// Sentences that come back to something ("then back to Mail"), on a pretend desktop: the voice's real brain and tools, once with
// Google's real client against a stand-in Google and once with a stand-in for the model on this Mac. Every step says where it landed.
import './ownhome.mjs';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { realTools } from './realtools.mjs';
import { createGeminiLive } from '../gemini-live.mjs';
import { createVoiceBrain } from '../voice-brain.mjs';
import { createVoiceTools } from '../voice-tools.mjs';
import { google } from './fakegoogle.mjs';

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));

function desktop({ stuck = [], thief } = {}) {
  let next = 20;
  const did = [], page = (title, url) => ({ title, url });
  const win = (id, app, title) => ({ id, app, title });
  let order = [{ ...win(1, 'Safari', 'News'), at: 0, pages: [page('News', 'https://news.example.org/'), page('Weather', 'https://weather.example.org/'), page('Bread', 'https://bread.example.org/')] },
    win(2, 'Mail', 'New Message'), win(3, 'Notes', 'Diary'), win(4, 'Calendar', 'December'), win(5, 'Music', 'Songs')];
  const front = () => order[0], up = (w) => { if (w && !stuck.includes(w.app)) order = [w, ...order.filter((x) => x !== w)]; };
  const seen = (w) => ({ ...win(w.id, w.app, w.pages ? w.pages[w.at].title : w.title), window: w.id, ...(w.pages ? { url: w.pages[w.at].url, tabs: w.pages.map((p, i) => ({ title: p.title, selected: i === w.at })) } : {}) });
  const shot = () => ({ displays: 1, front: order.length ? seen(front()) : null, windows: order.map(seen), minimized: [], apps: [] });
  const app = (name) => order.find((w) => w.app.toLowerCase() === String(name).toLowerCase()), byId = (id) => order.find((w) => w.id === id);
  const acts = {
    manage_app: ({ do: what, app: name, window }) => {
      const w = window != null ? byId(window) : app(name);
      if (!w) throw new Error(`${name} isn't open.`);
      did.push(what === 'arrange' ? `${w.app} arranged` : `${what} ${w.app}`);
      if (what === 'switch') up(w);
      if (thief && what === 'switch') { up(app(thief)); thief = null; }
      if (what === 'close' || what === 'quit') order = order.filter((x) => x !== w);
      return `Done: ${what} ${w.app}.`;
    },
    act_in_app: ({ target, steps }) => {
      const w = target.startsWith('window:') ? byId(Number(target.slice(7))) : app(target);
      for (const s of steps) did.push(`${s.do === 'scroll' ? `scroll ${s.direction}` : s.text ?? s.key} in ${w.app}`);
      return 'Done.';
    },
    open: ({ target }) => {
      did.push(`open ${target}`);
      if (/\./.test(target)) { const w = app('Safari'); w.pages.push(page(target, `https://${target.replace(/^https:\/\//, '')}/`)); w.at = w.pages.length - 1; up(w); } else { if (!app(target)) order.push(win(next++, target, target)); up(app(target)); }
      return `Opened ${target}.`;
    },
  };
  const hands = async (kind, arg) => {
    if (kind === 'resolve') return { ok: true, ...(app(arg.slice(4)) ? { running: app(arg.slice(4)).app } : {}) };
    if (kind === 'media') { did.push(arg); return { ok: true, done: arg }; }
    const a = JSON.parse(arg);
    if (kind === 'mac') { if (a.get) return { ok: true, now: { volume: 50, muted: false, dark_mode: false } }; did.push(`${a.set} ${a.value}`); return { ok: true, was: 50, is: a.value, now: { volume: a.value, muted: false } }; }
    if (kind === 'menu') { if (!a.look) did.push(`${a.path.at(-1)} in ${byId(a.window).app}`); return { ok: true, done: `chose ${a.path.at(-1)}`, front: '' }; }
    const w = byId(a.window);
    if (a.do === 'switch') w.at = a.index - 1;
    if (a.do === 'close') { w.pages.splice(a.index != null ? a.index - 1 : w.at, 1); w.at = 0; }
    if (a.do !== 'list') { did.push(`${a.do} ${a.title ?? 'tab'}`); up(w); }
    return { ok: true, done: `${a.do} ${a.title ?? ''}`, tabs: w.pages.map((p, i) => ({ title: p.title, selected: i === w.at })) };
  };
  return { did, shot, tools: createVoiceTools({ lookup: async () => [], ...realTools({ answer: async (name, args) => acts[name](args), helper: hands }), look: async () => { await tick(1); return shot(); }, latest: shot, show: () => ({ execute: async ({ href }) => { did.push(`page ${href}`); return 'Shown.'; } }), confirm: async () => true, allowed: () => true, hydra: { state: () => ({}), apply() {} } }) };
}

/** Says one sentence with the model making these calls, one after the other: gives what happened on the desktop, and each answer. */
const MODELS = {
  async Google(mac, text, calls) {
    const side = google(), live = createGeminiLive({ key: async () => 'k', WebSocketImpl: side.Socket, quietMs: 40, hearMs: 120, listening: () => true, onSpeech() {}, onAnswer() {} });
    const brain = createVoiceBrain({ routes: async () => [{ provider: 'gemini-live', model: 'm', live }], tools: mac.tools, context: async () => ({ text: 'screen', screen: mac.shot() }), system: '', run: (route, request) => route.live.turn(request) });
    brain.ready();
    while (!side.links.at(-1)?.frames) { live.hear('AAAA'); live.speaks?.(); await tick(1); } // until the line is open
    const s = side.links.at(-1);
    s.starts(); s.hears(text);
    const call = ([name, args, asked]) => s.calls(name, { ...args, ...(mac.tools.find((t) => t.name === name).several ? { asked_for: asked ?? 1 } : {}) });
    brain.feed(text, true, 1);
    const turn = brain.finish(text, { id: 1, on: {} });
    call(calls[0]);
    await s.result();
    for (const next of calls.slice(1)) { call(next); await s.result(); }
    s.says('Done'); s.ends();
    await turn;
    live.close();
    return s.results.map((r) => JSON.stringify(r));
  },
  async 'this Mac'(mac, text, calls) {
    const said = [];
    const brain = createVoiceBrain({ routes: async () => [{ provider: 'local', model: 'm' }], tools: mac.tools, context: async () => ({ text: 'screen', screen: mac.shot() }), system: '', warm() {}, settleMs: 5, run: async function* (_route, { tools, signal }) {
      for (const [name, args] of calls) {
        yield { type: 'message_start' };
        const tool = tools.find((t) => t.name === name);
        said.push(await Promise.resolve().then(() => tool.execute(tool.parameters.parse(args), { signal })).then(String, (e) => `Error: ${e.message}`));
      }
      yield { type: 'text_delta', text: 'Done.' };
      yield { type: 'agent_done' };
    } });
    await brain.finish(text, { id: 1, signal: new AbortController().signal, on: {} });
    return said;
  },
};

const app = (name) => ['app', { do: 'switch', name }], open = (target) => ['open', { target }], media = (what, asked) => ['media', { do: what }, asked];
const tab = (name) => ['tab', { do: 'switch', tab: name }], look = (window) => ['window', { do: 'focus', window }];
const type = (text, asked) => ['press', { steps: [{ do: 'type', text }] }, asked], down = ['press', { steps: [{ do: 'scroll', direction: 'down' }] }];
const enter = ['press', { steps: [{ do: 'key', key: 'return' }] }], send = (text) => ['press', { steps: [{ do: 'type', text }, { do: 'key', key: 'return' }] }];
const volume = (level) => ['mac', { setting: 'volume', level }], M = 'switch Mail', N = 'switch Notes', C = 'switch Calendar';
const press = (key, times) => ['press', { steps: [{ do: 'key', key, ...(times ? { times } : {}) }] }];
const SENTENCES = [
  ['Open Mail, then Notes, then back to Mail and type hello.', [app('Mail'), app('Notes'), app('Mail'), type('hello')], [M, N, M, 'hello in Mail']],
  ['Go to Mail, check Notes, go back and type hello.', [app('Mail'), app('Notes'), app('Mail'), type('hello')], [M, N, M, 'hello in Mail']],
  ['Open Mail, then Calendar, then Mail again.', [open('Mail'), open('Calendar'), open('Mail')], ['open Mail', 'open Calendar', 'open Mail']],
  ['Open Notes, show me Mail, then back to Notes and type milk.', [open('Notes'), app('Mail'), open('Notes'), type('milk')], ['open Notes', M, 'open Notes', 'milk in Notes']],
  ['Pause, next song, then pause again.', [media('pause'), media('next'), media('pause')], ['pause', 'next', 'pause']],
  ['Play, then pause, then play.', [media('play'), media('pause'), media('play')], ['play', 'pause', 'play']],
  ['Next, back one, then next again.', [media('next', 2), media('previous'), media('next', 2)], ['next', 'previous', 'next']],
  ['Go to the weather tab, then bread, then back to weather.', [tab('Weather'), tab('Bread'), tab('Weather')], ['switch Weather', 'switch Bread', 'switch Weather']],
  ['Weather tab, then Notes, then the weather tab again.', [tab('Weather'), app('Notes'), tab('Weather')], ['switch Weather', N, 'switch Weather']],
  ['Bring up the Mail window, then Notes, then the Mail window again and type yes.', [look('Mail'), look('Notes'), look('Mail'), type('yes')], [M, N, M, 'yes in Mail']],
  ['Type hello in Mail, go to Notes and type hello there too.', [app('Mail'), type('hello', 2), app('Notes'), type('hello', 2)], [M, 'hello in Mail', N, 'hello in Notes']],
  ['Type thanks in Notes and in Mail.', [app('Notes'), type('thanks'), app('Mail'), type('thanks')], [N, 'thanks in Notes', M, 'thanks in Mail']],
  ['Copy this and paste it into Notes and Mail.', [press('cmd+c'), app('Notes'), press('cmd+v'), app('Mail'), press('cmd+v')], ['cmd+c in Safari', N, 'cmd+v in Notes', M, 'cmd+v in Mail']],
  ['Press backspace three times.', [press('delete', 3)], ['delete in Safari', 'delete in Safari', 'delete in Safari']],
  ['Undo that twice.', [press('cmd+z'), press('cmd+z'), press('cmd+z', 2)], ['cmd+z in Safari', 'cmd+z in Safari']],
  ['Go to Mail and type one, go to Notes and type two, then back to Mail and type three.', [app('Mail'), type('one'), app('Notes'), type('two'), app('Mail'), type('three')], [M, 'one in Mail', N, 'two in Notes', M, 'three in Mail']],
  ['Go to Mail and type hello, look at Notes, go back to Mail and type hello again.', [app('Mail'), type('hello', 2), app('Notes'), app('Mail'), type('hello', 2)], [M, 'hello in Mail', N, M, 'hello in Mail']],
  ['Mail, Notes, Calendar, then back to Notes, then back to Mail.', [app('Mail'), app('Notes'), app('Calendar'), app('Notes'), app('Mail')], [M, N, C, N, M]],
  ['Mail, then Notes, then Mail, then Calendar, then Mail once more and type done.', [app('Mail'), app('Notes'), app('Mail'), app('Calendar'), app('Mail'), type('done')], [M, N, M, C, M, 'done in Mail']],
  ['Volume to thirty, then eighty, then back to thirty.', [volume(30), volume(80), volume(30)], ['volume 30', 'volume 80', 'volume 30']],
  ['Dark mode on, then off, then on again.', [['mac', { setting: 'dark_mode', on: true }], ['mac', { setting: 'dark_mode', on: false }], ['mac', { setting: 'dark_mode', on: true }]], ['dark_mode true', 'dark_mode false', 'dark_mode true']],
  ['Scroll down in Mail, scroll down in Notes, then go back to Mail.', [app('Mail'), down, app('Notes'), down, app('Mail')], [M, 'scroll down in Mail', N, 'scroll down in Notes', M]],
  ['Open Mail, close it, then open Mail again.', [open('Mail'), ['window', { do: 'close', window: 'Mail' }], open('Mail')], ['open Mail', 'close Mail', 'open Mail']],
  ['Put Notes on the left, then on the right, then back on the left.', [['window', { do: 'left_half', window: 'Notes' }], ['window', { do: 'right_half', window: 'Notes' }], ['window', { do: 'left_half', window: 'Notes' }]], ['Notes arranged', 'Notes arranged', 'Notes arranged']],
  ['Make a new one in Mail, and a new one in Notes too.', [app('Mail'), ['menu', { path: ['File', 'New'] }, 2], app('Notes'), ['menu', { path: ['File', 'New'] }, 2]], [M, 'New in Mail', N, 'New in Notes']],
  ['Open example.com, go to Mail, then back to Safari and scroll down.', [open('example.com'), app('Mail'), app('Safari'), down], ['open example.com', M, 'switch Safari', 'scroll down in Safari']],
  ['Pause the music, open Notes and type hi, then play, then pause.', [media('pause'), app('Notes'), type('hi'), media('play'), media('pause')], ['pause', N, 'hi in Notes', 'play', 'pause']],
  ['Show my planning page, then Mail, then planning again.', [['hydra_page', { page: 'Planning' }], app('Mail'), ['hydra_page', { page: 'Planning' }]], ['page /planning', M, 'page /planning']],
];
const REPEATS = [
  ['the last step over again', 'Open Mail and type hello.', [app('Mail'), type('hello'), app('Mail')], [M, 'hello in Mail']],
  ['the whole request over again', 'Open Mail and type hello.', [app('Mail'), type('hello'), app('Mail'), type('hello'), app('Mail')], [M, 'hello in Mail'], ['Google']],
  ['a song skipped once', 'Next song.', [media('next'), media('next'), media('next')], ['next']],
  ['a song skipped once, then paused, over and over', 'Next song, then pause.', [media('next'), media('pause'), media('next'), media('pause')], ['next', 'pause']],
  ['typed and sent once, going round', 'In Mail type yes and press return, then open Notes.', [app('Mail'), send('yes'), app('Notes'), app('Mail'), send('yes'), app('Notes')], [M, 'yes in Mail', 'return in Mail', N, M, N]],
  ['Return pressed once, going round', 'Press return in Mail, then open Notes.', [app('Mail'), enter, app('Notes'), app('Mail'), enter], [M, 'return in Mail', N, M]],
  ['one menu command, going round', 'Make a new message in Mail and show Notes.', [app('Mail'), ['menu', { path: ['File', 'New'] }], app('Notes'), app('Mail'), ['menu', { path: ['File', 'New'] }]], [M, 'New in Mail', N, M]],
  ['typed in one window, not in the next one too', 'Open Mail, type hello, then open Notes.', [app('Mail'), type('hello'), app('Notes'), type('hello')], [M, 'hello in Mail', N]],
  ['one tab closed, going round', 'Close this tab and go to Mail.', [['tab', { do: 'close' }], app('Mail'), app('Safari'), ['tab', { do: 'close' }]], ['close News', M, 'switch Safari']],
  ['opened once', 'Open Notes.', [open('Notes'), open('Notes')], ['open Notes']],
  ['typed once, after going around once more', 'Open Mail, type hello and open Notes.', [app('Mail'), type('hello'), app('Notes'), app('Mail'), type('hello'), app('Notes')], [M, 'hello in Mail', N, M, N]],
  ['pressed twice in later answers, with no count', 'Undo that.', [['press', { steps: [{ do: 'key', key: 'cmd+z' }] }], ['press', { steps: [{ do: 'key', key: 'cmd+z' }] }]], ['cmd+z in Safari']],
  ['a song skipped once, in whatever app', 'Next song, then go to Notes.', [media('next'), app('Notes'), media('next')], ['next', N]],
  ['sent once, not in the next app too', 'In Mail type yes and press return, then open Notes.', [app('Mail'), send('yes'), app('Notes'), enter], [M, 'yes in Mail', 'return in Mail', N]],
  ['closed by a key once, not the next window too', 'Close this and go to Notes.', [press('cmd+w'), app('Notes'), press('cmd+w')], ['cmd+w in Safari', N]],
  ['round and round', 'Open Mail and then Notes.', [app('Mail'), app('Notes'), app('Mail'), app('Notes'), app('Mail'), app('Notes'), app('Mail')], [M, N, M, N]],
  ['one window closed', 'Close this window.', [['window', { do: 'close' }], ['window', { do: 'close' }], ['window', { do: 'close', window: 'Mail' }]], ['close Safari']],
  ['one window closed, though it went elsewhere in between', 'Close this window and go to Notes.', [['window', { do: 'close' }], app('Notes'), ['window', { do: 'close' }]], ['close Safari', N]],
];

for (const [model, say] of Object.entries(MODELS)) {
  describe(`through ${model}`, { concurrency: 4 }, () => {
    for (const [text, calls, want] of SENTENCES) test(text, async () => {
      const mac = desktop(), said = await say(mac, text, calls);
      assert.deepEqual(mac.did, want, said.join('\n'));
    });
    for (const [what, text, calls, want, only] of REPEATS) if (!only || only.includes(model)) test(`still once: ${what}`, async () => {
      const mac = desktop(), said = await say(mac, text, calls);
      assert.deepEqual(mac.did, want, said.join('\n'));
    });
    test('an app that does not come forward gets nothing typed, and neither does the one in front', async () => {
      const mac = desktop({ stuck: ['Mail'] }), said = await say(mac, 'Open Notes, then Mail and type hello.', [app('Notes'), app('Mail'), type('hello'), ['menu', { path: ['File', 'New'] }]]);
      assert.deepEqual(mac.did, [N, M]);
      assert.match(said[2], /Nothing was typed or pressed.*Notes.*not Mail/);
      assert.match(said[3], /Nothing was typed or pressed/);
    });
    test('an app that lost its place to another one can be brought back', async () => {
      const mac = desktop({ thief: 'Music' }), said = await say(mac, 'Go to Mail and type hello.', [app('Mail'), type('hello'), app('Mail'), type('hello')]);
      assert.deepEqual(mac.did, [M, M, 'hello in Mail'], said.join('\n'));
    });
    test('an app that is not open gets nothing typed, and neither does the one in front', async () => {
      const mac = desktop();
      await say(mac, 'Go to Pages and type hello.', [app('Pages'), type('hello')]);
      assert.deepEqual(mac.did, []);
    });
    test('a step sent to an app they did not ask for last types nothing', async () => {
      const mac = desktop();
      await say(mac, 'Go to Mail and type hello.', [app('Mail'), ['press', { app: 'Notes', steps: [{ do: 'type', text: 'hello' }] }]]);
      assert.deepEqual(mac.did, [M]);
    });
  });
}
