// Desktop notifications are claimed by the authenticated Web endpoint. A lost response is
// deliberately at-most-once, like push. The inbox remains available on every surface.
export const DESKTOP_NOTIFICATIONS = '/api/agent/notifications?desktop=1';
const POLL_MS = 30_000;
const RESPONSE_TIMEOUT_MS = 10_000;
const CUE_GAP_MS = 10_000;
const CUE_LENGTH_MS = 450;
const CUE_WAIT_MS = 30_000;
const MAX_AGE_MS = 60 * 60_000;
// A legacy page asks before it stores its test row. The paired Mac owns the cue;
// the legacy click player remains available when no device can pull that row.
export function notificationTestPreview(id, paired, volume) {
  return { type: 'notification_sound_volume', id, ...(paired ? { deferred: true } : { volume }) };
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const PREVIEW_TTL_MS = 2 * MAX_AGE_MS;
const PREVIEW_LIMIT = 64;

export function createNotificationPreviewLedger({ load, save, now = Date.now, log = () => {} }) {
  const entries = new Map();
  let revision = 0, savedRevision = 0;
  const prune = () => {
    const at = now();
    for (const [id, until] of entries) if (until <= at) entries.delete(id);
    while (entries.size > PREVIEW_LIMIT) entries.delete(entries.keys().next().value);
  };
  for (const item of (Array.isArray(load) ? load.slice(-PREVIEW_LIMIT) : [])) {
    if (Array.isArray(item) && UUID.test(item[0] ?? '') && Number.isFinite(item[1]) && item[1] <= now() + PREVIEW_TTL_MS) {
      entries.set(item[0].toLowerCase(), item[1]);
    }
  }
  prune();
  return {
    has(id) { return (entries.get(id.toLowerCase()) ?? 0) > now(); },
    async remember(ids) {
      let changed = false;
      for (const id of ids.slice(-PREVIEW_LIMIT)) {
        if (!UUID.test(id)) continue;
        const key = id.toLowerCase();
        if ((entries.get(key) ?? 0) > now()) continue;
        entries.delete(key);
        entries.set(key, now() + PREVIEW_TTL_MS);
        changed = true;
      }
      prune();
      if (changed) revision++;
      const savingRevision = revision;
      if (savingRevision === savedRevision) return true;
      try {
        await save([...entries]);
        savedRevision = Math.max(savedRevision, savingRevision);
        return true;
      } catch {
        log('notification_preview', { error: 'save_failed' });
        return false;
      }
    },
  };
}

function freshRows(rows, now, seen) {
  // The API also sweeps these in the database. Recheck if a response was delayed or the Mac slept.
  return rows.filter((row) => {
    const created = Date.parse(row?.created_at);
    if (!UUID.test(row?.id ?? '') || row.read_at || row.cleared_at || !Number.isFinite(created)
        || created < now - MAX_AGE_MS || seen.has(row.id)) return false;
    seen.set(row.id, created);
    return true;
  });
}

function bannersFor(rows) {
  const items = rows.map((row) => ({ id: row.id, title: row.title, href: row.href, expiresAt: Date.parse(row.created_at) + MAX_AGE_MS }));
  if (items.length < 4) return items;
  return [{ count: items.length, id: items[0].id, items }];
}

export function createNotificationPull({
  api, pairing, awake, voiceBusy, sound, canSpeak, banner, cue, speak,
  previewed = () => false, testReceipts = async () => [], authLost = () => {}, log = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let binding = null;
  let request = null;
  let nextPoll = null;
  let audioTimer = null;
  const pendingCue = new Map();
  let lastCueAt = -Infinity;
  let nextSpeechAt = -Infinity;
  let speech = [];
  const seen = new Map();

  function clearAudio() {
    clearTimer(audioTimer);
    audioTimer = null;
    pendingCue.clear();
    speech = [];
  }

  function flushAudio() {
    clearTimer(audioTimer);
    audioTimer = null;
    if (!binding || pairing() !== binding) return clearAudio();
    const at = now();
    if (!sound() || at - lastCueAt < CUE_GAP_MS) pendingCue.clear();
    for (const [id, { until, test }] of pendingCue) if (at > until || (test && previewed(id))) pendingCue.delete(id);
    speech = speech.filter(({ created }) => at - created <= MAX_AGE_MS);
    if (!pendingCue.size && !speech.length) return;
    if (voiceBusy()) {
      audioTimer = setTimer(flushAudio, 100);
      return;
    }
    if (pendingCue.size) {
      pendingCue.clear();
      lastCueAt = at;
      cue();
      nextSpeechAt = at + CUE_LENGTH_MS;
    }
    if (speech.length && at < nextSpeechAt) {
      audioTimer = setTimer(flushAudio, nextSpeechAt - at);
      return;
    }
    if (speech.length) {
      const lines = speech.map(({ line }) => line);
      speech = [];
      if (canSpeak()) speak(lines);
    }
  }

  async function show(rows, activeDelivery) {
    const at = now();
    for (const [id, created] of seen) if (created < at - MAX_AGE_MS) seen.delete(id);
    const fresh = freshRows(rows, at, seen);
    if (!fresh.length) return;
    banner(bannersFor(fresh));
    // The server has already applied quiet hours and the per-kind preferences to these fields.
    const audible = fresh.filter((row) => row.audible === true && !(row.kind === 'info' && previewed(row.id)));
    let receipts = [];
    if (sound() && audible.length && audible.every((row) => row.kind === 'info')) {
      // Cached Settings records the exact key just before POST. The reply and its receipt
      // IPC can arrive after the row is claimed, so inspect the initiating WebKit store now.
      receipts = await testReceipts(audible.map(({ id }) => id)).catch(() => []);
    }
    if (!activeDelivery()) return;
    if (sound() && now() - lastCueAt >= CUE_GAP_MS) {
      for (const row of audible) {
        const test = row.kind === 'info';
        if (!(test && (receipts.includes(row.id) || previewed(row.id)))) {
          pendingCue.set(row.id, { until: at + CUE_WAIT_MS, test });
        }
      }
    }
    if (canSpeak()) {
      for (const row of fresh) {
        const line = [row.title, row.body].filter((s) => typeof s === 'string' && s.trim()).join('. ').trim();
        if (line && Array.isArray(row.channels) && row.channels.includes('spoken')) {
          speech.push({ line, created: Date.parse(row.created_at) });
        }
      }
    }
    flushAudio();
  }

  function arm() {
    clearTimer(nextPoll);
    nextPoll = binding && pairing() === binding && awake() ? setTimer(poll, POLL_MS) : null;
  }

  function poll(force = false) {
    if (!binding || pairing() !== binding) return Promise.resolve('unpaired');
    if (!awake() && !force) return Promise.resolve('unavailable');
    if (request) return request.done;

    clearTimer(nextPoll);
    nextPoll = null;
    const pairBinding = binding;
    const active = request = { aborter: new AbortController(), done: null };
    const { signal } = active.aborter;
    active.done = (async () => {
      try {
        const response = await api.req(DESKTOP_NOTIFICATIONS, {
          signal, pairBinding, timeout: RESPONSE_TIMEOUT_MS, redirect: 'error',
        });
        if (pairBinding !== pairing()) return 'unpaired';
        if (signal.aborted) return 'unavailable';
        if (response.status === 401 || response.status === 403) {
          stop();
          authLost(response.status);
          return 'unpaired';
        }
        if (!response.ok) {
          log('notification_pull', { status: response.status });
          return 'unavailable';
        }
        const { notifications } = await response.json();
        if (pairBinding !== pairing()) return 'unpaired';
        const current = () => !signal.aborted && pairBinding === pairing() && (awake() || force);
        if (!current() || !Array.isArray(notifications)) return 'unavailable';
        await show(notifications, current);
        if (pairBinding !== pairing()) return 'unpaired';
        return current() ? 'ready' : 'unavailable';
      } catch {
        if (!signal.aborted) log('notification_pull', { error: 'request_failed' });
        return pairBinding === pairing() ? 'unavailable' : 'unpaired';
      } finally {
        if (request === active) {
          request = null;
          arm();
        }
      }
    })();
    return active.done;
  }

  async function testSent() {
    const requestedBinding = binding;
    if (request) await request.done;
    if (!requestedBinding || binding !== requestedBinding || pairing() !== requestedBinding) return 'unpaired';
    // A request starting after the earlier one finished is already eligible to see the stored test.
    return poll(true);
  }

  function pause() {
    clearTimer(nextPoll);
    nextPoll = null;
    clearAudio();
    request?.aborter.abort();
    request = null;
  }

  function stop() {
    pause();
    binding = null;
    seen.clear();
  }

  return {
    start() {
      const next = pairing();
      if (!next || next === binding) return;
      stop();
      binding = next;
      void poll();
    },
    stop,
    pause,
    wake: () => void poll(),
    // Settings uses this after the explicit test is stored, even when Hydra voice has gone idle.
    testSent,
  };
}
