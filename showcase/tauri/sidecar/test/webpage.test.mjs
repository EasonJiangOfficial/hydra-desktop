import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createHydraPage, createWindowUi } from '../webpage.mjs';
import { createWindowSequence } from '../hydramcp.mjs';

const ORIGIN = 'https://hydra-olive-one.vercel.app';
const DOC = 'cb5b14359db84cc281f898bb18840da1';
const REPLACEMENT = 'a5a465f00ac846718bb5baf6877852b0';
const raw = readFileSync(new URL('../../src-tauri/src/hydra.rs', import.meta.url), 'utf8');
const injected = raw.split('const BRIDGE_JS: &str = r#"')[1].split('"#;')[0].replace('__HYDRA_TOKEN__', 'synthetic-frame-token').replace('__HYDRA_DESKTOP_SETTINGS__', 'false');

function startBridge({ origin = ORIGIN, pathname = '/money/transactions', isTop = true, bridge, documentId = DOC } = {}) {
  const window = { dispatchEvent() {} };
  if (bridge) window.hydraDesktop = bridge;
  const location = { origin, pathname, href: origin + pathname + '?private=1#ignore' };
  window.top = isTop ? window : {};
  runInNewContext(injected, {
    URL, window, location, crypto: { randomUUID: () => documentId },
    document: { addEventListener() {} }, CustomEvent: class {},
    setTimeout() { return 1; }, clearTimeout() {},
  });
  return { window, location, subscribe(fn) {
    const unsubscribe = window.hydraDesktop.subscribe(fn);
    const call = new URL(location.href);
    if (call.protocol === 'hydra-desktop:' && call.hostname === 'voice-state') {
      window.__hydraDesktopPush({ ack: Number(call.searchParams.get('id')) });
    }
    return unsubscribe;
  } };
}

test('only accepted pathname data becomes Hydra window context, with empty or invalid reports clearing it', () => {
  const page = createHydraPage();
  assert.equal(page.context(), '');
  page.report('/money/transactions');
  assert.equal(page.context(), '- Hydra window: /money/transactions\n');
  for (const path of [null, {}, 'https://test.invalid/', '//test.invalid/', '/money?tx=private-id', '/notes#private',
    '/money/../auth', '/dev/entertainment/play/movie/1', '/entertainment/%70lay/movie/1', '/' + 'p'.repeat(500)]) {
    page.report('/planning');
    page.report(path);
    assert.equal(page.context(), '');
  }
});

test('soft navigation and its relative steps carry the same binding while refresh and genuine hard navigation keep their own scope', () => {
  const events = [];
  const page = createHydraPage();
  const seq = createWindowSequence();
  const push = createWindowUi({ show: () => events.push('show'), push: (m) => events.push(m), now: () => 1000, page });
  const soft = { kind: 'navigate', href: '/planning', soft: true };
  const refresh = { kind: 'refresh' };
  const dependent = [
    { kind: 'highlight', selector: '#row' }, { kind: 'setScope', scope: 'acme-llc' },
    { kind: 'openPanel', param: 'event', value: 'row_1' },
  ];
  push({ kind: 'navigate', href: '//test.invalid' });
  push({ kind: 'player', command: 'pause' });
  for (const action of [soft, refresh, dependent[2]]) push(action, seq);
  assert.deepEqual(events, [], 'unknown consumers get no extended UI');
  page.report('/notes', true, DOC);
  for (const action of [soft, refresh, ...dependent]) push(action, seq);
  const uiFence = { path: '/notes', documentId: DOC, anchor: 1000 };
  assert.deepEqual(events, [
    'show', { ui: { ...soft, at: 1000 }, uiFence }, { ui: { ...refresh, at: 1001 }, uiFence: { path: '/notes', documentId: DOC } },
    ...dependent.map((action, i) => ({ ui: { ...action, at: 1002 + i }, uiFence })),
  ]);
  page.report('/computer', true, REPLACEMENT);
  assert.equal(push(dependent[0], seq), false);
  const hard = { kind: 'navigate', href: '/planning' };
  push(hard, seq);
  seq.sent(hard);
  const panel = { kind: 'openPanel', param: 'note', value: 'row' };
  push(panel, seq);
  assert.deepEqual(events.slice(-4), ['show', { ui: { ...hard, at: 1005 } }, 'show', { ui: { ...panel, at: 1006 } }]);
});

test('the injected page bridge keeps its methods and only reports from the first-party top frame', () => {
  assert.equal(startBridge({ isTop: false }).window.hydraDesktop, undefined);
  assert.equal(startBridge({ origin: 'https://another.invalid' }).window.hydraDesktop, undefined);
  const legacy = { version: 3, wake() {} };
  const older = startBridge({ bridge: legacy });
  assert.equal(older.window.hydraDesktop, legacy);
  const before = older.location.href;
  older.window.hydraDesktop.page?.('', 1);
  assert.equal(older.location.href, before);
  const { window, location, subscribe } = startBridge();
  for (const method of ['wake', 'sleep', 'stop', 'setup', 'pair', 'refreshSettings', 'page']) {
    assert.equal(typeof window.hydraDesktop[method], 'function');
  }
  const takeReport = (capable = false) => {
    const call = new URL(location.href);
    assert.equal(call.protocol, 'hydra-desktop:');
    assert.equal(call.hostname, 'page');
    assert.deepEqual([...call.searchParams.keys()], ['t', 'id', 'path', ...(capable ? ['ui', 'doc'] : [])]);
    assert.equal(call.searchParams.get('ui'), capable ? '1' : null);
    assert.equal(call.searchParams.get('doc'), capable ? DOC : null);
    window.__hydraDesktopPush({ ack: Number(call.searchParams.get('id')) });
    return call.searchParams.get('path');
  };
  const soft = { kind: 'navigate', href: '/planning', soft: true, at: 101 };
  const hard = { kind: 'navigate', href: '/planning', at: 100 };
  const fence = { documentId: DOC, path: location.pathname, anchor: 101 };
  let latest = null;
  subscribe((state) => { latest = state.ui; });
  const ui = () => JSON.stringify(latest);
  window.__hydraDesktopPush({ ui: soft }, true, fence);
  assert.equal(ui(), 'null', 'an old page cannot receive an app-only action');
  window.__hydraDesktopPush({ ui: hard }, false);
  assert.equal(ui(), JSON.stringify(hard));
  const initial = location.href;
  for (const invalid of ['/planning', '/money/transactions?private=1', null]) window.hydraDesktop.page(invalid);
  assert.equal(location.href, initial);
  for (const value of [undefined, false, 0, '1', true, 2]) {
    window.hydraDesktop.page(location.pathname, value);
    assert.equal(takeReport(), '/money/transactions');
    window.__hydraDesktopPush({ ui: soft }, true, fence);
    assert.equal(ui(), JSON.stringify(hard), 'only numeric 1 advertises an extended consumer');
  }
  window.hydraDesktop.page(location.pathname, 1);
  assert.equal(takeReport(true), '/money/transactions');
  window.__hydraDesktopPush({ ui: soft }, true, fence);
  assert.equal(ui(), JSON.stringify(soft), 'the same action comes through once this document advertises support');

  const page = createHydraPage();
  page.report('/money/transactions', true, DOC);
  assert.equal(page.context(), '- Hydra window: /money/transactions\n');
  location.pathname = '/login';
  location.href = ORIGIN + '/login?private=1#ignore';
  window.hydraDesktop.page('', 1);
  assert.equal(takeReport(true), '', 'no excluded pathname, query or fragment is sent');
  page.report(null, true, DOC);
  assert.equal(page.context(), '');
  assert.equal(page.acceptsWindowUi(), true);

  location.pathname = '/money/transactions';
  location.href = initial;
  window.hydraDesktop.page(location.pathname, 1);
  page.report(takeReport(true), true, DOC);
  assert.equal(page.context(), '- Hydra window: /money/transactions\n');
  page.report(null, false);
  assert.equal(page.acceptsWindowUi(), false);
  const replaced = startBridge();
  replaced.window.__hydraDesktopPush({ ui: soft }, true, fence);
  assert.equal(replaced.window.hydraDesktop.snapshot().ui, null, 'a fresh document has to advertise its own capability');
});

test('an old or newly capable replacement drops a queued soft navigation and its panel', () => {
  const { window, location, subscribe } = startBridge({ pathname: '/computer', documentId: REPLACEMENT });
  const applied = [];
  subscribe((state) => { if (state.ui) applied.push(state.ui.kind); });
  const fence = { documentId: DOC, anchor: 101, path: '/planning' };
  const soft = { ui: { kind: 'navigate', href: '/planning', soft: true, at: 101 } };
  const panel = { ui: { kind: 'openPanel', param: 'note', value: 'row', at: 102 } };
  for (const ready of [false, true]) {
    if (ready) window.hydraDesktop.page(location.pathname, 1);
    window.__hydraDesktopPush(soft, true, fence);
    window.__hydraDesktopPush(panel, false, fence);
    assert.deepEqual(applied, []);
  }
  window.__hydraDesktopPush({ ...panel, reply: { id: 'synthetic', text: 'Saved.', final: true } }, false, fence);
  assert.equal(window.hydraDesktop.snapshot().reply.text, 'Saved.');
  assert.deepEqual(applied, []);
  window.__hydraDesktopPush({ ui: { kind: 'refresh', at: 103 } }, true, { documentId: REPLACEMENT, path: '/computer' });
  window.__hydraDesktopPush({ ui: { kind: 'navigate', href: '/notes', at: 104 } }, false, null);
  assert.deepEqual(applied, ['refresh', 'navigate']);
});

test('only the admitting route and subscriber can consume a soft navigation chain', () => {
  const { window, location, subscribe: initialSubscribe } = startBridge({ pathname: '/planning' });
  const applied = [];
  const subscribe = () => initialSubscribe((state) => { if (state.ui) applied.push(state.ui.kind); });
  const off = subscribe();
  window.hydraDesktop.page(location.pathname, 1);
  const fence = { documentId: DOC, anchor: 101, path: '/planning' };
  const soft = { ui: { kind: 'navigate', href: '/notes', soft: true, at: 101 } };
  const panel = { ui: { kind: 'openPanel', param: 'note', value: 'row', at: 102 } };

  location.pathname = '/computer';
  window.__hydraDesktopPush(soft, true, fence);
  window.__hydraDesktopPush(panel, false, fence);
  assert.deepEqual(applied, []);

  location.pathname = '/planning';
  window.__hydraDesktopPush(soft, true, fence);
  location.pathname = '/notes';
  window.__hydraDesktopPush(panel, false, fence);
  assert.deepEqual(applied, ['navigate', 'openPanel']);
  assert.equal(window.hydraDesktop.snapshot().ui, null, 'a scoped action is never replayed from the snapshot');

  off();
  subscribe();
  window.__hydraDesktopPush(panel, false, fence);
  assert.deepEqual(applied, ['navigate', 'openPanel']);
});

test('a dispatch target fences refresh and legacy UI by the live document and route', () => {
  const { window, location, subscribe } = startBridge({ pathname: '/planning' });
  const applied = [];
  subscribe(({ ui }) => { if (ui) applied.push(ui.kind); });
  window.hydraDesktop.page('/planning', 1);
  const fence = { path: '/planning', documentId: DOC };
  window.__hydraDesktopPush({ ui: { kind: 'refresh', at: 201 } }, true, fence);
  assert.deepEqual(applied, ['refresh']);

  location.pathname = '/notes';
  window.__hydraDesktopPush({ ui: { kind: 'highlight', selector: '#task', at: 202 } }, false, fence);
  assert.deepEqual(applied, ['refresh'], 'the pathname is checked at delivery even before the next report');
  location.pathname = '/planning';
  window.__hydraDesktopPush({ ui: { kind: 'openPanel', param: 'event', value: 'item', at: 203 } }, true, fence);
  assert.deepEqual(applied, ['refresh', 'openPanel']);

  const replacement = startBridge({ pathname: '/planning', documentId: REPLACEMENT });
  replacement.subscribe(({ ui }) => { if (ui) applied.push(ui.kind); });
  replacement.window.hydraDesktop.page('/planning', 1);
  replacement.window.__hydraDesktopPush({ ui: { kind: 'refresh', at: 204 } }, true, fence);
  replacement.window.__hydraDesktopPush({ ui: { kind: 'navigate', href: '/notes', at: 205 } }, false);
  assert.deepEqual(applied, ['refresh', 'openPanel', 'navigate'], 'legacy navigation stays available');
});

test('a soft navigation can refresh its own destination and loses its anchor on an unrelated route', () => {
  const { window, location, subscribe } = startBridge({ pathname: '/planning' });
  const applied = [];
  subscribe(({ ui }) => { if (ui) applied.push(ui.kind); });
  window.hydraDesktop.page('/planning', 1);
  const fence = { path: '/planning', documentId: DOC, anchor: 301 };
  window.__hydraDesktopPush({ ui: { kind: 'navigate', soft: true, href: '/notes', at: 301 } }, true, fence);
  location.pathname = '/notes';
  window.__hydraDesktopPush({ ui: { kind: 'refresh', at: 302 } }, true, fence);
  assert.deepEqual(applied, ['navigate', 'refresh']);
  location.pathname = '/computer';
  window.__hydraDesktopPush({ ui: { kind: 'openPanel', param: 'note', value: 'item', at: 303 } }, false, fence);
  assert.deepEqual(applied, ['navigate', 'refresh']);
});
