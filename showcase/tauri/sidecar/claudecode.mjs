// "Sign in with Claude" runs replies through Claude Code: it drives the model loop with our system prompt, and our
// tools are served to it as an in-process MCP server. Ported from GG Coder's core/claude-code (loop, events,
// tool-bridge), cut to what Roamies uses. ClaudeCodeAgent has the surface sidekick.mjs uses of gg-agent's Agent.
import { query as sdkQuery, startup as sdkStartup } from '@anthropic-ai/claude-agent-sdk';
import { AgentStream, argumentHints, capToolResults, unknownToolMessage } from '@kenkaiiii/gg-agent';
import { environmentSecrets, redactValue, resolveToolSchema } from '@kenkaiiii/gg-ai';
import { recordClaudeCodeRateLimit } from '@kenkaiiii/gg-core';
import { ZodError, prettifyError } from 'zod';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isOpusRetention, retentionMessage } from './errors.mjs';
import { isClaude56 } from './models';
import { contextUsageSchema, refusalText } from './relayschema.mjs';

export const MCP_SERVER = 'gg';
const TOOL_PREFIX = `mcp__${MCP_SERVER}__`;
const DEFAULT_TOOL_TIMEOUT_MS = 300_000;
// Our own per-tool timeout must fire first so its specific message reaches the model.
const SERVER_TIMEOUT_MARGIN_MS = 60_000;
const MAX_SEED_CHARS = 400_000;
const INTERRUPT_GRACE_MS = 5_000; // how long interrupt() gets before the process is killed
const INTERRUPTED_NOTE = 'Interrupted by the user before this tool call finished.';
const STDERR_TAIL_CHARS = 4_000;
const SYNTHETIC_MODEL = '<synthetic>';
const SPARE_IDLE_MS = 5 * 60_000; // a warm process unused this long is let go (it holds ~250 MB)

export const stripToolPrefix = (name) => (name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name);
export const effortForThinking = (level) => (!level ? undefined : level === 'ultra' ? 'max' : level);

// ---------- events: SDK messages → gg-agent events and our transcript ----------
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export function toUsage(raw) {
  const u = raw ?? {};
  const usage = { inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens) };
  const reasoning = num(u.output_tokens_details?.thinking_tokens);
  if (reasoning) usage.reasoningTokens = reasoning;
  if (num(u.cache_read_input_tokens)) usage.cacheRead = num(u.cache_read_input_tokens);
  if (num(u.cache_creation_input_tokens)) usage.cacheWrite = num(u.cache_creation_input_tokens);
  return usage;
}
function addUsage(total, u) {
  total.inputTokens += u.inputTokens; total.outputTokens += u.outputTokens;
  for (const k of ['reasoningTokens', 'cacheRead', 'cacheWrite']) if (u[k]) total[k] = (total[k] ?? 0) + u[k];
}
const STOP_REASONS = new Set(['end_turn', 'tool_use', 'max_tokens', 'pause_turn', 'stop_sequence', 'refusal']);
const toStopReason = (raw) => (STOP_REASONS.has(raw) ? raw : 'end_turn');

function fromSdkBlock(b) {
  switch (b.type) {
    case 'text': return { type: 'text', text: String(b.text ?? '') };
    case 'thinking': return { type: 'thinking', text: String(b.thinking ?? ''), ...(typeof b.signature === 'string' ? { signature: b.signature } : {}) };
    case 'tool_use': return { type: 'tool_call', id: String(b.id), name: stripToolPrefix(String(b.name)), args: b.input ?? {} };
    case 'server_tool_use': return { type: 'server_tool_call', id: String(b.id), name: String(b.name), input: b.input };
    default:
      if (typeof b.tool_use_id === 'string') return { type: 'server_tool_result', toolUseId: b.tool_use_id, resultType: String(b.type), data: b };
      return { type: 'raw', data: b, origin: 'claude-code' };
  }
}
// A tool result Claude Code produced itself (the call never reached our bridge, e.g. it denied it).
function fromSdkToolResult(b) {
  const raw = b.content;
  const content = typeof raw === 'string' ? raw : Array.isArray(raw)
    ? raw.map((p) => (p.type === 'image' && p.source ? { type: 'image', mediaType: String(p.source.media_type ?? 'image/png'), data: String(p.source.data ?? '') } : { type: 'text', text: String(p.text ?? '') }))
    : '';
  return { type: 'tool_result', toolCallId: String(b.tool_use_id), content, ...(b.is_error ? { isError: true } : {}) };
}
const resultText = (c) => (typeof c === 'string' ? c : c.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join('\n'));

export function toSdkUserContent(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return content.map((p) => {
    if (p.type === 'text') return { type: 'text', text: p.text };
    if (p.type === 'image' || p.type === 'document') return { type: p.type, source: { type: 'base64', media_type: p.mediaType, data: p.data } };
    return { type: 'text', text: `[${p.type} attachment omitted: not supported here]` };
  });
}
// Each with its own uuid: Claude Code's result names the user messages its turn took (user_message_uuids).
const toSdkUserMessage = (content) => ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: crypto.randomUUID() });

// A tool call copied into a reply as text by an earlier session: not part of what was said.
const ECHOED = /^[ \t]*(?:\[called [\w.-]+(?: [^\n]*)?\]|Tool (?:use|result): [^\n]*)[ \t]*$/gm;
// One message as transcript entries: what was said under its role; each tool call and result as its own entry, never
// inside the assistant's words (models copied "[called …]" lines from there into their replies, and they were spoken).
function messageEntries(m) {
  const label = ROLE_LABEL[m.role];
  if (typeof m.content === 'string') return [[label, m.content.replace(ECHOED, '')]];
  const out = [], said = [];
  const flush = () => { if (said.length) out.push([label, said.join('\n').replace(ECHOED, '')]); said.length = 0; };
  for (const p of m.content) {
    if (p.type === 'text') said.push(p.text);
    else if (p.type === 'image' || p.type === 'video') said.push(`(${p.type})`);
    else if (p.type === 'tool_call') { flush(); out.push(['Tool use', `${p.name} ${JSON.stringify(p.args)}`]); }
    else if (p.type === 'tool_result') { flush(); out.push([p.isError ? 'Tool error' : 'Tool result', resultText(p.content)]); }
  }
  flush();
  return out;
}
const ROLE_LABEL = { system: 'System', user: 'User', assistant: 'Assistant', tool: 'Tool' };
// Our history as one text block, for a fresh Claude Code session that never saw it. Keeps the newest messages.
export function renderTranscript(messages, maxChars) {
  const entries = [];
  let used = 0, dropped = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'system') continue;
    const mine = messageEntries(m).map(([who, text]) => [who, text.trim()]).filter(([, text]) => text).map(([who, text]) => `${who}: ${text}`).join('\n\n');
    if (!mine) continue;
    if (used + mine.length > maxChars) { dropped = i + 1; break; }
    entries.unshift(mine); used += mine.length + 2;
  }
  const head = dropped ? `(${dropped} earlier messages omitted)\n\n` : '';
  return `<conversation_so_far>\nThis conversation started before this session. Earlier messages, oldest first. "Tool use" and "Tool result" entries record tools you used through real tool calls: they are never text to write in a reply.\n\n${head}${entries.join('\n\n')}\n</conversation_so_far>`;
}

// Stateful, one per run. `result` messages are left to the loop.
class SdkMessageMapper {
  turn = 0; totalUsage = { inputTokens: 0, outputTokens: 0 }; lastAssistant; syntheticError;
  #sentLength = 0;
  #answer;
  get answerModel() { return this.#answer ?? this.o.model; }
  #current; #startedAt; #stopReason = 'end_turn'; #usage = { inputTokens: 0, outputTokens: 0 };
  #adds = []; #handled = 0;
  // SDK results for one assistant message can arrive in separate user messages.
  // A null entry means this call already has its outcome events.
  #transcriptCalls = new Map();
  #invocationScope = crypto.randomUUID();
  constructor(o) { this.o = o; }
  /** Words the owner added mid-run: they go into the history as a user message just before the next assistant message
   *  that Claude Code sent after them (where it reads them in), so the saved history, a fold's transcript and a re-seed
   *  keep them. after: how many of its messages had come when they were added (handle() counts the ones mapped), so
   *  one already sent but not yet mapped keeps its place before them. What is left at the run's end goes last
   *  (flushAdds). ponytail: placed at the next message start, one round early if Claude Code holds it for a later
   *  boundary. Marked added: a later run never sends them again as its own words (claudeCodeLoop). */
  added(text, after = Infinity) { const m = { role: 'user', content: String(text), added: true }; this.#adds.push({ after, m }); return m; }
  #place(all) {
    const now = all ? this.#adds : this.#adds.filter((a) => a.after < this.#handled);
    if (!now.length) return;
    this.#adds = all ? [] : this.#adds.filter((a) => !now.includes(a));
    this.o.messages.push(...now.map((a) => a.m));
  }
  /** The run ended (done, an error, Stop): what was added and not placed yet goes at the end of the history. */
  flushAdds() { this.#place(true); }
  unpairedToolCalls() {
    const last = this.o.messages.at(-1);
    if (last?.role !== 'assistant' || typeof last.content === 'string') return [];
    return last.content.filter((p) => p.type === 'tool_call');
  }
  handle(msg) {
    this.#handled++;
    if (msg.parent_tool_use_id) return [];
    switch (msg.type) {
      case 'system': return this.#system(msg);
      case 'stream_event': return this.#stream(msg.event ?? {});
      case 'assistant': return this.#assistant(msg.message ?? {});
      case 'user': return this.#user(msg.message?.content);
      case 'rate_limit_event': this.o.onRateLimit?.(msg.rate_limit_info); return [];
      default: return [];
    }
  }
  #system(m) {
    if (m.subtype === 'init' && typeof m.session_id === 'string') this.o.onSessionId?.(m.session_id);
    else if (m.subtype === 'status' && m.status === 'requesting') this.#startedAt ??= Date.now();
    else if (m.subtype === 'api_retry') {
      const reason = m.error_status === 429 ? 'rate_limit' : m.error_status === 529 ? 'overloaded' : 'provider_error';
      return [{ type: 'retry', reason, attempt: num(m.attempt), maxAttempts: num(m.max_retries), delayMs: num(m.retry_delay_ms) }];
    }
    return [];
  }
  #unfinished = false;
  #withdraw() {
    const length = this.#sentLength;
    this.#sentLength = 0;
    if (this.#current && this.o.messages.at(-1) === this.#current.message) {
      this.o.messages.pop();
      this.#current = this.lastAssistant = undefined;
    }
    return length ? [{ type: 'withdraw_text', length }] : [];
  }
  #stream(e) {
    switch (e.type) {
      case 'message_start': {
        const prior = this.#unfinished ? this.#withdraw() : [];
        this.#unfinished = true;
        this.#startedAt ??= Date.now();
        this.#stopReason = 'end_turn';
        this.#usage = toUsage(e.message?.usage);
        this.#current = undefined;
        this.#sentLength = 0;
        const model = e.message?.model;
        if (!/^claude-(opus|sonnet|haiku|fable)-[0-9.-]+$/.test(model) || model === this.answerModel) return prior;
        this.#answer = model;
        return [...prior, { type: 'model', model }];
      }
      case 'content_block_delta': {
        const d = e.delta ?? {};
        if (d.type === 'text_delta') {
          const text = { type: 'text_delta', text: String(d.text) };
          this.#sentLength += text.text.length;
          return [text];
        }
        if (d.type === 'thinking_delta') return [{ type: 'thinking_delta', text: String(d.thinking) }];
        if (d.type === 'input_json_delta') { const chars = String(d.partial_json ?? '').length; return chars ? [{ type: 'toolcall_delta', chars }] : []; }
        return [];
      }
      case 'message_delta': {
        if (e.delta?.stop_reason) {
          this.#unfinished = false;
          this.#stopReason = toStopReason(e.delta.stop_reason);
        }
        this.#usage = toUsage(e.usage);
        if (this.#stopReason !== 'refusal') return [];
        return this.#withdraw();
      }
      case 'message_stop': {
        this.turn++;
        const completedAt = Date.now(), startedAt = this.#startedAt ?? completedAt, usage = this.#usage;
        addUsage(this.totalUsage, usage);
        this.#startedAt = undefined;
        const out = this.#unfinished ? this.#withdraw() : [];
        this.#unfinished = false;
        out.push({ type: 'turn_end', turn: this.turn, stopReason: this.#stopReason, usage, timing: { startedAt, completedAt, providerDurationMs: completedAt - startedAt } });
        if (this.#stopReason === 'max_tokens' || this.#stopReason === 'refusal') out.push({ type: 'truncated', reason: this.#stopReason, continued: false });
        return out;
      }
      default: return [];
    }
  }
  #assistant(message) {
    if (this.#stopReason === 'refusal' && message.stop_reason === 'refusal') return [];
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (message.model === SYNTHETIC_MODEL) {
      const text = blocks.map((b) => (b.type === 'text' ? String(b.text) : '')).join('');
      if (text) this.syntheticError = text;
      return [];
    }
    const id = String(message.id ?? '');
    if (!this.#current || this.#current.id !== id) {
      this.#place(false);
      const fresh = { role: 'assistant', content: [] };
      this.#current = { id, message: fresh };
      this.o.messages.push(fresh);
      this.lastAssistant = fresh;
    }
    const events = [];
    for (const b of blocks) {
      const part = fromSdkBlock(b);
      this.#current.message.content.push(part);
      if (part.type === 'tool_call' && this.#transcriptCalls.get(part.id) !== null) {
        this.#transcriptCalls.set(part.id, { ...part, localBridge: String(b.name).startsWith(TOOL_PREFIX) });
      }
      if (part.type === 'server_tool_call') events.push({ type: 'server_tool_call', id: part.id, name: part.name, input: part.input });
      else if (part.type === 'server_tool_result') events.push({ type: 'server_tool_result', toolUseId: part.toolUseId, resultType: part.resultType, data: part.data });
    }
    return events;
  }
  #user(raw) {
    if (!Array.isArray(raw)) return [];
    const blocks = raw.filter((b) => b.type === 'tool_result');
    if (!blocks.length) return [];
    const events = [];
    const results = blocks.map((b) => {
      const id = String(b.tool_use_id);
      const call = this.#transcriptCalls.get(id);
      const bridged = this.o.takeResult(id);
      if (bridged) {
        this.#transcriptCalls.set(id, null);
        return bridged;
      }
      const result = fromSdkToolResult(b);
      if (call === null) return result;
      this.#transcriptCalls.set(id, null);
      if (call?.localBridge && this.o.takeFallbackEcho(call, result)) return result;
      const toolInvocationId = `${this.#invocationScope}:sdk:${id}`;
      events.push(
        { type: 'tool_call_start', toolCallId: id, toolInvocationId, name: call?.name ?? 'tool', args: call?.args ?? {} },
        { type: 'tool_call_end', toolCallId: id, toolInvocationId, result: resultText(result.content), isError: !!result.isError, durationMs: 0 },
      );
      return result;
    });
    this.o.messages.push({ role: 'tool', content: results });
    this.#current = undefined;
    events.push({ type: 'checkpoint', turn: this.turn });
    return events;
  }
  // After an abort: close dangling tool calls so the transcript stays paired.
  pairDanglingToolCalls(note) {
    const pending = this.unpairedToolCalls();
    if (!pending.length) return;
    this.o.messages.push({ role: 'tool', content: pending.map((c) => this.o.takeResult(c.id) ?? { type: 'tool_result', toolCallId: c.id, content: note, isError: true }) });
    this.#current = undefined;
  }
}

// ---------- tool bridge: our AgentTools as an in-process MCP server ----------
let redaction;
const redactOpts = () => (redaction ??= { secrets: environmentSecrets(process.env) });
function stripNulls(v) {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)]));
  return v;
}
const preview = (c) => (typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : `[${b.type} ${b.mediaType}]`)).join('\n'));
const toMcpContent = (c) => (typeof c === 'string' ? (c ? [{ type: 'text', text: c }] : [])
  : c.map((b) => (b.type === 'text' ? { type: 'text', text: b.text } : b.type === 'image' ? { type: 'image', data: b.data, mimeType: b.mediaType } : { type: 'text', text: `[${b.mediaType} omitted: not supported here]` })));

// onReply(toolCallId): just before a result is handed back to Claude Code (on the same stdin as the owner's additions).
export function createToolBridge({ tools, signal, maxToolResultChars, onEvent, onReply }) {
  const results = new Map(), fallbackResults = new Map(), invalidCounts = new Map();
  const bridgeId = crypto.randomUUID();
  async function callTool(name, args, toolCallId, toolInvocationId, cancel) {
    const t0 = Date.now();
    onEvent({ type: 'tool_call_start', toolCallId, toolInvocationId, name, args });
    let content, details, isError = false, invalidArgAttempt;
    const tool = tools.find((t) => t.name === name);
    if (!tool) { content = unknownToolMessage(name, tools.map((t) => t.name)); isError = true; }
    else {
      try {
        let parsed;
        try { parsed = tool.parameters.parse(args); } catch (first) {
          if (tool.rawInputSchema) throw first;
          try { parsed = tool.parameters.parse(stripNulls(args)); } catch { throw first; }
        }
        const sig = typeof signal === 'function' ? signal() : signal;
        const signals = [cancel, AbortSignal.timeout(tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS), ...(sig ? [sig] : [])];
        const raw = await tool.execute(parsed, { signal: AbortSignal.any(signals), toolCallId, toolInvocationId, onUpdate: (update) => onEvent({ type: 'tool_call_update', toolCallId, update }) });
        const out = typeof raw === 'string' ? { content: raw } : raw;
        content = out.content; details = out.details;
        for (const k of invalidCounts.keys()) if (k.startsWith(`${name}:`)) invalidCounts.delete(k);
      } catch (err) {
        isError = true;
        if (err instanceof ZodError) {
          const pretty = prettifyError(err), key = `${name}:${pretty}`;
          invalidArgAttempt = (invalidCounts.get(key) ?? 0) + 1;
          invalidCounts.set(key, invalidArgAttempt);
          const hints = argumentHints(tool, args);
          content = `Invalid arguments for tool \`${name}\`:\n${pretty}${hints ? `\n${hints}` : ''}\nRe-issue the call with each field as the correct type.`;
        } else content = err instanceof Error ? err.message : String(err);
      }
    }
    content = redactValue(content, redactOpts()); details = redactValue(details, redactOpts());
    onEvent({ type: 'tool_call_end', toolCallId, toolInvocationId, result: preview(content), details, isError, durationMs: Date.now() - t0, ...(invalidArgAttempt === undefined ? {} : { invalidArgAttempt }) });
    const result = { type: 'tool_result', toolCallId, content, isError };
    capToolResults([result], maxToolResultChars);
    return result;
  }

  let callCount = 0;
  const instance = {
    async connect(transport) {
      const connectionId = crypto.randomUUID();
      const inFlight = new Map();
      const reply = (id, body) => void transport.send({ jsonrpc: '2.0', id, ...body }).catch(() => {});
      transport.onclose = () => { for (const c of inFlight.values()) c.abort(); inFlight.clear(); };
      transport.onmessage = (message) => {
        const { id, method, params = {} } = message;
        if (method === 'notifications/cancelled') return void inFlight.get(params.requestId)?.abort();
        if (id === undefined || id === null || !method) return;
        if (method === 'initialize') {
          return reply(id, { result: { protocolVersion: params.protocolVersion ?? '2025-11-25', capabilities: { tools: { listChanged: true } }, serverInfo: { name: MCP_SERVER, version: '1.0.0' } } });
        }
        if (method === 'ping') return reply(id, { result: {} });
        if (method === 'tools/list') {
          const list = [];
          for (const tool of tools) {
            try { list.push({ name: tool.name, description: tool.description, inputSchema: resolveToolSchema(tool), _meta: { 'anthropic/alwaysLoad': true } }); } catch {} // unconvertible schema: left out
          }
          return reply(id, { result: { tools: list } });
        }
        if (method === 'tools/call') {
          const controller = new AbortController();
          inFlight.set(id, controller);
          const metaId = params._meta?.['claudecode/toolUseId'];
          const hasProviderId = typeof metaId === 'string';
          const toolCallId = hasProviderId ? metaId : `gg_call_${++callCount}`;
          // The next prompt can start a bridge that reuses both provider IDs and fallback counters.
          // Within this bridge a retry of the same invocation keeps its audit identity.
          const toolInvocationId = hasProviderId
            ? `${bridgeId}:provider:${metaId}`
            : `${connectionId}:request:${typeof id}:${id}`;
          const name = String(params.name), args = params.arguments ?? {};
          void callTool(name, args, toolCallId, toolInvocationId, controller.signal)
            .then((result) => {
              const content = toMcpContent(result.content);
              if (hasProviderId) results.set(toolCallId, result);
              else if (!fallbackResults.has(toolInvocationId)) fallbackResults.set(toolInvocationId, { name, args, content, isError: result.isError });
              onReply?.(toolCallId);
              reply(id, { result: { content, ...(result.isError ? { isError: true } : {}) } });
            })
            .finally(() => inFlight.delete(id));
          return;
        }
        reply(id, { error: { code: -32601, message: `Method not found: ${method}` } });
      };
      await transport.start?.();
    },
  };
  const longest = Math.max(DEFAULT_TOOL_TIMEOUT_MS, ...tools.map((t) => t.timeoutMs ?? 0));
  return {
    config: { type: 'sdk', name: MCP_SERVER, instance, timeout: longest + SERVER_TIMEOUT_MARGIN_MS },
    allowedTools: () => tools.map((t) => TOOL_PREFIX + t.name),
    takeResult(id) { const r = results.get(id); results.delete(id); return r; },
    takeFallbackEcho(call, result) {
      // The SDK transcript may echo a bridge result using a provider ID the request never sent.
      // Consume one matching reply; the original events keep their separate invocation IDs.
      const content = toMcpContent(result.content);
      for (const [id, pending] of fallbackResults) {
        if (!pending || pending.name !== call.name || pending.isError !== Boolean(result.isError) ||
            !isDeepStrictEqual(pending.args, call.args) || !isDeepStrictEqual(pending.content, content)) continue;
        fallbackResults.set(id, null);
        return true;
      }
      return false;
    },
  };
}

// ---------- loop ----------
class Channel {
  #items = []; #waiter; #closed = false;
  push(x) { if (this.#closed) return; this.#items.push(x); this.#waiter?.(); }
  end() { this.#closed = true; this.#waiter?.(); }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.#items.length) yield this.#items.shift();
      if (this.#closed) return;
      await new Promise((r) => (this.#waiter = r));
      this.#waiter = undefined;
    }
  }
}

// ---------- warm spare ----------
// Starting Claude Code costs ~0.7 s before the model is even asked (process, config, MCP handshake). A spare is
// started ahead of the next request with the same options and taken by it; anything that differs (model, system
// prompt, tools, session to resume) starts cold as before. One for the chat and two for the voice's own small requests
// (persistSession false), let go after SPARE_IDLE_MS unused.
const spares = new Map();
const SPARES = { chat: 1, side: 2 };
const slotOf = (o) => o.persistSession === false ? 'side' : 'chat';
const sha = (x) => crypto.createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex').slice(0, 16);
const spareKey = (o, resume) => sha([o.executable, o.cwd, o.model, sha(o.system ?? ''), (o.tools ?? []).map((t) => t.name), o.maxTurns ?? 0, o.thinking ?? null, resume ?? null, sha(o.env ?? {}), !!o.connectors, slotOf(o)]);
function dropSpare(s) {
  if (spares.get(s.key) === s) spares.delete(s.key);
  clearTimeout(s.timer);
  s.warm.then((w) => w?.close()).catch(() => {});
}
export function closeSpare(slot = 'chat') {
  for (const s of [...spares.values()]) if (s.slot === slot) dropSpare(s);
}
export function closeSpares() { for (const slot of Object.keys(SPARES)) closeSpare(slot); }
// Claude Code cuts each tool's description at 4,096 characters unless told otherwise, and draw's is about twice that:
// Claude never saw maps, tables, maths or deep explanations. Ours fit in this.
export const MAX_TOOL_DESCRIPTION = 16_384;
// The owner's claude.ai connectors (Gmail, Google Calendar...) load only when Claude Code runs on his claude.ai
// login (W3 contract): nothing in its environment may pick another account or provider, or switch them off.
export const NOT_CLAUDE_AI = /^(ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CODE_USE_|AWS_BEARER_TOKEN_BEDROCK$|ENABLE_CLAUDEAI_MCP_SERVERS$|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC$)/;
export function claudeAiEnv(env) {
  return Object.fromEntries(Object.entries(env ?? {}).filter(([k, v]) => v !== undefined && !NOT_CLAUDE_AI.test(k)));
}
// A connector's tool (mcp__claude_ai_Gmail__search_threads): its server and tool names.
export const connectorTool = (name) => { const m = /^mcp__(.+?)__(.+)$/.exec(name); return m ? { server: m[1], tool: m[2] } : null; };
// Everything a query is started with; `link` carries what's only known once a request takes it.
// o.connectors: the owner's claude.ai connectors load too, and every call to one goes through o.gate(name, input,
// signal) → true to run it (the desktop risk gate: reads run, anything else asks the owner).
function sdkOptions(o, resume, link) {
  const bridge = createToolBridge({ tools: o.tools ?? [], signal: () => link.signal, onEvent: (event) => link.onEvent?.(event), onReply: (id) => link.onReply?.(id) });
  const abortController = new AbortController();
  const effort = effortForThinking(o.thinking) ?? (isClaude56(o.model) ? 'low' : undefined);
  const options = {
    cwd: o.cwd,
    model: o.model,
    systemPrompt: { type: 'custom', prompt: o.system ?? '' },
    // None of Claude Code's own tools: only ours, through the bridge (and its safety checks). With connectors, ToolSearch
    // alone (E3): their schemas (~600K tokens) then wait behind it instead of riding in every request; ours stay loaded
    // (alwaysLoad). It only finds and loads a schema: every connector call still comes to canUseTool and the gate.
    tools: o.connectors ? ['ToolSearch'] : [],
    settingSources: [],
    // Without connectors only our tools exist. With them, no strict MCP config: claude.ai's servers load beside ours.
    ...(o.connectors ? {} : { strictMcpConfig: true }),
    mcpServers: { [MCP_SERVER]: bridge.config },
    // Ours are allowed here (each runs its own safety checks); a connector's tool is never listed, so every call to
    // one comes to canUseTool and the gate.
    allowedTools: bridge.allowedTools(),
    // o.disallowedTools: names Claude Code must never run, on top of tools: [] (the server brain lists every built-in).
    ...(o.disallowedTools?.length ? { disallowedTools: [...o.disallowedTools] } : {}),
    canUseTool: async (name, toolInput, opts) => {
      if (name.startsWith(TOOL_PREFIX)) return { behavior: 'allow', updatedInput: toolInput };
      if (o.connectors && name === 'ToolSearch') return { behavior: 'allow', updatedInput: toolInput };
      if (o.connectors && connectorTool(name) && o.gate) {
        const ok = await Promise.resolve(o.gate(name, toolInput, opts?.signal, opts?.toolUseID)).catch(() => false);
        return ok ? { behavior: 'allow', updatedInput: toolInput } : { behavior: 'deny', message: `The owner did not allow ${name}, so it was not run.` };
      }
      return { behavior: 'deny', message: `${name} is not available in Hydra.` };
    },
    includePartialMessages: true,
    ...(o.persistSession === false ? { persistSession: false, debug: false } : {}),
    pathToClaudeCodeExecutable: o.executable,
    ...(o.spawn ? { spawnClaudeCodeProcess: o.spawn } : {}), // test seam: sees the exact command line
    // No telemetry from Claude Code. With connectors the environment is the claude.ai login's alone (claudeAiEnv);
    // without them, no non-essential traffic either: only the model requests leave this Mac.
    env: o.connectors
      // ENABLE_TOOL_SEARCH true: Claude Code keeps tool search off for a resumed conversation that ran without it ("stays
      // so until it is compacted or cleared"), so the owner's session from before build 4 still carried every schema.
      ? { ...claudeAiEnv(o.env ?? process.env), CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: String(MAX_TOOL_DESCRIPTION), DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', ENABLE_TOOL_SEARCH: 'true' }
      : { ...(o.env ?? process.env), CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: String(MAX_TOOL_DESCRIPTION), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' },
    abortController,
    stderr: (d) => link.stderr?.(d),
    ...(resume ? { resume } : {}),
    ...(o.maxTurns ? { maxTurns: o.maxTurns } : {}),
    ...(effort ? { thinking: { type: 'adaptive' }, effort } : { thinking: { type: 'disabled' } }),
  };
  return { bridge, abortController, options };
}
/** Starts a spare for a next request with these options, unless one is already waiting for exactly that. */
export function warmSpare(o, resume) {
  const key = spareKey(o, resume), slot = slotOf(o), waiting = spares.get(key);
  const idle = (s) => { clearTimeout(s.timer); s.timer = setTimeout(dropSpare, SPARE_IDLE_MS, s); s.timer.unref?.(); };
  if (waiting) return idle(waiting);
  const same = [...spares.values()].filter((s) => s.slot === slot);
  for (const s of same.slice(0, Math.max(0, same.length - SPARES[slot] + 1))) dropSpare(s);
  const link = {}, made = sdkOptions(o, resume, link);
  const warm = Promise.resolve().then(() => (o.startup ?? sdkStartup)({ options: made.options })).catch(() => null);
  const s = { key, slot, link, ...made, warm };
  spares.set(key, s);
  idle(s);
}
function takeSpare(o, resume) {
  const s = spares.get(spareKey(o, resume));
  if (s) { spares.delete(s.key); clearTimeout(s.timer); return s; }
  if (slotOf(o) === 'chat') closeSpare('chat');
  return null;
}

// What Claude Code holds after a run (E3), from getContextUsage's rows: chat (the 'messages' row), fixed (every other
// row in the window: system prompt, tool schemas, MCP instructions...) and deferred (schemas behind ToolSearch, not
// in the window). top: the 5 biggest MCP tools, so the fixed floor can be seen. null when there is no messages row.
export function contextOf(u, model = u?.model, compactions) {
  const rows = Array.isArray(u?.categories) ? u.categories.filter((c) => c && typeof c === 'object') : [];
  const chat = rows.find((c) => c.id === 'messages');
  const kind = (c) => c.kind ?? (c.isDeferred ? 'deferred' : /buffer/i.test(c.id ?? c.name ?? '') ? 'buffer' : /free/i.test(c.id ?? c.name ?? '') ? 'free' : 'used');
  const sum = (f) => rows.filter((c) => c !== chat && f(kind(c))).reduce((n, c) => n + num(c.tokens), 0);
  const top = (Array.isArray(u?.mcpTools) ? u.mcpTools : []).filter((t) => t && !t.isDeferred).sort((a, b) => num(b.tokens) - num(a.tokens)).slice(0, 5)
    .map((t) => ({ name: String(t.name), server: String(t.serverName ?? ''), tokens: num(t.tokens), ...(t.isLoaded === false ? { loaded: false } : {}) }));
  // The SDK's summary estimates individual rows. Its own maxTokens is the window it used as the denominator.
  // Send only the recognized category IDs and counts, never tool names or the report's files or instructions.
  const counts = {};
  const categories = contextUsageSchema.shape.rows.keyType;
  const totals = {};
  for (const row of rows) {
    if (!Number.isSafeInteger(row.tokens) || row.tokens < 0) continue;
    const classified = kind(row);
    if (classified === 'free' || classified === 'buffer') totals[classified] = (totals[classified] ?? 0) + row.tokens;
    if (classified === 'used' && categories.safeParse(row.id).success && !(row.id in counts)) counts[row.id] = row.tokens;
  }
  // Anthropic may return a pinned model revision or the long-window suffix. Do not relabel another model's window.
  const observed = typeof u?.model === 'string' ? u.model.toLowerCase().replace(/\[1m\]$/, '') : '';
  const sameModel = observed === model || observed.replace(/-\d{8}$/, '') === model;
  const report = sameModel ? contextUsageSchema.safeParse({ model, used: u.totalTokens, capacity: u.maxTokens, rows: counts, ...totals, compactions }) : null;
  if (!chat && !report?.success) return null;
  return { type: 'context_usage', chat: chat ? num(chat.tokens) : null, fixed: sum((k) => k === 'used'), deferred: sum((k) => k === 'deferred'), top, ...(report?.success ? { report: report.data } : {}) };
}
const CONTEXT_USAGE_MS = 3_000; // 'summary' answers locally; a CLI that never answers must not hold the turn
async function contextUsage(q, model, compactions) {
  if (typeof q?.getContextUsage !== 'function') return null;
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(null), CONTEXT_USAGE_MS); });
  try { return contextOf(await Promise.race([Promise.resolve().then(() => q.getContextUsage({ detail: 'summary' })), late]), model, compactions); }
  catch { return null; } finally { clearTimeout(timer); }
}

// One run: `messages` ends with the pending user turn(s); assistant and tool messages are appended to it.
async function* claudeCodeLoop(messages, o) {
  const channel = new Channel();
  let aborted = !!o.signal?.aborted, stderrTail = '';
  let start = messages.length;
  // The pending turn: the user messages at the end, not words added into an earlier run (already sent, and in the
  // transcript for a fresh session).
  while (start > 0 && messages[start - 1].role === 'user' && !messages[start - 1].added) start--;
  const prior = messages.slice(0, start);
  const first = messages.slice(start).flatMap((m) => toSdkUserContent(m.content));
  if (!o.resume && prior.some((m) => m.role !== 'system')) first.unshift({ type: 'text', text: renderTranscript(prior, MAX_SEED_CHARS) });
  if (!first.length) first.push({ type: 'text', text: 'Continue.' });

  // A warm spare if one was started for exactly this; else (or if it turns out dead) a fresh process.
  const link = { signal: o.signal, onEvent: (event) => channel.push({ kind: 'event', event }), stderr: (d) => { if (o.persistSession !== false) stderrTail = (stderrTail + d).slice(-STDERR_TAIL_CHARS); } };
  // head: this run's own prompt, always the first message (headDone: its turn got its answer, o.onAnswered).
  const head = toSdkUserMessage(first);
  let run, input, q, warmUsed = false, headDone = false, received = 0; // received: Claude Code's messages so far
  const begin = async (s) => {
    const fresh = {};
    run = s ?? { link: fresh, ...sdkOptions(o, o.resume, fresh) };
    Object.assign(run.link, link);
    input = new Channel();
    input.push(head);
    // A spare that died while parked: what was added into its input goes into the fresh one too (R11e-8).
    for (const a of added) if (!a.done) input.push(a.m);
    const w = s ? await s.warm : null;
    warmUsed = !!w;
    q = w ? w.query(input) : (o.query ?? sdkQuery)({ prompt: input, options: run.options });
    if (aborted) { input.end(); q.interrupt().catch(() => {}); }
    let seen = false;
    try { for await (const message of q) { seen = true; received++; channel.push({ kind: 'sdk', message }); } channel.push({ kind: 'end' }); }
    catch (error) {
      if (warmUsed && !seen && !aborted) { try { q.close(); } catch {} return begin(null); } // the spare died while parked
      channel.push({ kind: 'error', error });
    }
  };
  const mapper = new SdkMessageMapper({
    messages, model: o.model,
    takeResult: (id) => run.bridge.takeResult(id),
    takeFallbackEcho: (call, result) => run.bridge.takeFallbackEcho(call, result),
    onSessionId: o.onSessionId,
    onRateLimit: o.onRateLimit,
  });
  // Words the owner adds while this runs (W5 contract 2): one more user message on the same streaming input. Claude Code
  // takes it into the turn under way, or answers it right after; a result that comes before any assistant message
  // after the last addition is not the end yet (the addition is still to be answered).
  // finalAt: the last top-level message that ended the turn (end_turn). A run cut by max turns or an error answered
  // only what came before it; a message that merely started after an addition (a tool step) did not (R11b-G).
  let step = 0, addedAt = 0, answeredAt = 0, finalAt = 0, msgAt = 0, streamed = false, cut = false, byUuid = false;
  const added = []; // [{ at, text }]: what was not answered when the run ends goes to o.onLeft (R11-2)
  // turnAt: the step the turn under way started after (the last result). turnTook: what Claude Code's stream stamps say
  // this turn took so far (user_message_uuids on its replies): all a crash leaves to go by (R11f-1).
  let turnAt = 0, turnTook = null;
  const results = []; // the step of each turn that ended well (turnAt), for what Stop counts answered (E0-4)
  // folds: where a tool round ended and a new message began after it (R11g-5). Claude Code folds what was queued into a
  // turn only there, and a typed turn's stream names none of it (sdk.d.ts: only its first frame is stamped). Counted
  // only where the order is provable (R11h-1): our tools' results go back to Claude Code on the same stdin as the
  // additions, so one added before the bridge handed back a result of the round was read before the round ended. The
  // fold is the step of the round's last such hand-back. A round of results Claude Code made itself (a connector's)
  // proves nothing: an addition still on its way then waits for its own turn.
  const writes = new Map();
  let roundAt = 0, lastStop = null;
  let finalText = null, sawDelta = false;
  const folds = [], handed = new Map();
  link.onReply = (id) => { handed.set(id, ++step); };
  const tookOf = (m) => (Array.isArray(m?.user_message_uuids) ? m.user_message_uuids : typeof m?.user_message_uuid === 'string' ? [m.user_message_uuid] : null);
  // Claude Code named what a turn took (R11c-B1): from then on, whatever it didn't take is unanswered. A turn that
  // ended well answered all it took; one cut short (an error result, max turns, a crash) only if its last message was
  // its final answer, as all it took was folded in before that (R11f-1).
  // guess: took is only the stream's stamps (a crash, a result with no uuids, a plain end), so a fold counts too. A
  // result that names what its turn took is believed as it is.
  const settle = (took, ok, guess = false) => {
    if (!took) return;
    byUuid = true;
    // Cut short after its final answer: what was sent before a fold in this turn was taken in and answered too.
    if (ok || (finalAt === answeredAt && finalAt > turnAt)) for (const a of added) if (took.includes(a.uuid) || (guess && folds.some((f) => f > a.at && f > turnAt))) a.done = true;
  };
  void begin(o.keepWarm ? takeSpare(o, o.resume) : null);
  // After begin(): the first message is on the input already, so an addition always comes after it.
  o.takeInput?.((text) => {
    if (aborted || !input || !String(text ?? '').trim()) return false;
    const m = toSdkUserMessage([{ type: 'text', text: String(text) }]);
    input.push(m);
    addedAt = ++step;
    added.push({ at: addedAt, text: String(text), uuid: m.uuid, m, saved: mapper.added(text, received) });
    return true;
  });

  let killTimer;
  const onAbort = () => {
    aborted = true;
    input?.end();
    q?.interrupt().catch(() => {});
    killTimer = setTimeout(() => run?.abortController.abort(), INTERRUPT_GRACE_MS);
    channel.push({ kind: 'wake' });
  };
  if (aborted) onAbort(); else o.signal?.addEventListener('abort', onAbort, { once: true });

  let hitMaxTurns = false, usage = null;
  const compactions = new Set();
  try {
    for await (const item of channel) {
      if (item.kind === 'wake') continue;
      if (item.kind === 'event') {
        const e = item.event;
        if (e.type === 'tool_call_end' && !e.isError && typeof e.details?.writeSummary === 'string') writes.set(e.details.actionId ?? e.toolInvocationId, e.details.writeSummary);
        if (!aborted) yield e;
        continue;
      }
      if (item.kind === 'end') { settle(turnTook, false, true); break; }
      if (item.kind === 'error') {
        // Only a Stop ends quietly: an error that merely says "abort" is an error (R11c-B2), so what was added is named.
        if (aborted) break;
        settle(turnTook, false, true);
        throw item.error instanceof Error ? item.error : new Error(String(item.error));
      }
      const message = item.message;
      if (!aborted && !message.parent_tool_use_id && [message.event?.delta?.stop_reason, message.message?.stop_reason, message.stop_reason].includes('schema_enforcement_failed')) {
        throw new Error('That answer broke off. Try again.');
      }
      // After Stop, keep the transcript in step until Claude Code reports the interrupted result, but stop emitting.
      if (aborted) { if (message.type === 'result') break; mapper.handle(message); continue; }
      if (message.type !== 'result') {
        if (message.type === 'system' && message.subtype === 'compact_boundary' && typeof message.uuid === 'string') compactions.add(message.uuid);
        // An assistant message that starts after an addition is its answer (or takes it in).
        if (!message.parent_tool_use_id) {
          if (message.type === 'stream_event' && message.event?.type === 'message_start') {
            yield { type: 'message_start' };
            streamed = true;
            answeredAt = msgAt = ++step;
            if (lastStop === 'tool_use' && roundAt) folds.push(roundAt);
            lastStop = null; roundAt = 0;
          } else if (message.type === 'stream_event' && message.event?.type === 'message_delta') { lastStop = message.event.delta?.stop_reason ?? lastStop; if (lastStop === 'end_turn') finalAt = msgAt; }
          else if (message.type === 'assistant' && !streamed) { answeredAt = ++step; if (message.message?.stop_reason === 'end_turn') finalAt = step; }
          else if (message.type === 'user' && Array.isArray(message.message?.content)) {
            for (const b of message.message.content) if (b?.type === 'tool_result' && handed.has(b.tool_use_id)) roundAt = Math.max(roundAt, handed.get(b.tool_use_id));
          }
          if (message.type === 'stream_event' && message.event?.type === 'content_block_delta') sawDelta = true;
          if (o.acceptFinalText && message.type === 'assistant' && !streamed) {
            const parts = message.message?.content;
            finalText = step === 1 && finalAt === step && parts?.length === 1 && parts[0]?.type === 'text'
              ? parts[0].text : null;
          }
          const s = tookOf(message);
          if (s) turnTook = [...new Set([...(turnTook ?? []), ...s])];
        }
        yield* mapper.handle(message); continue;
      }
      // Read before an error throws or max turns breaks: an error result names what its turn took too (R11f-1).
      const own = tookOf(message), took = own ?? turnTook;
      if (lastStop === 'refusal') {
        const text = refusalText([...writes.values()]);
        messages.push({ role: 'assistant', content: [{ type: 'text', text }] });
        yield { type: 'text_delta', text };
        yield { type: 'turn_end', stopReason: 'end_turn', usage: {}, refused: refusalText() };
        settle(took, true);
        headDone = true;
        break;
      }
      if (message.subtype !== 'success' || message.is_error) settle(took, false, !own);
      if (message.subtype === 'error_max_turns') { hitMaxTurns = cut = true; o.takeInput?.(null); usage = await contextUsage(q, o.model, compactions.size); break; }
      if (message.subtype !== 'success') {
        const detail = (message.errors ?? []).join('\n') || mapper.syntheticError || stderrTail.trim();
        throw new Error(detail || `Claude Code stopped: ${message.subtype}`);
      }
      if (message.is_error) throw new Error(message.result || mapper.syntheticError || 'Claude Code request failed.');
      if (!streamed && !sawDelta && !mapper.turn && !mapper.syntheticError && typeof finalText === 'string' && finalText.trim() && finalText === message.result) {
        yield { type: 'final_text', text: finalText };
      }
      // Claude Code names the user messages a turn took (R11c-B1): one it didn't take is still queued, and its own turn
      // follows, even when it came before this turn's answer started (sent while the last request was out). An older
      // Claude Code doesn't say: an addition after the last answer started waits for its own answer, as before.
      settle(took, true);
      // The first turn to end well is the head's own: the head is always the first message it takes.
      headDone = true;
      writes.clear();
      turnAt = step; turnTook = null; results.push(step);
      if (took) { if (added.some((a) => !a.done)) continue; }
      else if (addedAt > answeredAt) continue;
      // The run is over: no more additions into it (one sent during the count's round trip went to a run that would
      // never answer it), so the next is refused and becomes the next request (addOnTo).
      o.takeInput?.(null);
      usage = await contextUsage(q, o.model, compactions.size); // before close: what the session now holds
      break;
    }
  } catch (e) {
    cut = true;
    if (isOpusRetention(e)) throw Object.assign(new Error(retentionMessage(mapper.answerModel)), { code: 'opus_retention', model: mapper.answerModel });
    throw e;
  } finally {
    o.takeInput?.(null);
    // Every word added stays in the history, answered or not (shown as unanswered then): after the closed tool calls.
    if (aborted) mapper.pairDanglingToolCalls(INTERRUPTED_NOTE);
    mapper.flushAdds();
    // Claude Code named what it took: unless Stop ended it, every addition it didn't take is unanswered, whenever it was
    // sent (one sent during the final answer's first token is before finalAt, R11c-B1 follow-up), on a cut or a stream
    // that simply ended (R11e-7). After Stop, only what provably got its answer started is left out (E0-4): folded into
    // a message of the turn under way (a fold after it), or a message that started after a turn that ended after it
    // (its own turn). A message that merely started after it (the head's next step, already built) answers nothing.
    // Else by step, as before.
    const started = (a) => folds.some((f) => f > a.at && f > turnAt) || results.some((r) => r >= a.at && r < answeredAt);
    const left = added.filter((a) => !a.done && (aborted ? !started(a) : byUuid || a.at > (cut ? finalAt : answeredAt)));
    o.onLeft?.(left.map((a) => a.text), left.map((a) => a.saved));
    // Answered: its turn ended well, or the run was cut (an error, max turns, a stream that just ended) after that turn's
    // final answer, as settle counts it for additions. Else not: carried words in it are then unanswered (B4-5..B4-7).
    o.onAnswered?.(headDone || (!aborted && finalAt > 0 && finalAt === answeredAt));
    o.signal?.removeEventListener('abort', onAbort);
    input?.end(); channel.end();
    if (killTimer) clearTimeout(killTimer);
    q?.close();
  }
  if (hitMaxTurns) yield { type: 'max_turns', totalTurns: mapper.turn, maxTurns: o.maxTurns ?? 0 };
  if (usage && !aborted) yield usage;
  yield { type: 'agent_done', totalTurns: mapper.turn, totalUsage: { ...mapper.totalUsage } };
  return { message: mapper.lastAssistant ?? { role: 'assistant', content: [] }, totalTurns: mapper.turn, totalUsage: { ...mapper.totalUsage } };
}

// ---------- agent ----------
// Which message Claude Code saw last, as words and tool ids only: saving a session drops old images, and the
// fingerprint must still match after the agent is rebuilt from disk.
export function fingerprint(m) {
  const parts = typeof m?.content === 'string' ? [m.content] : (m?.content ?? []).map((p) => p.text ?? p.id ?? p.toolCallId ?? p.type);
  return crypto.createHash('sha256').update(JSON.stringify([m?.role, parts])).digest('hex').slice(0, 32);
}
// The Claude Code session to continue, or undefined when our history no longer matches it (trimmed, rewritten,
// or turns from another provider), so a fresh one is seeded with the transcript instead.
export function resumeId(state, messages) {
  if (!state?.count) return undefined;
  const history = messages.filter((m) => m.role !== 'system');
  if (history.length < state.count || fingerprint(history[state.count - 1]) !== state.anchor) return undefined;
  return history.slice(state.count).every((m) => m.role === 'user') ? state.sessionId : undefined;
}

/**
 * prompt(content) → AgentStream, getMessages(), setSignal(). Options: model, system, priorMessages, tools, maxTurns,
 * thinking, signal, transformContext, executable, cwd, env, resume ({ sessionId, count, anchor } or null),
 * onResume(state), onRateLimit, query (test seam).
 */
export class ClaudeCodeAgent {
  #running = false;
  #add = null; #early = []; #left = []; #leftSaved = []; #answered = false; #last = null;
  constructor(options) {
    const ephemeral = options.persistSession === false;
    this.options = ephemeral ? { ...options, keepWarm: options.pooled === true } : options;
    this.resume = ephemeral ? null : options.resume ?? null;
    this.messages = [...(options.system ? [{ role: 'system', content: options.system }] : []), ...(options.priorMessages ?? [])];
  }
  getMessages() { return [...this.messages]; }
  /** keepWarm only: start a Claude Code process now for the next prompt, so it doesn't wait for one to start. */
  warm() {
    if (!this.options.keepWarm || this.#running) return;
    warmSpare(this.options, resumeId(this.resume, [...this.messages, { role: 'user', content: '' }]));
  }
  setSignal(signal) { this.options = { ...this.options, signal }; }
  /** While a prompt runs: the owner's added words go into it as one more user message. False when nothing runs. */
  addInput(text) { return this.#add ? this.#add(text) : false; }
  /** After a prompt's run: the added words it took but ended before answering (max turns, an error), as given. */
  unanswered() { return [...this.#early, ...this.#left]; }
  /** After a prompt's run: the caller carries its unanswered() words into the next prompt as that prompt's own words
   *  (relaySession). Their copies kept in the history (flushAdds, or placed before a message that didn't answer them) go,
   *  so the owner's words are there exactly once, where they get answered. Its Claude Code session isn't resumed then
   *  (it may hold them): the next run starts fresh from the history. */
  carryLeft() {
    if (this.#running || !this.#leftSaved.length) return;
    const gone = new Set(this.#leftSaved);
    this.#leftSaved = [];
    const kept = this.messages.filter((m) => !gone.has(m));
    if (kept.length === this.messages.length) return;
    this.messages = kept;
    this.resume = null;
    this.options.onResume?.(null);
  }
  /** After a prompt's run: whether that prompt's own turn got its answer (false when the run never got that far). */
  answered() { return this.#answered; }
  /** After a prompt's run whose words were named unanswered: takes them back out when nothing came after them in the
   *  history, so no later run sends them again (claudeCodeLoop's first message takes every user message at the end).
   *  Its Claude Code session isn't resumed then (resumeId: the anchor was those words), since it may hold them.
   *  Words added into that run and left unanswered at its end (kept after them, flushAdds) go too: the caller carries
   *  them into the next run as its own words. */
  forget() {
    if (this.#running || !this.#last) return;
    let end = this.messages.length;
    while (end > 0 && this.messages[end - 1].added) end--;
    if (this.messages[end - 1] !== this.#last) return;
    this.messages.length = end - 1;
    // The anchor was those very words: said again word for word they'd match it and resume that session (E0-6).
    this.resume = null;
    this.options.onResume?.(null);
  }
  prompt(content) {
    if (this.#running) throw new Error('Agent is already running');
    this.#running = true;
    this.#last = { role: 'user', content };
    this.messages.push(this.#last);
    // Additions before Claude Code has started wait for it (the stream starts when it is first read).
    this.#early = []; this.#left = []; this.#leftSaved = []; this.#answered = false;
    this.#add = (t) => { this.#early.push(t); return true; };
    return new AgentStream(this.#run(), () => { this.#running = false; });
  }
  // Nothing runs after this (even when it threw before Claude Code took the additions, which then stay in #early for
  // unanswered(), R11b-H): an addition is refused, not acknowledged and dropped.
  async *#run() { try { return yield* this.#session(); } finally { this.#add = null; } }
  async *#session() {
    const o = this.options;
    const resume = o.persistSession === false ? null : resumeId(this.resume, this.messages);
    // The live block and trimming apply to what's sent, not to the saved history.
    const loopMsgs = [...(o.transformContext ? await o.transformContext(this.messages, {}) : this.messages)];
    const base = loopMsgs.length;
    let sessionId = resume;
    try {
      return yield* claudeCodeLoop(loopMsgs, {
        ...o, resume,
        takeInput: (fn) => { this.#add = fn; if (fn) for (const t of this.#early.splice(0)) fn(t); },
        onLeft: (l, saved = []) => { this.#left = l; this.#leftSaved = saved.filter(Boolean); },
        onAnswered: (v) => { this.#answered = v; },
        onSessionId: (id) => { sessionId = id; },
        onRateLimit: o.onRateLimit ?? ((info) => void recordClaudeCodeRateLimit(info).catch(() => {})),
      });
    } finally {
      this.messages.push(...loopMsgs.slice(base));
      if (sessionId && o.persistSession !== false) {
        const history = this.messages.filter((m) => m.role !== 'system');
        this.resume = { sessionId, count: history.length, anchor: fingerprint(history.at(-1)) };
        o.onResume?.(this.resume);
      }
      if (o.keepWarm) warmSpare(o, resumeId(this.resume, [...this.messages, { role: 'user', content: '' }]));
    }
  }
}

export const CLAUDE_CODE_UPDATING = 'Claude Code is updating. Ask me again in a minute.';
// An app update can move gg-core's pinned Claude Code version, leaving a signed-in user without the binary (#101):
// fetch the pinned one in the background instead of asking them to sign in again. resolve/ensure: gg-core's.
export function claudeCodeInstaller({ resolve, ensure, log = () => {} }) {
  let running = null, failed = null;
  const start = () => {
    if (running || resolve()) return running;
    failed = null;
    running = ensure().then(() => log({ ok: true }), (e) => { failed = e; log({ ok: false, error: String(e?.message ?? e) }); })
      .finally(() => { running = null; });
    return running;
  };
  return {
    start,
    // The binary, else an error to show: it's being fetched, or why the last try failed (asking again retries).
    binary() {
      const bin = resolve();
      if (bin) return bin;
      const last = running ? null : failed;
      start();
      throw new Error(last ? `Claude Code didn't update: ${last?.message ?? last}` : CLAUDE_CODE_UPDATING);
    },
  };
}
