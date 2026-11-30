import { readFile } from 'node:fs/promises';
import { VPS_QWEN_EFFORT, VPS_QWEN_MODEL, streamLines, vpsQwenError } from './vps-model.mjs';

const OLLAMA = 'http://127.0.0.1:11434';
const TAG = 'huihui_ai/qwen3.5-abliterated:4B';
const HEALTH_TIMEOUT_MS = 1_500;
const HEALTH_CACHE_MS = 5_000;
const TURN_LIMIT_MS = 260_000;
const WARM_RESERVE_KIB = 2 * 1024 * 1024;
const WARM_KEEP_ALIVE = '15s';
const WARM_RELEASE_TIMEOUT_MS = 350;
const SYSTEM = [
  "You are Hydra's text chat model. Answer briefly in plain language.",
  "You cannot use tools or make changes in Hydra or other apps, including food and meal logs.",
  "If the owner asks you to change something, say you cannot make that change from this chat.",
  "Never say or imply you completed an action or saved a change.",
].join(' ');

const offline = () => vpsQwenError('vps_qwen_offline', 'Qwen3.5 4B is offline. Try again when the VPS model is available.');
const failed = () => vpsQwenError('vps_qwen_failed', 'Qwen3.5 4B could not complete this reply.');
const unsupported = () => vpsQwenError('vps_qwen_unsupported', 'Qwen3.5 4B supports text chat and voice transcripts.');

function historyOf(history) {
  let remaining = 4_000;
  const messages = [];
  for (const entry of (Array.isArray(history) ? history : []).slice(-12).reverse()) {
    if (remaining <= 0) break;
    if ((entry?.role !== 'user' && entry?.role !== 'assistant') || typeof entry.text !== 'string' || !entry.text.trim()) continue;
    const content = entry.text.trim().slice(0, Math.min(remaining, 1_000));
    remaining -= content.length;
    messages.push({ role: entry.role, content });
  }
  return messages.reverse();
}

async function availableMemoryKiB(signal) {
  const stats = await readFile('/proc/meminfo', { encoding: 'utf8', signal });
  return Number(/^MemAvailable:\s+(\d+) kB$/m.exec(stats)?.[1]);
}

/** The worker has a fixed loopback destination; turn input never supplies a URL, tag, tools, or authorization. */
export function createVpsQwen({
  fetchImpl = fetch, now = Date.now, turnLimitMs = TURN_LIMIT_MS,
  allowWarmReuse = false, headroomKiB = availableMemoryKiB,
} = {}) {
  let health = null, expires = 0, probe = null;
  async function available() {
    if (now() < expires) return health;
    if (!probe) {
      probe = (async () => {
        try {
          const result = await fetchImpl(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), redirect: 'error' });
          const body = result.ok ? await result.json() : null;
          if (!result.ok) void result.body?.cancel().catch(() => {});
          health = Array.isArray(body?.models) && body.models.some((model) => model?.model === TAG || model?.name === TAG);
        } catch { health = false; }
        expires = now() + HEALTH_CACHE_MS;
        return health;
      })().finally(() => { probe = null; });
    }
    return probe;
  }

  async function hasWarmReserve(signal) {
    const headroom = await Promise.resolve().then(() => headroomKiB(signal)).catch(() => NaN);
    return Number.isFinite(headroom) && headroom >= WARM_RESERVE_KIB;
  }

  async function releaseWarmRunner(signal) {
    try {
      // An empty generate request with keep_alive 0 expires the loaded runner without starting inference.
      const response = await fetchImpl(`${OLLAMA}/api/generate`, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ model: TAG, stream: false, keep_alive: 0 }),
      });
      await response.body?.cancel();
    } catch {
      // Ollama still applies the original short expiry if this cleanup misses.
    }
  }

  async function answer(messages, emit, signal) {
    const keepAlive = allowWarmReuse && await hasWarmReserve(signal) ? WARM_KEEP_ALIVE : 0;
    signal.throwIfAborted();
    let response;
    try {
      response = await fetchImpl(`${OLLAMA}/api/chat`, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({
          model: TAG, messages, think: false, stream: true, keep_alive: keepAlive,
          options: { num_ctx: 2048, num_thread: 1, num_predict: 384 },
        }),
      });
    } catch {
      signal.throwIfAborted();
      throw offline();
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404 || response.status === 503) throw offline();
      throw failed();
    }
    let text = '';
    let completed = false;
    try {
      if (!response.body) throw failed();
      for await (const line of streamLines(response.body, signal)) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (!event || event.error || typeof event.done !== 'boolean' || event.message?.tool_calls?.length) throw failed();
        const delta = event.message?.content;
        if (typeof delta === 'string' && delta) {
          text += delta;
          if (text.length > 32_000) throw failed();
          emit({ type: 'text', delta });
        }
        if (event.done && text.trim()) {
          completed = true;
          return text;
        }
        if (event.done) throw failed();
      }
    } catch {
      signal.throwIfAborted();
    } finally {
      if (keepAlive) {
        // The inference may have consumed the reserve. Cleanup also runs after a stopped stream.
        const cleanup = AbortSignal.timeout(WARM_RELEASE_TIMEOUT_MS);
        if (!completed || !await hasWarmReserve(cleanup) || signal.aborted) await releaseWarmRunner(cleanup);
      }
    }
    throw failed();
  }

  async function run(turn, { emit, signal, deadline, done }) {
    const said = turn.input?.text ?? turn.input?.audioTranscript;
    if (!['web', 'phone', 'desktop'].includes(turn.surface) || turn.parentTurnId ||
      turn.input?.attachmentIds?.length || turn.attachments?.length || turn.allowedTools?.length ||
      typeof said !== 'string' || !said.trim()) throw unsupported();
    const limit = AbortSignal.timeout(Math.max(1, Math.min(turnLimitMs, Number.isFinite(deadline) ? deadline - now() - 2_000 : turnLimitMs)));
    const active = signal ? AbortSignal.any([signal, limit]) : limit;
    const messages = [{ role: 'system', content: SYSTEM }, ...historyOf(turn.history), { role: 'user', content: said.trim() }];
    try {
      active.throwIfAborted();
      if (!await available()) throw offline();
      active.throwIfAborted();
      emit({ type: 'model', model: VPS_QWEN_MODEL, effort: VPS_QWEN_EFFORT });
      for (;;) {
        const text = await answer(messages, emit, active);
        active.throwIfAborted();
        if (!done) return;
        // Relay additions wait in order until this request finishes, then become the next chat round.
        const more = await done();
        if (!more.length) return;
        messages.push({ role: 'assistant', content: text }, ...more.map((content) => ({ role: 'user', content })));
      }
    } catch (error) {
      if (signal?.aborted) throw vpsQwenError('vps_qwen_stopped', 'Stopped.');
      if (limit.aborted) throw vpsQwenError('vps_qwen_timeout', 'Qwen3.5 4B timed out. Try a shorter request.');
      if (error?.code === 'vps_qwen_offline') { health = false; expires = now() + HEALTH_CACHE_MS; }
      throw error;
    }
  }

  return { available, run };
}
