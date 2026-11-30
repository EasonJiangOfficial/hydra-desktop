import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRemoteView } from '../remoteview.mjs';
import { createViewGate } from '../viewgate.mjs';
import { fakeApi, fakeClock, fakeHelper, fakePeer, flush, scrMsg, SESSION } from './fakeremote.mjs';

async function session(t, screenCommit = true) {
  const clock = fakeClock(), api = fakeApi(), peer = fakePeer(), helper = fakeHelper({ auto: false, screenCommit });
  const view = createRemoteView({
    api, clock, gate: createViewGate({ clock }), home: '/Users/fixture', macName: 'Fixture', enabled: () => true,
    probe: async () => ({ screen: true, ax: true }), makePeer: async () => peer, peerOk: async () => true, spawnHelper: () => helper,
  });
  t.after(async () => { view.stop(); await flush(); });
  view.start();
  await flush();
  api.offer({ ...SESSION, iceServers: [] });
  await flush();
  peer.open();
  peer.phone({ t: 'hello', v: 1, w: 390, h: 844, dpr: 3 });
  await flush();
  return { helper, peer };
}

const first = (helper, frame) => helper.rawScreen(scrMsg({ flags: 1, frame, x: 0 }));
const last = (helper, frame) => helper.rawScreen(scrMsg({ flags: 3, frame, x: 10 }));
const decision = (helper, ev, frame, policy = helper.last('shields').screenPolicy) =>
  helper.emit({ ev, frame, gen: 0, kind: 2, policy });

test('the viewer receives neither complete patch of a native frame interrupted before commit', async (t) => {
  const { helper, peer } = await session(t);
  assert.equal(helper.count('next'), 2);
  first(helper, 1);
  assert.equal(peer.scr.length, 0, 'a complete first JPEG patch must be unreadable from the viewer');
  // The remaining patch can finish its outer pipe record even after native invalidation.
  last(helper, 1);
  assert.equal(peer.scr.length, 0, 'even the last patch is staged until the native decision');
  decision(helper, 'screenAbort', 1);
  decision(helper, 'screenAbort', 1);
  assert.equal(helper.count('next'), 2, 'the native abort reuses one existing credit, so the broker does not grant another');
  assert.equal(peer.scr.length, 0);

  first(helper, 2);
  last(helper, 2);
  decision(helper, 'screenCommit', 2);
  decision(helper, 'screenCommit', 2);
  assert.deepEqual(peer.scr.map(b => [b.readUInt32BE(4), b.readUInt16BE(8)]), [[2, 0], [2, 10]]);
  peer.phone({ t: 'ack', f: 2, ms: 0 });
  await flush();
  assert.equal(helper.count('next'), 3, 'the one complete frame retires exactly one consumed credit');
});

test('a current native commit for an obsolete mask discards the whole image and requests one fresh key', async (t) => {
  const { helper, peer } = await session(t);
  const oldPolicy = helper.last('shields').screenPolicy;
  first(helper, 1);
  helper.emit({
    ev: 'captureFocus', gen: 1, pid: 100, role: 'AXTextField', label: 'Password',
    secure: false, secureInput: false, rect: [5, 5, 100, 20],
  });
  assert.ok(helper.last('shields').screenPolicy > oldPolicy);
  assert.deepEqual(peer.of('shield').at(-1).rects, [[5, 5, 100, 20]]);
  last(helper, 1);
  decision(helper, 'screenCommit', 1, oldPolicy);
  decision(helper, 'screenCommit', 1, oldPolicy);
  assert.equal(peer.scr.length, 0);
  assert.equal(helper.count('next'), 3);
  assert.equal(helper.last('next').key, true);

  last(helper, 2);
  decision(helper, 'screenCommit', 2);
  assert.deepEqual(peer.scr.map(b => b.readUInt32BE(4)), [2]);
});

for (const closing of ['pause', 'bye']) {
  test(`a staged image cannot publish after ${closing}`, async (t) => {
    const { helper, peer } = await session(t);
    first(helper, 1);
    peer.phone({ t: closing });
    last(helper, 1);
    decision(helper, 'screenCommit', 1);
    assert.equal(peer.scr.length, 0);
  });
}

test('a legacy native helper continues delivering ordinary JPEG records', async (t) => {
  const { helper, peer } = await session(t, false);
  assert.equal(helper.last('shields').screenPolicy, undefined);
  last(helper, 1);
  assert.equal(peer.scr.length, 1);
});

test('a wrong-geometry or unknown-kind certificate cannot advance the active frame or clear its staging', async (t) => {
  const { helper, peer } = await session(t);
  first(helper, 3);
  const policy = helper.last('shields').screenPolicy;
  helper.emit({ ev: 'screenCommit', frame: 20, gen: 1, kind: 2, policy });
  helper.emit({ ev: 'screenAbort', frame: 21, gen: 0, kind: 9, policy });
  last(helper, 3);
  decision(helper, 'screenCommit', 3);
  assert.deepEqual(peer.scr.map(b => [b.readUInt32BE(4), b.readUInt16BE(8)]), [[3, 0], [3, 10]]);
  assert.equal(helper.count('next'), 2);
});

test('inactive AVC and refinement decisions cannot advance the active JPEG frame floor', async (t) => {
  const { helper, peer } = await session(t);
  const policy = helper.last('shields').screenPolicy;
  for (const kind of [3, 4]) {
    helper.emit({ ev: 'screenAbort', frame: 20, gen: 0, kind, policy });
    helper.emit({ ev: 'screenCommit', frame: 21, gen: 0, kind, policy });
  }
  last(helper, 1);
  decision(helper, 'screenCommit', 1);
  assert.deepEqual(peer.scr.map(b => b.readUInt32BE(4)), [1]);
  peer.phone({ t: 'ack', f: 1, ms: 0 });
  await flush();
  assert.equal(helper.count('next'), 3, 'the current JPEG still returns its own credit');
});
