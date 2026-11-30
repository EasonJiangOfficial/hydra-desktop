import { readFile } from 'node:fs/promises';
import { VPS_QWEN_EFFORT, VPS_QWEN_MODEL, streamLines, vpsQwenError } from './vps-model.mjs';

const OLLAMA = 'http://127.0.0.1:11434';
const TAG = 'huihui_ai/qwen3.5-abliterated:4B';
const HEALTH_TIMEOUT_MS = 1_500;
const HEALTH_CACHE_MS = 5_000;
const TURN_LIMIT_MS = 260_000;
const WARM_RESERVE_KIB = 2 * 1024 * 1024;
// The dedicated systemd inference service caps the runner at 4608 MiB. Admission
// includes that entire cap plus Hydra's host reserve. A host sample is not a reservation.
const MAX_INFERENCE_KIB = 4608 * 1024;
const INFERENCE_MEMORY_LIMIT = '/sys/fs/cgroup/system.slice/hydra-local-inference.service/memory.max';
const WARM_SELECTION_MS = 15_000;
const RUNNER_OPTIONS = { num_ctx: 2048, num_thread: 1, num_predict: 384 };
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

async function inferenceLimitKiB(signal) {
  const raw = await readFile(INFERENCE_MEMORY_LIMIT, { encoding: 'utf8', signal });
  return Number(raw.trim()) / 1024;
}

/** The worker has a fixed loopback destination; turn input never supplies a URL, tag, tools, or authorization. */
export function createVpsQwen({
  fetchImpl = fetch, now = Date.now, turnLimitMs = TURN_LIMIT_MS,
  allowWarmReuse = false, headroomKiB = availableMemoryKiB, limitKiB = inferenceLimitKiB,
} = {}) {
  let warm = null;
  let foreground = 0;
  let lastOffer;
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

  function preloadId() {
    return warm?.owner ? undefined : warm?.id;
  }

  function cancelPreload() {
    if (warm && !warm.owner) warm.cancel();
  }

  function preload(offer, outer) {
    if (!allowWarmReuse || foreground || !offer || outer?.aborted) return;
    const expiresAt = Date.parse(offer.expiresAt);
    const ttl = Math.min(WARM_SELECTION_MS, expiresAt - now());
    if (!Number.isFinite(ttl) || ttl <= 0 || offer.id === lastOffer) return;
    lastOffer = offer.id;
    if (warm) {
      cancelPreload();
      return;
    }
    const controller = new AbortController();
    const job = { id: offer.id, deadline: now() + ttl, controller, owner: false, started: false, loaded: false, releasing: false };
    const dispose = () => {
      outer?.removeEventListener('abort', cancel);
      clearTimeout(expiry);
      if (warm === job) warm = null;
    };
    const cancel = () => {
      if (controller.signal.aborted || job.owner) return;
      controller.abort();
      if (job.loaded) {
        // A matching turn arriving during teardown waits only for its bounded cleanup request.
        job.releasing = true;
        job.done = releaseWarmRunner(AbortSignal.timeout(WARM_RELEASE_TIMEOUT_MS)).finally(dispose);
      }
    };
    job.cancel = cancel;
    outer?.addEventListener('abort', cancel, { once: true });
    const expiry = setTimeout(cancel, ttl);
    expiry.unref?.();
    job.adopt = () => {
      job.owner = true;
      clearTimeout(expiry);
    };
    warm = job;
    job.done = (async () => {
      const signal = controller.signal;
      const [headroom, ceiling] = await Promise.all([headroomKiB(signal), limitKiB(signal)]);
      if (!Number.isFinite(ceiling) || ceiling <= 0 || ceiling > MAX_INFERENCE_KIB ||
          !Number.isFinite(headroom) || headroom < ceiling + WARM_RESERVE_KIB ||
          signal.aborted || now() >= expiresAt || job.owner) return;
      job.started = true;
      const response = await fetchImpl(`${OLLAMA}/api/chat`, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ model: TAG, messages: [], think: false, stream: false, keep_alive: WARM_KEEP_ALIVE, options: RUNNER_OPTIONS }),
      });
      // The pinned Ollama sends this after the runner is ready and before generation begins.
      if (!response.ok) { void response.body?.cancel().catch(() => {}); return; }
      const body = await response.json();
      if (body?.done_reason !== 'load' || signal.aborted) return;
      if (!job.owner && !await hasWarmReserve(signal) && !job.owner) {
        job.releasing = true;
        await releaseWarmRunner(AbortSignal.timeout(WARM_RELEASE_TIMEOUT_MS));
      } else if (!signal.aborted) {
        job.loaded = true;
      }
    })().catch(() => {
      // Speculation must not set the health cache or produce turn events.
    }).finally(() => {
      if (!job.loaded || job.owner) dispose();
    });
    job.dispose = dispose;
  }

  async function adoptPreload(signal) {
    const job = warm;
    if (!job) return;
    if (!job.started) { cancelPreload(); return; }
    if (now() >= job.deadline) job.cancel();
    if (job.controller.signal.aborted && !job.releasing) {
      // Wait for the aborted HTTP call to unwind before submitting ordinary chat.
      await job.done;
      return;
    }
    job.adopt();
    const stop = () => job.controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      await job.done;
    } finally {
      signal.removeEventListener('abort', stop);
      job.dispose();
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
          options: RUNNER_OPTIONS,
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
    foreground++;
    try {
      active.throwIfAborted();
      await adoptPreload(active);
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
    } finally {
      foreground--;
    }
  }

  return { available, run, preload: allowWarmReuse ? preload : undefined, preloadId, cancelPreload };
}
