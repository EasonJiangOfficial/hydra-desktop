import { Agent as OpenAgent } from '@kenkaiiii/gg-agent';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { ClaudeCodeAgent as OpenClaude } from './claudecode.mjs';
import { forCloud, mayGoEarly, onlyControlsSaid, withoutSecrets } from './leaves-mac.mjs';

/**
 * The one way out to a model that is not on this Mac. What they said, the screen, what a tool found and the hand-off to the full agent all pass
 * here as words, and only this file opens such a connection (test/cloudgate.test.mjs looks for any other).
 *
 * The microphone's sound leaves only in openLive().sound, and only while listening() says so: Hydra is awake, Google is the picked voice and no
 * password field has the keyboard. What Hydra adds itself is read first (forCloud). What the person says is theirs to say; the actions ask.
 */

/** Words of a sentence they are still saying wait here until the whole of it was read, unless every one of them is a control or a name that is
 *  known already (names: the apps here and what the screen shows). "Tell Ana purple monkey" waits: it can still end in "is the password". */
export const mayLeaveUnfinished = onlyControlsSaid;
/** The same at a short quiet. request: this Mac read them as a request already, by their grammar (voice/request.swift). "Purple monkey dishwasher" is
 *  none and waits for the real end, as anything does that names a secret or stops at a comma. */
export const mayLeaveAtPause = (text, request, names) => mayLeaveUnfinished(text, names) || request === true && /\S/.test(text) && mayGoEarly(text) && !/(?:[,:;\-–—…]|\.\.\.)\s*$/.test(text);
/** Words Hydra says through a voice service. */
export const mayBeSpoken = (text) => withoutSecrets(text);

const toolList = (tools, declare) => tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: declare(t) }));
/** A live conversation with a voice model. What it can send is this list and nothing else, and every text in it is read first. */
export function openLive({ url, headers, listening = () => false, WebSocketImpl = globalThis.WebSocket }) {
  const ws = new WebSocketImpl(url, { headers });
  ws.binaryType = 'arraybuffer';
  let over = false;
  const send = (event) => { if (!over) ws.send(JSON.stringify(event)); };
  return {
    on(handlers) { for (const [name, run] of Object.entries(handlers)) ws[`on${name}`] = run; },
    create: ({ system, earlier = '', tools, declare = resolveToolSchema, generation_config, quiet, ...rest }) => send({
      event_type: 'interaction.create', ...rest, generation_config: { ...generation_config, ...(quiet ? { audio_config: { input_stream: 'audio/pcm;rate=16000', vad_mode: 'auto', silence_duration_ms: quiet } } : {}) }, system_instruction: `${system}${forCloud(earlier)}`,
      tools: toolList(tools, declare),
    }),
    tools: (tools, declare = resolveToolSchema) => send({ event_type: 'interaction.update', tools: toolList(tools, declare) }),
    /** The line closes and the conversation stays. */
    leave: () => { try { send({ event_type: 'interaction.disconnect' }); } catch {} },
    resume: (id) => send({ event_type: 'interaction.connect', id }),
    screen: (system, shown) => send({ event_type: 'interaction.update', system_instruction: `${system}\n\nThe screen as they started to speak:\n${forCloud(shown)}` }),
    /** A tenth of a second of the microphone, 16 kHz 16-bit mono in base64. False: it stayed here. */
    sound: (pcm) => listening() === true && !over && (send({ event_type: 'input.audio.append', data: pcm }), true),
    /** The microphone pauses: Google stops waiting for the rest. */
    hush: () => send({ event_type: 'input.audio.stop' }),
    words: (text) => send({ event_type: 'input', content: [{ type: 'text', text: withoutSecrets(text) }] }),
    result: ({ call_id, name, is_error = false, result }) => send({ event_type: 'function_result', call_id, name, is_error, result: { result: forCloud(result, name) } }),
    close() { if (over) return; over = true; try { ws.close(); } catch {} },
  };
}

const onThisMac = ({ baseUrl } = {}) => /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(baseUrl ?? '');
/** A file's own words go as they are: a line changed here would be written back into it. Which files may be read is decided by tools.mjs. */
const FILES = new Set(['read_file', 'edit_file', 'write_file', 'run_command', 'bash', 'read', 'edit', 'write', 'grep', 'find', 'ls']);
const cleanText = (text) => withoutSecrets(text);
const cleanParts = (content, clean) => (typeof content === 'string' ? clean(content) : Array.isArray(content) ? content.map((part) => (typeof part?.text === 'string' ? { ...part, text: clean(part.text) } : part)) : content);
/** What a tool found is decided one whole note, mail or page at a time; what was said in the chat, sentence by sentence. */
const cleanResult = (result, from) => { const clean = (text) => withoutSecrets(text, { found: true, from }); return typeof result === 'string' ? clean(result) : result && typeof result === 'object' && 'content' in result ? { ...result, content: cleanParts(result.content, clean) } : result; };
/** What a step was given can hold what an earlier one found ("Give Sam the door code 4829"), and it stands in the history of every later request. */
const cleanArgs = (part) => {
  if (FILES.has(part.name) || !part.args || typeof part.args !== 'object') return part;
  const said = JSON.stringify(part.args), left = forCloud(said);
  if (left === said) return part;
  try { const args = JSON.parse(left); if (args && typeof args === 'object' && !Array.isArray(args)) return { ...part, args }; } catch {}
  return { ...part, args: { kept: '[kept on this Mac]' } };
};
const cleanMessage = (message) => ({ ...message, content: Array.isArray(message.content) ? message.content.map((part) => (part?.type === 'tool_result' ? cleanResult(part) : part?.type === 'tool_call' ? cleanArgs(part) : typeof part?.text === 'string' ? { ...part, text: cleanText(part.text) } : part)) : cleanParts(message.content, cleanText) });
const gated = (options) => (onThisMac(options) ? options : { ...options, ...(options.priorMessages ? { priorMessages: options.priorMessages.map(cleanMessage) } : {}), tools: options.tools && options.tools.map((tool) => (FILES.has(tool.name) || !tool.execute ? tool : { ...tool, execute: async (...args) => cleanResult(await tool.execute(...args), tool.name) })) });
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
