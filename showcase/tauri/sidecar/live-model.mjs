export const LIVE_MODELS = ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'];
const URL_BASE = 'wss://api.openai.com/v1/realtime?model=';
const OPEN_MS = 4000, IDLE_MS = 5 * 60_000;

const failure = (code) => Object.assign(new Error('The live model is unavailable'), { code });

// The Realtime protocol as Freefall's live/openai.py speaks it (67d37571), with its event names.
export function liveEvent(message) {
  const { type } = message;
  if (type === 'response.output_text.delta') return { kind: 'text', text: message.delta ?? '' };
  if (type === 'response.done') return { kind: message.response?.status === 'completed' ? 'done' : message.response?.status === 'cancelled' ? 'interrupted' : 'failed', usage: message.response?.usage };
  if (type === 'error') return { kind: 'failed', code: message.error?.code ?? 'error' };
  return null;
}

/** One warm session: words go in and come out, and Hydra's own voice says them. It has no tools: anything to do goes back to Hydra's own checked path. */
export function createLiveModel({ model, key, system, WebSocketImpl = globalThis.WebSocket, openMs = OPEN_MS, idleMs = IDLE_MS }) {
  let socket = null, opening = null, reply = null, idle = null, closes = 0;
  const send = (message) => socket.send(JSON.stringify(message));
  function drop(code) {
    clearTimeout(idle);
    closes++;
    const old = socket;
    socket = opening = null;
    reply?.push({ kind: 'failed', code });
    try { old?.close(); } catch {}
  }
  function rest() {
    clearTimeout(idle);
    idle = setTimeout(() => drop('idle'), idleMs);
    idle.unref?.();
  }
  function open() {
    if (opening) return opening;
    const from = closes;
    const mine = opening = (async () => {
      const secret = await key();
      if (from !== closes) throw failure('live_closed');
      if (!secret) throw failure('live_no_key');
      const ws = socket = new WebSocketImpl(URL_BASE + encodeURIComponent(model), { headers: { Authorization: `Bearer ${secret}` } });
      const ready = Promise.withResolvers();
      const timer = setTimeout(() => ready.reject(failure('live_slow')), openMs);
      ws.onopen = () => {
        send({ type: 'session.update', session: {
          type: 'realtime', instructions: system, output_modalities: ['text'], tools: [],
        } });
      };
      ws.onmessage = ({ data }) => {
        if (ws !== socket) return;
        let message;
        try { message = JSON.parse(data); } catch { return; }
        if (message.type === 'session.updated') return ready.resolve();
        const event = liveEvent(message);
        if (!event) return;
        if (event.kind === 'failed') ready.reject(failure('live_refused'));
        if (reply) reply.push(event);
      };
      ws.onerror = () => ready.reject(failure('live_down'));
      ws.onclose = () => { ready.reject(failure('live_down')); if (ws === socket) drop('live_down'); };
      try { await ready.promise; } catch (error) { if (ws === socket) drop(error.code); throw error; } finally { clearTimeout(timer); }
      rest();
    })().catch((error) => { if (opening === mine) opening = null; throw error; });
    return mine;
  }
  async function* say({ text, signal }) {
    await open();
    signal?.throwIfAborted();
    if (reply) throw failure('live_busy');
    rest();
    const events = [];
    let wake = Promise.withResolvers();
    const mine = reply = { push(event) { events.push(event); wake.resolve(); } };
    const stop = () => mine.push({ kind: 'interrupted' });
    signal?.addEventListener('abort', stop, { once: true });
    let ended = false;
    try {
      send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
      send({ type: 'response.create' });
      for (;;) {
        while (!events.length) { await wake.promise; wake = Promise.withResolvers(); }
        const event = events.shift();
        if (event.kind === 'text' && event.text) yield event.text;
        else if (event.kind === 'done') { ended = true; return; }
        else if (event.kind === 'interrupted') { signal?.throwIfAborted(); throw failure('live_interrupted'); }
        else if (event.kind === 'failed') { ended = true; throw failure('live_failed'); }
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      if (reply === mine) reply = null;
      if (!ended && socket) drop('live_interrupted');
    }
  }
  return {
    open, say,
    close: () => drop('closed'),
  };
}
