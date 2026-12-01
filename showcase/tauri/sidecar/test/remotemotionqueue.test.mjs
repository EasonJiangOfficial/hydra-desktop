// Phone View input through the sidecar, with only synthetic pointer coordinates and helper receipts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRemoteView } from '../remoteview.mjs';
import { createViewGate } from '../viewgate.mjs';
import { fakeApi, fakeClock, fakeHelper, fakePeer, flush, SESSION } from './fakeremote.mjs';

const displays = [
  { id: 1, name: 'First', x: 0, y: 0, w: 1000, h: 800, main: true },
  { id: 2, name: 'Second', x: 1000, y: 0, w: 1000, h: 800, main: false },
];

const done = (m) => ({ ev: 'done', n: m.n, ...(m.t === 'move' ? { dragged: true } : {}) });

async function session(t, receiptMs = 75) {
  const clock = fakeClock(), api = fakeApi(), peer = fakePeer(), helper = fakeHelper({ displays, auto: false });
  const gate = createViewGate({ clock }), events = [];
  const r = { clock, peer, helper, gate, events, respond: done };
  helper.answer = false;
  const send = helper.send.bind(helper);
  helper.send = (cmd) => {
    send(cmd);
    events.push({ cmd, at: clock.now() });
    if (cmd.cmd !== 'input') return;
    clock.setTimeout(() => {
      const response = r.respond(cmd);
      if (response) helper.emit(response);
    }, receiptMs);
  };
  const view = createRemoteView({
    api, clock, gate, enabled: () => true, macName: 'Fixture',
    probe: async () => ({ screen: true, ax: true }),
    spawnHelper: () => helper, makePeer: async () => peer, peerOk: async () => true,
    onStop: () => gate.stop(),
  });
  t.after(async () => { view.stop(); await flush(); });
  view.start();
  await flush();
  api.offer(SESSION);
  await flush();
  peer.open();
  peer.phone({ t: 'hello', v: 1, w: 390, h: 844, dpr: 3 });
  await flush();
  return r;
}

test('a slow helper cannot build a long backlog before drag release', async (t) => {
  const r = await session(t);
  const oneWay = 100, start = r.clock.now();
  const reports = [
    { t: 'down', n: 1, x: 0.1, y: 0.5 },
    ...Array.from({ length: 30 }, (_, i) => ({ t: 'move', n: i + 2, x: 0.11 + i / 100, y: 0.5 })),
    { t: 'up', n: 32, x: 0.41, y: 0.5 },
  ];
  const phoneAt = (i) => start + Math.round(i * 1000 / 30);
  for (const [i, message] of reports.entries()) {
    r.clock.setTimeout(() => r.peer.phone(message), phoneAt(i) - start + oneWay);
  }
  await r.clock.advance(5_000);
  const inputs = r.events.filter(({ cmd }) => cmd.cmd === 'input');
  const release = inputs.at(-1);
  const lag = release.at - phoneAt(reports.length - 1);
  assert.equal(inputs[0].cmd.t, 'down');
  assert.equal(inputs[1].cmd.n, 2, 'the first movement is executed');
  assert.deepEqual(inputs.slice(-2).map(({ cmd }) => cmd.n), [31, 32], 'the last movement precedes the release');
  t.diagnostic(`synthetic release: ${lag} ms, ${inputs.length - 2}/30 move reports dispatched`);
  assert.ok(lag <= 300, `expected at most 300 ms to release, observed ${lag} ms`);
});

const point = (r, t, n, x = 0.25) => r.peer.phone({ t, n, x, y: 0.5 });
const posted = (r) => r.events.filter(({ cmd }) => cmd.cmd === 'input').map(({ cmd }) => cmd.n);
const cancelCount = (r) => r.events.filter(({ cmd }) => cmd.cmd === 'cancelPress').length;
const shield = (r, gen, x) => r.helper.emit({ ev: 'windows', gen, list: [
  { id: 7, pid: 70, app: '1Password', bundle: 'com.1password.1password', title: '1Password', bounds: [x, 300, 100, 200] },
] });

async function confirmedDrag(r) {
  point(r, 'down', 1);
  point(r, 'move', 2);
  await r.clock.advance(150);
  assert.deepEqual(posted(r), [1, 2]);
}

async function ownedDrag(r) {
  r.helper.hits.next = { role: 'AXWindow', label: 'Fixture', app: 'Finder', windowDrag: true };
  await confirmedDrag(r);
  assert.equal(r.events.find(({ cmd }) => cmd.cmd === 'input' && cmd.n === 2).cmd.windowDrag, true);
}

const ownedMove = (r, n) => r.events.filter(({ cmd }) => cmd.cmd === 'input' && cmd.n === n).map(({ cmd }) => cmd);

for (const change of ["title", "foreground", "owner"]) {
  test(`owned drag retires when native cannot prove ${change} change was its own move`, async (t) => {
    const r = await session(t);
    await ownedDrag(r);
    r.respond = m => {
      if (m.n !== 3) return done(m);
      r.helper.emit({ ev: 'windows', gen: m.shieldsGen + 1, list: [
        { id: 7, pid: change === 'owner' ? 88 : 42, app: 'Finder', title: change === 'title' ? 'Other' : 'Fixture',
          front: change !== 'foreground', bounds: [100, 80, 450, 332] },
      ] });
      return { ev: 'refused', n: m.n, why: 'changed' };
    };
    point(r, 'move', 3, 0.4);
    await r.clock.advance(300);
    point(r, 'up', 4);
    await r.clock.advance(150);
    assert.deepEqual(ownedMove(r, 3).map(m => m.shieldsGen), [0]);
    assert.deepEqual(posted(r), [1, 2, 3]);
    assert.equal(cancelCount(r), 1);
  });
}

test('owned drag takes exactly one trusted pre-write retry under the new window generation', async (t) => {
  const r = await session(t);
  await ownedDrag(r);
  r.respond = m => {
    if (m.n !== 3 || m.windowDragRetried) return done(m);
    if (m.shieldsGen === 0) r.helper.emit({ ev: 'windows', gen: 1, list: [] });
    return { ev: 'refused', n: m.n, why: 'changed', windowDragRetry: true };
  };
  point(r, 'move', 3, 0.4);
  await r.clock.advance(300);
  point(r, 'up', 4);
  await r.clock.advance(150);
  assert.deepEqual(ownedMove(r, 3).map(m => [m.shieldsGen, m.windowDragRetried]), [[0, undefined], [1, true]]);
  assert.deepEqual(posted(r), [1, 2, 3, 3, 4]);
});

for (const receipt of ['again', 'late', 'partial']) {
  test(`owned drag's ${receipt} receipt retires the press without another action`, async (t) => {
    const r = await session(t);
    await ownedDrag(r);
    r.respond = m => {
      if (m.n !== 3) return done(m);
      if (receipt === 'again') {
        r.helper.emit({ ev: 'windows', gen: m.shieldsGen + 1, list: [] });
        return { ev: 'refused', n: m.n, why: 'changed', windowDragRetry: true };
      }
      if (receipt === 'partial') return { ev: 'done', n: m.n, partial: true };
      return null;
    };
    point(r, 'move', 3, 0.4);
    await r.clock.advance(2000);
    r.helper.emit({ ev: 'done', n: 3, dragged: true });
    point(r, 'up', 4);
    await r.clock.advance(150);
    assert.deepEqual(posted(r), receipt === 'again' ? [1, 2, 3, 3] : [1, 2, 3]);
    assert.equal(cancelCount(r), 1);
  });
}

test('owned drag ignores a pre-write retry without the matching layout and focus evidence', async (t) => {
  const r = await session(t);
  await ownedDrag(r);
  r.respond = m => m.n === 3 ? { ev: 'refused', n: m.n, why: 'changed', windowDragRetry: true } : done(m);
  point(r, 'move', 3, 0.4);
  await r.clock.advance(300);
  point(r, 'up', 4);
  await r.clock.advance(150);
  assert.deepEqual(posted(r), [1, 2, 3]);
  assert.equal(cancelCount(r), 1);
});

test('owned drag with a stale local display preflight clears the native press before release', async (t) => {
  const r = await session(t);
  await ownedDrag(r);
  point(r, 'move', 3, 0.4);
  await flush();
  point(r, 'move', 4, 0.45);
  r.helper.emit({ ev: 'displays', list: displays });
  await r.clock.advance(350);
  point(r, 'up', 5);
  await r.clock.advance(150);
  assert.deepEqual(posted(r), [1, 2, 3]);
  assert.equal(cancelCount(r), 1);
});

async function pendingMotion(r) {
  point(r, 'move', 3, 0.28);
  await flush(); // the helper has not acknowledged 3
  point(r, 'move', 4, 0.4);
  point(r, 'move', 5, 0.5);
}

test('a protected intermediate point is still refused between valid movements', async (t) => {
  const r = await session(t);
  await confirmedDrag(r);
  shield(r, 1, 390);
  await pendingMotion(r);
  point(r, 'up', 6, 0.5);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3, 5, 6]);
  assert.deepEqual(r.peer.of('refused').map(({ n, why }) => [n, why]), [[4, 'secret']]);
  assert.equal(cancelCount(r), 0);
});

test('a shield change before dispatch cancels coalesced motion without delivering its release', async (t) => {
  const r = await session(t);
  await confirmedDrag(r);
  await pendingMotion(r);
  shield(r, 1, 390); // covers displaced sample 4 only
  point(r, 'up', 6, 0.5);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3]);
  assert.equal(cancelCount(r), 1);
  point(r, 'down', 7);
  point(r, 'move', 8);
  point(r, 'up', 9);
  await r.clock.advance(250);
  assert.deepEqual(posted(r), [1, 2, 3, 7, 8, 9], 'a later gesture is still usable');
});

test('a normal window change keeps current shields on the selected movement', async (t) => {
  const r = await session(t);
  await confirmedDrag(r);
  await pendingMotion(r);
  r.helper.emit({ ev: 'windows', gen: 1, list: [
    { id: 12, pid: 85, app: 'TextEdit', title: 'Fixture', bounds: [400, 300, 100, 200] },
  ] });
  point(r, 'up', 6, 0.5);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3, 5, 6]);
  assert.equal(r.events.find(({ cmd }) => cmd.cmd === 'input' && cmd.n === 5).cmd.shieldsGen, 1);
  assert.equal(cancelCount(r), 0);
});

test('successful cursor movement without a held-button or window receipt stays FIFO', async (t) => {
  const r = await session(t);
  r.respond = (m) => ({ ev: 'done', n: m.n });
  await confirmedDrag(r);
  await pendingMotion(r);
  point(r, 'up', 6, 0.5);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3, 4, 5, 6]);
  assert.equal(cancelCount(r), 0);
});

test('loss of native held state invalidates the already coalesced movement', async (t) => {
  const r = await session(t);
  await confirmedDrag(r);
  await pendingMotion(r);
  r.respond = (m) => m.n === 3 ? { ev: 'done', n: m.n } : done(m);
  point(r, 'up', 6, 0.5);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3]);
  assert.equal(cancelCount(r), 1);
});

test('a transient agent guard transition invalidates pending coalesced motion', async (t) => {
  const r = await session(t);
  await confirmedDrag(r);
  await pendingMotion(r);
  const turn = r.gate.turn();
  turn.done();
  point(r, 'up', 6, 0.5);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3]);
  assert.equal(cancelCount(r), 1);
});

test('a terminal native refusal cancels before the release rather than using an old point', async (t) => {
  const r = await session(t);
  await confirmedDrag(r);
  await pendingMotion(r);
  r.respond = (m) => m.n === 5 ? { ev: 'refused', n: m.n, why: 'changed' } : done(m);
  point(r, 'up', 6, 0.5);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3, 5, 5], 'retry the selected point in order');
  assert.equal(cancelCount(r), 1);
});

test('a timed-out native receipt cancels once and a late answer does not revive the press', async (t) => {
  const r = await session(t);
  await confirmedDrag(r);
  await pendingMotion(r);
  r.respond = (m) => m.n === 5 ? null : done(m);
  point(r, 'up', 6, 0.5);
  await r.clock.advance(2_000);
  assert.deepEqual(posted(r), [1, 2, 3, 5]);
  assert.equal(cancelCount(r), 1);
  r.helper.emit({ ev: 'done', n: 5 });
  point(r, 'down', 7);
  point(r, 'move', 8);
  point(r, 'up', 9);
  await r.clock.advance(250);
  assert.deepEqual(posted(r), [1, 2, 3, 5, 7, 8, 9]);
  assert.equal(cancelCount(r), 1);
});

for (const [event, interrupt] of [
  ['repeated cancel', (r) => { r.peer.phone({ t: 'cancel' }); r.peer.phone({ t: 'cancel' }); }],
  ['repeated Stop', (r) => { r.peer.phone({ t: 'stop' }); r.peer.phone({ t: 'stop' }); }],
  ['display resize', (r) => r.helper.emit({ ev: 'geom', gen: 1, display: 1, w: 960, h: 768 })],
  ['disconnect', (r) => r.peer.drop()],
]) {
  test(`${event} never flushes coalesced motion or the obsolete release`, async (t) => {
    const r = await session(t);
    await confirmedDrag(r);
    await pendingMotion(r);
    // Display geometry owns its own native capture reset and clears the press.
    if (event === 'display resize') point(r, 'up', 6, 0.5);
    interrupt(r);
    if (event !== 'display resize') point(r, 'up', 6, 0.5);
    await r.clock.advance(500);
    assert.deepEqual(posted(r), [1, 2, 3]);
    assert.equal(cancelCount(r), event === 'repeated cancel' ? 2 : event === 'display resize' ? 0 : 1);
  });
}

test('a money answer is an ordering boundary and a decline cannot later spend', async (t) => {
  const r = await session(t);
  r.helper.hits.next = { role: 'AXButton', label: 'Pay $24.99', app: 'Store' };
  r.peer.phone({ t: 'click', n: 99, x: 0.25, y: 0.5, b: 'l', c: 1 });
  await flush();
  const [{ id }] = r.peer.of('ask');
  delete r.helper.hits.next;
  await confirmedDrag(r);
  point(r, 'move', 3, 0.28);
  await flush();
  point(r, 'move', 4, 0.3);
  r.peer.phone({ t: 'answer', id, yes: false });
  r.peer.phone({ t: 'answer', id, yes: true });
  point(r, 'move', 5, 0.32);
  point(r, 'up', 6);
  await r.clock.advance(500);
  assert.deepEqual(posted(r), [1, 2, 3, 4, 5, 6]);
});
