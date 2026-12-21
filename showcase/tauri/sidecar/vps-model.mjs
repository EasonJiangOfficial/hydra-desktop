// Product ID mirrored from Hydra web's models.ts. Both hosts use the same Ollama tag.
export const QWEN_TAG = 'huihui_ai/qwen3.5-abliterated:4B';
export const MAC_QWEN_MODEL = 'local/ollama/' + QWEN_TAG;
export const VPS_QWEN_MODEL = 'qwen-3.5-4b-vps';
export const VPS_QWEN_NAME = 'Qwen3.5 4B';
export const VPS_QWEN_PROVIDER = 'vps';
export const VPS_QWEN_EFFORT = 'low';

export const vpsQwenError = (code, message) => Object.assign(new Error(message), { code });

/** Read complete lines without buffering or trusting the size of a response frame. */
export async function* streamLines(body, signal) {
  const reader = body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  let pending = '';
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      pending += value ?? '';
      let start = 0;
      for (let end = pending.indexOf('\n', start); end >= 0; end = pending.indexOf('\n', start)) {
        if (end - start > 64 * 1024) throw new Error('Model stream frame is too large.');
        yield pending.slice(start, end);
        start = end + 1;
      }
      pending = pending.slice(start);
      if (pending.length > 64 * 1024) throw new Error('Model stream frame is too large.');
      if (done) {
        if (pending) yield pending;
        return;
      }
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
