// "Open Chess ... never mind": an app is in front long before its first window is there. The app's real tools and the helper's real rules
// (hands/placerules.swift, compiled here) on a pretend Mac. Seen Dec 24 2026: a first window 400 ms late was taken for the person's own.
import './ownhome.mjs';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { realTools } from './realtools.mjs';
import { createVoiceBrain } from '../voice-brain.mjs';
import { createVoiceTools } from '../voice-tools.mjs';

const skip = process.platform !== 'darwin' && 'macOS only', here = (name) => fileURLToPath(new URL(name, import.meta.url));
const tick = (ms) => new Promise((done) => setTimeout(done, ms));
let dir;
before(async () => {
  if (skip) return;
  dir = mkdtempSync(path.join(tmpdir(), 'hydra-latewindow-'));
  copyFileSync(here('./placerules.swift'), path.join(dir, 'main.swift'));
  await promisify(execFile)('swiftc', [path.join(dir, 'main.swift'), here('../../src-tauri/hands/placerules.swift'), '-o', path.join(dir, 'rules')]);
});
after(() => dir && rmSync(dir, { recursive: true, force: true }));

const SAFARI = { id: 7, app: 'Safari', title: 'Inbox', pid: 1, bounds: [0, 0, 900, 700] }, CHESS = { id: 40, app: 'Chess', title: 'Game', pid: 5, bounds: [0, 0, 500, 500] }, DOCK = 99, HYDRA = 98;

/** What the helper counts for the app in front, read from its own code: a scroll it stops counting is one this Mac doesn't see either. */
const COUNTED = /count\(\[([^\]]+)\]\), count\(HEARD_CLICKS\)/.exec(readFileSync(here('../../src-tauri/hands/windows.swift'), 'utf8'))[1].split(', ').map((what) => ({ '.keyDown': 'keys', '.scrollWheel': 'scrolls' })[what]);

/** windowMs: how long after the app its first window comes, null for never. running: before anything is said, 'menu bar' for one that is no regular app until its window opens. */
function mac({ windowMs, running = false, dated = true }) {
  const child = spawn(path.join(dir, 'rules'), { stdio: ['pipe', 'pipe', 'inherit'] }), lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let line = Promise.resolve();
  const rules = (o) => (line = line.then(async () => { child.stdin.write(`${JSON.stringify(o)}\n`); return JSON.parse((await lines.next()).value); }));
  const at = { chess: !!running, regular: running !== 'menu bar', started: Date.now() - 60_000, front: 1, shown: [SAFARI], keys: 100, scrolls: 30, clicks: 50, steps: null, late: null };
  const running_ = () => [[1, 'Safari'], ...(at.chess && at.regular ? [[5, 'Chess']] : []), ...(at.stickies ? [[6, 'Stickies']] : [])];
  const look = async () => {
    const keys = COUNTED.reduce((n, what) => n + at[what], 0), all = keys + at.clicks, seen = await rules({ do: 'look', front: at.front, keys, clicks: at.clicks }), top = at.shown.find((w) => w.pid === at.front);
    return { displays: 1, front: { app: running_().find(([pid]) => pid === at.front)?.[1] ?? '', pid: at.front, ...(top ? { window: top.id, title: top.title } : {}) }, windows: at.shown.map((w) => ({ ...w })), minimized: [],
      apps: running_().map(([pid, app]) => ({ app, pid, hidden: false, ...(dated ? { started: pid === 5 ? at.started : 1 } : {}) })), all: at.shown.map((w) => w.id), input: { all, watch: 9, ...seen } };
  };
  const adds = (w) => { at.shown = [w, ...at.shown]; };
  const comes = async (pid) => { at.front = pid; await look(); };
  const opens = async () => {
    if (!at.chess) at.started = Date.now();
    at.chess = at.regular = true;
    if (windowMs === 0) adds(CHESS); else if (windowMs != null) at.late = setTimeout(() => { if (at.chess) adds(CHESS); }, windowMs);
    await comes(5);
  };
  const helper = async (kind, json) => {
    if (kind !== 'place') return {};
    if (at.between) await at.between();
    const now = await look();
    at.steps = await rules({ ...JSON.parse(json), do: 'steps', now: { ...now, input: { all: now.input.all } } });
    if (at.steps.includes('quit')) { at.chess = false; at.shown = at.shown.filter((w) => w.pid !== 5); }
    return {};
  };
  const real = realTools({ helper, opens }), tools = createVoiceTools({ tool: real.tool, hands: real.hands, look, latest: () => null, show: () => real.tool('open'), allowed: () => true, confirm: async () => false,
    hydra: { state: () => ({}), apply() {} }, apps: () => ['Chess', 'Safari', 'Stickies'], stillMs: 80 });
  async function* run(_route, { content, tools: all, signal }) {
    yield { type: 'message_start' };
    if (!/never mind/.test(content.split('They said: ').at(-1))) await all.find((t) => t.name === 'open').execute({ target: 'Chess' }, { signal });
    yield { type: 'agent_done' };
  }
  const log = [], brain = createVoiceBrain({ routes: async () => [{ provider: 'openai', model: 'm' }], tools, context: async () => ({ text: 's', screen: await look() }), names: () => ['Chess'], system: '', run, warm() {}, settleMs: 5, log: (what) => log.push(what) });
  const key = () => { at.keys++; };
  const scroll = () => { at.scrolls++; };
  const click = async (target, { top = target, passes = false } = {}) => { at.clicks++; child.stdin.write(`${JSON.stringify({ do: 'click', target, top, passes })}\n`); await lines.next(); };
  return { at, log, look, adds, comes, key, scroll, click, brain, end: () => { clearTimeout(at.late); child.kill(); } };
}
/** They say it; between: what they do before the "never mind". */
async function said({ between, waitMs = 0, late, ...of }) {
  const m = mac(of);
  try {
    m.brain.feed('Open Chess', true, 1, { paused: true, request: true });
    for (let i = 0; i < 300 && !m.log.includes('early'); i++) await tick(10);
    assert.ok(m.log.includes('early'), 'it was opened while they spoke');
    await tick(waitMs);
    await between?.(m); m.at.between = late && (() => late(m));
    await m.brain.finish('Open Chess never mind', { id: 1, on: {} });
    assert.ok(m.at.steps, 'it was asked to go back');
    return { ...m, open: m.at.chess };
  } finally { m.end(); }
}

for (const windowMs of [0, 200, 400, 1000, 1500, 3000, null]) {
  test(`first window ${windowMs == null ? 'never' : `${windowMs} ms after the app`}: Chess is gone again`, { skip }, async () => {
    const r = await said({ windowMs, waitMs: (windowMs ?? 500) + 60 });
    assert.deepEqual([r.open, r.at.steps], [false, ['quit', 'front']]);
  });
}
test('never mind before its late window is there: gone too', { skip }, async () => {
  assert.equal((await said({ windowMs: 3000 })).open, false);
});
const NEW = { id: 41, app: 'Chess', title: 'Game 2', pid: 5, bounds: [30, 30, 500, 500] };
const theirs = {
  'they press Cmd+N': async (m) => { m.key(); m.adds(NEW); },
  'they type in it': async (m) => m.key(),
  'they scroll in it': async (m) => m.scroll(),
  'they click in it': async (m) => m.click(5),
  'they choose from its menu, wherever macOS says the click went': async (m) => m.click(97, { top: null }),
  'they click in it and nobody saw where': async (m) => { m.at.clicks++; },
  'they type in it, then go to another app': async (m) => { m.key(); await m.click(1); await m.comes(1); },
  'they open it themselves from the Dock as it starts': async (m) => { await m.click(DOCK, { top: null, passes: true }); await m.comes(1); await m.comes(5); },
};
for (const [what, between] of Object.entries(theirs)) for (const windowMs of [0, 400]) {
  test(`${what} (window at ${windowMs} ms): it stays open`, { skip }, async () => {
    assert.equal((await said({ windowMs, waitMs: windowMs + 60, between })).open, true);
  });
}
test('a key at the very last moment, after the look that found nothing: it stays open', { skip }, async () => {
  assert.equal((await said({ windowMs: 0, late: (m) => m.key() })).open, true);
});
for (const [what, running] of [['in the menu bar', 'menu bar'], ['with no window', true]]) for (const windowMs of [0, 400, null]) {
  test(`it was running already ${what} (window ${windowMs == null ? 'never' : `at ${windowMs} ms`}): only the front goes back`, { skip }, async () => {
    const r = await said({ windowMs, running, waitMs: (windowMs ?? 0) + 60 });
    assert.deepEqual([r.open, r.at.steps], [true, ['front']]);
  });
}
test('its number belongs to another app by now: that one stays open', { skip }, async () => {
  assert.equal((await said({ windowMs: 0, between: (m) => { m.at.started += 30; } })).open, true);
});
test('when it started is not known: it stays open', { skip }, async () => {
  assert.equal((await said({ windowMs: 0, dated: false })).open, true);
});
for (const [what, between] of Object.entries({
  'they open Stickies from the Dock': async (m) => { await m.click(DOCK, { top: null, passes: true }); m.at.stickies = true; await m.comes(6); },
  'they go back to Safari with a click': async (m) => { await m.click(1); await m.comes(1); },
  "they press Hydra's own Stop": async (m) => m.click(HYDRA, { top: 5, passes: true }),
})) test(`${what}: Chess was not touched, so it goes, late window or not`, { skip }, async () => {
  const r = await said({ windowMs: 400, waitMs: 460, between });
  assert.equal(r.open, false); if (r.at.stickies) assert.equal(r.at.front, 6);
});
