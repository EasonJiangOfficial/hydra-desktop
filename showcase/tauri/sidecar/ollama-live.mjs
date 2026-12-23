import { parseLocalModelId } from '@kenkaiiii/gg-core';
import { OLLAMA } from './local.mjs';

export const KEEP_WARM = '45m';
const BASE = OLLAMA.baseUrl.replace(/\/v1\/?$/, '');
const LOAD_MS = 150_000;

export const localError = (code, message) => Object.assign(new Error(message), { code });
export const OFFLINE_LINE = "Qwen isn't running on this Mac. Open Ollama, then ask me again. I didn't use another model.";
export const SLOW_LINE = 'The model on this Mac took too long to answer. Ask me again in a moment.';
export const MISSING_LINE = "Qwen isn't downloaded on this Mac any more. Pick another model, or download it in Ollama.";

export const ollamaTag = (model) => {
  const { endpointId, rawId } = parseLocalModelId(model ?? '') ?? {};
  return endpointId === OLLAMA.id ? rawId : null;
};

async function post(path, body, { signal, fetch, base }) {
  let response;
  try {
    response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal, redirect: 'error' });
  } catch (error) {
    signal?.throwIfAborted();
    throw localError('local_down', String(error?.cause?.code ?? error?.message ?? error));
  }
  if (response.status === 404) throw localError('local_missing', 'model not found');
  if (!response.ok || !response.body) throw localError('local_failed', `Ollama answered ${response.status}`);
  return response;
}

export function createLocalWarm({ fetch = globalThis.fetch, base = BASE, log = () => {}, now = Date.now, loadMs = LOAD_MS } = {}) {
  let tag = null, run = null, state = 'cold';
  async function loaded(want) {
    const answer = await fetch(base + '/api/ps', { signal: AbortSignal.timeout(1500), redirect: 'error' }).catch(() => null);
    if (!answer?.ok) return null;
    return (await answer.json()).models?.some((m) => m.name === want || m.model === want) === true;
  }
  function warm(model) {
    const want = ollamaTag(model);
    if (!want) return Promise.resolve('cold');
    if (run && tag === want) return run;
    tag = want;
    state = 'loading';
    const started = now();
    const mine = run = (async () => {
      const had = await loaded(want);
      try {
        const response = await post('/api/generate', { model: want, keep_alive: KEEP_WARM, stream: false }, { signal: AbortSignal.timeout(loadMs), fetch, base });
        await response.arrayBuffer();
        if (tag === want) state = 'ready';
        log('ready', { ms: now() - started, had: had === true });
      } catch (error) {
        if (tag === want) state = error.code === 'local_down' ? 'down' : error.code === 'local_missing' ? 'missing' : 'failed';
        log('failed', { ms: now() - started, state });
      }
      return state;
    })().finally(() => { if (run === mine) run = null; });
    return mine;
  }
  return { warm, get state() { return state; } };
}
