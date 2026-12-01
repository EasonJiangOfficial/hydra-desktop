// Exercise the production desktop pointer handlers with a single overlay orb and a canvas event target.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const core = readFileSync(new URL('../../../roamies/core.js', import.meta.url), 'utf8');
const host = readFileSync(new URL('../../../roamies/host.js', import.meta.url), 'utf8');
const noop = () => {};

function fixture() {
  const overlay = new EventTarget(), canvasEvents = new EventTarget();
  const held = [], calls = [], presses = [];
  const canvas = {
    style: {}, getContext: () => ({}), setPointerCapture: (id) => held.push(id),
    addEventListener: canvasEvents.addEventListener.bind(canvasEvents),
  };
  const window = {};
  vm.runInNewContext(core, {
    window, document: { addEventListener: noop },
    performance, URLSearchParams, location: { search: '' },
    matchMedia: () => ({ matches: false }), addEventListener: overlay.addEventListener.bind(overlay),
    innerWidth: 1440, innerHeight: 900, devicePixelRatio: 2, requestAnimationFrame: noop,
  });
  const R = window.Roamie;
  R.hydra = { press: (...origin) => presses.push(origin) };
  R.orbTap = () => calls.push('tap');
  const mover = { x: 500, y: 600, radius: 30, speed: 0 };
  R.register({
    id: 'sidekick',
    create: () => ({
      mover, agent: {
        drop: (x, y) => calls.push(['drop', x, y]),
        place: (x, y) => calls.push(['place', x, y]),
      },
    }),
  });
  R.bootDesktop(canvas);
  const fire = (type, x, y, { button = 0, pointerId = 1 } = {}) => {
    const event = new Event(type);
    Object.defineProperties(event, {
      target: { value: canvas }, clientX: { value: x }, clientY: { value: y },
      pointerId: { value: pointerId }, button: { value: button },
    });
    (type === 'pointerdown' ? overlay : canvasEvents).dispatchEvent(event);
  };
  return { R, fire, calls, mover, held, presses };
}

{
  const { R, fire, calls, mover, held, presses } = fixture();
  fire('pointerdown', 504, 595);
  assert.deepEqual(presses, [[4, -5, 24]], 'only the accepted orb press records its local origin');
  fire('pointermove', 900, 150);
  assert.deepEqual(presses.at(-1), [null], 'a drag clears the possible tap wake origin');
  mover.speed = 2300;
  assert.equal(R.ptr(900, 150), true, 'the shell keeps the overlay clickable outside the old hitbox');
  fire('pointerup', 900, 150, { pointerId: 2 });
  assert.equal(R.ptr(900, 150), true, 'another pointer cannot release the drag');
  fire('pointerup', 900, 150);
  fire('lostpointercapture', 900, 150);
  assert.deepEqual(held, [1]);
  assert.deepEqual(calls, [['drop', 896, 155]], 'a fast drag drops at release with the original grab offset');
  assert.equal(!!mover.flung, false, 'the orb does not fly away');
  assert.equal(R.ptr(900, 150), false, 'click-through resumes after releasing the pointer');
}

{
  const { fire, calls } = fixture();
  fire('pointerdown', 500, 600);
  fire('pointermove', 492, 600);
  fire('pointerup', 492, 600);
  assert.deepEqual(calls, [['drop', 492, 600]], 'the 6 px gesture threshold also controls docking');
}

{
  const { fire, calls } = fixture();
  fire('pointerdown', 500, 600);
  fire('pointermove', 400, 600);
  fire('pointermove', 500, 600);
  fire('pointerup', 500, 600);
  assert.deepEqual(calls, [['drop', 500, 600]], 'a drag that returns to its start never becomes a voice tap');
  fire('pointerdown', 500, 600);
  fire('pointermove', 503, 602);
  fire('pointerup', 503, 602);
  assert.deepEqual(calls, [['drop', 500, 600], 'tap']);
}

for (const type of ['pointercancel', 'lostpointercapture']) {
  const { fire, calls, presses } = fixture();
  fire('pointerdown', 500, 600);
  fire('pointermove', 400, 600);
  fire(type, 400, 600);
  fire('pointerup', 400, 600);
  assert.deepEqual(calls, [['place', 500, 600]], 'cancel restores its position without a new dock or voice tap');
  assert.deepEqual(presses.at(-1), [null]);
}

{
  const { R, fire, calls, held, presses } = fixture();
  fire('pointerdown', 500, 600, { button: 2 });
  fire('pointerup', 500, 600);
  R.orbAttached = true;
  fire('pointerdown', 500, 600);
  fire('pointerup', 500, 600);
  R.orbAttached = false;
  R.orbDrag = true;
  fire('pointerdown', 500, 600);
  fire('pointerup', 500, 600);
  assert.deepEqual(held, [], 'the right-click, attached orb and existing sidebar drag do not take the pointer');
  assert.deepEqual(calls, []);
  assert.deepEqual(presses, []);
}

{
  const { R, fire, calls } = fixture();
  fire('pointerdown', 500, 600);
  fire('pointermove', 400, 600);
  R.orbAttached = true;
  fire('pointerup', 400, 600);
  assert.deepEqual(calls, [['place', 500, 600]], 'a simultaneous attach cancels a floating drop');
}

{
  let now = 100, nextFrame;
  const window = {}, drawn = [];
  const canvas = { style: {}, addEventListener: noop, getContext: () => ({
    setTransform: noop, clearRect: noop, save: noop, restore: noop,
  }) };
  vm.runInNewContext(core, {
    window, document: { addEventListener: noop }, performance: { now: () => now }, URLSearchParams, location: { search: '' },
    matchMedia: () => ({ matches: false }), addEventListener: noop,
    innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1,
    requestAnimationFrame: (frame) => { nextFrame = frame; },
  });
  const R = window.Roamie;
  R.register({ id: 'sidekick', create(env) {
    const mover = new R.Mover(env);
    mover.dragging = true;
    return {
      mover, update: (dt, env) => mover.update(dt, env),
      draw: () => drawn.push([mover.x, mover.y]),
    };
  } });
  R.bootDesktop(canvas);
  R.ptr(980, 350, 0);
  now = 108;
  R.ptr(1005, 350, 8);
  now = 116;
  R.ptr(150, 350, 16, true);
  nextFrame(now);
  assert.deepEqual(drawn, [[150, 350]], 'the held Orb draws directly in the destination coordinates on its first frame');
}

{
  const window = {}, overlay = new EventTarget();
  const ctx = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) };
  const canvas = { style: {}, getContext: () => ctx, addEventListener: noop };
  const docks = new Map([['hydra.orb.800x600', '[444,222]']]);
  const sandbox = vm.createContext({
    window, document: { documentElement: {}, addEventListener: noop, createElement: () => canvas },
    getComputedStyle: () => ({ getPropertyValue: () => '#1D1D1F' }),
    MutationObserver: class { observe() {} },
    localStorage: { getItem: (key) => docks.get(key), setItem: (key, value) => docks.set(key, value) },
    performance, URLSearchParams, location: { search: '' },
    matchMedia: () => ({ matches: false }), addEventListener: overlay.addEventListener.bind(overlay),
    innerWidth: 1100, innerHeight: 720, devicePixelRatio: 2,
    requestAnimationFrame: noop, // no frame before either drop
  });
  vm.runInContext(core, sandbox);
  const R = sandbox.Roamie = window.Roamie;
  R.hydra = { createView: () => null };
  for (const name of ['glass', 'agent', '10-dither', '12-sidekick']) {
    vm.runInContext(readFileSync(new URL(`../../../roamies/${name}.js`, import.meta.url), 'utf8'), sandbox);
  }
  R.bootDesktop(canvas);
  const { agent } = R.tiles[0].creature;
  R.setSafe({ right: 54, bottom: 42 });
  agent.drop(950, 650);
  assert.equal(docks.get('hydra.orb.1100x720'), '[950,644]', 'first drop uses the current viewport and safe bounds before paint');
  assert.equal(docks.get('hydra.orb.800x600'), '[444,222]', 'the previous display dock is untouched');

  sandbox.innerWidth = 1020;
  sandbox.innerHeight = 700;
  R.setSafe({ right: 56, bottom: 38 });
  overlay.dispatchEvent(new Event('resize'));
  agent.drop(980, 680);
  assert.equal(docks.get('hydra.orb.1020x700'), '[930,628]', 'resize updates the drop geometry before paint');
  assert.equal(docks.get('hydra.orb.1100x720'), '[950,644]');

  sandbox.getAgent = () => agent;
  sandbox.cursor = [500, 300];
  sandbox.held = { q: [] };
  vm.runInContext(host.match(/  window\.__roamieOrbDrop = \([^)]+\) => \{[\s\S]*?\n  \};/)[0], sandbox);
  agent.carry(true, 520, 310);
  R.orbDrag = true;
  window.__roamieOrbDrop(undefined, undefined, true);
  assert.equal(R.orbDrag, true, 'a return received during a screen move stays ordered');
  const [returned] = sandbox.held.q;
  sandbox.held = null;
  window.__roamieOrbDrop(returned.x, returned.y, returned.reattach);
  assert.equal(R.orbDrag, false);
  assert.equal(R.tiles[0].creature.mover.dragging, false);
  assert.equal(docks.get('hydra.orb.1020x700'), '[930,628]', 'returning to the main window preserves the desktop dock');
  assert.equal(agent.pos.x, 930);
  assert.equal(agent.pos.y, 628);

  R.orbDrag = true;
  agent.carry(true, 1000, 350);
  sandbox.held = { q: [] };
  window.__roamieOrbDrop(150, 350, false, [1440, 900]);
  R.setSafe({ left: 0, right: 19, bottom: 43 });
  const [crossed] = sandbox.held.q;
  sandbox.held = null;
  window.__roamieOrbDrop(crossed.x, crossed.y, crossed.reattach, crossed.size);
  assert.equal(docks.get('hydra.orb.1440x900'), '[150,350]', 'the destination dock saves before the native viewport settles');
  assert.equal(docks.get('hydra.orb.1020x700'), '[930,628]', 'crossing to a different size preserves the origin dock');

  sandbox.innerWidth = 1440;
  sandbox.innerHeight = 900;
  sandbox.devicePixelRatio = 1;
  overlay.dispatchEvent(new Event('resize'));

  docks.set('hydra.orb.1440x900', '[300,280]');
  const orbMode = host.match(/    if \(m\.kind === 'orb_mode'\) \{[\s\S]*?(?=\n    if \(m\.kind === 'wake_phrase'\))/)[0];
  sandbox.pushOrb = noop;
  vm.runInContext(`window.applyMode = (m) => { ${orbMode} }`, sandbox);
  window.applyMode({ kind: 'orb_mode', detached: true });
  agent.carry(true, 500, 400);
  R.orbDrag = true;
  window.applyMode({ kind: 'orb_mode', detached: false });
  window.__roamieOrbDrop(600, 700);
  assert.equal(docks.get('hydra.orb.1440x900'), '[300,280]', 'a stale outside release after explicit attach cannot save a dock');
  assert.equal(R.orbDrag, false);
  assert.equal(R.tiles[0].creature.mover.dragging, false);
  assert.equal(agent.pos.x, 300);
  assert.equal(agent.pos.y, 280);

  window.applyMode({ kind: 'orb_mode', detached: true });
  window.__roamieOrbDrop(600, 700);
  assert.equal(docks.get('hydra.orb.1440x900'), '[300,280]', 'attaching then detaching does not restore a canceled carry');
}

console.log('floating orb drag tests: passed');
