import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { OPENAI_ORG_PROVIDER } from './agentsettings.mjs';
import { appendInputSchema } from './relayschema.mjs';
import { VPS_QWEN_EFFORT, VPS_QWEN_MODEL, streamLines, vpsQwenError } from './vps-model.mjs';

const PINNED_TURN = '/api/agent/turn/pinned';
const APPEND_TURN = '/api/agent/turn/append';
const STOP_TURN = '/api/agent/turn/stop';
const UUID = z.uuid();
const FOOD_LOG_ERRORS = ['food_log_unavailable', 'food_log_busy'];
const TURN_ERRORS = new Set(['vps_qwen_offline', 'vps_qwen_timeout', 'vps_qwen_failed', 'vps_qwen_stopped', 'vps_qwen_unsupported', 'vps_qwen_document_failed', ...FOOD_LOG_ERRORS]);
const FOOD_LOG_TEXT_MAX = 600;
const unavailable = () => vpsQwenError('vps_qwen_offline', 'Hydra could not reach Qwen3.5 4B. Try again when the VPS model is available.');
const failed = () => vpsQwenError('vps_qwen_failed', 'Qwen3.5 4B could not complete this reply.');
const unconfirmedFoodLog = () => vpsQwenError('vps_qwen_failed', "Hydra couldn't confirm a saved meal entry. Check Fitness before trying again.");

function turnError(event) {
  if (!TURN_ERRORS.has(event.code) || typeof event.message !== 'string') return unavailable();
  return vpsQwenError(event.code, event.message.slice(0, 500));
}

/** A committed food response is a finite SSE receipt, not a live appendable model turn. */
async function readFoodLog(body, signal, requestId, expectedThreadId) {
  let frame = null;
  let threadId = null;
  let turnSeen = false, receiptSeen = false, done = false;
  let text = '';
  for await (const raw of streamLines(body, signal)) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line) {
      if (done || frame !== null || !line.startsWith('data:')) throw failed();
      frame = line.slice(5);
      continue;
    }
    if (frame === null) continue;
    let event;
    try { event = JSON.parse(frame); } catch { throw failed(); }
    frame = null;
    switch (event?.type) {
      case 'thread':
        if (threadId || event.threadId !== expectedThreadId) throw failed();
        threadId = event.threadId;
        break;
      case 'turn':
        if (!threadId || turnSeen || event.turnId !== requestId || 'attachmentRequestId' in event) throw failed();
        turnSeen = true;
        break;
      case 'food_log':
        if (!turnSeen || receiptSeen || event.entryId !== requestId) throw failed();
        receiptSeen = true;
        break;
      case 'text':
        if (!receiptSeen || typeof event.delta !== 'string' || text.length + event.delta.length > FOOD_LOG_TEXT_MAX) throw failed();
        text += event.delta;
        break;
      case 'done':
        if (!receiptSeen || !text.trim()) throw failed();
        done = true;
        break;
      case 'error':
        if (threadId || !FOOD_LOG_ERRORS.includes(event.code)) throw failed();
        throw turnError(event);
      default:
        throw failed();
    }
  }
  if (!done || frame !== null) throw failed();
  signal.throwIfAborted();
  return { threadId, text };
}

/** Submit the immutable model choice as this paired owner and verify the route before revealing the reply. */
export async function streamVpsChat({ api, text, byVoice, threadId, pairBinding, signal, onThread, onTurn, onText, route }) {
  const org = route?.provider === OPENAI_ORG_PROVIDER;
  const expectedModel = org ? { model: route.model, effort: route.effort } : { model: VPS_QWEN_MODEL, effort: VPS_QWEN_EFFORT };
  const offline = org ? () => vpsQwenError('openai_org_offline', 'Hydra could not reach the OpenAI API route. Try again when Hydra is available.') : unavailable;
  const invalid = org ? () => vpsQwenError('openai_org_invalid_receipt', 'Hydra could not verify the OpenAI API reply. Check the conversation before sending again.') : failed;
  const orgError = (event) => org && typeof event?.code === 'string' && /^openai_org_[a-z_]+$/.test(event.code) && typeof event.message === 'string';
  if (!pairBinding) throw offline();
  const limit = AbortSignal.timeout(295_000);
  const active = signal ? AbortSignal.any([signal, limit]) : limit;
  const foodLogRequestId = org ? null : randomUUID();
  const existingThreadId = UUID.safeParse(threadId).success ? threadId : null;
  try {
    const response = await api.req(PINNED_TURN, {
      method: 'POST', body: {
        input: byVoice ? { audioTranscript: text } : { text }, surface: 'desktop',
        ...(existingThreadId && { threadId: existingThreadId }),
        expectedModel, ...(org ? { openAIOrgRequestId: randomUUID() } : { foodLogRequestId }),
      },
      signal: active, pairBinding, timeout: 295_000, accept: 'text/event-stream', redirect: 'error', foodLogReceipt: !org,
    });
    if (!response.ok) {
      if (org && response.status === 409) {
        const problem = await response.json().catch(() => null);
        if (problem?.error === 'openai_org_unsupported' && typeof problem.message === 'string') {
          throw vpsQwenError(problem.error, problem.message.slice(0, 500));
        }
      }
      if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
      if (response.status === 409) throw vpsQwenError('model_selection_changed', 'Model settings changed. Try again.');
      throw offline();
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      void response.body?.cancel().catch(() => {});
      throw invalid();
    }
    if (response.headers.get('x-hydra-food-log') === '1') {
      if (org) {
        void response.body.cancel().catch(() => {});
        throw invalid();
      }
      const foodLogThreadId = existingThreadId?.toLowerCase() ?? foodLogRequestId;
      const stop = () => {
        if (signal.reason !== 'stop') return;
        // The transport has already been retired. This independent bounded request can still win the server lock.
        void api.req(STOP_TURN, {
          method: 'POST', body: { turnId: foodLogRequestId, threadId: foodLogThreadId },
          pairBinding, timeout: 5_000, redirect: 'error',
        }).then((result) => result.body?.cancel()).catch(() => {});
      };
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
      let saved;
      try {
        saved = await readFoodLog(response.body, active, foodLogRequestId, foodLogThreadId);
      } catch (error) {
        if (active.aborted || FOOD_LOG_ERRORS.includes(error?.code)) throw error;
        throw unconfirmedFoodLog();
      } finally {
        signal?.removeEventListener('abort', stop);
      }
      active.throwIfAborted();
      onThread(saved.threadId);
      active.throwIfAborted();
      onText(saved.text);
      return;
    }
    let receipt = null, hasText = false, buffered = '';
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
          if (receipt || event.effort !== expectedModel.effort || event.fallback) throw invalid();
          if (org ? event.requestedModel !== expectedModel.model || event.billing !== 'api' || typeof event.model !== 'string' || !event.model
            : event.model !== VPS_QWEN_MODEL || event.billing) throw invalid();
          receipt = event.model;
          break;
        case 'food_log':
          throw invalid();
        case 'text':
          if (!receipt || typeof event.delta !== 'string') throw invalid();
          hasText ||= !!event.delta.trim();
          if (org) {
            buffered += event.delta;
            if (buffered.length > 64 * 1024) throw invalid();
          } else onText(event.delta);
          break;
        case 'done': {
          active.throwIfAborted();
          if (!receipt || !hasText) throw invalid();
          if (org) {
            const usage = event.openAIOrgUsage;
            if (usage?.requestedModel !== expectedModel.model || usage.actualModel !== receipt ||
                !['completed', 'usage_missing'].includes(usage.status)) throw invalid();
            onText(buffered);
          }
          return;
        }
        case 'error':
          if (!org) throw turnError(event);
          if (!orgError(event) || event.requestedModel !== expectedModel.model) throw offline();
          throw vpsQwenError(event.code, event.message.slice(0, 500));
        case 'tool':
        case 'confirm':
        case 'ui':
          throw invalid();
      }
    }
    throw invalid();
  } catch (error) {
    signal?.throwIfAborted();
    if (limit.aborted) throw org ? vpsQwenError('openai_org_timeout', 'The OpenAI API request timed out. Check the conversation before sending again.')
      : vpsQwenError('vps_qwen_timeout', 'Qwen3.5 4B timed out. Try a shorter request.');
    if (orgError(error) || TURN_ERRORS.has(error?.code) || error?.code === 'model_selection_changed') throw error;
    throw offline();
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
