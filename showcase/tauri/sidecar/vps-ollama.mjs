import { z } from 'zod';
import { VPS_QWEN_EFFORT, VPS_QWEN_MODEL, streamLines, vpsQwenError } from './vps-model.mjs';

const OLLAMA = 'http://127.0.0.1:11434';
const TAG = 'huihui_ai/qwen3.5-abliterated:4B';
const HEALTH_TIMEOUT_MS = 1_500;
const HEALTH_CACHE_MS = 5_000;
const TURN_LIMIT_MS = 260_000;
const SYSTEM = [
  "You are Hydra's text chat model. Answer briefly in plain language.",
  "You cannot use tools or make changes in Hydra or other apps, including food and meal logs.",
  "If the owner asks you to change something, say you cannot make that change from this chat.",
  "Never say or imply you completed an action or saved a change.",
].join(' ');
const DOCUMENT_OUTPUT = '/api/agent/relay/document-output';
const DOCUMENT_SIGNALS = new Map([['[HYDRA_PDF]', 'pdf'], ['[HYDRA_XLSX]', 'xlsx']]);
const DOCUMENT_SYSTEM = `${SYSTEM} If the owner directly asks you to GIVE THEM a downloadable PDF or Excel workbook, reply with exactly ${[...DOCUMENT_SIGNALS.keys()].join(' or ')} for that format, in place of your usual text. Use a normal answer for questions, instructions about how to make a file, or files that are merely mentioned. Never say a saved file exists. The chat software will handle delivery.`;
const isReceiptId = (id) => z.uuid().safeParse(id).success;

const offline = () => vpsQwenError('vps_qwen_offline', 'Qwen3.5 4B is offline. Try again when the VPS model is available.');
const failed = () => vpsQwenError('vps_qwen_failed', 'Qwen3.5 4B could not complete this reply.');
const unsupported = () => vpsQwenError('vps_qwen_unsupported', 'Qwen3.5 4B supports text chat and voice transcripts.');

/** A private worker RPC confined to the authenticated, active turn's immutable claim. */
export function relayDocumentClient(api, turn) {
  if (!api || !isReceiptId(turn.id) || !isReceiptId(turn.claimId)) return undefined;
  const { id: turnId, claimId } = turn;
  return async (format, signal, file) => {
    const response = await api.req(DOCUMENT_OUTPUT, {
      method: 'POST', body: { turnId, claimId, format, ...(file !== undefined && { file }) },
      signal, timeout: 30_000, redirect: 'error',
    });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw documentFailed(); }
    return response.json();
  };
}

const documentFailed = () => vpsQwenError('vps_qwen_document_failed', 'Qwen could not finish the requested file. Try a shorter request.');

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

/** The worker has a fixed loopback destination; turn input never supplies a URL, tag, tools, or authorization. */
export function createVpsQwen({ fetchImpl = fetch, now = Date.now, turnLimitMs = TURN_LIMIT_MS } = {}) {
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

  async function answer(messages, emit, signal, { documentMode = false, schema } = {}) {
    let response;
    let undecided = documentMode;
    const mayBeSignal = (value) => [...DOCUMENT_SIGNALS.keys()].some((marker) => marker.startsWith(value.trim()));
    try {
      response = await fetchImpl(`${OLLAMA}/api/chat`, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({
          model: TAG, messages, think: false, stream: true, keep_alive: 0,
          ...(schema && { format: schema }),
          options: { num_ctx: schema ? 4096 : 2048, num_thread: 1, num_predict: schema ? 1600 : 384, ...(schema && { temperature: 0 }) },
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
    if (!response.body) throw failed();
    let text = '';
    try {
      for await (const line of streamLines(response.body, signal)) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (!event || event.error || typeof event.done !== 'boolean' || event.message?.tool_calls?.length) throw failed();
        const delta = event.message?.content;
        if (typeof delta === 'string' && delta) {
          text += delta;
          if (text.length > (schema ? 24_000 : 32_000)) throw failed();
          if (!schema && (!undecided || !mayBeSignal(text))) {
            emit({ type: 'text', delta: undecided ? text : delta });
            undecided = false;
          }
        }
        if (event.done && text.trim()) {
          if (schema) {
            if (event.done_reason === 'length') throw failed();
            return { text };
          }
          const format = undecided ? DOCUMENT_SIGNALS.get(text.trim()) : undefined;
          if (undecided && !format) emit({ type: 'text', delta: text });
          return { text, format };
        }
        if (event.done) throw failed();
      }
    } catch {
      signal.throwIfAborted();
    }
    throw failed();
  }

  async function run(turn, { emit, signal, deadline, done, alive }, documentRequest) {
    const said = turn.input?.text ?? turn.input?.audioTranscript;
    if (!['web', 'phone', 'desktop'].includes(turn.surface) || turn.parentTurnId ||
      turn.input?.attachmentIds?.length || turn.attachments?.length || turn.allowedTools?.length ||
      typeof said !== 'string' || !said.trim()) throw unsupported();
    const limit = AbortSignal.timeout(Math.max(1, Math.min(turnLimitMs, Number.isFinite(deadline) ? deadline - now() - 2_000 : turnLimitMs)));
    const active = signal ? AbortSignal.any([signal, limit]) : limit;
    const messages = [{ role: 'system', content: documentRequest ? DOCUMENT_SYSTEM : SYSTEM }, ...historyOf(turn.history), { role: 'user', content: said.trim() }];
    try {
      active.throwIfAborted();
      if (!await available()) throw offline();
      active.throwIfAborted();
      emit({ type: 'model', model: VPS_QWEN_MODEL, effort: VPS_QWEN_EFFORT });
      for (;;) {
        const result = await answer(messages, emit, active, { documentMode: !!documentRequest });
        let text = result.text;
        if (result.format) {
          const { format } = result;
          try {
            const contract = await documentRequest(format, active);
            if (contract?.format !== format || contract.schema?.type !== 'object') throw documentFailed();
            const input = [{ role: 'system', content: `Write only the requested ${format} file contents matching the JSON schema. Use the current owner's request and conversation data. Never guess facts or put code or formulas into the file. Use a short safe .${format} filename.` }, ...messages.slice(1)];
            const generated = await answer(input, emit, active, { schema: contract.schema });
            const file = JSON.parse(generated.text);
            active.throwIfAborted();
            if (alive && !await alive()) throw documentFailed();
            active.throwIfAborted();
            const saved = await documentRequest(format, active, file);
            if (!isReceiptId(saved?.id)) throw documentFailed();
            text = format === 'pdf' ? 'I prepared the PDF.' : 'I prepared the Excel workbook.';
            emit({ type: 'text', delta: text });
          } catch {
            active.throwIfAborted();
            throw documentFailed();
          }
        }
        if (!done) return;
        active.throwIfAborted();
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
