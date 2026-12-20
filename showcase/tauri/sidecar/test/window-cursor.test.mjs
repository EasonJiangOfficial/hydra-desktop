import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { fakeHands } from './fakehands.mjs';

const dock = readFileSync(new URL('../../src-tauri/src/ring-dock.js', import.meta.url), 'utf8');
const positions = [-500, 50];
const canvases = positions.map(left => ({
  parentElement: { checkVisibility: () => true },
  checkVisibility: ({ checkVisibilityCSS }) => !checkVisibilityCSS || !attributes.get("data-hydra-ring-cursor"),
  getBoundingClientRect: () => ({ left, top: 60, width: 80, height: 80 }),
}));
const styles = new Map(), attributes = new Map();
const document = {
  querySelectorAll: () => canvases,
  createElement: () => ({}),
  getElementById: id => styles.get(id),
  head: { appendChild: style => styles.set(style.id, style) },
  documentElement: { hasAttribute: key => !!attributes.get(key), toggleAttribute: (key, value) => attributes.set(key, value) },
};
const toggle = runInNewContext(dock, { document, innerWidth: 1000, innerHeight: 700, devicePixelRatio: 2 });
assert.deepEqual([...toggle()], [90, 100, 2, 60.8]);
const visibleItem = { ...canvases[1], dataset: { nav: '/money' } };
document.querySelectorAll = query => query === '[data-nav]' ? [visibleItem] : canvases;
assert.deepEqual([...toggle('/money/transactions?month=12')], [90, 100, 2, 60.8, 90, 100]);
assert.equal(toggle('/moneyball'), null);
assert.equal(toggle('/missing'), null);
toggle(true);
assert.equal(attributes.get('data-hydra-ring-cursor'), true);
assert.match(styles.get('data-hydra-ring-cursor').textContent, /agent-orb.*canvas.*visibility: hidden/);
assert.deepEqual([...toggle()], [90, 100, 2, 60.8], 'an in-flight replacement can still measure its dock');
assert.equal(toggle('/money'), null, 'hidden navigation remains ineligible');
canvases[1].parentElement.checkVisibility = () => false;
assert.equal(toggle(), null, 'a collapsed sidebar slot is not a landing spot');
canvases[1].parentElement.checkVisibility = () => true;
toggle(false);
const deep = { dataset: { nav: '/money/transactions' }, getBoundingClientRect: () => ({ left: 100, top: 120, width: 200, height: 40 }) };
document.querySelectorAll = query => query === '[data-nav]' ? [visibleItem, deep] : canvases;
assert.deepEqual([...toggle('/money/transactions?owner=all')], [90, 100, 2, 60.8, 200, 140]);
assert.deepEqual([...toggle('/money/transactions-extra')], [90, 100, 2, 60.8, 90, 100]);

assert.equal(attributes.get('data-hydra-ring-cursor'), false);

const dir = mkdtempSync(path.join(tmpdir(), 'roamies-test-cursor-'));
try {
  process.env.HOME = dir;
  const fake = fakeHands(dir);
  writeFileSync(path.join(dir, 'open'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  process.env.PATH = dir + path.delimiter + process.env.PATH;
  const { createTools } = await import('../tools.mjs');
  let owner = true, remote = false;
  const events = [], asks = [];
  const makeTools = () => createTools({
    localOwner: () => owner, remote: () => remote, allowActions: () => true,
    ui: () => {}, ask: async question => { asks.push(question); return "Don't allow"; },
    ringCursor: event => events.push(event), userName: 'Test',
  });
  const { tools } = makeTools();
  const execute = (name, target, context = {}, available = tools) => available.find(t => t.name === name).execute({ target }, { signal: new AbortController().signal, ...context });
  const bounds = [-1234, 400, 720, 540];
  const show = (app, extra = {}) => fake.set({ frontPid: 9, wins: [{ id: 2, pid: 9, app, title: 'Sample', bounds, ...extra }] });
  let lastID = 0;
  function flight() {
    const id = events[0]?.id;
    assert.ok(Number.isSafeInteger(id) && id > lastID);
    lastID = id;
    assert.deepEqual(events.splice(0), [{ id, on: true }, { id, on: true, i: 0, bounds }, { id, on: false }]);
    assert.equal(asks.length, 0);
  }
  show('Finder');
  await execute('read_window', 'Finder');
  flight();
  await execute('read_window', 'Finder', {}, makeTools().tools);
  flight();
  await execute('read_window', 'front', { onReadWindow: () => {} });
  await execute('read_window', 'front', { frameObservation: {} });
  assert.deepEqual(events, [], 'observing the active screen must not move the cursor');
  if (process.platform === 'darwin') {
    await execute('open', 'Finder');
    flight();
    show('Finder Helper');
    await execute('open', 'Finder');
    assert.ok(!events.splice(0).some(e => e.bounds));
  }
  show('Aside', { url: 'https://www.youtube.com/' });
  if (process.platform === 'darwin') {
    await execute('open', 'https://www.youtube.com/');
    flight();
  }
  await execute('read_window', 'browser');
  flight();
  await execute('read_window', 'front');
  flight();
  assert.ok(!fake.calls().some(([name]) => name === 'capture'));
  async function denied(pattern = /said no/) {
    await assert.rejects(execute('read_window', 'front'), pattern);
    assert.ok(!events.splice(0).some(e => e.bounds));
  }
  remote = true;
  await denied();
  remote = false;
  owner = false;
  await denied();
  owner = true;
  show('Aside', { title: 'Google Password Manager' });
  await denied(/Blocked for safety/);
  show('Aside', { url: 'http://localhost/accounts' });
  await denied();
  show('Aside', { url: 'https://www.example.com/', title: 'Sign in' });
  await denied();
  show('Aside', { url: 'https://passwords.google.com/' });
  await denied(/Blocked for safety/);
  show('Finder', { doc: path.join(dir, 'private', 'example.txt') });
  await denied();
  show('Finder', { doc: path.join(dir, '.ssh', 'id_rsa') });
  await denied(/Blocked for safety/);
  show('Finder', { bounds: [0, 0, 0, 120] });
  await execute('read_window', 'front');
  assert.ok(!events.some(e => e.bounds));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
