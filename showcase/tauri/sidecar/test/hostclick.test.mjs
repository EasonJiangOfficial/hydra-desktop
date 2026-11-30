// The overlay's click-through (showcase/roamies/host.js): a button that appears under a cursor that isn't moving takes
// the click without the mouse having to move first. Regression: "Don't install" needed three presses while the
// reply was still being spoken. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {};
const calls = [], timers = [], timeouts = [];
const el = () => new Proxy({ style: {}, setAttribute: noop, addEventListener: noop, focus: noop }, { get: (t, k) => (k in t ? t[k] : noop) });
let over = false; // whether the page has something clickable under the cursor
const window = {
  __TAURI__: { core: { invoke: (cmd, args) => { calls.push([cmd, args]); return Promise.resolve(true); } } },
  Roamie: { ptr: () => over },
};
const ctx = {
  window, Roamie: window.Roamie, navigator: { platform: 'MacIntel' }, performance, Math, JSON, Promise, Set, Map, Array, Object, String, Number, RegExp, Date,
  document: { createElement: el, addEventListener: noop, body: el(), hidden: false },
  addEventListener: noop, dispatchEvent: noop, Event,
  setTimeout: (f, ms) => { timeouts.push([f, ms]); return timeouts.length; }, clearTimeout: noop,
  clearInterval: noop, setInterval: (f, ms) => { timers.push([f, ms]); return timers.length; },
  matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, innerWidth: 1512, innerHeight: 982,
};
vm.runInNewContext(fs.readFileSync(new URL('../../../roamies/host.js', import.meta.url), 'utf8'), ctx);
const hot = () => calls.filter(([c]) => c === 'set_hot').map(([, a]) => a.hot);
const tick = () => timers.filter(([, ms]) => ms <= 200).forEach(([f]) => f());

window.__roamiePtr(700, 120, 0);
assert.deepEqual(hot(), [false], 'nothing there: clicks go through');
over = true; // the Allow buttons grow into place under the resting cursor; the shell sends nothing new
tick();
assert.deepEqual(hot(), [false, true], 'the next check makes the window take the click');
tick();
assert.deepEqual(hot(), [false, true], 'no repeat while nothing changes');
over = false; tick();
assert.deepEqual(hot(), [false, true, false], 'and lets clicks through again once it has gone');
console.log('host click-through tests: passed');

// Regression (#108): hiding the Roamie (the summon keys) while it was talking left the voice going.
{
  let hidden = 0, hushed = 0, talking = true;
  const agent = { visible: true, hide: () => { hidden++; agent.visible = false; }, show: () => false, act: noop };
  window.Roamie.tiles = [{ creature: { agent } }];
  window.Roamie.voiceOut = { playing: () => talking, stop: () => { hushed++; talking = false; } };
  calls.length = 0;
  window.__roamieHost({ kind: 'summon' });
  assert.equal(hidden, 1);
  assert.equal(hushed, 1, 'the voice stops');
  assert.ok(calls.some(([c, a]) => c === 'sidecar_send' && a.msg.type === 'menu' && a.msg.id === 'stop'), 'the answer stops too');
  // Not talking: hiding sends no stop.
  agent.visible = true; calls.length = 0;
  window.__roamieHost({ kind: 'summon' });
  assert.ok(!calls.some(([c, a]) => c === 'sidecar_send' && a.msg.id === 'stop'));
  console.log('host hide-stops-voice tests: passed');
}

// The real shell sends the same overlay event for the global Escape key.
{
  let hidden = 0, stoppedVoice = 0;
  const agent = window.Roamie.tiles[0].creature.agent;
  agent.visible = false;
  agent.hide = () => { hidden++; agent.visible = false; };
  window.Roamie.voiceOut = { playing: () => false, stop: () => stoppedVoice++ };
  const stops = () => calls.filter(([cmd, args]) => cmd === 'sidecar_send' && args.msg.id === 'stop').map(([, args]) => args.msg);
  const watch = () => calls.filter(([cmd]) => cmd === 'esc_watch').at(-1)?.[1]?.on;
  calls.length = 0;
  window.__roamieHost({ kind: 'local_turn_stop', id: 7 });
  tick();
  assert.equal(watch(), true, 'a submitted request registers Escape even before a reply appears');
  window.__roamieHost({ kind: 'esc' });
  assert.equal(stops().length, 1);
  assert.equal(stops()[0].localTurnId, 7);
  assert.equal(hidden, 0);
  window.__roamieHost({ kind: 'local_turn_stop', id: null });
  tick();
  assert.equal(watch(), false, 'settling a request restores the prior Escape registration');
  window.__roamieHost({ kind: 'esc' });
  assert.equal(stops().length, 1);
  assert.equal(stoppedVoice, 1);
  agent.visible = true;
  window.__roamieHost({ kind: 'esc' });
  assert.equal(hidden, 1, 'Escape still dismisses an idle visible overlay');
  assert.equal(stops().length, 1);
  agent.visible = true;
  window.Roamie.voiceOut.playing = () => true;
  window.__roamieHost({ kind: 'esc' });
  assert.equal(stops().length, 2);
  assert.equal(stops()[1].localTurnId, undefined, 'an active reply still stops without a pending marker');
}

{
  const agent = window.Roamie.tiles[0].creature.agent;
  agent.visible = false;
  window.Roamie.voiceOut = { playing: () => false, stop: noop };
  const stops = () => calls.filter(([cmd, args]) => cmd === 'sidecar_send' && args.msg.id === 'stop').map(([, args]) => args.msg.localTurnId);
  const marker = (id) => window.__roamieHost({ kind: 'local_turn_stop', id });
  const escapeDuringMove = () => {
    window.__roamieMoved();
    window.__roamieHost({ kind: 'esc' });
    return timeouts.findLast(([, ms]) => ms === 150)[0];
  };

  calls.length = 0;
  marker(107);
  const releaseOld = escapeDuringMove();
  assert.deepEqual(stops(), []);
  marker(108);
  releaseOld();
  assert.deepEqual(stops(), [], 'Escape received for 107 does not stop 108 after the move');

  escapeDuringMove()();
  assert.deepEqual(stops(), [108], 'Escape still stops the same request after the move');

  marker(null);
  const releaseIdle = escapeDuringMove();
  marker(109);
  releaseIdle();
  assert.deepEqual(stops(), [108], 'Escape received while idle does not stop a later request');

  marker(null);
  const releaseIdleOverlay = escapeDuringMove();
  agent.visible = true;
  releaseIdleOverlay();
  assert.equal(agent.visible, false, 'Escape still dismisses an idle overlay after the move');
  assert.deepEqual(stops(), [108]);
}

{
  const agent = window.Roamie.tiles[0].creature.agent;
  const carry = [];
  agent.visible = true;
  agent.carry = (...args) => carry.push(args);
  window.__roamieHost({ kind: 'orb_mode', detached: true });
  window.__roamieHost({ kind: 'orb_drag', x: 1005, y: 350 });
  window.__roamieMoved(true);
  assert.equal(agent.visible, true, 'a display move during sidebar carry does not hide the held Orb');
  assert.equal(window.Roamie.orbDrag, true);
  assert.equal(carry.length, 1);
}

// The native shell sends the screen geometry before notifying a move.
{
  const screen = { ...ctx, window: {} };
  vm.runInNewContext(fs.readFileSync(new URL('../../../roamies/core.js', import.meta.url), 'utf8'), screen);
  window.Roamie.setSafe = (geometry) => {
    screen.window.Roamie.setSafe(geometry);
    window.Roamie.origin = screen.window.Roamie.origin;
  };
  const ink = fs.readFileSync(new URL('../../../roamies/ink.js', import.meta.url), 'utf8');
  const start = ink.indexOf('  const parked = new Map();');
  const end = ink.indexOf('  const parkedMarks = ', start);
  assert.ok(start >= 0 && end > start);
  const marks = [];
  Object.assign(ctx, { R: window.Roamie, marks, touch: noop, syncClearAll: noop });
  vm.runInNewContext(`${ink.slice(start, end)}\nRoamie.ink = { moved };`, ctx);

  window.__roamieSafe({ ox: 0, oy: 0 });
  window.__roamieMoved();
  const first = { part: 'first screen', alive: true };
  marks.push(first);
  window.__roamieSafe({ ox: 1440, oy: -100 });
  window.__roamieMoved(true);
  assert.deepEqual(marks, [], 'moving a carried Orb parks ink on the old display');

  const second = { part: 'second screen', alive: true };
  marks.push(second);
  window.__roamieSafe({ ox: 1440 });
  window.__roamieMoved();
  assert.deepEqual(marks, [], 'an incomplete geometry still uses the projected display origin');
  window.__roamieSafe({});
  window.__roamieMoved();
  assert.deepEqual(marks, [first], 'an unchanged caller restores only the returning display ink');
  window.__roamieSafe({ ox: 1440, oy: -100 });
  window.__roamieMoved(true);
  assert.deepEqual(marks, [second], 'returning across displays restores the second display ink exactly once');
}
