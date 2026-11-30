// The phone view's Mac side (RV plan D2 and D3, T-D2-3 to T-D2-9) against a fake helper, a fake peer, a fake Hydra
// and a clock the test moves: the poll only with Phone View on and both permissions; the pill before any frame; the
// pull chain (legacy and fast credit limits, send buffer, quality steps); pause when not viewed; idle and hidden
// auto-ends; beats; shields and their 500 ms linger; input rules with secure-field, card and money asks; agent
// captions and the cursor; take over, hand back, stop; End on the pill; the log never holds typed text. Run: npm test
import assert from 'node:assert/strict';
import { createRemoteView, frameReader, spawnRemoteHelper } from '../remoteview.mjs';
import { createViewGate } from '../viewgate.mjs';
import { CHUNK_MAX, macMessageSchema, macPostSchema, VID_HEADER, VID_VERSION, VID_REFINE_HEADER, VID_REFINE_VERSION } from '../remoteschema.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fakeApi, fakeClock, fakeHelper, fakePeer, flush, scrMsg, SESSION } from './fakeremote.mjs';

function rig({ enabled = true, perms = { screen: true, ax: true }, busy = false, auto = true, displays, pairing, motion } = {}) {
  const clock = fakeClock(), api = fakeApi(), peer = fakePeer(), st = { enabled, perms, busy, stops: 0, probes: 0, helpers: 0 }, logs = [];
  let helper = fakeHelper({ auto, ...(displays ? { displays } : {}), motion });
  const gate = createViewGate({ clock, onStop: () => { st.stops += 1; } });
  const view = createRemoteView({
    api, clock, gate, pairing, home: '/Users/test', macName: 'Mac mini',
    enabled: () => st.enabled,
    probe: async () => { st.probes += 1; return st.perms; },
    spawnHelper: () => { st.helpers += 1; return helper; },
    makePeer: async () => peer, peerOk: async () => true,
    onStop: () => gate.stop(),
    agentBusy: () => st.busy,
    log: (k, d) => logs.push([k, d]),
  });
  const r = {
    clock, api, peer, st, logs, gate, view,
    get helper() { return helper; }, set helper(h) { helper = h; },
    async live() {
      view.start();
      await flush();
      api.offer({ ...SESSION });
      await flush();
      peer.open();
      peer.phone({ t: 'hello', v: 1, w: 390, h: 844, dpr: 3 });
      await flush();
    },
    // Acks every frame sent so far, ms from now (the newest one's round trip is then ms).
    async ackAll(ms = 0) { await clock.advance(ms); const f = r.frameIds().at(-1); if (f == null || f <= r.acked) return; r.acked = f; peer.phone({ t: 'ack', f, ms }); await flush(); },
    frameIds: () => peer.scr.map((b) => b.readUInt32BE(4)),
    acked: 0,
    // Acks the oldest frame not acked yet, ms after it was sent (acks are cumulative: the channel is ordered).
    async ackNext(ms = 0) { await clock.advance(ms); const f = r.frameIds().find((x) => x > r.acked); if (f == null) return; r.acked = f; peer.phone({ t: 'ack', f, ms }); await flush(); },
  };
  return r;
}
// Binary messages must reach the consumers through the real subprocess adapter.
{
  const p = new EventEmitter();
  p.stdout = new PassThrough();
  p.stdin = new PassThrough();
  const helper = spawnRemoteHelper('fixture', () => p);
  const received = [];
  assert.equal(typeof helper.onVid, 'function');
  assert.equal(typeof helper.onRefinement, 'function');
  helper.onVid((bytes) => received.push(['video', ...bytes]));
  helper.onRefinement((bytes) => received.push(['still', ...bytes]));
  helper.onEvent((event) => received.push([event.ev, event.kind, event.frame, event.epoch]));
  p.stdout.write(Buffer.from([0, 0, 0, 2, 3, 5]));
  assert.deepEqual(received, []);
  p.stdout.write(Buffer.from([6, 0, 0, 0, 1, 4, 7]));
  assert.deepEqual(received, [['video', 5, 6], ['still', 7]]);
  const forged = Buffer.from(JSON.stringify({ ev: 'screenCommit', frame: 9, gen: 0, kind: 4, policy: 1 }));
  const forgedHeader = Buffer.alloc(5);
  forgedHeader.writeUInt32BE(forged.length);
  forgedHeader[4] = 1;
  p.stdout.write(Buffer.concat([forgedHeader, forged]));
  assert.equal(received.length, 2, 'a JSON event cannot forge the binary decision');
  const identity = Buffer.from(JSON.stringify({ frame: 9, gen: 0, kind: 3, policy: 1, epoch: 7 }));
  const header = Buffer.alloc(5);
  header.writeUInt32BE(identity.length + 1, 0);
  header[4] = 5;
  p.stdout.write(Buffer.concat([header, identity]));
  assert.equal(received.length, 2, 'certificate header without the atomic decision is incomplete');
  p.stdout.write(Buffer.from([1]));
  assert.deepEqual(received[2], ['screenCommit', 3, 9, 7]);
  p.stdout.destroy();
  p.stdin.destroy();
}

async function codecRig({ acknowledge = true } = {}) {
  const r = rig({ auto: false });
  const helper = fakeHelper({ auto: false, screenCommit: true });
  let vid = () => {};
  let refinement = () => {};
  let opened = true;
  const sent = [];
  let buffered = 0;
  r.helper = {
    ...helper,
    onEvent: (read) => helper.onEvent((event) => read(event.ev === 'ready' ? { ...event, video: VID_VERSION } : event)),
    onVid: (read) => { vid = read; },
    onRefinement: (read) => { refinement = read; },
  };
  r.peer.videoOpen = () => opened;
  r.peer.videoBuffered = () => buffered;
  r.peer.sendVid = (buffer) => { sent.push(buffer); return true; };
  r.peer.closeVideo = () => { opened = false; };
  await r.live();
  assert.equal(r.peer.of('hello').at(-1).video, VID_VERSION);
  const start = () => r.peer.phone({ t: 'videoStart', v: VID_VERSION });
  start();
  const epoch = r.peer.of('videoEpoch').at(-1).epoch;
  const policy = () => r.helper.last('shields').screenPolicy;
  const certify = (id, { gen = 0, current = policy(), kind = 3, commit = true, useEpoch } = {}) => {
    helper.emit({ ev: commit ? 'screenCommit' : 'screenAbort', frame: id, gen, kind, policy: current, epoch: useEpoch });
  };
  const offer = (id, { gen = 0, useEpoch = epoch, commit = true } = {}) => {
    const buffer = Buffer.alloc(VID_HEADER + 1);
    buffer[0] = VID_VERSION;
    buffer[1] = gen;
    buffer[2] = 1;
    buffer.writeUInt32BE(id, 4);
    buffer.writeUInt32BE(useEpoch, 8);
    vid(buffer);
    if (commit) certify(id, { gen });
  };
  const still = (id) => {
    const buffer = Buffer.alloc(VID_REFINE_HEADER + 1);
    buffer[0] = VID_REFINE_VERSION;
    buffer.writeUInt32BE(id, 4);
    buffer.writeUInt16BE(1000, 12);
    buffer.writeUInt16BE(800, 14);
    buffer.writeUInt32BE(epoch, 16);
    refinement(buffer);
  };
  offer(1);
  if (acknowledge) r.peer.phone({ t: 'videoDraw', epoch, f: 1 });
  return { ...r, sent, epoch, offer, still, certify, policy, congested: () => { buffered = 70_000; }, restart: () => { opened = true; start(); } };
}

// Neither the AVC unit nor the idle JPEG may reach the peer before its current commit.
{
  const r = await codecRig();
  const oldPolicy = r.policy();
  r.offer(2, { commit: false });
  assert.equal(r.sent.length, 1);
  r.helper.emit({ ev: 'windows', gen: 2, list: [] });
  assert.ok(r.policy() > oldPolicy);
  r.certify(2, { current: oldPolicy });
  assert.equal(r.sent.length, 1, 'an earlier policy cannot authorize even a complete AVC unit');
  assert.equal(r.helper.last('videoKey').epoch, r.epoch);

  r.offer(3, { commit: false });
  r.certify(3, { commit: false });
  assert.equal(r.sent.length, 1, 'native abort does not forward an AVC unit');
  r.offer(4);
  assert.equal(r.sent.length, 2, 'a fresh key settles the new prediction chain');

  const oldJpeg = r.peer.scr.length;
  r.still(5);
  assert.equal(r.peer.scr.length, oldJpeg);
  r.certify(5, { kind: 4, commit: false });
  assert.equal(r.peer.scr.length, oldJpeg, 'native abort does not forward an idle JPEG');
  r.still(6);
  r.certify(6, { kind: 4 });
  assert.equal(r.peer.scr.length, oldJpeg + 1, 'an idle JPEG sends only after the complete certificate');
  r.view.stop();
}

// Invalid certificate geometry or kind must leave the current AVC and idle JPEG owners intact.
{
  const r = await codecRig();
  r.offer(2, { commit: false });
  r.certify(20, { gen: 1 });
  r.certify(2, { kind: 4 });
  assert.equal(r.sent.length, 1);
  r.certify(2);
  assert.equal(r.sent.length, 2);

  const before = r.peer.scr.length;
  r.still(3);
  r.certify(21, { gen: 1, kind: 4 });
  r.certify(3);
  assert.equal(r.peer.scr.length, before);
  r.certify(3, { kind: 4 });
  assert.equal(r.peer.scr.length, before + 1);
  r.view.stop();
}

// A late ordinary JPEG decision cannot block a lower numbered frame in the active AVC mode.
for (const commit of [false, true]) {
  const r = await codecRig();
  r.certify(20, { kind: 2, commit });
  r.offer(2);
  assert.equal(r.sent.length, 2, 'inactive JPEG decisions cannot advance the active AVC frame floor');
  r.view.stop();
}

// Continuous, authorized source changes must recover even if no frame reached the wire.
for (const trouble of ['native abort', 'transport', 'encoder', 'rejected commit']) {
  const r = await codecRig();
  assert.equal(r.sent.length, 1);
  await r.clock.advance(1400);
  assert.equal(r.peer.of('videoOff').length, 0, 'quiet after a draw is healthy');
  if (trouble === 'transport') r.congested();
  const jpegBefore = r.helper.count('next');
  for (let id = 2; id < 102; id++) {
    if (trouble === 'transport') r.offer(id);
    else if (trouble === 'encoder') r.helper.emit({ ev: 'videoDropped', gen: 0, epoch: r.epoch, id });
    else if (trouble === 'native abort') r.certify(id, { commit: false, useEpoch: id % 2 === 0 ? r.epoch : undefined });
    else {
      r.offer(id, { commit: false });
      r.certify(id, { current: r.policy() - 1 });
    }
    await r.clock.advance(30);
  }
  assert.equal(r.sent.length, 1);
  assert.equal(r.peer.of('videoOff').length, 1, `${trouble} reaches the no-progress deadline`);
  assert.equal(r.peer.of('videoOff')[0].retry, undefined, 'a fault stays latched');
  assert.ok(r.helper.count('next') > jpegBefore, 'JPEG recovers without a receipt');
  assert.equal(r.helper.cmds.filter((c) => c.cmd === 'next')[jpegBefore].key, true);
  const jpeg = 102;
  const oldScreen = r.peer.scr.length;
  r.helper.rawScreen(scrMsg({ frame: jpeg }));
  assert.equal(r.peer.scr.length, oldScreen, 'falling back does not release uncertified pixels');
  r.certify(jpeg, { kind: 2, commit: false });
  assert.equal(r.peer.scr.length, oldScreen, 'fallback still discards a rejected JPEG');
  r.helper.rawScreen(scrMsg({ frame: jpeg + 1 }));
  r.certify(jpeg + 1, { kind: 2 });
  assert.deepEqual(r.peer.scr.slice(oldScreen).map((b) => b.readUInt32BE(4)), [jpeg + 1]);
  r.restart();
  assert.equal(r.peer.of('videoEpoch').length, 1);
  r.view.stop();
  const jpegAtEnd = r.helper.count('next');
  r.offer(102);
  r.helper.emit({ ev: 'videoDropped', gen: 0, epoch: r.epoch, id: 103 });
  await r.clock.advance(2000);
  assert.equal(r.helper.count('next'), jpegAtEnd);
  assert.equal(r.peer.of('videoOff').length, 1);
}

// Only active AVC decisions can arm the deadline. A newer real draw retires that activity.
{
  const r = await codecRig();
  r.certify(20, { useEpoch: r.epoch - 1, commit: false });
  r.certify(21, { gen: 1, useEpoch: r.epoch, commit: false });
  r.helper.emit({ ev: 'videoDropped', gen: 0, epoch: r.epoch - 1, id: 22 });
  await r.clock.advance(1400);
  assert.equal(r.peer.of('videoOff').length, 0, 'stale epoch and geometry cannot make quiet AVC fall back');
  r.certify(2, { useEpoch: r.epoch, commit: false });
  await r.clock.advance(1199);
  r.offer(3);
  assert.equal(r.sent.length, 2, 'old-epoch decisions did not advance the current frame floor');
  r.peer.phone({ t: 'videoDraw', epoch: r.epoch, f: 3 });
  await r.clock.advance(1400);
  assert.equal(r.peer.of('videoOff').length, 0, 'a current draw retires the rejection deadline');
  r.view.stop();
}

for (const closing of ['stop', 'bye', 'lease']) {
  const r = await codecRig();
  r.certify(2, { useEpoch: r.epoch, commit: false });
  const next = r.helper.count('next');
  if (closing === 'stop') r.view.stop();
  else if (closing === 'bye') r.peer.phone({ t: 'bye' });
  else {
    const now = r.clock.now;
    r.clock.now = () => now() + 60_001;
  }
  await r.clock.advance(2000);
  assert.equal(r.view.live(), false);
  assert.equal(r.peer.of('videoOff').length, 0, `${closing} ends the session before recovery`);
  assert.equal(r.helper.count('next'), next);
  r.view.stop();
}

// A delayed old draw cannot retire a newer unpresented source sample.
for (const congested of [false, true]) {
  const r = await codecRig({ acknowledge: false });
  if (congested) r.congested();
  r.offer(2);
  assert.equal(r.sent.length, congested ? 1 : 2);
  await r.clock.advance(300);
  r.peer.phone({ t: 'videoDraw', epoch: r.epoch, f: 1 });
  await r.clock.advance(1199);
  assert.equal(r.peer.of('videoOff').length, 0, 'old draw registers real progress');
  await r.clock.advance(1);
  assert.equal(r.peer.of('videoOff').length, 1, 'newer activity still needs a draw');
  r.view.stop();
}

// Steady advancing draws remain healthy even if the latest source is ahead at each receipt.
{
  const r = await codecRig({ acknowledge: false });
  for (let id = 2; id < 15; id++) {
    r.offer(id);
    await r.clock.advance(300);
    r.peer.phone({ t: 'videoDraw', epoch: r.epoch, f: id - 1 });
  }
  assert.equal(r.peer.of('videoOff').length, 0);
  r.peer.phone({ t: 'videoDraw', epoch: r.epoch, f: 14 });
  await r.clock.advance(3000);
  assert.equal(r.peer.of('videoOff').length, 0, 'last draw settles the truly idle stream');
  r.view.stop();
}

// An ordinary pause/resume can renegotiate, using changed geometry and a fresh epoch.
{
  const r = await codecRig();
  r.peer.phone({ t: 'pause' });
  assert.equal(r.peer.of('videoOff').at(-1).retry, true);
  r.peer.phone({ t: 'jpegReady' });
  r.peer.phone({ t: 'resume' });
  await flush();
  assert.equal(r.peer.of('geom').at(-1).gen, 1);
  r.restart();
  const resumed = r.peer.of('videoEpoch').at(-1);
  assert.equal(resumed.epoch, r.epoch + 1);
  assert.equal(resumed.gen, 1);
  r.offer(2, { gen: 1 });
  assert.equal(r.sent.length, 1, 'late previous epoch cannot reach the wire');
  r.offer(3, { gen: 1, useEpoch: resumed.epoch });
  assert.equal(r.sent.length, 2);
  r.peer.phone({ t: 'videoDraw', epoch: resumed.epoch, f: 3 });
  await r.clock.advance(1400);
  assert.equal(r.peer.of('videoOff').length, 1);
  r.view.stop();
}

// Every ctl message the Mac sent matches the contract (remoteschema.mjs).
const contract = (peer) => { for (const m of peer.sent) assert.ok(macMessageSchema.safeParse(m).success, `contract: ${JSON.stringify(m)}`); };

{
  const r = rig();
  await r.live();
  r.peer.phone({ t: 'takeover' });
  await flush();
  assert.equal(r.peer.of('agent').at(-1).control, true, 'the phone still receives notices during takeover');
  const h = r.helper;
  h.answer = false;
  r.peer.phone({ t: 'text', n: 1, s: 'fixture' });
  await flush();
  h.emit({ ev: 'done', n: 1, partial: true, postedChars: 3 });
  await flush();
  r.peer.phone({ t: 'text', n: 2, s: 'lost' });
  await flush();
  await r.clock.advance(1_501);
  h.emit({ ev: 'done', n: 2, partial: true, postedChars: 1 });
  await flush();
  r.peer.phone({ t: 'text', n: 3, s: 'ok' });
  await flush();
  h.emit({ ev: 'done', n: 3 });
  await flush();
  r.view.stop();
  await flush();
  assert.equal(r.api.op('end').at(-1).stats.chars, 2, 'only fully acknowledged characters enter Activity');
  assert.deepEqual(r.logs.filter(([, d]) => /^input_/.test(d.event)).map(([, d]) => d), [
    { event: 'input_partial', input: 'text', requestedChars: 7, postedChars: 3 },
    { event: 'input_unknown', input: 'text', requestedChars: 4, postedChars: null },
    { event: 'input_partial', input: 'text', requestedChars: 4, postedChars: 1 },
  ]);
  assert.deepEqual(h.cmds.filter((m) => m.cmd === 'input').map((m) => m.n), [1, 2, 3]);
  assert.deepEqual(r.peer.of('refused'), [{ t: 'refused', n: 1, why: 'partial' }, { t: 'refused', n: 2, why: 'unknown' }], 'one passive notice per operation even if the helper later responds');
  assert.equal(r.api.op('end').at(-1).stats.refused, 0, 'delivery notices are not full refusals in Activity');
  contract(r.peer);
}

{
  let pair = 'first-pairing';
  const r = rig({ pairing: () => pair });
  const calls = [], req = r.api.req;
  r.api.req = (p, opts) => { if (opts.body) calls.push([opts.body.op, opts.pairBinding]); return req(p, opts); };
  await r.live();
  r.view.stop();
  pair = 'second-pairing';
  await flush();
  assert.equal(r.peer.closed, true);
  assert.deepEqual(calls.at(-1), ['end', 'first-pairing']);
}

// ---- frame reader: [u32 BE length][u8 type][payload], split anywhere ----
{
  const got = [];
  const read = frameReader((type, payload) => got.push([type, type === 1 ? JSON.parse(payload) : payload.length]));
  const f = (type, buf) => { const h = Buffer.alloc(5); h.writeUInt32BE(buf.length, 0); h[4] = type; return Buffer.concat([h, buf]); };
  const all = Buffer.concat([f(1, Buffer.from('{"ev":"ready"}')), f(2, Buffer.alloc(70_000)), f(1, Buffer.from('{"ev":"done","n":3}'))]);
  for (let i = 0; i < all.length; i += 997) read(all.subarray(i, i + 997));
  assert.deepEqual(got, [[1, { ev: 'ready' }], [2, 70_000], [1, { ev: 'done', n: 3 }]]);
}

async function qualityRig() {
  const r = rig({ auto: false });
  await r.live();
  const times = [];
  const send = ({ chunks, rect, flags = 3 }) => {
    r.helper.frame(flags, 0, chunks, rect);
    times.push(r.clock.now());
  };
  const ack = async (ms) => {
    const sent = times.shift();
    await r.ackNext(Math.max(0, ms - (r.clock.now() - sent)));
  };
  const stream = async (count, sample, ms) => {
    for (let i = 0; i < count; i += 1) {
      while (times.length < 2) send(sample);
      await ack(ms);
    }
  };
  return { r, next: () => [r.helper.last('next').q, r.helper.last('next').scale], send, ack, stream, stop: async () => { r.view.stop(); await flush(); } };
}
const full = { chunks: [CHUNK_MAX, 32_000], rect: { w: 1000, h: 800 } };
const middle = { chunks: [44_000], rect: { w: 600, h: 500 } };
const reduced = { chunks: [40_000], rect: full.rect };
const ordinary = { chunks: [1_000], rect: { w: 40, h: 32 } };

async function ackPair(q) {
  q.send(middle);
  await q.r.clock.advance(33);
  q.send(middle);
  await q.ack(130);
  await q.ack(130);
}

{
  const q = await qualityRig();
  await q.stream(40, { chunks: [24_000], rect: { w: 450, h: 280 } }, 90);
  assert.deepEqual(q.next(), [0.6, 1], 'a light source region keeps full resolution through moderate ACK delays');
  await q.stop();
}

{
  const q = await qualityRig();
  await q.stream(40, middle, 130);
  assert.deepEqual(q.next(), [0.4, 0.75], 'saturated medium frames can downshift below one transport chunk');
  await q.stop();
}

{
  const q = await qualityRig();
  for (let i = 0; i < 20; i += 1) await ackPair(q);
  assert.deepEqual(q.next(), [0.4, 0.75], 'slow ACK pairs keep pressure while the helper prepares the next JPEG');
  await q.stop();
}

{
  const q = await qualityRig();
  for (let i = 0; i < 4; i += 1) {
    await q.r.clock.advance(950);
    await ackPair(q);
  }
  assert.deepEqual(q.next(), [0.6, 1], 'isolated ACK pairs do not accumulate sustained pressure');
  await q.stop();
}

{
  const q = await qualityRig();
  const region = { w: 440, h: 340 };
  await q.stream(40, { chunks: [44_000], rect: region }, 130);
  assert.deepEqual(q.next(), [0.4, 0.75], 'a single region can itself be the congested workload');
  await q.stream(170, { chunks: [16_000], rect: region }, 55);
  assert.deepEqual(q.next(), [0.4, 0.75], 'the same source region does not lighten when its JPEG shrinks');
  await q.stream(170, ordinary, 55);
  assert.deepEqual(q.next(), [0.6, 1], 'a smaller source region releases the pressure hold');
  await q.stop();
}

{
  const q = await qualityRig();
  for (let i = 0; i < 4; i += 1) {
    await q.r.clock.advance(950);
    q.send({ ...full, flags: i === 0 ? 7 : 15 });
    await q.ack(180);
  }
  assert.deepEqual(q.next(), [0.6, 1], 'a key and isolated still refinements never fill both credits');
  await q.stop();
}

{
  const q = await qualityRig();
  await q.stream(2, full, 180);
  assert.deepEqual(q.next(), [0.4, 0.75], 'the first motion downshift preserves the middle preset');
  await q.stream(1, full, 180);
  assert.deepEqual(q.next(), [0.4, 0.75], 'one late ACK cannot skip the middle preset');
  await q.stream(1, full, 180);
  assert.deepEqual(q.next(), [0.3, 0.5], 'continued saturation justifies the last preset');
  await q.stream(200, ordinary, 55);
  assert.deepEqual(q.next(), [0.6, 1], 'genuinely light damage restores full detail even with 55 ms ACKs');
  await q.stop();
}

{
  const q = await qualityRig();
  await q.stream(10, full, 105);
  assert.deepEqual(q.next(), [0.4, 0.75], 'sustained motion can fill both frame credits');
  await q.stream(130, reduced, 38);
  assert.deepEqual(q.next(), [0.6, 1], 'a stable improvement permits an upgrade probe');
  await q.stream(10, full, 105);
  assert.deepEqual(q.next(), [0.4, 0.75], 'probe steps down when full scale again blocks the window');
  const helpersBefore = q.r.helper.count('next');
  await q.stream(450, reduced, 38);
  assert.equal(q.r.helper.cmds.filter((cmd) => cmd.cmd === 'next').slice(helpersBefore).filter((cmd) => cmd.scale === 1).length, 0, 'failed probes cannot oscillate every two seconds');
  await q.stream(200, ordinary, 55);
  assert.deepEqual(q.next(), [0.6, 1], 'genuinely lighter damage can bypass the failed heavy-workload probe cooldown');
  await q.stop();
}

// ---- T-D2-7 no poll unless Phone View is on and both permissions hold ----
{
  const r = rig({ enabled: false });
  r.view.start();
  await r.clock.advance(120_000);
  assert.equal(r.api.polls, 0, 'Phone View off: no request to /remote/mac');
  r.st.enabled = true; r.st.perms = { screen: true, ax: false };
  r.view.refresh();
  await r.clock.advance(120_000);
  assert.equal(r.api.polls, 0, 'Accessibility missing: no request');
  r.st.perms = { screen: true, ax: true };
  await r.clock.advance(61_000);
  assert.equal(r.api.polls, 1, 'both granted: the poll starts (permissions read again each minute)');
  r.view.stop();
}

// ---- session start: the pill first, answer, live beat, hello ----
{
  const r = rig();
  await r.live();
  const h = r.helper;
  assert.equal(h.cmds[0].cmd, 'start', 'the helper starts (and shows the pill) before anything else');
  assert.equal(h.cmds[0].maxLong, 1920);
  assert.deepEqual(r.api.op('answer'), [{ op: 'answer', sessionId: SESSION.id, sdp: 'v=0 answer' }]);
  const live = r.api.op('beat');
  assert.equal(live.length, 1); assert.equal(live[0].live, true, 'the first beat after the phone says hello is live');
  for (const o of r.api.ops) assert.ok(macPostSchema.safeParse(o).success, `op contract: ${JSON.stringify(o)}`);
  const hello = r.peer.of('hello')[0];
  assert.equal(hello.mac.name, 'Mac mini'); assert.equal(hello.display, 1); assert.equal(hello.displays[0].w, 1000);
  assert.deepEqual(r.peer.of('geom')[0], { t: 'geom', gen: 0, display: 1, w: 1000, h: 800 });
  assert.ok(r.logs.some(([k, d]) => k === 'remote_view' && d.event === 'start'));
  // ---- T-D2-3 the pull chain ----
  assert.equal(h.count('next'), 2, 'two frames asked at once');
  assert.equal(h.cmds.find((c) => c.cmd === 'next').key, true, 'the first is a key frame');
  await r.clock.advance(2_000);
  assert.equal(h.count('next'), 2, 'no next while 2 frames wait for an acknowledge');
  await r.ackNext();
  assert.equal(h.count('next'), 3, 'an ack asks for one more');
  // The send buffer over 256 KB holds the next frame until it drains.
  r.peer.buffered = 300_000;
  await r.ackNext();
  assert.equal(h.count('next'), 3, 'a full send buffer holds next');
  r.peer.buffered = 0;
  await r.clock.advance(100);
  assert.equal(h.count('next'), 4, 'then it goes');
  // Slow round trips step down to 0.3 / 0.5.
  for (let i = 0; i < 8; i++) await r.ackAll(600);
  assert.deepEqual([h.last('next').q, h.last('next').scale], [0.3, 0.5], '600 ms round trips: quality 0.3, scale 0.5');
  // Fast ones for 2 s step up once.
  const before = h.count('next');
  for (let i = 0; i < 45; i++) await r.ackAll(80);
  assert.ok(h.count('next') > before);
  const qs = h.cmds.filter((c) => c.cmd === 'next').slice(before).map((c) => c.q);
  assert.ok(qs.includes(0.4), `80 ms round trips for 2 s step up (${qs})`);
  assert.equal(qs.filter((q, i) => i && q !== qs[i - 1]).length <= 2, true, 'one step per 2 s, not a jump');
  contract(r.peer);
  r.view.stop();
}

// ---- negotiated motion pacing and credit limits ----
{
  const r = rig({ motion: { fps: 60, credits: 4 } });
  await r.live();
  const h = r.helper;
  assert.equal(h.count('next'), 2, 'new helper still starts with two credits');
  for (let i = 0; i < 18; i++) {
    await r.ackNext(17);
  }
  assert.equal(h.last('next').fps, 45, 'fast acknowledgements pass through the middle rate');
  for (let i = 0; i < 28; i++) {
    await r.ackNext(12);
    assert.ok(h.count('next') - r.acked <= 4, 'paced burst stays within four credits');
  }
  assert.equal(h.last('next').fps, 60, 'sustained fast draw acknowledgements request 60 fps');
  assert.ok(h.count('next') - r.acked > 2, 'healthy throughput can borrow extra pull credits');

  const asked = h.count('next');
  r.peer.phone({ t: 'ack', f: 999_999, ms: 0 });
  await flush();
  assert.equal(h.count('next'), asked, 'an unknown frame cannot release extra credits');

  await r.clock.advance(160);
  await r.ackAll();
  assert.equal(h.last('next').fps, 30, 'a delayed phone returns to 30 fps');
  assert.equal(h.count('next') - r.acked, 2, 'a delayed phone gets two credits again');
  for (let i = 0; i < 25; i++) await r.ackNext(17);
  assert.equal(h.last('next').fps, 30, 'short improvements do not immediately reopen the higher rate');
  r.peer.phone({ t: 'pause' }); await flush();
  r.peer.buffered = 300_000;
  r.peer.phone({ t: 'resume' }); await flush();
  const beforeDrain = h.count('next');
  r.peer.buffered = 0;
  await r.clock.advance(60);
  assert.equal(h.count('next') - beforeDrain, 2);
  assert.equal(h.cmds.filter((m) => m.cmd === 'next').at(-2).key, true, 'resume keeps its key request through a buffer hold');
  r.view.stop();
}

// ---- pause when not viewed; hidden 60 s ends; resume asks for a key frame ----
{
  const r = rig();
  await r.live();
  r.peer.phone({ t: 'pause' }); await flush();
  assert.equal(r.helper.last('pause')?.cmd, 'pause', 'pause stops capture on the Mac');
  const n = r.helper.count('next');
  await r.ackNext(); await r.ackNext();
  assert.equal(r.helper.count('next'), n, 'no next while paused');
  await r.clock.advance(30_000);
  r.peer.phone({ t: 'resume' }); await flush();
  assert.equal(r.helper.last('resume')?.cmd, 'resume');
  const after = r.helper.cmds.slice(r.helper.cmds.lastIndexOf(r.helper.last('resume')));
  assert.equal(after.find((c) => c.cmd === 'next')?.key, true, 'resume asks for a key frame');
  r.peer.phone({ t: 'pause' }); await flush();
  await r.clock.advance(60_000);
  assert.equal(r.api.op('end')[0]?.reason, 'hidden', 'hidden for 60 s ends the session');
  assert.equal(r.peer.of('bye')[0].reason, 'hidden');
  assert.equal(r.helper.count('quit'), 1); assert.equal(r.peer.closed, true);
}

// ---- A display transition drops old frames and input queued against the previous geometry. ----
{
  const displays = [{ id: 1, name: 'Built-in', x: 0, y: 0, w: 1000, h: 800, main: true }, { id: 2, name: 'Second', x: 1000, y: 0, w: 1000, h: 800, main: false }];
  const r = rig({ auto: false, displays });
  await r.live();
  const h = r.helper;
  h.answer = false;
  r.peer.phone({ t: 'click', n: 1, x: 0.1, y: 0.1, b: 'l', c: 1 });
  await flush();
  assert.equal(h.count('input'), 1);
  r.peer.phone({ t: 'move', n: 2, x: 0.2, y: 0.2 });
  r.peer.phone({ t: 'display', id: 2 });
  h.frame();
  assert.equal(r.peer.scr.length, 0, 'a late frame must not leave during a switch');
  h.emit({ ev: 'geom', gen: 1, display: 2, w: 1000, h: 800 });
  h.frame(3, 0);
  assert.equal(r.peer.scr.length, 0, 'the old generation must not leave after the switch');
  h.emit({ ev: 'done', n: 1 });
  await flush();
  assert.equal(h.count('input'), 1, 'queued input cannot be remapped to the new display');
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 2, why: 'changed' });
  h.frame();
  assert.equal(r.peer.scr.length, 1, 'a frame on the requested display can leave');
  r.view.stop();
}
{
  const displays = [{ id: 1, name: 'Built-in', x: 0, y: 0, w: 1000, h: 800, main: true }, { id: 2, name: 'Second', x: 1000, y: 0, w: 1000, h: 800, main: false }];
  const r = rig({ auto: false, displays });
  await r.live();
  r.peer.phone({ t: 'display', id: 2 });
  r.helper.emit({ ev: 'geom', gen: 1, display: 1, w: 1000, h: 800 });
  r.helper.frame();
  assert.equal(r.peer.scr.length, 0, 'the helper must confirm the exact display requested');
  assert.equal(r.view.live(), false);
  r.view.stop();
}
{
  const r = rig({ auto: false });
  await r.live();
  const h = r.helper;
  h.resumeGeometry = false;
  r.peer.phone({ t: 'pause' });
  r.peer.phone({ t: 'resume' });
  const requested = h.last('resume').id;
  h.emit({ ev: 'geom', gen: 1, display: 1, w: 1000, h: 800 });
  h.frame();
  r.peer.phone({ t: 'move', n: 1, x: 0.2, y: 0.2 });
  await flush();
  assert.equal(r.peer.scr.length, 0, 'older geometry cannot clear the resume gate');
  assert.equal(h.count('input'), 0);
  h.emit({ ev: 'geom', gen: 2, display: 1, w: 1000, h: 800, resume: requested });
  h.frame();
  assert.equal(r.peer.scr.length, 1);
  r.view.stop();
}

// ---- RV r4: "Still there?" at 5 min, "here" answers it; a watched task's end restarts the clock and never ends
// the view without the prompt; a Mac Stop during Take over tells the phone and the pill ----
{
  const r = rig();
  await r.live();
  await r.clock.advance(5 * 60_000 + 1_000);
  assert.equal(r.peer.of('idle').length, 1, 'the prompt goes out at 5 min');
  assert.equal(r.peer.of('idle')[0].ms, 30_000);
  r.peer.phone({ t: 'here' }); await flush();
  await r.clock.advance(31_000);
  assert.equal(r.api.op('end').length, 0, '"here" keeps the view');
  await r.clock.advance(4 * 60_000 + 30_000);
  assert.equal(r.peer.of('idle').length, 2, 'the prompt again 5 min after "here"');
  await r.clock.advance(31_000);
  assert.equal(r.api.op('end')[0]?.reason, 'idle', 'unanswered: the view ends');
  contract(r.peer);
}
{
  const r = rig();
  await r.live();
  const turn = r.gate.turn();
  await r.clock.advance(6 * 60_000);
  assert.equal(r.api.op('end').length, 0, 'no end while the agent works');
  turn.done();
  await r.clock.advance(5_000);
  assert.equal(r.api.op('end').length, 0, 'the task the owner watched ended: the view stays');
  assert.equal(r.peer.of('idle').length, 0, 'and no prompt yet');
  await r.clock.advance(5 * 60_000);
  assert.equal(r.peer.of('idle').length, 1, 'the prompt 5 min after the task ended');
  assert.equal(r.api.op('end').length, 0);
  await r.clock.advance(31_000);
  assert.equal(r.api.op('end')[0]?.reason, 'idle');
}
{
  const r = rig();
  await r.live();
  r.peer.phone({ t: 'takeover' }); await flush();
  assert.equal(r.gate.owner(), true);
  r.gate.stop({ quiet: true }); await flush();
  const last = r.peer.of('agent').at(-1);
  assert.equal(last.control, false, 'the phone hears it is no longer in control');
  assert.deepEqual(r.helper.last('state'), { cmd: 'state', text: 'Being viewed from your phone' }, 'the pill words go back');
  r.peer.phone({ t: 'key', n: 9, k: 'escape' }); await flush();
  assert.equal(r.view.phoneEsc(), true, 'an Esc from the phone is known for 1 s');
  await r.clock.advance(1_500);
  assert.equal(r.view.phoneEsc(), false);
  contract(r.peer);
  r.view.stop();
}
// ---- T-D2-4 idle: the end at 5 min 30 s (the prompt at 5 min); a touch resets;
// 30 min while the agent works; channel loss ----
{
  const r = rig();
  await r.live();
  await r.clock.advance(4 * 60_000);
  r.peer.phone({ t: 'scroll', n: 1, x: 0.05, y: 0.05, dx: 0, dy: 5 }); await flush();
  await r.clock.advance(5 * 60_000 + 29_000);
  assert.equal(r.api.op('end').length, 0, 'a touch at 4 min resets the 5 min 30 s');
  await r.clock.advance(2_000);
  assert.equal(r.peer.of('bye')[0]?.reason, 'idle'); assert.equal(r.api.op('end')[0]?.reason, 'idle');
  const stats = r.api.op('end')[0].stats;
  assert.ok(macPostSchema.safeParse(r.api.op('end')[0]).success, `end op contract: ${JSON.stringify(r.api.op('end')[0])}`);
  assert.ok(stats.frames >= 2 && stats.scrolls === 1, `stats: ${JSON.stringify(stats)}`);
  assert.ok(r.logs.some(([k, d]) => k === 'remote_view' && d.event === 'end' && d.reason === 'idle' && d.secs > 500));
}
{
  const r = rig({ busy: true });
  await r.live();
  await r.clock.advance(29 * 60_000);
  assert.equal(r.api.op('end').length, 0, 'no idle end at 5 min while an agent turn runs');
  await r.clock.advance(61_000);
  assert.equal(r.api.op('end')[0]?.reason, 'idle', '30 min with no touch while the agent works');
}
{
  const r = rig();
  await r.live();
  r.peer.drop();
  await r.clock.advance(14_000);
  assert.equal(r.api.op('end').length, 0);
  await r.clock.advance(1_500);
  assert.equal(r.api.op('end')[0]?.reason, 'error', 'a closed channel ends in 15 s');
}
{
  const r = rig({ busy: true });
  await r.live();
  for (let i = 0; i < 25; i++) { await r.clock.advance(5 * 60_000); r.peer.phone({ t: 'scroll', n: i, x: 0.05, y: 0.05, dx: 0, dy: 1 }); await flush(); }
  assert.equal(r.api.op('end')[0]?.reason, 'limit', 'two hours is the limit');
}

// ---- T-D2-5 beats: every 20 s; ended or 401 closes the peer and quits the helper ----
{
  const r = rig();
  await r.live();
  await r.clock.advance(20_000);
  assert.equal(r.api.op('beat').length, 2, 'a beat every 20 s');
  r.api.beatAnswer = 'ended';
  await r.clock.advance(20_000);
  assert.equal(r.peer.closed, true); assert.equal(r.helper.count('quit'), 1);
  assert.equal(r.api.op('end').length, 0, 'the server ended it: nothing more is posted');
}
{
  const r = rig();
  await r.live();
  r.api.beatStatus = 401;
  await r.clock.advance(20_000);
  assert.equal(r.peer.closed, true); assert.equal(r.helper.count('quit'), 1);
  assert.ok(r.logs.some(([k, d]) => k === 'remote_view' && d.event === 'end' && d.reason === 'revoked'));
}
{
  const r = rig();
  await r.live();
  const req = r.api.req;
  let pending;
  r.api.req = (path, options) => {
    if (options.body?.op !== 'beat') return req(path, options);
    return new Promise((resolve) => { pending = { resolve, signal: options.signal }; });
  };
  r.peer.phone({ t: 'takeover' }); await flush();
  await r.clock.advance(59_999);
  assert.equal(r.view.live(), true);
  await r.clock.advance(1);
  assert.equal(r.peer.closed, true, 'a hung heartbeat cannot keep Phone View open at 60 seconds');
  assert.equal(r.helper.count('quit'), 1);
  assert.equal(r.gate.owner(), false);
  assert.equal(pending.signal.aborted, true);
  const frames = r.peer.scr.length, inputs = r.helper.count('input');
  pending.resolve({ ok: true, status: 200, json: async () => ({ ok: true, status: 'live' }) });
  r.helper.frame();
  r.peer.phone({ t: 'click', n: 1, x: 0.2, y: 0.2, b: 'l', c: 1 });
  await flush();
  assert.equal(r.helper.count('input'), inputs);
  assert.equal(r.peer.scr.length, frames);
  assert.equal(r.api.op('end')[0]?.reason, 'timeout');
  r.view.stop();
}
{
  const r = rig();
  await r.live();
  const req = r.api.req;
  r.api.req = (path, options) => options.body?.op === 'beat'
    ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) }) : req(path, options);
  await r.clock.advance(60_000);
  assert.equal(r.view.live(), false, 'a response without live status cannot renew the lease');
  r.view.stop();
}
{
  const r = rig();
  await r.live();
  await r.clock.advance(20_000);
  const now = r.clock.now, lease = r.helper.last('lease');
  assert.equal(lease.until, now() + 60_000);
  const req = r.api.req;
  r.api.req = (path, options) => options.body?.op === 'beat' ? Promise.reject(new Error('offline')) : req(path, options);
  await r.clock.advance(40_000);
  assert.equal(r.view.live(), true, 'a valid later beat renews the lease');
  r.clock.now = () => now() + 20_001; // resume before any queued timer has fired
  const captured = r.peer.scr.length;
  r.helper.frame();
  r.peer.phone({ t: 'scroll', n: 1, x: 0.2, y: 0.2, dx: 0, dy: 1 });
  await flush();
  assert.equal(r.peer.scr.length, captured, 'no frame is forwarded after resuming beyond the lease');
  assert.equal(r.helper.count('input'), 0, 'no input is forwarded after resuming beyond the lease');
  assert.equal(r.peer.closed, true);
  r.view.stop();
}
// A lease that expires during a live focus request still stops the session before dispatch.
{
  const r = rig();
  await r.live();
  const h = r.helper, send = h.send;
  let read;
  h.send = (m) => { if (m.cmd === 'focus') read = m; else send(m); };
  r.peer.phone({ t: 'key', n: 1, k: 'tab' });
  await flush();
  assert.ok(read, 'the key is waiting on a live focus read');
  const now = r.clock.now;
  r.clock.now = () => now() + 60_001;
  h.emit({ ev: 'hit', id: read.id, role: 'AXTextField', label: 'Notes', proved: true });
  await flush();
  assert.equal(h.count('input'), 0, 'a focus reply cannot dispatch after the lease expires');
  assert.equal(r.api.op('end').at(-1).reason, 'timeout');
  assert.deepEqual(r.peer.of('refused'), [], 'nothing is sent back after the expired session closes');
  r.view.stop();
}
// A 409 on the answer: the session was replaced or ended; the peer is dropped.
{
  const r = rig();
  r.api.answerStatus = 409;
  await r.live();
  assert.equal(r.peer.closed, true); assert.equal(r.helper.count('quit'), 1); assert.equal(r.api.op('beat').length, 0);
}

// ---- shields: sent to the helper and the phone; a gone window stays hidden 500 ms ----
{
  const r = rig();
  await r.live();
  const h = r.helper;
  h.emit({ ev: 'windows', gen: 1, list: [{ id: 7, pid: 70, app: '1Password', bundle: 'com.1password.1password', title: '1Password', bounds: [100, 100, 300, 200] }, { id: 8, pid: 80, app: 'TextEdit', title: 'a.txt', bounds: [0, 0, 50, 50] }] });
  await flush();
  assert.deepEqual(h.last('shields'), { cmd: 'shields', gen: 1, rects: [[100, 100, 300, 200]], exclude: [7] });
  assert.deepEqual(r.peer.of('shield').at(-1), { t: 'shield', rects: [[100, 100, 300, 200]] }, 'frame pixels (1:1 here)');
  h.emit({ ev: 'windows', gen: 2, list: [] }); await flush();
  assert.deepEqual(h.last('shields').rects, [[100, 100, 300, 200]], 'a window just gone stays hidden');
  assert.equal(h.last('shields').gen, 2);
  await r.clock.advance(600);
  assert.deepEqual(h.last('shields').rects, [], 'then the shield lifts after 500 ms');
  contract(r.peer);
  r.view.stop();
}

// ---- inputs: the helper gets them with shieldsGen; the rules refuse; the log never holds typed text (T-D2-9) ----
{
  const r = rig();
  await r.live();
  const h = r.helper, n0 = () => h.cmds.filter((c) => c.cmd === 'input');
  h.emit({ ev: 'windows', gen: 3, list: [{ id: 7, pid: 70, app: 'Bitwarden', title: 'Vault', bounds: [500, 400, 300, 200] }] });
  h.emit({ ev: 'focus', role: 'AXTextField', label: 'Subject', secure: false, secureInput: false, rect: [10, 10, 200, 20] });
  await flush();
  r.peer.phone({ t: 'click', n: 1, x: 0.1, y: 0.1, b: 'l', c: 1 }); await flush();
  assert.equal(h.last('hit')?.x, 0.1, 'a click is hit-tested first');
  assert.deepEqual(n0().at(-1), { cmd: 'input', t: 'click', n: 1, x: 0.1, y: 0.1, b: 'l', c: 1, shieldsGen: 3, proof: h.last('hit').id }, 'a tap uses the target proof and current shields generation');
  r.peer.phone({ t: 'click', n: 2, x: 0.6, y: 0.6, b: 'l', c: 1 }); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 2, why: 'secret' }, 'a tap on the vault is refused');
  assert.equal(n0().length, 1);
  r.peer.phone({ t: 'text', n: 3, s: 'hunter2' }); await flush();
  assert.equal(n0().at(-1).s, 'hunter2', 'text into a plain field goes');
  r.peer.phone({ t: 'drag', n: 3 }); await flush(); // not in the contract: ignored
  h.emit({ ev: 'focus', role: 'AXTextField', label: 'Password', secure: true, secureInput: true, rect: [10, 40, 200, 20] }); await flush();
  r.peer.phone({ t: 'text', n: 4, s: 'hunter2' }); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 4, why: 'credential' }, 'text into a password field is refused');
  r.peer.phone({ t: 'key', n: 5, k: 'cmd+v' }); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 5, why: 'credential' }, 'and so is a paste');
  assert.deepEqual(r.peer.of('focus').at(-1), { t: 'focus', rect: [10, 40, 200, 20], secure: true });
  // A card number: the digits that complete it are refused; a focus change starts a new tail.
  h.emit({ ev: 'focus', role: 'AXTextField', label: 'Notes', secure: false, secureInput: false, rect: [10, 70, 200, 20] }); await flush();
  r.peer.phone({ t: 'text', n: 6, s: '4111 1111 1111 111' }); await flush();
  r.peer.phone({ t: 'text', n: 7, s: '1' }); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 7, why: 'card' });
  h.emit({ ev: 'focus', role: 'AXTextField', label: 'Other', secure: false, secureInput: false, rect: [10, 100, 200, 20] }); await flush();
  r.peer.phone({ t: 'text', n: 8, s: '1' }); await flush();
  assert.equal(n0().at(-1).n, 8, 'a new field, a new tail');
  // The helper's own refusal is passed on.
  h.emit({ ev: 'refused', n: 8, why: 'credential' }); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 8, why: 'credential' });
  // Locked.
  h.emit({ ev: 'locked', locked: true }); await flush();
  r.peer.phone({ t: 'click', n: 9, x: 0.1, y: 0.1, b: 'l', c: 1 }); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 9, why: 'locked' });
  h.emit({ ev: 'locked', locked: false }); await flush();
  // A drag whose button comes up on the vault goes up where the drag last was.
  r.peer.phone({ t: 'down', n: 10, x: 0.1, y: 0.1 }); r.peer.phone({ t: 'move', n: 11, x: 0.2, y: 0.2 }); r.peer.phone({ t: 'up', n: 12, x: 0.6, y: 0.6 }); await flush();
  assert.deepEqual([n0().at(-1).t, n0().at(-1).x, n0().at(-1).y], ['up', 0.2, 0.2]);
  r.view.stop();
  await flush();
  const end = r.api.op('end')[0];
  assert.equal(end.reason, 'mac');
  assert.equal(end.stats.chars, 26, 'characters typed are counted');
  assert.ok(!JSON.stringify(r.logs).includes('hunter2') && !JSON.stringify(r.api.ops).includes('hunter2'), 'never the typed text in the log or the stats');
  assert.ok(r.logs.some(([k, d]) => k === 'remote_view' && d.event === 'refused' && d.why === 'credential'));
  contract(r.peer);
}

// ---- T-D2-6 money asks: yes within 30 s with the same label; late, twice or changed does nothing ----
{
  const r = rig();
  await r.live();
  const h = r.helper, inputs = () => h.cmds.filter((c) => c.cmd === 'input');
  h.hits.all = { role: 'AXButton', label: 'Place order', labels: ['Place order', 'Checkout'], app: 'Safari' };
  r.peer.phone({ t: 'click', n: 1, x: 0.3, y: 0.3, b: 'l', c: 1 }); await flush();
  const ask = r.peer.of('ask').at(-1);
  assert.deepEqual({ ...ask, id: 'x' }, { t: 'ask', id: 'x', label: 'Place order', app: 'Safari', why: 'money' });
  assert.equal(inputs().length, 0, 'nothing is clicked before the yes');
  await r.clock.advance(5_000);
  r.peer.phone({ t: 'answer', id: ask.id, yes: true }); await flush();
  assert.equal(inputs().length, 1, 'a yes with the same label clicks');
  assert.equal(inputs()[0].proof, h.cmds.find((c) => c.cmd === 'hit').id, 'the original proof travels with the input');
  assert.equal(h.count('hit'), 2, 'the point is tested again at the yes');
  r.peer.phone({ t: 'answer', id: ask.id, yes: true }); await flush();
  assert.equal(inputs().length, 1, 'an answer is used once');
  r.peer.phone({ t: 'click', n: 2, x: 0.3, y: 0.3, b: 'l', c: 1 }); await flush();
  const late = r.peer.of('ask').at(-1);
  await r.clock.advance(31_000);
  r.peer.phone({ t: 'answer', id: late.id, yes: true }); await flush();
  assert.equal(inputs().length, 1, 'a yes after 30 s does nothing');
  r.peer.phone({ t: 'click', n: 3, x: 0.3, y: 0.3, b: 'l', c: 1 }); await flush();
  const moved = r.peer.of('ask').at(-1);
  h.hits.all = { role: 'AXButton', label: 'Cancel', app: 'Safari' };
  r.peer.phone({ t: 'answer', id: moved.id, yes: true }); await flush();
  assert.equal(inputs().length, 1);
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 3, why: 'changed' }, 'a changed label refuses');
  r.peer.phone({ t: 'click', n: 4, x: 0.3, y: 0.3, b: 'l', c: 1 }); await flush();
  assert.equal(r.peer.of('ask').length, 3, 'Cancel does not ask');
  assert.ok(r.logs.some(([k, d]) => k === 'remote_view' && d.event === 'ask'));
  assert.ok(!JSON.stringify(r.logs).includes('Place order') && !JSON.stringify(r.logs).includes('Safari'));
  contract(r.peer);
  r.view.stop();
}
{
  const r = rig({ displays: [{ id: 1, x: 0, y: 0, w: 1000, h: 800 }, { id: 2, x: 1000, y: 0, w: 1000, h: 800 }] });
  await r.live();
  const h = r.helper, identity = { app: 7, window: 8, control: 9 }, hit = { role: 'AXButton', label: 'Pay now', app: 'Safari', identity };
  const click = (n) => r.peer.phone({ t: 'click', n, x: 0.3, y: 0.3, b: 'l', c: 1 });
  const yes = () => r.peer.phone({ t: 'answer', id: r.peer.of('ask').at(-1).id, yes: true });
  for (const [i, key] of ['app', 'window', 'control'].entries()) {
    h.hits.all = hit;
    click(i); await flush();
    h.hits.all = { ...hit, identity: { ...identity, [key]: 10 } };
    yes(); await flush();
    assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: i, why: 'changed' }, `same label on a different ${key}`);
  }
  h.hits.all = { ...hit, identity: null };
  click(3); await flush();
  assert.equal(r.peer.of('ask').length, 3, 'money input with no original proof cannot ask');
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 3, why: 'changed' });
  h.hits.all = hit;
  click(4); await flush();
  r.peer.phone({ t: 'display', id: 2 });
  yes(); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 4, why: 'changed' }, 'a display request invalidates the ask immediately');
  assert.equal(h.count('input'), 0);
  r.peer.phone({ t: 'display', id: 1 });
  h.emit({ ev: 'geom', gen: 1, display: 2, w: 1000, h: 800 });
  assert.equal(h.last('display').id, 1, 'the last display request goes after the first switch finishes');
  h.emit({ ev: 'error', why: 'display' });
  await flush();
  assert.equal(r.view.live(), false, 'an unconfirmed capture display cannot accept new input');
  r.view.stop();
}
{
  const r = rig();
  await r.live();
  const h = r.helper, focus = { role: 'AXButton', label: 'Pay now', app: 'Safari', identity: { app: 7, window: 8, control: 9 } };
  for (const [n, m] of [{ t: 'key', k: 'return' }, { t: 'key', k: 'space' }, { t: 'text', s: '\n' }].entries()) {
    h.focus = focus;
    r.peer.phone({ ...m, n }); await flush();
    h.focus = { ...focus, identity: { ...focus.identity, control: 10 } };
    r.peer.phone({ t: 'answer', id: r.peer.of('ask').at(-1).id, yes: true }); await flush();
    assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n, why: 'changed' });
  }
  assert.equal(h.count('input'), 0, 'an approved keyboard action never goes to an unverified control');
  r.view.stop();
}
{
  const r = rig();
  await r.live();
  const h = r.helper, hit = { role: 'AXButton', label: 'Pay now', app: 'Safari', identity: { app: 7, window: 8, control: 9 } };
  h.hits.all = hit;
  const send = h.send;
  h.send = (command) => {
    if (command.cmd === 'input') h.hits.all = { ...hit, identity: { ...hit.identity, control: 10 } };
    send(command);
  };
  r.peer.phone({ t: 'click', n: 1, x: 0.3, y: 0.3, b: 'l', c: 1 }); await flush();
  r.peer.phone({ t: 'answer', id: r.peer.of('ask').at(-1).id, yes: true }); await flush();
  assert.equal(h.count('input'), 1, 'the helper receives one checked attempt with the original proof');
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 1, why: 'changed' }, 'target change at dispatch refuses without replay');
  r.view.stop();
}

// ---- the agent: input refused while it works; captions, steps and the cursor; take over, hand back, stop ----
{
  const r = rig({ busy: true, displays: [{ id: 1, name: 'Built-in', x: 0, y: 0, w: 1000, h: 800, main: true }, { id: 2, name: 'Studio', x: 1000, y: 0, w: 1600, h: 900, main: false }] });
  await r.live();
  const h = r.helper;
  r.peer.phone({ t: 'click', n: 1, x: 0.1, y: 0.1, b: 'l', c: 1 }); await flush();
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 1, why: 'agent' }, 'input while the agent works');
  assert.deepEqual(r.peer.of('hello')[0].agent, { busy: true, paused: false });
  const open = r.gate.wrap({ name: 'open', execute: async () => 'Opened Safari.' });
  await open.execute({ target: 'Safari' }, {});
  assert.ok(r.peer.of('agent').some((m) => m.busy && m.caption === 'Opening Safari'), 'the tool caption reaches the phone');
  r.gate.step({ ev: 'step', do: 'click', label: 'Search', bounds: [100, 200, 50, 20] });
  r.gate.step({ ev: 'step', do: 'click', label: 'Far', bounds: [1500, 10, 50, 20] });
  r.gate.step({ ev: 'step', do: 'click', label: 'Nowhere', bounds: [9000, 9000, 5, 5] });
  await flush();
  const steps = r.peer.of('agent').filter((m) => m.step);
  assert.deepEqual(steps[0], { t: 'agent', busy: true, paused: false, caption: 'Clicking Search', step: { rect: [100, 200, 50, 20], kind: 'click', display: 1 } }, 'the cursor and highlight, in frame pixels');
  assert.deepEqual(steps[1].step, { rect: [500, 10, 50, 20], kind: 'click', display: 2 }, 'a step on another display names it (S17), in its points');
  assert.equal(steps.length, 2, 'a step on no display sends no rect');
  assert.equal(r.peer.of('agent').at(-1).caption, 'Clicking Nowhere');
  // Take over: the gate closes, the pill says so, the owner's input goes.
  r.peer.phone({ t: 'takeover' }); await flush();
  assert.equal(r.gate.owner(), true);
  assert.deepEqual(h.last('state'), { cmd: 'state', text: 'Your phone is in control' });
  r.peer.phone({ t: 'click', n: 2, x: 0.1, y: 0.1, b: 'l', c: 1 }); await flush();
  assert.equal(h.last('input')?.n, 2, 'after Take over the owner controls');
  assert.ok(r.peer.of('agent').some((m) => m.paused === true));
  r.peer.phone({ t: 'handback' }); await flush();
  assert.equal(r.gate.owner(), false);
  assert.deepEqual(h.last('state'), { cmd: 'state', text: 'Being viewed from your phone' });
  r.peer.phone({ t: 'stop' }); await flush();
  assert.equal(r.st.stops, 1, 'Stop from the phone runs the Mac\'s Stop path');
  // Ping and pong.
  r.peer.phone({ t: 'ping', id: 4 }); await flush();
  assert.equal(r.peer.of('pong')[0].id, 4);
  contract(r.peer);
  r.view.stop();
}
// Take over, then the session ends: the gate opens (the owner is gone).
{
  const r = rig();
  await r.live();
  r.peer.phone({ t: 'takeover' }); await flush();
  r.peer.phone({ t: 'bye' }); await flush();
  assert.equal(r.gate.owner(), false);
  assert.equal(r.api.op('end')[0].reason, 'phone');
}

// ---- End on the Mac pill; the helper dying; Phone View switched off; a replaced session ----
{
  const r = rig();
  await r.live();
  r.helper.emit({ ev: 'end', by: 'pill' }); await flush();
  assert.equal(r.api.op('end')[0].reason, 'mac', 'End on the pill ends the session');
  assert.equal(r.peer.of('bye')[0].reason, 'mac');
  assert.ok(r.logs.some(([k, d]) => k === 'remote_view' && d.event === 'end' && d.by === 'pill'));
}
{
  const r = rig();
  await r.live();
  r.st.enabled = false; r.view.refresh(); await flush();
  assert.equal(r.api.op('end')[0].reason, 'mac', 'Phone View switched off ends the live session first');
  const polls = r.api.polls;
  await r.clock.advance(120_000);
  assert.equal(r.api.polls, polls, 'and the poll stops');
}
{
  const r = rig();
  await r.live();
  const first = r.helper;
  r.helper = fakeHelper();
  r.api.offer({ ...SESSION, id: '7c5f0a52-6a3b-4b5e-9f2e-1d1d1d1d1d1d' }); await flush();
  assert.equal(first.count('quit'), 1, 'a new session replaces the old one');
  assert.equal(r.api.op('end').length, 0, 'the server already ended the old one');
  assert.equal(r.helper.count('start'), 1);
  r.view.stop();
}
// An ordinary app can report the window itself for a blank title bar. It may prove a window move only.
{
  const r = rig();
  await r.live();
  const h = r.helper;
  let window = { x: 200, y: 160 }, offset = null;
  const send = h.send;
  h.send = (m) => {
    const x = Math.round(m.x * 1000), y = Math.round(m.y * 800);
    if (m.cmd === 'hit') {
      const windowDrag = m.windowDrag === true && x >= window.x && y >= window.y && y < window.y + 20;
      h.hits.all = { role: 'AXWindow', label: 'Untitled', app: 'TextEdit', ...(windowDrag ? { windowDrag: true } : { identity: null }) };
    }
    send(m);
    if (m.cmd !== 'input') return;
    if (m.t === 'down' && h.hits.all.windowDrag) offset = { x: x - window.x, y: y - window.y };
    if (m.t === 'move' && offset) window = { x: x - offset.x, y: y - offset.y };
    if (m.t === 'up') offset = null;
  };
  r.peer.phone({ t: 'click', n: 1, x: 0.25, y: 0.21, b: 'l', c: 1 });
  r.peer.phone({ t: 'scroll', n: 2, x: 0.25, y: 0.21, dx: 0, dy: 16 });
  r.peer.phone({ t: 'down', n: 3, x: 0.25, y: 0.35 });
  r.peer.phone({ t: 'up', n: 4, x: 0.25, y: 0.35 });
  await flush();
  assert.deepEqual(r.peer.of('refused').map((m) => m.n), [1, 2, 3]);
  assert.equal(h.count('input'), 0, 'neither ambiguous clicks nor the window body receive new authority');
  r.peer.phone({ t: 'down', n: 5, x: 0.25, y: 0.21 });
  r.peer.phone({ t: 'move', n: 6, x: 0.45, y: 0.31 });
  r.peer.phone({ t: 'up', n: 7, x: 0.45, y: 0.31 });
  await flush();
  assert.deepEqual(window, { x: 400, y: 240 });
  assert.equal(offset, null);
  assert.equal(h.last('input').t, 'up');
  assert.equal(h.last('input').proof, undefined, 'this release only clears the native window hold');
  assert.deepEqual(r.peer.of('refused').map((m) => m.n), [1, 2, 3]);
  h.emit({ ev: 'windows', gen: 1, list: [{ id: 7, pid: 122, app: '1Password', title: 'Vault', bounds: [500, 220, 200, 100] }] });
  r.peer.phone({ t: 'down', n: 8, x: 0.55, y: 0.31 });
  r.peer.phone({ t: 'move', n: 9, x: 0.58, y: 0.31 });
  r.peer.phone({ t: 'up', n: 10, x: 0.58, y: 0.31 });
  await flush();
  assert.deepEqual(window, { x: 400, y: 240 });
  assert.deepEqual(r.peer.of('refused').at(-1), { t: 'refused', n: 8, why: 'secret' });
  r.view.stop();
}

// A canceled pointer never delivers a normal drop. Queue the cleanup behind the down already sent to the helper.
{
  const r = rig();
  await r.live();
  const h = r.helper;
  let windowX = 0.2, offset = null;
  const send = h.send;
  h.send = (m) => {
    send(m);
    if (m.cmd === 'input' && m.t === 'down') offset = m.x - windowX;
    if (m.cmd === 'input' && m.t === 'move' && offset !== null) windowX = m.x - offset;
    if (m.cmd === 'cancelPress') offset = null;
  };
  h.hits.all = { role: 'AXWindow', label: 'Untitled', app: 'TextEdit' };
  h.answer = false;
  r.peer.phone({ t: 'down', n: 1, x: 0.25, y: 0.2 });
  await flush();
  r.peer.phone({ t: 'move', n: 2, x: 0.45, y: 0.2 });
  r.peer.phone({ t: 'cancel' });
  r.peer.phone({ t: 'move', n: 3, x: 0.7, y: 0.2 });
  r.peer.phone({ t: 'up', n: 4, x: 0.7, y: 0.2 });
  await flush();
  assert.equal(windowX, 0.2, 'no new event passes a pending down');
  assert.equal(h.count('cancelPress'), 0, 'release cannot overtake its down');
  h.answer = true;
  h.emit({ ev: 'done', n: 1 });
  await flush();
  assert.equal(windowX, 0.4, 'the title bar moved while held');
  assert.equal(offset, null, 'the press is balanced by the cancel command');
  assert.equal(h.count('cancelPress'), 1);
  assert.deepEqual(h.cmds.filter((m) => m.cmd === 'input').map((m) => m.t), ['down', 'move']);
  assert.equal(r.peer.of('hello')[0].pointerCancel, true);
  assert.equal(h.count('pause'), 0);
  assert.equal(h.count('resume'), 0);
  r.view.stop();
}
// Loss of the control channel releases a press before the longer relink grace period.
{
  const r = rig();
  await r.live();
  r.helper.hits.all = { role: 'AXWindow', label: 'Untitled', app: 'TextEdit' };
  r.peer.phone({ t: 'down', n: 1, x: 0.25, y: 0.2 });
  await flush();
  r.peer.drop();
  await flush();
  assert.equal(r.helper.count('cancelPress'), 1);
  assert.equal(r.helper.count('quit'), 0);
  r.view.stop();
}
// The owner, OS or app moves/resizes/closes the proved window before the next sample.
{
  const r = rig();
  await r.live();
  const h = r.helper;
  h.hits.all = { role: 'AXWindow', label: 'Untitled', app: 'TextEdit', windowDrag: true };
  const send = h.send;
  let fail = true;
  h.send = (m) => {
    if (!(fail && m.cmd === 'input' && m.t === 'move')) return send(m);
    fail = false;
    h.answer = false;
    send(m);
    h.answer = true;
    queueMicrotask(() => h.emit({ ev: 'refused', n: m.n, why: 'changed', windowDragLost: true }));
  };
  r.peer.phone({ t: 'down', n: 1, x: 0.25, y: 0.2 });
  r.peer.phone({ t: 'move', n: 2, x: 0.45, y: 0.2 });
  r.peer.phone({ t: 'move', n: 3, x: 0.7, y: 0.2 });
  r.peer.phone({ t: 'up', n: 4, x: 0.7, y: 0.2 });
  await flush();
  assert.deepEqual(h.cmds.filter((m) => m.cmd === 'input').map((m) => m.n), [1, 2], 'lost window drag cannot retry or continue as hover');
  assert.equal(h.last('input').windowDrag, true, 'the native move requires the previously verified window');
  assert.deepEqual(r.peer.of('refused'), [{ t: 'refused', n: 2, why: 'changed' }]);
  r.peer.phone({ t: 'down', n: 5, x: 0.25, y: 0.2 });
  r.peer.phone({ t: 'move', n: 6, x: 0.45, y: 0.2 });
  r.peer.phone({ t: 'up', n: 7, x: 0.45, y: 0.2 });
  await flush();
  assert.deepEqual(h.cmds.filter((m) => m.cmd === 'input').map((m) => m.n), [1, 2, 5, 6, 7]);
  r.view.stop();
}
// Cancel races a pending AX check. It can remove the eventual ask for its down, never the earlier click's ask.
{
  const r = rig();
  await r.live();
  const h = r.helper;
  h.hits.all = { role: 'AXButton', label: 'Place order', labels: ['Place order', 'Checkout'], app: 'Safari' };
  r.peer.phone({ t: 'click', n: 1, b: 'l', c: 1, x: 0.25, y: 0.2 });
  await flush();
  const first = r.peer.of('ask').at(-1);
  assert.ok(first);
  r.peer.phone({ t: 'down', n: 2, x: 0.45, y: 0.2 });
  r.peer.phone({ t: 'cancel' });
  await flush();
  const gesture = r.peer.of('ask').at(-1);
  assert.notEqual(gesture.id, first.id);
  assert.deepEqual(r.peer.of('ask-cancelled'), [{ t: 'ask-cancelled', id: gesture.id }]);
  r.peer.phone({ t: 'answer', id: gesture.id, yes: true });
  await flush();
  assert.equal(h.count('input'), 0, 'even a queued Yes cannot replay a canceled drag approval');
  r.peer.phone({ t: 'answer', id: first.id, yes: true });
  await flush();
  assert.equal(h.last('input').n, 1);
  assert.equal(h.last('input').approved, true);
  r.view.stop();
}
// ---- T-D2-8 remoteschema.mjs is the web's src/lib/agent/remote-schema.ts (feat/rv-remote-view-web, unit W1),
// byte for byte (including `idle`, `here`, and partial/unknown input outcomes). The hash was taken from the WEB file with shasum -a 256
// (never from this copy). When the web repo sits next to this one (RV_WEB_SCHEMA), the copy is compared with it too.
{
  const WEB_SHA256 = '808fcdc3655214a8436080086cf9e318a4c36f10b281ef118baad6bcbcbfe125';
  if (process.env.RV_WEB_SCHEMA && fs.existsSync(process.env.RV_WEB_SCHEMA)) {
    assert.ok(fs.readFileSync(process.env.RV_WEB_SCHEMA).equals(fs.readFileSync(new URL('../remoteschema.mjs', import.meta.url))), 'remoteschema.mjs differs from the web head\'s remote-schema.ts');
  }
  const mine = fs.readFileSync(new URL('../remoteschema.mjs', import.meta.url));
  assert.equal(crypto.createHash('sha256').update(mine).digest('hex'), WEB_SHA256, 'remoteschema.mjs differs from the web\'s remote-schema.ts: copy it again and update the hash');
}
console.log('remoteview ok');
