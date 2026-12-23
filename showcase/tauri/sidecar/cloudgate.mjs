import { Agent as OpenAgent } from '@kenkaiiii/gg-agent';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { ClaudeCodeAgent as OpenClaude } from './claudecode.mjs';
import { mayGoEarly, startsRequest, withoutSecrets } from './leaves-mac.mjs';

/**
 * The one way out to a model that is not on this Mac. What they said, the screen, what a tool found and the hand-off to the full agent all pass
 * here as words, and only this file opens such a connection (test/cloudgate.test.mjs looks for any other).
 *
 * The microphone's sound never leaves. The Mac's recogniser says no times for words while they are being spoken, and a word it skipped has no
 * mark in the finished ones, so nobody could prove that a piece of sound holds only what was read.
 */

/** Words of a sentence they are still saying wait here until the whole of it was read, unless they are a plain request with nothing in it that could
 *  turn out to be a secret: no number, no sign-in, and no words they are giving ("type purple monkey", before "as my password"). */
const GIVES = /(?<!\p{L})(?:type|enter|use|try|say|spell|pick|choose|(?:put|set|make|save|remember|add)(?! (?:it|this|that|these|those|them|the|an?|my|our|both|all|up|me|sure)(?!\p{L})))(?!\p{L})/iu;
export const mayLeaveUnfinished = (text) => startsRequest(text) && mayGoEarly(text) && !GIVES.test(text);
/** Words Hydra says through a voice service. */
export const mayBeSpoken = (text) => withoutSecrets(text, { lone: false });

/** A live conversation with a voice model. What it can send is this list and nothing else, and every text in it is read first. */
export function openLive({ url, headers, WebSocketImpl = globalThis.WebSocket }) {
  const ws = new WebSocketImpl(url, { headers });
  ws.binaryType = 'arraybuffer';
  let over = false;
  const send = (event) => { if (!over) ws.send(JSON.stringify(event)); };
  return {
    on(handlers) { for (const [name, run] of Object.entries(handlers)) ws[`on${name}`] = run; },
    create: ({ system, earlier = '', tools, declare = resolveToolSchema, ...rest }) => send({
      event_type: 'interaction.create', ...rest, system_instruction: `${system}${withoutSecrets(earlier)}`,
      tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: declare(t) })),
    }),
    resume: (id) => send({ event_type: 'interaction.connect', id }),
    screen: (system, shown) => send({ event_type: 'interaction.update', system_instruction: `${system}\n\nThe screen as they started to speak:\n${withoutSecrets(shown ?? '')}` }),
    words: (text) => send({ event_type: 'input', content: [{ type: 'text', text: withoutSecrets(text) }] }),
    result: ({ call_id, name, is_error = false, result }) => send({ event_type: 'function_result', call_id, name, is_error, result: { result: withoutSecrets(result) } }),
    close() { if (over) return; over = true; try { ws.close(); } catch {} },
  };
}

const onThisMac = ({ baseUrl } = {}) => /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(baseUrl ?? '');
/** A file's own words go as they are: a line changed here would be written back into it. Which files may be read is decided by tools.mjs. */
const FILES = new Set(['read_file', 'edit_file', 'write_file', 'run_command', 'bash', 'read', 'edit', 'write', 'grep', 'find', 'ls']);
const cleanText = (text) => withoutSecrets(text, { lone: false });
const cleanParts = (content, clean) => (typeof content === 'string' ? clean(content) : Array.isArray(content) ? content.map((part) => (typeof part?.text === 'string' ? { ...part, text: clean(part.text) } : part)) : content);
const cleanResult = (result) => (typeof result === 'string' ? cleanText(result) : result && typeof result === 'object' && 'content' in result ? { ...result, content: cleanParts(result.content, cleanText) } : result);
const cleanMessage = (message) => ({ ...message, content: Array.isArray(message.content) ? message.content.map((part) => (part?.type === 'tool_result' ? cleanResult(part) : typeof part?.text === 'string' ? { ...part, text: cleanText(part.text) } : part)) : cleanParts(message.content, cleanText) });
const gated = (options) => (onThisMac(options) ? options : { ...options, ...(options.priorMessages ? { priorMessages: options.priorMessages.map(cleanMessage) } : {}), tools: options.tools && options.tools.map((tool) => (FILES.has(tool.name) || !tool.execute ? tool : { ...tool, execute: async (...args) => cleanResult(await tool.execute(...args)) })) });
const typedClean = (text) => withoutSecrets(text, { typed: true });

/** The full agent, and a voice turn on a text model. Their words were checked when they came in; what the tools find is checked here. */
export class Agent extends OpenAgent {
  constructor(options) { super(gated(options)); this.gateOpen = onThisMac(options); }
  prompt(content, ...rest) { return super.prompt(this.gateOpen ? content : cleanParts(content, typedClean), ...rest); }
  steer(message) { super.steer(this.gateOpen ? message : cleanMessage(message)); }
  followUp(message) { super.followUp(this.gateOpen ? message : cleanMessage(message)); }
}
export class ClaudeCodeAgent extends OpenClaude {
  constructor(options) { super(gated(options)); }
  prompt(content, ...rest) { return super.prompt(cleanParts(content, typedClean), ...rest); }
  addInput(text) { return super.addInput(typedClean(text)); }
}
