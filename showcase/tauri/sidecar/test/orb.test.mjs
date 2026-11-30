import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (name) => readFileSync(new URL(`../../../${name}`, import.meta.url));
const bundle = read('roamies/hydra-orb.js');
const manifest = JSON.parse(read('orb-renderer.json'));
const lock = JSON.parse(read('tauri/sidecar/package-lock.json'));
assert.equal(manifest.esbuild, lock.packages['node_modules/esbuild'].version);
assert.match(bundle.toString().split('\n')[0], new RegExp(`Hydra Web ${manifest.web} `));
assert.equal(createHash('sha256').update(bundle).digest('hex'), manifest.files['showcase/roamies/hydra-orb.js'].sha256, 'Orb bundle changed. Regenerate from Hydra Web using scripts/sync-orb-renderer.mjs.');

function boot({ reduced = false, dark = false, generated = true } = {}) {
  const notes = [], media = { matches: reduced }, appearance = { matches: dark }, Roamie = {};
  const surface = { theme: 'light' };
  const clock = { now: () => 0, timeOrigin: 100_000 };
  const matchMedia = (query) => query === '(prefers-color-scheme: dark)' ? appearance : media;
  const sandbox = vm.createContext({ window: { Roamie }, document: { documentElement: { dataset: surface } }, performance: clock, matchMedia, console: { warn: (message) => notes.push(message) } });
  if (generated) vm.runInContext(bundle.toString(), sandbox);
  vm.runInContext(read('roamies/hydra.js').toString(), sandbox);
  let now = 0;
  clock.now = () => now;
  return { Roamie, H: Roamie.hydra, notes, media, appearance, surface, time: (value) => { now = value; } };
}

function recording() {
  const ops = [], stack = [];
  return { ops, globalAlpha: 1, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
    fill() { ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.globalAlpha]); },
    save() { stack.push(this.globalAlpha); }, restore() { this.globalAlpha = stack.pop(); } };
}

{
  const { H, Roamie, time, media } = boot();
  assert.equal(typeof H.createView, 'function', 'overlay mounts the shared engine');
  const orb = H.createView(true);
  Roamie.asleep = true;
  assert.equal(orb.step({}, 24, 2).form, 'sleep');
  const ctx = recording();
  ctx.globalAlpha = 0.5;
  orb.paint(ctx, 100, 100);
  assert.deepEqual(ctx.ops[0], ['fill', 'rgba(255,255,255,0.9)', 0.5], 'the desktop white rim is painted first under the host fade');
  assert.ok(ctx.ops.some(([kind]) => kind === 'stroke'), 'shared renderer draws links');
  assert.equal(ctx.globalAlpha, 0.5);
  const asleepInk = Math.max(...orb.placed.a);

  time(20);
  H.press(12, -5, 24);
  Roamie.wokeAt = 20;
  Roamie.asleep = false;
  for (let i = 1; i <= 30; i++) { time(20 + i * 1000 / 60); orb.step({}, 24, 2); }
  orb.paint(recording(), 100, 100);
  assert.ok(Math.max(...orb.placed.a) > asleepInk, 'tap wake brightens the shared form');

  H.agentEvent({ type: 'start' });
  time(550);
  assert.equal(orb.step({}, 20, 2).form, 'think');
  assert.equal(orb.placed.n, 24, '40 px uses the same geometry tier as 48 px');
  H.agentEvent({ type: 'tool', id: 'one' });
  H.agentEvent({ type: 'tool', id: 'two' });
  H.agentEvent({ type: 'tool', id: 'two' });
  H.agentEvent({ type: 'tool_end', id: 'one' });
  assert.equal(orb.step({ voice: 0.6 }, 24, 2).form, 'work', 'another tool is still open');
  H.agentEvent({ type: 'tool_end', id: 'two' });
  assert.equal(orb.step({ voice: 0.6 }, 32, 2).form, 'speak');
  assert.equal(orb.placed.n, 48, '64 px selects the larger tier');
  H.agentEvent({ type: 'error' });
  orb.step({}, 24, 2);
  assert.equal(orb.stats.error, true, 'the visual renderer consumes error events');
  H.agentEvent({ type: 'start' });
  H.agentEvent({ type: 'tool', id: 'three' });
  H.agentEvent({ type: 'done', stopped: true });
  assert.equal(orb.step({}, 24, 2).form, 'idle', 'Stop clears the open tool visualization');

  H.voiceEvent({ type: 'state', state: 'listening' });
  H.voiceEvent({ type: 'level', v: 0.9 });
  for (let i = 1; i <= 50; i++) { time(550 + i * 1000 / 60); orb.step({}, 24, 2); }
  assert.equal(orb.stats.form, 'listen', 'mic input reaches the desktop ring');
  H.voiceEvent({ type: 'final' });
  media.matches = true;
  time(2000);
  assert.equal(orb.step({}, 24, 2).form, 'idle', 'the finished mic take resets and reduced motion is read live');

  H.agentEvent({ type: 'start' });
  H.agentEvent({ type: 'tool', id: 'never-ended' });
  H.voiceEvent({ type: 'state', state: 'listening' });
  H.voiceEvent({ type: 'level', v: 0.8 });
  H.sleep();
  Roamie.asleep = true;
  assert.equal(orb.step({}, 24, 2).form, 'sleep');
  Roamie.asleep = false;
  time(3200);
  assert.equal(orb.step({}, 24, 2).form, 'idle', 'old tool and mic input cannot color the next wake');
}

{
  const { H, Roamie, time } = boot({ reduced: true });
  const overlay = H.createView(true);
  const drawLens = (state) => {
    const cells = [];
    H.body({ L: 4, put: (...cell) => cells.push(cell) }, 14, 14, 10.5, state);
    return cells;
  };
  const sleep = drawLens({ asleep: true });
  assert.ok(sleep.length > 0);
  time(1000);
  assert.deepEqual(drawLens({ asleep: true }), sleep, 'reduced motion remains still');
  Roamie.asleep = false;
  overlay.step({ mode: 'think' }, 24, 2);
  overlay.paint(recording(), 100, 100);
  assert.deepEqual(drawLens({ asleep: true }), sleep, 'the overlay does not update the notch renderer');
  drawLens({ asleep: false });
  time(2000);
  const awake = drawLens({ asleep: false });
  assert.ok(Math.max(...awake.map(([, , light]) => light)) > Math.max(...sleep.map(([, , light]) => light)));
  assert.ok(awake.every(([x, y, light]) => x >= 0 && x < 28 && y >= 0 && y < 28 && light >= 1 && light <= 4));
}

function linkTone(orb) {
  const ctx = recording();
  orb.paint(ctx, 100, 100);
  return ctx.ops.find(([kind]) => kind === 'stroke')?.[1];
}

{
  const { H, appearance, surface, time } = boot({ reduced: true, dark: true });
  const floating = H.createView(true, 'system'), panel = H.createView(true, 'surface'), notch = H.createView(false);
  for (const view of [floating, panel, notch]) view.step({}, 24, 2);
  assert.match(linkTone(floating), /^rgba\(255,255,255,/, 'a dark startup uses the approved white tone');
  assert.match(linkTone(panel), /^rgba\(29,29,31,/, 'the panel keeps the ink tone');
  assert.match(linkTone(notch), /^rgba\(255,255,255,/, 'the notch keeps the white tone');
  const darkPlacement = [...floating.placed.x, ...floating.placed.y];
  appearance.matches = false;
  time(100);
  floating.step({}, 24, 2);
  assert.match(linkTone(floating), /^rgba\(29,29,31,/, 'light appearance repaints the live overlay in ink');
  assert.deepEqual([...floating.placed.x, ...floating.placed.y], darkPlacement, 'tone does not alter the fixed 48 px pose');
  const panelPlacement = [...panel.placed.x, ...panel.placed.y];
  surface.theme = 'dark';
  panel.step({}, 24, 2);
  assert.match(linkTone(panel), /^rgba\(255,255,255,/, 'a dark panel switches to white independently from the wallpaper');
  assert.deepEqual([...panel.placed.x, ...panel.placed.y], panelPlacement, 'theme does not move the panel orb');
  assert.match(linkTone(floating), /^rgba\(29,29,31,/, 'changing the panel does not recolor the transparent desktop orb');
  assert.match(linkTone(notch), /^rgba\(255,255,255,/, 'changing the panel does not recolor the notch');
  appearance.matches = true;
  H.agentEvent({ type: 'start' });
  H.agentEvent({ type: 'tool', id: 'active' });
  time(200);
  floating.step({}, 24, 2);
  assert.equal(floating.stats.form, 'work');
  assert.equal(floating.placed.n, 24);
  assert.match(linkTone(floating), /^rgba\(255,255,255,/, 'dark appearance paints the same active tool form in white');
  const bands = floating.stats.builtBands;
  assert.ok(bands > 0);
  H.agentEvent({ type: 'tool_end', id: 'active' });
  appearance.matches = false;
  time(300);
  floating.step({}, 24, 2);
  assert.equal(floating.stats.form, 'work', 'a theme change between tools preserves the work latch');
  assert.equal(floating.stats.builtBands, bands, 'the tone handoff preserves the scaffold already built');
  assert.match(linkTone(floating), /^rgba\(29,29,31,/);
}

{
  const { H, Roamie, time, appearance } = boot();
  const floating = H.createView(true, 'system');
  Roamie.asleep = true;
  floating.step({}, 24, 2);
  time(30);
  H.press(4, 4, 24);
  appearance.matches = true;
  Roamie.asleep = false;
  floating.step({}, 24, 2);
  assert.equal(floating.stats.wake, true, 'a tap wake begins even if appearance changes on the same frame');
  assert.match(linkTone(floating), /^rgba\(29,29,31,/, 'the wake uses one renderer for its whole duration');
  for (let frame = 1; frame <= 100; frame++) { time(30 + frame * 1000 / 60); floating.step({}, 24, 2); }
  assert.equal(floating.stats.wake, false, 'the appearance handoff does not replay the wake');
  assert.match(linkTone(floating), /^rgba\(255,255,255,/, 'dark appearance takes effect when the wake finishes');
}

{
  const { H, notes } = boot({ generated: false });
  assert.equal(H.createView(true), null);
  H.body({ put: () => assert.fail('missing renderer must not put cells') }, 14, 14, 10.5, {});
  const dots = [];
  H.cursor({ dot: (...dot) => dots.push(dot) }, 0, 0, 2, 3, { t: 0 });
  assert.equal(dots.length, 17, 'the cursor form still draws without the bundle');
  assert.equal(notes.length, 1, 'one warning, no repetitive logging in the frame loop');
}

console.log('orb tests: shared source bundle, forms, wake, host fade, reduced motion, appearance handoff, notch isolation, and missing bundle passed');
