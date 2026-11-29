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
  if (rows.length >= 4) return [{ count: rows.length, id: rows[0].id }];
  return rows.map(({ id, title, href }) => ({ id, title, href }));
}

export function createNotificationPull({
  api, pairing, awake, voiceBusy, sound, canSpeak, banner, cue, speak,
  log = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let binding = null;
  let request = null;
  let nextPoll = null;
  let audioTimer = null;
  let forceNext = false;
  let cueUntil = null;
  let lastCueAt = -Infinity;
  let nextSpeechAt = -Infinity;
  let speech = [];
  const seen = new Map();

  function clearAudio() {
    clearTimer(audioTimer);
    audioTimer = cueUntil = null;
    speech = [];
  }

  function flushAudio() {
    clearTimer(audioTimer);
    audioTimer = null;
    if (!binding || pairing() !== binding) return clearAudio();
    const at = now();
    if (cueUntil !== null && (at > cueUntil || !sound() || at - lastCueAt < CUE_GAP_MS)) cueUntil = null;
    speech = speech.filter(({ created }) => at - created <= MAX_AGE_MS);
    if (cueUntil === null && !speech.length) return;
    if (voiceBusy()) {
      audioTimer = setTimer(flushAudio, 100);
      return;
    }
    if (cueUntil !== null) {
      cueUntil = null;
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

  function show(rows) {
    const at = now();
    for (const [id, created] of seen) if (created < at - MAX_AGE_MS) seen.delete(id);
    const fresh = freshRows(rows, at, seen);
    if (!fresh.length) return;
    banner(bannersFor(fresh));
    // The server has already applied quiet hours and the per-kind preferences to these fields.
    if (fresh.some((row) => row.audible === true) && sound() && at - lastCueAt >= CUE_GAP_MS) cueUntil = at + CUE_WAIT_MS;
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

  async function poll(force = false) {
    if (!binding || pairing() !== binding || (!awake() && !force)) return;
    clearTimer(nextPoll);
    nextPoll = null;
    if (request) {
      // A wake or reconnect is covered by an existing pull. Settings fires after the
      // POST, so it needs a fresh claim if the previous request started earlier.
      forceNext ||= force;
      return;
    }

    const pairBinding = binding;
    const active = request = new AbortController();
    try {
      const response = await api.req(DESKTOP_NOTIFICATIONS, {
        signal: active.signal, pairBinding, timeout: RESPONSE_TIMEOUT_MS, redirect: 'error',
      });
      if (!response.ok) {
        if (!active.signal.aborted) log('notification_pull', { status: response.status });
        return;
      }
      const { notifications } = await response.json();
      if (!active.signal.aborted && pairBinding === pairing() && (awake() || force) && Array.isArray(notifications)) {
        show(notifications);
      }
    } catch {
      if (!active.signal.aborted) log('notification_pull', { error: 'request_failed' });
    } finally {
      if (request === active) {
        request = null;
        const forceRepeat = forceNext;
        forceNext = false;
        if (forceRepeat) void poll(true);
        else arm();
      }
    }
  }

  function pause() {
    clearTimer(nextPoll);
    nextPoll = null;
    clearAudio();
    request?.abort();
    request = null;
    forceNext = false;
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
    testSent: () => void poll(true),
  };
}
