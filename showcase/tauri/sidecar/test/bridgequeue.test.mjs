// window.hydraDesktop's transport (hydra.rs BRIDGE_JS, W3 contract-fixes 9), run as the page would run it: every call
// is a top-level navigation to hydra-desktop:// (CSP doesn't govern those; a frame would be blocked by frame-src),
// sent one at a time so quick calls never replace each other: the next only once the app acks the last ({ ack: id }
// through the push channel, sent by the navigation policy callback) or 500 ms passed. Each carries the launch token
// and a request id.
// Promise answers come back through __hydraDesktopPush by id; ids start at a random point on each page load.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const rs = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src/hydra.rs'), 'utf8');
const js = rs.slice(rs.indexOf('const BRIDGE_JS: &str = r#"') + 'const BRIDGE_JS: &str = r#"'.length, rs.indexOf('})();"#;') + '})();'.length);
const TOKEN = '0123456789abcdef0123456789abcdef';
const WINDOW_MS = Number(rs.match(/const NOTIFICATION_TEST_WINDOW_MS: u64 = (\d+);/)?.[1]);
assert.ok(js.startsWith('(() => {') && js.includes('__HYDRA_TOKEN__'));

function page({ origin = 'https://hydra-olive-one.vercel.app', framed = false, mac = process.platform === 'darwin', local = {}, now = Date.now, timers = setTimeout } = {}) {
  const navs = [];
  const location = { origin, set href(v) { navs.push([v, Date.now()]); }, get href() { return origin + '/'; } };
  // No document.createElement: a frame transport would throw here.
  const events = new Map();
  const document = { addEventListener(type, fn) { events.set(type, fn); } };
  const windowEvents = new Map();
  const win = { location, document, localStorage: Object.assign(local, { getItem: (key) => local[key] ?? null }), addEventListener: (type, fn) => windowEvents.set(type, fn), Date: { now }, setTimeout: timers, clearTimeout, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } }, dispatchEvent(e) { windowEvents.get(e.type)?.(e); } };
  win.window = win; win.top = framed ? {} : win;
  vm.createContext(win);
  const script = js.replace('__HYDRA_TOKEN__', TOKEN)
    .replaceAll('__HYDRA_NOTIFICATION_WINDOW_MS__', String(WINDOW_MS))
    .replaceAll('__HYDRA_DESKTOP_SETTINGS__', String(mac));
  vm.runInContext(script, win);
  return {
    win, navs, bridge: win.hydraDesktop,
    click(fn, isTrusted = true) {
      const event = { isTrusted, eventPhase: 1, button: 0 };
      events.get('click')(event);
      try { return fn(); } finally { event.eventPhase = 0; }
    },
  };
}
const parse = (u) => { const url = new URL(u); return { cmd: url.host, t: url.searchParams.get('t'), id: url.searchParams.get('id'), q: url.searchParams }; };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const { win, navs, bridge } = page();
assert.equal(bridge.version, 3);
const ack = (i) => win.__hydraDesktopPush({ ack: Number(parse(navs[i][0]).id) });
// Five calls in a row, three with no answer and two promise calls.
bridge.setMuted(true);
bridge.wake();
const setup = bridge.setup();
bridge.pause();
const pair = bridge.pair('AB12-CD34');
assert.equal(navs.length, 1, 'the first goes at once, the rest wait their turn');
await wait(150);
assert.equal(navs.length, 1, 'nothing more before the app acks the first');
win.__hydraDesktopPush({ ack: Number(parse(navs[0][0]).id) + 1 });
assert.equal(navs.length, 1, 'an ack for another call does not release the queue');
ack(0);
assert.equal(navs.length, 2, 'the ack sends the next at once');
for (let i = 1; i < 4; i++) { await wait(5); ack(i); }
assert.equal(navs.length, 5, 'every call went out, none replaced');
ack(4);
const calls = navs.map(([u]) => parse(u));
assert.deepEqual(calls.map((c) => c.cmd), ['mute', 'wake', 'setup', 'pause', 'pair'], 'in order');
for (const c of calls) {
  assert.equal(c.t, TOKEN, 'each carries the launch token');
  assert.match(c.id, /^\d{1,9}$/, 'each carries a request id the app accepts');
}
assert.equal(new Set(calls.map((c) => c.id)).size, 5, 'ids are unique');
assert.equal(calls[0].q.get('on'), '1');
assert.equal(calls[4].q.get('code'), 'AB12-CD34');

// Detach preserves the older plain and coordinate-only calls. It also carries a validated
// dock anchor for a newer hosted page, and sends an empty anchor when one is explicitly absent.
{
  const p = page();
  const drag = { dragging: true, x: 812.2, y: -40.6 };
  const dock = { screenX: -1500, screenY: 40, offsetX: 80, offsetY: 90, width: 1440, height: 900, dpr: 2 };
  const coordinates = { drag: '1', x: '812', y: '-41' };
  for (const [options, expected] of [
    [undefined, {}],
    [{ ...drag, dragging: 'true' }, {}],
    [drag, coordinates],
    [{ ...drag, dock }, { ...coordinates, dock: '-1500,40,80,90,1440,900,2' }],
    [{ ...drag, dock: null }, { ...coordinates, dock: '' }],
  ]) {
    const count = p.navs.length;
    p.bridge.detach(options);
    assert.equal(p.navs.length, count + 1);
    const call = parse(p.navs.at(-1)[0]);
    assert.equal(call.cmd, 'detach');
    assert.equal(call.t, TOKEN);
    assert.deepEqual(Object.fromEntries([...call.q].filter(([key]) => key !== 't' && key !== 'id')), expected);
    p.win.__hydraDesktopPush({ ack: Number(call.id) });
  }
  assert.equal(p.bridge.detached, false);
  p.win.__hydraDesktopPush({ detached: true });
  assert.equal(p.bridge.detached, true);
}

// Reloading the page requests the same device settings again; opening Chat doesn't make a second request.
for (let i = 0; i < 2; i++) {
  const p = page();
  const states = [];
  p.bridge.subscribe((s) => states.push(s));
  assert.equal(parse(p.navs[0][0]).cmd, 'voice-state');
  p.win.__hydraDesktopPush({ ack: Number(parse(p.navs[0][0]).id) });
  p.win.__hydraDesktopPush({ deafened: true });
  assert.equal(states.at(-1).deafened, true);
  p.bridge.subscribe(() => {});
  assert.equal(p.navs.length, 1);
}

// No ack (the app missed it): the next goes after 500 ms anyway.
{
  const p = page();
  p.bridge.wake(); p.bridge.sleep();
  await wait(400);
  assert.equal(p.navs.length, 1, 'still waiting for the ack at 400 ms');
  const t = Date.now() + 1000;
  while (p.navs.length < 2 && Date.now() < t) await wait(10);
  assert.equal(p.navs.length, 2, 'sent after 500 ms without an ack');
  assert.ok(p.navs[1][1] - p.navs[0][1] >= 490, `${p.navs[1][1] - p.navs[0][1]} ms`);
  // A late ack for the first does nothing to the second's wait.
  p.win.__hydraDesktopPush({ ack: Number(parse(p.navs[0][0]).id) });
  assert.equal(p.navs.length, 2);
}

// Answers by id: each resolves its own call; an unknown id resolves nothing and isn't merged into the state.
win.__hydraDesktopPush({ res: { id: Number(calls[4].id), result: { ok: true } } });
win.__hydraDesktopPush({ res: { id: Number(calls[2].id), result: { paired: false } } });
win.__hydraDesktopPush({ res: { id: 1, result: 'stray' } });
assert.deepEqual(await pair, { ok: true });
assert.deepEqual(await setup, { paired: false });
assert.equal(bridge.snapshot().res, undefined);
win.__hydraDesktopPush({ reply: null, heard: { text: 'hi', final: false } });
assert.deepEqual(bridge.snapshot().heard, { text: 'hi', final: false });

// A reload: ids start somewhere else, so an old answer can't resolve the new page's call.
const firsts = [Number(calls[0].id)];
for (let i = 0; i < 3; i++) { const p = page(); p.bridge.wake(); firsts.push(Number(parse(p.navs[0][0]).id)); }
assert.ok(new Set(firsts).size > 1, `random starting ids: ${firsts}`);
assert.ok(firsts.every((n) => n < 1e9), 'ids stay 9 digits');


// Both the shipped and new web page announce a successful POST with this event.
// The new method reads the result and does not request a second pull.
{
  const local = {};
  const p = page({ mac: true, local });
  const uuid = '03e8aebb-5a66-429e-9150-000000000001';
  assert.equal((await p.bridge.rememberNotificationTestPreview('bad')).saved, false);
  assert.equal((await p.bridge.notificationDeliveryStatus()).status, 'unavailable');
  assert.equal(p.navs.length, 0);
  const preview = p.click(() => p.bridge.testNotificationSound());
  const preflight = parse(p.navs[0][0]);
  assert.equal(preflight.cmd, 'test-notification-sound');
  p.win.__hydraDesktopPush({ ack: Number(preflight.id) });
  p.win.__hydraDesktopPush({ res: { id: Number(preflight.id), result: { status: 'unavailable' } } });
  assert.equal((await preview).status, 'unavailable');
  // The shipped Web writes this exact localStorage key before announcing an accepted POST.
  local['hydra:notify-test-cue:' + uuid] = String(Date.now() + 60_000);
  local['hydra:notify-test-cue:invalid'] = String(Date.now() + 60_000);
  const otherId = '03e8aebb-5a66-429e-9150-000000000002';
  local['hydra:notify-test-cue:' + otherId] = String(Date.now() - 1);
  assert.deepEqual([...p.win.__hydraNotificationTestReceipts([uuid, otherId, 'invalid'])], [uuid]);
  const read = local.getItem;
  local.getItem = () => { throw new Error('storage denied'); };
  assert.equal(p.win.__hydraNotificationTestReceipts([uuid]), null);
  local.getItem = read;
  p.win.dispatchEvent({ type: 'hydra:notification-test-sent' });
  const call = parse(p.navs[1][0]);
  assert.equal(call.cmd, 'notifications-changed');
  assert.deepEqual([...call.q.keys()], ['t', 'id', 'preview']);
  assert.equal(call.q.get('preview'), uuid);
  p.win.__hydraDesktopPush({ ack: Number(call.id) });
  const report = p.bridge.notificationDeliveryStatus();
  p.win.__hydraDesktopPush({ res: { id: Number(call.id), result: { status: 'permission_denied' } } });
  assert.equal((await report).status, 'permission_denied');
  assert.equal(p.navs.length, 2);
  const write = p.bridge.rememberNotificationTestPreview(uuid);
  const writeCall = parse(p.navs[2][0]);
  assert.equal(writeCall.cmd, 'notification-preview');
  assert.equal(writeCall.q.get('preview'), uuid);
  p.win.__hydraDesktopPush({ ack: Number(writeCall.id) });
  p.win.__hydraDesktopPush({ res: { id: Number(writeCall.id), result: { saved: true } } });
  assert.equal((await write).saved, true);
  const exactPreview = p.click(() => p.bridge.testNotificationSound(uuid));
  const exactCall = parse(p.navs[3][0]);
  assert.equal(exactCall.q.get('test'), uuid);
  p.win.__hydraDesktopPush({ ack: Number(exactCall.id) });
  p.win.__hydraDesktopPush({ res: { id: Number(exactCall.id), result: { status: 'unavailable' } } });
  assert.equal((await exactPreview).status, 'unavailable');
  const other = page({ mac: false });
  other.win.dispatchEvent({ type: 'hydra:notification-test-sent' });
  assert.equal(other.bridge.notificationDeliveryStatus, undefined);
  assert.equal(other.navs.length, 0);
}

// Send a test is optional on older shells and can run only once inside a trusted click.
{
  assert.equal(page({ framed: true }).bridge, undefined);
  assert.equal(page({ origin: 'https://example.com' }).bridge, undefined);
  const p = page({ now: () => 1700000000000 });
  assert.equal(typeof p.bridge.testNotificationSound, 'function', 'the Mac exposes the notification test');
  assert.equal((await p.bridge.testNotificationSound()).status, 'unavailable');
  assert.equal((await p.click(() => p.bridge.testNotificationSound(), false)).status, 'unavailable');
  assert.equal((await p.click(async () => { await Promise.resolve(); return p.bridge.testNotificationSound(); })).status, 'unavailable');
  assert.equal(p.navs.length, 0, 'no navigation outside a trusted click');
  for (const status of ['played', 'muted', 'unavailable']) {
    const [result, repeat] = p.click(() => [p.bridge.testNotificationSound('file:///bad.wav'), p.bridge.testNotificationSound()]);
    assert.equal((await repeat).status, 'unavailable');
    const call = parse(p.navs.at(-1)[0]);
    assert.equal(call.cmd, 'test-notification-sound');
    assert.deepEqual([...call.q.keys()], ['t', 'id', 'deadline'], 'the page cannot pick a sound, command or level');
    assert.equal(Number(call.q.get('deadline')), 1700000000000 + WINDOW_MS);
    p.win.__hydraDesktopPush({ ack: Number(call.id) });
    p.win.__hydraDesktopPush({ res: { id: Number(call.id), result: { status } } });
    assert.equal((await result).status, status);
    assert.equal(p.bridge.snapshot().status, undefined);
  }
  assert.equal(p.navs.length, 3);
}

// An ack can arrive after the click deadline but ahead of the browser timeout callback.
for (const delay of [2000, WINDOW_MS]) {
  const clickedAt = 1700000000000;
  let now = clickedAt;
  const p = page({ now: () => now, timers: (fn, ms) => ms === WINDOW_MS ? 0 : setTimeout(fn, ms) });
  p.bridge.wake();
  const result = p.click(() => p.bridge.testNotificationSound());
  assert.equal(p.navs.length, 1);
  now += delay;
  p.win.__hydraDesktopPush({ ack: Number(parse(p.navs[0][0]).id) });
  if (delay === WINDOW_MS) {
    assert.equal(p.navs.length, 1, 'an expired queued request never enters native navigation');
    assert.equal((await result).status, 'unavailable');
  } else {
    const call = parse(p.navs[1][0]);
    assert.equal(Number(call.q.get('deadline')), clickedAt + WINDOW_MS, 'navigation does not renew the click deadline');
    p.win.__hydraDesktopPush({ ack: Number(call.id) });
    p.win.__hydraDesktopPush({ res: { id: Number(call.id), result: { status: 'muted' } } });
    assert.equal((await result).status, 'muted');
  }
}
{
  const { win, navs, bridge } = page();
  let latest;
  bridge.subscribe((snapshot) => { latest = snapshot; });
  const initial = parse(navs[0][0]);
  assert.equal(initial.cmd, 'voice-state');
  win.__hydraDesktopPush({ ack: Number(initial.id) });
  win.__hydraDesktopPush({ contextRevision: 5, stopRevision: 7, deafened: true, muted: true });
  assert.equal(latest.contextRevision, 5);
  assert.equal(latest.stopRevision, 7);
  assert.equal(latest.deafened, true);
  assert.equal(latest.muted, true);
  const first = bridge.nativeContext();
  const second = bridge.nativeContext();
  const ackContext = (index) => {
    const call = parse(navs[index][0]);
    assert.equal(call.cmd, 'context-usage');
    assert.deepEqual([...call.q.keys()], ['t', 'id']);
    const id = Number(call.id);
    win.__hydraDesktopPush({ ack: id });
    return id;
  };
  const earlier = ackContext(1);
  const later = ackContext(2);
  const failed = { foldCount: 2, foldStatus: 'failed' };
  win.__hydraDesktopPush({ res: { id: later, result: failed } });
  assert.equal(await second, failed);
  const pending = { foldCount: 2, foldStatus: 'pending' };
  win.__hydraDesktopPush({ res: { id: earlier, result: pending } });
  assert.equal(await first, pending, 'a late answer reaches only its own promise');
}
// A key never travels in an address: the page keeps it until the app, which knows the token, takes it once.
{
  const { win, navs, bridge } = page({ mac: true });
  const saved = bridge.setMacVoice({ do: 'key', value: ' AIza-fixture ' });
  const { cmd, id, q } = parse(navs[0][0]);
  assert.equal(cmd, 'mac-voice-key');
  assert.deepEqual([...q.keys()].sort(), ['id', 't']);
  assert.ok(!navs.flat().join().includes('AIza'));
  for (const guess of ['', 'guessed', undefined, null]) assert.equal(win.__hydraDesktopTake(guess, Number(id)), null, 'another script has no token');
  assert.equal(win.__hydraDesktopTake(TOKEN, Number(id) + 1), null);
  assert.equal(win.__hydraDesktopTake(TOKEN, Number(id)), 'AIza-fixture');
  assert.equal(win.__hydraDesktopTake(TOKEN, Number(id)), null, 'once');
  win.__hydraDesktopPush({ ack: Number(id) });
  win.__hydraDesktopPush({ res: { id: Number(id), result: { key: 'works' } } });
  assert.deepEqual(await saved, { key: 'works' });
  assert.ok(!JSON.stringify(bridge.snapshot()).includes('AIza'));
  const before = navs.length;
  for (const bad of [undefined, {}, { do: 'key' }, { do: 'key', value: ' ' }, { do: 'key', value: 'a'.repeat(1001) }, { do: 'approveEverything', value: 'on' }, { do: 'voice' }]) assert.equal((await bridge.setMacVoice(bad)).ok, false);
  assert.equal(await bridge.agentTalk('../x'), null);
  assert.equal(navs.length, before, 'nothing was sent');
  bridge.setMacVoice({ do: 'voice', value: 'mac&do=remove' }).catch(() => {});
  assert.equal(parse(navs.at(-1)[0]).q.getAll('do').length, 1);
  assert.equal(page({ mac: false }).bridge.macVoice, undefined, 'only on a Mac');
  for (const other of [{ origin: 'https://evil.example' }, { framed: true }]) { const p = page({ mac: true, ...other }); assert.ok(!p.bridge && !p.win.__hydraDesktopTake); }
}
console.log('bridgequeue: ok');

// A completion uses the Mac's sound settings. The bridge sends only a named event and
// an optional UUID, and never lets an expired event out after a congested queue.
{
  let now = 1000;
  const p = page({ mac: true, now: () => now });
  const entity = '03e8aebb-5a66-429e-9150-000000000022';
  assert.equal(typeof p.bridge.playCompletionSound, 'function');
  p.bridge.playCompletionSound('notify');
  p.bridge.playCompletionSound('task', entity);
  p.bridge.playCompletionSound('workout', '../done.wav');
  assert.equal(p.navs.length, 0);
  p.bridge.playCompletionSound('workout', entity);
  const call = parse(p.navs[0][0]);
  assert.equal(call.cmd, 'app-completion');
  assert.equal(call.q.get('kind'), 'workout');
  assert.equal(call.q.get('entity'), entity);
  p.bridge.playCompletionSound('goal', entity);
  now += 1300;
  p.win.__hydraDesktopPush({ ack: Number(call.id) });
  assert.equal(p.navs.length, 1);
  p.bridge.playCompletionSound('task');
  assert.equal(parse(p.navs[1][0]).q.get('kind'), 'task');
  p.win.__hydraDesktopPush({ ack: Number(parse(p.navs[1][0]).id) });
  assert.equal(page({ mac: false }).bridge.playCompletionSound, undefined);
  assert.equal(page({ mac: true, framed: true }).bridge, undefined);
  assert.equal(page({ mac: true, origin: 'https://example.invalid' }).bridge, undefined);
}
