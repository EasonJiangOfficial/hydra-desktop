import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotificationPreviewLedger, createNotificationPull, DESKTOP_NOTIFICATIONS, notificationTestPreview } from '../notifypull.mjs';

import { createAppSounds, notificationCompletionKey } from '../appsounds.mjs';

const EPOCH = Date.parse('2026-11-27T12:00:00Z');
const uuid = (n) => `03e8aebb-5a66-429e-9150-${String(n).padStart(12, '0')}`;
const row = (n, fields = {}) => ({
  id: uuid(n), kind: 'system', title: `Update ${n}`, body: 'Private receipt', href: '/activity',
  channels: ['notification', 'push'], audible: true, read_at: null, cleared_at: null,
  created_at: new Date(EPOCH).toISOString(), ...fields,
});
const response = (notifications) => ({ ok: true, async json() { return { notifications }; } });
async function settled() { for (let i = 0; i < 8; i++) await Promise.resolve(); }

function harness(overrides = {}, options = {}) {
  let clock = EPOCH;
  const timer = new Map();
  const state = { binding: 'test-pair', awake: true, busy: false, sound: true, speak: true, ...overrides };
  const pulls = [], replies = [], banners = [], cues = [], speech = [], errors = [];
  const pull = createNotificationPull({
    api: { async req(url, request) {
      pulls.push({ url, ...request });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return next ?? response([]);
    } },
    pairing: () => state.binding,
    awake: () => state.awake,
    voiceBusy: () => state.busy,
    sound: () => state.sound,
    canSpeak: () => state.speak,
    banner: (event) => banners.push(event),
    cue: () => cues.push(clock - EPOCH),
    speak: (event) => speech.push(event),
    log: (...event) => errors.push(event),
    ...options,
    now: () => clock,
    setTimer: (fn, ms) => {
      const key = Symbol('timer');
      timer.set(key, { at: clock + ms, fn });
      return key;
    },
    clearTimer: (key) => timer.delete(key),
  });
  async function advance(ms) {
    const end = clock + ms;
    while (true) {
      const [key, next] = [...timer].sort(([, a], [, b]) => a.at - b.at)[0] ?? [];
      if (!next || next.at > end) break;
      clock = next.at;
      timer.delete(key);
      next.fn();
      await settled();
    }
    clock = end;
  }
  return { state, pull, pulls, replies, banners, cues, speech, errors, advance };
}

test('shows one privacy-minimal banner per row through three, then one summary from four', async () => {
  const h = harness();
  h.replies.push(response([row(1), row(2), row(3)]), response([row(4), row(5), row(6), row(7)]));
  h.pull.start();
  await settled();
  assert.deepEqual(h.banners, [[1, 2, 3].map((n) => ({ id: uuid(n), title: `Update ${n}`, href: '/activity', expiresAt: EPOCH + 60 * 60_000 }))]);
  assert.deepEqual(h.cues, [0]);
  assert.equal(h.pulls[0].url, DESKTOP_NOTIFICATIONS);
  assert.equal(h.pulls[0].pairBinding, 'test-pair');
  assert.equal(h.pulls[0].redirect, 'error');
  await h.advance(29_999);
  assert.equal(h.pulls.length, 1);
  await h.advance(1);
  const [summary] = h.banners.at(-1);
  assert.equal(h.banners.at(-1).length, 1);
  assert.equal(summary.id, uuid(4));
  assert.equal(summary.count, 4);
  assert.deepEqual(summary.items.map(({ id }) => id), [4, 5, 6, 7].map(uuid));
  assert.deepEqual(h.cues, [0, 30_000]);
});

test('rate limits a test sent five seconds later and filters seen rows', async () => {
  const h = harness();
  h.replies.push(response([row(1)]), response([row(1), row(2)]));
  h.pull.start();
  await settled();
  await h.advance(5000);
  h.pull.testSent();
  await settled();
  assert.deepEqual(h.banners.map((batch) => batch.map(({ id }) => id)), [[uuid(1)], [uuid(2)]]);
  assert.deepEqual(h.cues, [0]);
});

test('holds audio through a real turn, plays the cue once then says each spoken alert once', async () => {
  const h = harness({ busy: true });
  const spoken = row(1, { title: 'Reminder', body: 'Take a walk', channels: ['spoken', 'notification'] });
  h.replies.push(response([spoken, spoken, row(2)]));
  h.pull.start();
  await settled();
  assert.equal(h.banners[0].length, 2);
  await h.advance(5000);
  assert.deepEqual(h.cues, []);
  assert.deepEqual(h.speech, []);
  h.state.busy = false;
  await h.advance(100);
  assert.deepEqual(h.cues, [5100]);
  assert.deepEqual(h.speech, []);
  await h.advance(450);
  assert.deepEqual(h.speech, [['Reminder. Take a walk']]);
  await h.advance(40_000);
  assert.equal(h.speech.length, 1);
});

test('drops a cue held over thirty seconds, and honors late Sound off or zero volume', async () => {
  for (const reason of ['voice longer than 30 seconds', 'Sound off or volume 0']) {
    const h = harness({ busy: true });
    h.replies.push(response([row(1)]));
    h.pull.start();
    await settled();
    await h.advance(reason.startsWith('voice') ? 30_001 : 1000);
    if (!reason.startsWith('voice')) h.state.sound = false;
    h.state.busy = false;
    await h.advance(500);
    assert.equal(h.cues.length, 0, reason);
    assert.equal(h.banners.length, 1);
  }
});

test('keeps quiet rows as banners without inventing speech or sound', async () => {
  const h = harness();
  h.replies.push(response([row(1, { kind: 'routine', audible: false, channels: ['notification'] })]));
  h.pull.start();
  await settled();
  assert.equal(h.banners.length, 1);
  assert.deepEqual(h.cues, []);
  assert.deepEqual(h.speech, []);
});

test('requires pairing, and discards old, read, and cleared rows', async () => {
  const h = harness({ binding: null });
  h.pull.start();
  h.pull.testSent();
  await h.advance(60 * 60_000);
  assert.equal(h.pulls.length, 0);

  h.state.binding = 'test-pair';
  const fresh = row(4, { created_at: new Date(EPOCH + 1).toISOString() });
  h.replies.push(response([
    row(1), row(2, { created_at: fresh.created_at, read_at: fresh.created_at }),
    row(3, { created_at: fresh.created_at, cleared_at: fresh.created_at }), null, fresh,
  ]));
  await h.advance(1);
  h.pull.start();
  await settled();
  assert.equal(h.pulls.length, 1);
  assert.deepEqual(h.banners.map((batch) => batch.map(({ id }) => id)), [[uuid(4)]]);
});

test('banners and their sound come on time while Hydra sleeps', async () => {
  const h = harness({ awake: false, speak: false });
  h.pull.start();
  await settled();
  assert.equal(h.pulls.length, 1);
  h.replies.push(response([row(1)]));
  await h.advance(30_000);
  assert.deepEqual(h.banners.map((batch) => batch.map(({ id }) => id)), [[uuid(1)]]);
  assert.equal(h.cues.length, 1);
  assert.deepEqual(h.speech, []);
  h.replies.push(response([row(2)]));
  await h.advance(30_000);
  assert.equal(h.banners.length, 2, 'it keeps looking for as long as it sleeps');
});

test('falling asleep in the middle of a pull still shows what that pull claimed', async () => {
  const h = harness();
  const slow = Promise.withResolvers();
  h.replies.push(slow.promise);
  h.pull.start();
  h.state.awake = h.state.speak = false;
  slow.resolve(response([row(1)]));
  await settled();
  assert.equal(h.banners.length, 1);
  await h.advance(30_000);
  assert.equal(h.pulls.length, 2);
});

test('words to say wait for the wake, are said once, and are dropped after an hour', async () => {
  const spoken = { kind: 'routine', channels: ['spoken'], audible: false, body: '' };
  const h = harness({ awake: false, speak: false });
  h.replies.push(response([row(1, spoken)]));
  h.pull.start();
  await settled();
  await h.advance(60_000);
  assert.equal(h.banners.length, 1);
  assert.deepEqual(h.speech, []);
  h.state.awake = h.state.speak = true;
  h.pull.wake();
  await settled();
  assert.deepEqual(h.speech, [['Update 1']]);
  await h.advance(60_000);
  assert.equal(h.speech.length, 1);

  const late = harness({ awake: false, speak: false });
  late.replies.push(response([row(1, spoken)]));
  late.pull.start();
  await settled();
  await late.advance(61 * 60_000);
  late.state.awake = late.state.speak = true;
  late.pull.wake();
  await settled();
  assert.deepEqual(late.speech, []);
});

test('uses one explicit pull when the owner sends a test during Hydra sleep', async () => {
  const h = harness({ awake: false });
  h.pull.start();
  h.replies.push(response([row(1, { title: 'Test notification', kind: 'info', body: '', href: null })]));
  h.pull.testSent();
  await settled();
  assert.deepEqual(h.banners, [[{ id: uuid(1), title: 'Test notification', href: null, expiresAt: EPOCH + 60 * 60_000 }]]);
  assert.deepEqual(h.cues, [0]);
});

test('coalesces wake and reconnect, follows a new test, and ignores an aborted account response', async () => {
  const h = harness();
  const delayed = Promise.withResolvers();
  const expiredPair = Promise.withResolvers();
  h.replies.push(delayed.promise, expiredPair.promise, response([row(3)]));
  h.pull.start();
  h.pull.wake();
  h.pull.wake();
  assert.equal(h.pulls.length, 1);
  h.pull.testSent();
  delayed.resolve(response([row(1)]));
  await settled();
  assert.equal(h.pulls.length, 2);
  assert.equal(h.banners.length, 1);

  h.state.binding = 'another-pair';
  h.pull.stop();
  assert.equal(h.pulls[1].signal.aborted, true);
  h.pull.start();
  expiredPair.resolve(response([row(2)]));
  await settled();
  assert.equal(h.pulls.length, 3);
  assert.equal(h.pulls[2].pairBinding, 'another-pair');
  assert.deepEqual(h.banners.map((batch) => batch.map(({ id }) => id)), [[uuid(1)], [uuid(3)]]);
});

test('treats simultaneous wake calls as one claim without a test pending', async () => {
  const h = harness();
  const delayed = Promise.withResolvers();
  h.replies.push(delayed.promise);
  h.pull.start();
  h.pull.wake();
  h.pull.wake();
  delayed.resolve(response([row(1)]));
  await settled();
  assert.equal(h.pulls.length, 1);
});

test('reschedules fetch failures and tolerates a single malformed row among valid rows', async () => {
  const h = harness();
  h.replies.push(new Error('offline'), response([row(1), { id: 'invalid' }, row(2)]));
  h.pull.start();
  await settled();
  assert.deepEqual(h.errors, [['notification_pull', { error: 'request_failed' }]]);
  assert.deepEqual(h.banners, []);
  await h.advance(30_000);
  assert.equal(h.banners[0].length, 2);
});

test('the legacy preflight defers only when the new Mac is paired', () => {
  assert.deepEqual(notificationTestPreview(123, true, 100), { type: 'notification_sound_volume', id: 123, deferred: true });
  assert.deepEqual(notificationTestPreview(124, false, 65), { type: 'notification_sound_volume', id: 124, volume: 65 });
  assert.deepEqual(notificationTestPreview(125, false, 0), { type: 'notification_sound_volume', id: 125, volume: 0 });
});

test('an audible arrival during a long voice turn gets its own 30-second window', async () => {
  const h = harness({ busy: true });
  h.replies.push(response([row(1)]), response([row(2, { created_at: new Date(EPOCH + 30_000).toISOString() })]));
  h.pull.start();
  await settled();
  await h.advance(30_000);
  assert.deepEqual(h.cues, []);
  await h.advance(900);
  h.state.busy = false;
  await h.advance(100);
  assert.deepEqual(h.cues, [31_000]);
});

test('a recent quiet arrival cannot renew an older cue deadline', async () => {
  const h = harness({ busy: true });
  h.replies.push(response([row(1)]), response([row(2, { audible: false, created_at: new Date(EPOCH + 30_000).toISOString() })]));
  h.pull.start();
  await settled();
  await h.advance(30_900);
  h.state.busy = false;
  await h.advance(100);
  assert.deepEqual(h.cues, []);
});

test('an unpaired legacy preview stays covered across restart and later pairing; another test still rings', async () => {
  let saved = [];
  let clock = EPOCH;
  const storage = () => createNotificationPreviewLedger({
    load: saved, save: async (rows) => { saved = structuredClone(rows); }, now: () => clock,
  });
  const unpaired = storage();
  assert.equal(notificationTestPreview(123, false, 100).volume, 100);
  const covered = uuid(1);
  assert.equal(await unpaired.remember([covered]), true);

  clock += 30 * 60_000;
  const restored = storage();
  const h = harness({}, { previewed: (id) => restored.has(id) });
  h.replies.push(response([row(1, { kind: 'info' })]));
  h.pull.start();
  await settled();
  assert.equal(h.banners.length, 1, 'the first real banner still appears');
  assert.deepEqual(h.cues, [], 'the locally previewed row never rings again');
  h.replies.push(response([row(2, { kind: 'info' })]));
  assert.equal(await h.pull.testSent(), 'ready');
  assert.deepEqual(h.cues, [0], 'another device test with a different UUID rings');
  clock += 2 * 60 * 60_000;
  assert.equal(storage().has(covered), false, 'bounded receipts expire');
});

test('an unknown revoked bearer reports unpaired from the claim and stops polling', async () => {
  const auth = [];
  const h = harness({ awake: false }, { authLost: (status) => auth.push(status) });
  h.pull.start();
  await settled();
  h.replies.push({ ok: false, status: 401, json() { throw new Error('unexpected body'); } });
  assert.equal(await h.pull.testSent(), 'unpaired');
  assert.deepEqual(auth, [401]);
  assert.deepEqual(h.cues, []);
  assert.deepEqual(h.banners, []);
  await h.advance(60_000);
  assert.equal(h.pulls.length, 2);
  assert.equal(await h.pull.testSent(), 'unpaired');
  assert.equal(h.pulls.length, 2);
});

test('an accepted explicit test does not report readiness from an earlier in-flight GET', async () => {
  const h = harness();
  const earlier = Promise.withResolvers();
  h.replies.push(earlier.promise, { ok: false, status: 503 });
  h.pull.start();
  const state = h.pull.testSent();
  assert.equal(h.pulls.length, 1);
  earlier.resolve(response([]));
  assert.equal(await state, 'unavailable');
  assert.equal(h.pulls.length, 2);
});

test('a failed preview receipt write keeps the in-memory fence and can be persisted again', async () => {
  const recorded = uuid(3);
  const writes = [];
  const ledger = createNotificationPreviewLedger({
    load: null, now: () => EPOCH, save: async (rows) => {
      writes.push(rows);
      if (writes.length === 1) throw new Error('temporary failure');
    },
  });
  assert.equal(await ledger.remember([recorded]), false);
  assert.equal(ledger.has(recorded), true);
  assert.equal(await ledger.remember([recorded]), true);
  assert.deepEqual(writes[1], writes[0]);
});

test('a cached Web preview key suppresses its test cue even when the claim beats the POST reply', async () => {
  const receipt = Promise.withResolvers();
  const probed = [];
  const id = uuid(1);
  const h = harness({ binding: null }, { testReceipts: async (ids) => { probed.push(ids); return receipt.promise; } });
  const preview = notificationTestPreview(120, false, 65);
  assert.equal(preview.volume, 65);
  h.state.binding = 'repaired-before-response';
  h.replies.push(response([row(1, { kind: 'info' })]));
  h.pull.start();
  await settled();
  assert.deepEqual(probed, [[id]]);
  assert.equal(h.banners.length, 1);
  assert.deepEqual(h.cues, []);
  // The device ledger has not seen the old Web's post-success event. The WebKit store already has the key.
  receipt.resolve({ known: true, covered: [id] });
  await settled();
  assert.deepEqual(h.cues, []);

  h.replies.push(response([row(2), row(3, { kind: 'info' })]));
  assert.equal(await h.pull.testSent(), 'ready');
  assert.deepEqual(probed, [[id]], 'the normal row does not wait on WebKit');
  assert.deepEqual(h.cues, [0], 'the suppressed test did not use up the cooldown');
});

test('unknown WebKit storage is conservative only with an actual unresolved legacy preview', async () => {
  let persisted = [];
  const restore = () => createNotificationPreviewLedger({
    load: persisted, save: async (data) => { persisted = data; }, now: () => EPOCH,
  });
  const legacy = restore();
  assert.equal(legacy.hasUnidentifiedPreview(), false);
  assert.equal(await legacy.recordPlayback(), true);
  assert.equal(await legacy.identify(uuid(2)), true);
  const loaded = restore();
  const h = harness({}, {
    knownTest: (id) => loaded.isKnownTest(id), unidentifiedPreview: () => loaded.hasUnidentifiedPreview(),
    testReceipts: async () => ({ known: false, covered: [] }),
  });
  h.replies.push(response([row(1, { kind: 'info' })]));
  h.pull.start();
  await settled();
  assert.equal(h.banners.length, 1);
  assert.deepEqual(h.cues, [], 'unidentified legacy test keeps its earlier local cue');
  h.replies.push(response([row(2, { kind: 'info' })]));
  await h.pull.testSent();
  assert.deepEqual(h.cues, [0], 'an explicitly identified current test can still ring');

  const noLocalPreview = harness({}, { testReceipts: async () => { throw new Error('probe timed out'); } });
  noLocalPreview.replies.push(response([row(3, { kind: 'info' })]));
  noLocalPreview.pull.start();
  await settled();
  assert.deepEqual(noLocalPreview.cues, [0], 'unknown storage alone never silences a test');
});

test('a manual completion covers only the matching delivery cue and preserves its banner', async () => {
  const appSounds = createAppSounds(() => EPOCH);
  const h = harness({}, {
    completionCovered: appSounds.covered, completionPending: appSounds.pending, rememberCompletionCue: appSounds.remember,
  });
  const entity = uuid(100);
  const direct = { kind: 'workout', entity, deadline: EPOCH + 1000 };
  const prefs = { sound: true, volume: 37, voiceBusy: false };
  const request = appSounds.request(direct, prefs);
  assert.ok(request);
  const duplicate = row(1, { kind: 'fitness_strength', href: '/fitness/progress?workout=' + entity });
  const separate = row(2, { kind: 'goal', href: '/planning?goal=' + uuid(101) });
  h.replies.push(response([duplicate]), response([separate]));
  h.pull.start();
  await settled();
  assert.equal(h.banners[0][0].id, duplicate.id);
  assert.deepEqual(h.cues, []);
  appSounds.result({ id: request.id, played: true });
  await h.advance(100);
  assert.deepEqual(h.cues, []);
  await h.pull.testSent();
  assert.deepEqual(h.cues, [100]);
  assert.ok(appSounds.covered(notificationCompletionKey(separate)));
  assert.equal(appSounds.request({ ...direct, kind: 'goal', entity: uuid(101) }, prefs), null);
});

test('a failed native completion releases its matching inbox cue without a new pull', async () => {
  const appSounds = createAppSounds(() => EPOCH);
  const h = harness({}, {
    completionCovered: appSounds.covered, completionPending: appSounds.pending, rememberCompletionCue: appSounds.remember,
  });
  const entity = uuid(100);
  const request = appSounds.request({ kind: 'goal', entity, deadline: EPOCH + 1000 }, { sound: true, volume: 37 });
  h.replies.push(response([row(1, { kind: 'goal', href: '/planning?goal=' + entity })]));
  h.pull.start();
  await settled();
  assert.deepEqual(h.cues, []);
  appSounds.result({ id: request.id, played: false });
  await h.advance(100);
  assert.deepEqual(h.cues, [100]);
  assert.equal(h.pulls.length, 1);
});
