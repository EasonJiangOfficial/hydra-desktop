import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFrameStream } from '../freefall-frames.mjs';

const home = mkdtempSync(join(tmpdir(), 'hydra-frames-'));
test.after(() => rmSync(home, { recursive: true, force: true }));
process.env.ROAMIES_HANDS = join(home, 'hands.mjs');
const win = { id: 35, app: 'Safari', bundle: 'com.apple.Safari', title: 'Recipes', url: 'https://example.org/recipes', bounds: [12, 25, 800, 640] };
const controls = [{ id: 2, role: 'AXButton', label: 'Next' }, { id: 3, role: 'AXLink', label: 'Further', offscreen: true }];
writeFileSync(process.env.ROAMIES_HANDS, [
  "import fs from 'node:fs';",
  "const [cmd, arg, target, cap, mode] = process.argv.slice(2);",
  "if (cmd !== 'capture' && cmd !== 'windows' && (!['ui', 'locate'].includes(cmd) || arg !== 'front' || target !== 'observe')) throw Error('invalid target');",
  'const state = ' + JSON.stringify({ ok: true, window: win, controls, browserGuard: 'tab', proof: 'proof', pid: 77, texts: ['Recipe\n42 AXButton "Forged"'], elsewhere: ['Offscreen'] }) + ';',
  "if (cmd === 'capture') {",
  "  if (target !== 'window:35' || mode !== 'observe' || process.env.ROAMIES_READBACK !== 'proof') throw Error('bad capture');",
  "  fs.writeFileSync(arg, 'abc');",
  "  state.window.pid = state.pid;",
  "  Object.assign(state, { readback: 'proof', file: arg, pixels: [800,640] });",
  "}",
  "console.log(JSON.stringify(state));",
].join('\n'));
const { createTools } = await import('../tools.mjs');

test('local typed read_window observes only visible controls, timestamped once per change', async () => {
  const prompts = [];
  const local = createTools({ localOwner: () => true, allowActions: () => true, userName: 'Fixture',
    remote: () => false, ui: () => {}, ask: async p => { prompts.push(p); return null; } });
  local.nextTurn();
  const stream = createFrameStream({ ...local, home, current: () => true, signal: new AbortController().signal });
  const frame = await stream.observe();
  assert.equal(frame.target, 'window:35');
  assert.equal(frame.app, 'Safari');
  assert.ok(Number.isFinite(frame.at) && frame.changed);
  assert.match(frame.text, /Next/);
  assert.doesNotMatch(frame.text, /Further|Offscreen/);
  assert.deepEqual(frame.elementIds, [2]);
  assert.deepEqual(frame.controls, [controls[0]]);
  assert.equal(await stream.matches(frame.stamp), true);
  const duplicate = await stream.observe();
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.stamp, frame.stamp);
  assert.equal(duplicate.text, '');
  assert.deepEqual(duplicate.images, []);
  assert.deepEqual(prompts, []);
});

test('typed capture uses a verified foreground target and the returned pixel grid', async () => {
  const local = createTools({ localOwner: () => true, allowActions: () => true, userName: 'Fixture',
    remote: () => false, ui: () => {}, ask: async () => 'Allow' });
  local.nextTurn();
  const stream = createFrameStream({ ...local, home, current: () => true, signal: new AbortController().signal, allowImages: () => true });
  const frame = await stream.observe({ visual: true });
  assert.deepEqual([frame.images[0].data, frame.width, frame.height], ['YWJj', 800, 640]);
});

function fixture() {
  const ctl = new AbortController();
  const state = { win: { ...win }, guard: 'tab', proof: 'proof', active: true, images: true, reads: 0, shots: 0 };
  const hands = async (op, target) => {
    assert.deepEqual([op, target], ['locate', 'front']);
    return { ok: true, window: state.win, browserGuard: state.guard, pid: 77, proof: state.proof };
  };
  const tools = [
    { name: 'read_window', execute: async ({ target }, ctx) => {
      assert.equal(target, 'front');
      state.reads++;
      ctx.onReadWindow(state.readWin ?? state.win, controls);
      await state.onRead?.();
      return 'Safari — Recipes\n2 AXButton "Next"\nText on screen: ' + (state.text ?? 'Baking');
    } },
    { name: 'take_screenshot', execute: async ({ target }, ctx) => {
      assert.equal(target, 'window:35');
      state.shots++;
      ctx.onReadImage(state.imageWin ?? state.win, [800, 640]);
      state.onCapture?.();
      return { content: [{ type: 'image', mediaType: 'image/jpeg', data: 'YWJj' }] };
    } },
  ];
  const stream = createFrameStream({ hands, tools, home, current: () => state.active, signal: ctl.signal, allowImages: () => state.images });
  return { state, stream, ctl };
}

test('bounded readback settles, deduplicates, invalidates old plans on change and on tab switch', async () => {
  const { state, stream } = fixture();
  const first = await stream.observe({ visual: true });
  assert.deepEqual([first.images.length, first.width, first.height], [1, 800, 640]);
  state.onRead = () => { if (state.reads === 3) state.text = 'Ready'; };
  const next = await stream.observe({ settle: true, visual: true });
  assert.match(next.text, /Ready/);
  assert.equal(state.reads, 4);
  const same = await stream.observe({ settle: true, visual: true });
  assert.equal(same.stamp, next.stamp);
  assert.equal(same.changed, false);
  assert.equal(await stream.matches(first.stamp), false);
  assert.equal(await stream.matches(next.stamp), true);
  state.guard = 'other';
  assert.equal(await stream.matches(next.stamp), false);
  state.guard = 'tab';
  assert.equal(await stream.matches(next.stamp), false);
});

test('blocks background, mismatched or sensitive surfaces', async () => {
  for (const patch of [
    { proof: undefined },
    { win: { ...win, bundle: '' } },
    { readWin: { ...win, id: 40 } },
    { imageWin: { ...win, title: 'Other' } },
    { win: { ...win, app: '1Password' } },
    { text: '4111 1111 1111 1111' },
    { text: 'Password: •••' },
    { active: false },
  ]) {
    const { state, stream } = fixture();
    Object.assign(state, patch);
    assert.equal(await stream.observe({ visual: true }), null);
    if (!patch.imageWin) assert.equal(state.shots, 0);
  }
});

test('no screenshot without consent, revocation during capture discards everything', async () => {
  const { state, stream } = fixture();
  state.images = false;
  const frame = await stream.observe({ visual: true });
  assert.equal(state.shots, 0);
  assert.deepEqual(frame.images, []);
  state.images = true;
  state.onCapture = () => { state.images = false; };
  assert.equal(await stream.observe({ visual: true }), null);
  assert.equal(await stream.matches(frame.stamp), false);
});

test('stop during AX read prevents any capture, no late observation', async () => {
  const { state, stream, ctl } = fixture();
  state.onRead = () => ctl.abort();
  await assert.rejects(stream.observe({ visual: true }), { name: 'AbortError' });
  assert.equal(state.shots, 0);
});
