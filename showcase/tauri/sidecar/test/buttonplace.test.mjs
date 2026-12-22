import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'button-place-')), fake = path.join(dir, 'hands.mjs'), scene = path.join(dir, 'scene.json'), pressed = path.join(dir, 'pressed');
fs.writeFileSync(fake, `import fs from 'node:fs'; const a = process.argv.slice(2), c = JSON.parse(fs.readFileSync(${JSON.stringify(scene)}, 'utf8')), win = { id: c.id ?? 7, bounds: [0, 0, 800, 600], app: 'Mail', title: 'List' };
const mark = (b) => [win.id, 'AXButton', '', b.frame.join(','), b.row].join('|'), label = c.label ?? '';
let o = { ok: true, window: win };
if (a[0] === 'ui') o = { ok: true, window: win, controls: c.buttons.map((b, i) => ({ id: i + 1, role: 'button', label, bounds: b.frame, mark: mark(b), ...(b.row && { beside: b.row }) })), texts: [], note: '' };
if (a[0] === 'act') { const s = JSON.parse(a[1]).steps[0], b = c.buttons[s.id - 1]; if (c.moving) { b.frame[0] += 1; fs.writeFileSync(${JSON.stringify(scene)}, JSON.stringify(c)); }
  o = s.confirmed && s.confirmedLabel === label && s.confirmedMark === mark(b) ? (fs.appendFileSync(${JSON.stringify(pressed)}, b.row), { ok: true, done: ['clicked'], window: win }) : { ok: false, needsConfirm: true, step: 0, label, mark: mark(b), ...(c.wordsChanged && { wordsChanged: true }), why: (label ? 'Click "' + label + '"' : 'Press the button') + ' beside "' + b.row + '" in Mail?', done: [], window: win }; }
if (a[0] === 'front') o = { ok: true, app: win.app, title: win.title };
console.log(JSON.stringify(o));`);
process.env.ROAMIES_HANDS = fake;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

async function run(before, after, at = 1) {
  const { createTools } = await import('../tools.mjs'), asks = [], noop = () => {};
  fs.writeFileSync(scene, JSON.stringify(before));
  fs.rmSync(pressed, { force: true });
  const ask = async (o) => { asks.push(o.prompt ?? o.placeholder); if (after && asks.length === at) fs.writeFileSync(scene, JSON.stringify(after)); return asks.length <= (after ? at : 6) ? 'Allow' : "Don't allow"; };
  const { tools } = createTools({ localOwner: () => true, allowActions: () => true, refusedPresses: () => [], ui: noop, ask, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', workdir: dir });
  const tool = (name) => tools.find((t) => t.name === name);
  await tool('read_window').execute({ target: 'front' }, { toolCallId: 'r' });
  asks.length = 0;
  const error = await tool('act_in_app').execute({ target: 'front', steps: [{ do: 'click', id: before.pick ?? 1 }] }, { toolCallId: 'a', signal: new AbortController().signal }).then(() => '', (e) => e.message);
  return { asks, error, pressed: fs.existsSync(pressed) ? fs.readFileSync(pressed, 'utf8') : '' };
}
const people = ['Ana Reyes', 'Ben Torres', 'Cleo Park', 'Dan Wu'];
const rows = (names, top = 100) => names.map((row, i) => ({ row, frame: [700, top + 44 * i, 24, 24] }));

test('a yes for one row never presses the button of another row, window or dialog', async () => {
  for (const [name, before, after] of [
    ['a new row arrives at the top', { pick: 2, buttons: rows(people) }, { buttons: rows(['Zoe Lim', ...people]) }],
    ['the list scrolls by one row', { pick: 2, buttons: rows(people) }, { buttons: rows(people.slice(1)) }],
    ['the list scrolls by half a row', { pick: 2, buttons: rows(people) }, { buttons: rows(people, 78) }],
    ['another dialog takes the same spot', { buttons: [{ row: 'Rename?', frame: [380, 300, 80, 28] }] }, { id: 8, buttons: [{ row: 'Delete all?', frame: [380, 300, 80, 28] }] }],
    ['another window takes the same spot', { buttons: rows(people) }, { id: 8, buttons: rows(people) }],
  ]) for (const label of ['', 'Delete']) {
    const yeses = label ? 2 : 1, { asks, pressed } = await run({ ...before, label }, { ...after, label }, yeses);
    assert.deepEqual([name, label, pressed, asks.length], [name, label, '', yeses + 1]);
  }
});

test('the question names the row', async () => {
  const icon = await run({ pick: 2, buttons: rows(people) });
  assert.match(icon.asks[0], /press the button beside "Ben Torres"/);
  assert.deepEqual([icon.asks.length, icon.pressed], [1, 'Ben Torres']);
  const named = await run({ pick: 2, label: 'Delete', buttons: rows(people) });
  assert.match(named.asks[0], /\("Delete"\) beside "Ben Torres"/);
  assert.equal(named.pressed, 'Ben Torres');
});

test('a button that moves twice is not pressed, and Hydra says why', async () => {
  const { asks, error, pressed } = await run({ moving: true, buttons: rows(['Now playing']) });
  assert.deepEqual([asks.length, pressed], [2, '']);
  assert.match(error, /^That button keeps moving, so I didn't press it\./);
});

test('when only the words beside it change, Hydra says that', async () => {
  const { error, pressed } = await run({ moving: true, wordsChanged: true, buttons: rows(['Recording 0:09']) });
  assert.equal(pressed, '');
  assert.match(error, /^The text next to that button keeps changing, so I didn't press it\./);
});

test('every question about a press that the Mac helper asks carries the mark of a control read twice', () => {
  const main = fs.readFileSync(new URL('../../src-tauri/hands/main.swift', import.meta.url), 'utf8').split('\n');
  const asks = main.map((line, i) => [line, main[i - 1] ?? '']).filter(([line]) => /"needsConfirm": true/.test(line) && /"mark"/.test(line));
  assert.equal(asks.length, 7);
  for (const [line, before] of asks) {
    assert.match(line, /"wordsChanged": onlyWordsChanged\(/);
    assert.ok(/"mark": settledMarks\(needs, w\.id\)/.test(line) || (/"mark": ask\.mark/.test(line) && /settled\(\[(?:e|there)\], \{ windowNumber\(\$0\) \?\? w\.id \}, AX\)/.test(before)), line.trim().slice(0, 90));
  }
});

const helper = new URL('../../src-tauri/binaries/roamies-hands-aarch64-apple-darwin', import.meta.url), built = fs.statSync(helper, { throwIfNoEntry: false });
const stale = !built || built.mtimeMs < fs.statSync(new URL('../../src-tauri/hands/main.swift', import.meta.url)).mtimeMs;
test("the Mac helper passes its own checks, the real mark's row words and window number among them", { skip: process.platform !== 'darwin' || process.arch !== 'arm64' ? 'not this Mac' : stale && 'the helper is older than its source: build it first' }, () => {
  const { status, stdout } = spawnSync(fileURLToPath(helper), ['--self-test'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(status, 0, stdout.split('\n').filter((line) => !line.startsWith('ok')).join('\n'));
  assert.match(stdout, /ok a real mark holds the row's words and the window/);
});
