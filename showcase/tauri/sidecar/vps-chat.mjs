import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { appendInputSchema } from './relayschema.mjs';
import { VPS_QWEN_EFFORT, VPS_QWEN_MODEL, streamLines, vpsQwenError } from './vps-model.mjs';

const PINNED_TURN = '/api/agent/turn/pinned';
const APPEND_TURN = '/api/agent/turn/append';
const UUID = z.uuid();
const TURN_ERRORS = new Set(['vps_qwen_offline', 'vps_qwen_timeout', 'vps_qwen_failed', 'vps_qwen_stopped', 'vps_qwen_unsupported', 'vps_qwen_document_failed', 'food_log_unavailable', 'food_log_busy']);
const unavailable = () => vpsQwenError('vps_qwen_offline', 'Hydra could not reach Qwen3.5 4B. Try again when the VPS model is available.');
const failed = () => vpsQwenError('vps_qwen_failed', 'Qwen3.5 4B could not complete this reply.');

/** Submit the immutable model choice as this paired owner. Require a Qwen receipt or a committed server food log receipt. */
export async function streamVpsChat({ api, text, byVoice, threadId, pairBinding, signal, onThread, onTurn, onText }) {
  if (!pairBinding) throw unavailable();
  const limit = AbortSignal.timeout(295_000);
  const active = signal ? AbortSignal.any([signal, limit]) : limit;
  try {
    const response = await api.req(PINNED_TURN, {
      method: 'POST', body: {
        input: byVoice ? { audioTranscript: text } : { text }, surface: 'desktop',
        ...(UUID.safeParse(threadId).success && { threadId }),
        expectedModel: { model: VPS_QWEN_MODEL, effort: VPS_QWEN_EFFORT },
        foodLogRequestId: randomUUID(),
      },
      signal: active, pairBinding, timeout: 295_000, accept: 'text/event-stream', redirect: 'error', foodLogReceipt: true,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 409) throw vpsQwenError('model_selection_changed', 'Model settings changed. Try again.');
      throw unavailable();
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      void response.body?.cancel().catch(() => {});
      throw failed();
    }
    let receipt = null, hasText = false, foodLogText = '';
    for await (const line of streamLines(response.body, active)) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5));
      switch (event?.type) {
        case 'thread':
          if (UUID.safeParse(event.threadId).success) onThread(event.threadId);
          break;
        case 'turn':
          if (UUID.safeParse(event.turnId).success) onTurn(event.turnId);
          break;
        case 'model':
          if (receipt || event.model !== VPS_QWEN_MODEL || event.effort !== VPS_QWEN_EFFORT || event.fallback || event.billing) throw failed();
          receipt = 'model';
          break;
        case 'food_log':
          if (receipt || !UUID.safeParse(event.entryId).success) throw failed();
          receipt = 'food_log';
          break;
        case 'text':
          if (!receipt || typeof event.delta !== 'string') throw failed();
          hasText ||= !!event.delta.trim();
          if (receipt === 'food_log') foodLogText += event.delta;
          else onText(event.delta);
          break;
        case 'done':
          if (!receipt || !hasText) throw failed();
          active.throwIfAborted();
          if (receipt === 'food_log') onText(foodLogText);
          return;
        case 'error':
          if (!TURN_ERRORS.has(event.code) || typeof event.message !== 'string') throw unavailable();
          throw vpsQwenError(event.code, event.message.slice(0, 500));
        case 'tool':
        case 'confirm':
        case 'ui':
          throw failed();
      }
    }
    throw failed();
  } catch (error) {
    signal?.throwIfAborted();
    if (limit.aborted) throw vpsQwenError('vps_qwen_timeout', 'Qwen3.5 4B timed out. Try a shorter request.');
    if (TURN_ERRORS.has(error?.code) || error?.code === 'model_selection_changed') throw error;
    throw unavailable();
  }
}

/** Acknowledged additions stay in this turn. A closed turn can safely accept them in the next one. */
export async function appendVpsChat({ api, turnId, text, pairBinding, signal }) {
  const body = appendInputSchema.safeParse({ turnId, text });
  if (!body.success) return 'failed';
  try {
    const response = await api.req(APPEND_TURN, {
      method: 'POST', body: body.data, signal, pairBinding, timeout: 5_000, redirect: 'error',
    });
    if (response.status === 202) return 'added';
    if (response.status === 409 && (await response.json().catch(() => null))?.error === 'turn_over') return 'closed';
    void response.body?.cancel().catch(() => {});
  } catch { /* No replay after an ambiguous response. */ }
  return 'failed';
}
