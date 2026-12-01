// Same-device collisions between an immediate completion and the matching inbox row.
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const KEY_LIFETIME = 2 * 60_000;
const LIMIT = 64;
const WINDOW = 1200;
const RESULT_WINDOW = 11_000;
const completionKey = (kind, entity) =>
  (kind === 'goal' || kind === 'workout') && typeof entity === 'string' && UUID.test(entity)
    ? kind + ':' + entity.toLowerCase() : null;

export function notificationCompletionKey(row) {
  if (typeof row?.href !== 'string') return null;
  if (row.kind === 'goal' && row.href.startsWith('/planning?goal=')) {
    return completionKey('goal', row.href.slice('/planning?goal='.length));
  }
  if (row.kind === 'fitness_strength' && row.href.startsWith('/fitness/progress?workout=')) {
    return completionKey('workout', row.href.slice('/fitness/progress?workout='.length));
  }
  return null;
}

export function createAppSounds(now = Date.now) {
  const receipts = new Map();
  const requests = new Map();
  const pending = (key) => key !== null && (requests.get(key)?.until ?? 0) > now();
  const covered = (key) => key !== null && (receipts.get(key) ?? 0) > now();
  const remember = (key) => {
    if (key === null) return;
    receipts.delete(key);
    receipts.set(key, now() + KEY_LIFETIME);
    if (receipts.size > LIMIT) receipts.delete(receipts.keys().next().value);
  };
  return {
    covered, remember, pending,
    result({ id, played }) {
      for (const [key, request] of requests) {
        if (request.id !== id) continue;
        requests.delete(key);
        if (played === true && request.until > now()) remember(key);
        return;
      }
    },
    request({ kind, entity, deadline }, { sound, volume, voiceBusy }) {
      const at = now();
      if (!['reopen', 'workout', 'task', 'goal'].includes(kind) || !Number.isInteger(deadline)
          || deadline <= at || deadline - at > WINDOW || !sound || voiceBusy
          || !Number.isInteger(volume) || volume < 1 || volume > 100) return null;
      const key = completionKey(kind, entity);
      if ((entity != null && key === null) || covered(key) || pending(key)) return null;
      for (const [key, request] of requests) if (request.until <= at) requests.delete(key);
      if (key === null) return { type: 'app_sound', kind, volume, deadline };
      if (requests.size >= LIMIT) return null;
      const id = crypto.randomUUID();
      requests.set(key, { id, until: at + RESULT_WINDOW });
      return { type: 'app_sound', kind, volume, deadline, id };
    },
  };
}
