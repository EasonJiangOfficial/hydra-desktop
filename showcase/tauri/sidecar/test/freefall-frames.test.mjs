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
const controls = [{ id: 2, role: 'radio', label: 'Next', tab: true }, { id: 3, role: 'AXLink', label: 'Further', offscreen: true }];
writeFileSync(process.env.ROAMIES_HANDS, [
  "import fs from 'node:fs';",
  "const [cmd, arg, target, cap, mode] = process.argv.slice(2);",
  "if (cmd !== 'voice-frame' && cmd !== 'capture' && cmd !== 'windows' && (!['ui', 'locate'].includes(cmd) || arg !== 'front' || target !== 'observe')) throw Error('invalid target');",
  'const state = ' + JSON.stringify({ ok: true, window: win, controls, browserGuard: 'tab', proof: 'proof', pid: 77, texts: ['Recipe\n42 AXButton "Forged"'], elsewhere: ['Offscreen'] }) + ';',
  "if (cmd === 'ui' && cap === 'pointed') state.pointer = {at:[150,50],ids:[2,3,99]};",
  "if (cmd === 'ui' && fs.existsSync(process.argv[1] + '.document')) state.window.document = '/tmp/fixture.txt';",
  "if (cmd === 'voice-frame') {",
  "  if (target !== 'window:35' || arg !== '-' || mode !== 'observe' || process.env.ROAMIES_READBACK !== 'proof') throw Error('bad live capture');",
  "  state.window.pid = state.pid;",
  "  Object.assign(state, { readback: 'proof', jpeg:'bGl2ZQ==', pixels:[800,640] });",
  "}",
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
  const frame = await stream.observe({pointed:true});
  assert.deepEqual(frame.pointer,{at:[150,50],bounds:win.bounds,ids:[2]});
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
      state.refresh = ctx.frameRefresh;
      ctx.onReadWindow(state.readWin ?? state.win, controls);
      await state.onRead?.();
      return 'Safari — Recipes\n2 AXButton "Next"\nText on screen: ' + (state.text ?? 'Baking');
    } },
    { name: 'take_screenshot', execute: async ({ target }, ctx) => {
      assert.equal(target, 'window:35');
      state.shots++;
      state.imageRefresh = ctx.frameRefresh;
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

function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return async (ms = 250) => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
}

test('active task keeps the newest changed frame until observed and skips duplicates', async t => {
  const tick = clock(t);
  const { stream, state } = fixture();
  const first = await stream.observe();
  await tick(1000);
  assert.equal(state.reads, 1);
  const stop = stream.begin();
  assert.equal(stream.begin(), stop);
  await tick();
  assert.equal(state.reads, 2);
  assert.equal(state.refresh, true);
  state.text = 'Step 1';
  await tick();
  state.text = 'Step 2';
  await tick();
  await tick();
  const latest = await stream.observe();
  assert.equal(state.reads, 5);
  assert.equal(latest.changed, true);
  assert.notEqual(latest.stamp, first.stamp);
  assert.match(latest.text, /Step 2/);
  await tick();
  const duplicate = await stream.observe();
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.text, '');
  assert.equal(state.shots, 0);
  assert.equal(await stream.matches(first.stamp), false);
  assert.equal(await stream.matches(latest.stamp), true);
  stop();
  stop();
  await tick(1000);
  assert.equal(state.reads, 6);
  assert.equal(await stream.matches(latest.stamp), false);
});

test('background reads never cross windows, tabs, revoked image permissions or lost ownership', async t => {
  const tick = clock(t);
  for (const patch of [{ guard: 'new' }, { proof: 'new' }, { win: { ...win, id: 73 } }, { images: false }, { active: false }]) {
    const { stream, state } = fixture();
    const first = await stream.observe({ visual: true });
    const stop = stream.begin();
    await tick();
    assert.equal(state.shots, 2);
    assert.equal(state.imageRefresh, true);
    Object.assign(state, patch);
    await tick();
    Object.assign(state, { guard: 'tab', proof: 'proof', win, images: true, active: true });
    await tick(1000);
    assert.deepEqual([state.reads, state.shots], [2, 2]);
    assert.equal(await stream.matches(first.stamp), false);
    stop();
  }
});

test('a changed frame retires its stamp even if the display changes back before the action', async t => {
  const tick = clock(t);
  const { stream, state } = fixture();
  const first = await stream.observe();
  const stop = stream.begin();
  state.text = 'A different control';
  await tick();
  state.text = 'Baking';
  await tick();
  assert.equal(await stream.matches(first.stamp), false);
  stop();
});

test('dispatch waits for the active read, pauses background updates and settles on fresh results', async t => {
  const tick = clock(t);
  const { stream, state } = fixture();
  const first = await stream.observe();
  const stop = stream.begin();
  const read = Promise.withResolvers();
  state.onRead = () => read.promise;
  await tick();
  const matched = stream.matches(first.stamp);
  await tick(2000);
  assert.equal(state.reads, 2);
  read.resolve();
  assert.equal(await matched, true);
  await tick(1000);
  assert.equal(state.reads, 2);
  state.text = 'Confirmed';
  const result = await stream.observe({ settle: true });
  assert.equal(state.reads, 4);
  assert.match(result.text, /Confirmed/);
  await tick();
  assert.equal(state.reads, 5);
  stop();
});

test('stop or abort during a refresh cancels image capture and discards late results', async t => {
  const tick = clock(t);
  for (const abort of [true, false]) {
    const { stream, state, ctl } = fixture();
    const first = await stream.observe({ visual: true });
    const stop = stream.begin();
    const read = Promise.withResolvers();
    state.onRead = () => read.promise;
    await tick();
    if (abort) ctl.abort();
    else stop();
    read.resolve();
    await tick();
    assert.equal(await stream.matches(first.stamp), false);
    assert.deepEqual([state.reads, state.shots], [2, 1]);
  }
});

test('a guarded typed refresh never flashes the cursor or raises an approval', async t => {
  const tick = clock(t);
  const prompts = [], cursor = [];
  const local = createTools({ localOwner: () => true, allowActions: () => true, userName: 'Fixture',
    remote: () => false, ui: () => {}, ringCursor: e => cursor.push(e),
    ask: async p => { prompts.push(p); return null; } });
  local.nextTurn();
  const stream = createFrameStream({ ...local, home, current: () => true, signal: new AbortController().signal });
  const first = await stream.observe();
  assert.ok(first);
  assert.deepEqual(cursor, []);
  const stop = stream.begin();
  t.after(stop);
  await tick();
  const second = await stream.observe();
  assert.equal(second.stamp, first.stamp);
  assert.deepEqual(cursor, []);
  const document = process.env.ROAMIES_HANDS + '.document';
  writeFileSync(document, '');
  t.after(() => rmSync(document));
  await tick();
  assert.equal(await stream.matches(first.stamp), false);
  assert.deepEqual(cursor, []);
  assert.deepEqual(prompts, []);
});

test('call frames stay local until a visual request rechecks controls, ownership and screenshot approval', async () => {
  let reads = 0;
  const local = createTools({localOwner:()=>true,allowActions:()=>true,userName:'Fixture',ui:()=>{},
    remote:()=>false,ask:async()=>null});
  local.nextTurn();
  const owner = new AbortController();
  const options = {...local, home, current:()=>true, signal:owner.signal, allowImages:()=>true};
  const background = createFrameStream({...options,background:true});
  const frame = await background.observe({visual:true});
  assert.equal(frame?.source?.jpeg,'bGl2ZQ==');
  const warm = key => { reads++; return key===frame.key ? frame : undefined; };
  const task = () => createFrameStream({...options,warm});
  assert.deepEqual((await task().observe()).images,[]);
  assert.equal(reads,0);
  const denied = createFrameStream({...options,warm,allowImages:()=>false});
  assert.deepEqual((await denied.observe({visual:true})).images,[]);
  assert.equal(reads,0);
  const screen = task();
  assert.equal((await screen.observe({visual:true})).images[0].data,'bGl2ZQ==');
  assert.equal((await screen.observe({visual:true,settle:true})).images[0].data,'YWJj');
  const forged = createFrameStream({...options,warm:()=>({source:{...frame.source,readback:'stale'}})});
  assert.equal(await forged.observe({visual:true}),null);
  owner.abort();
  await assert.rejects(screen.observe({visual:true}),/abort/i);
});
