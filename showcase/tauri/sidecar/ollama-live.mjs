import { parseLocalModelId } from '@kenkaiiii/gg-core';
import { OLLAMA } from './local.mjs';
import { streamLines } from './vps-model.mjs';

export const KEEP_WARM = '45m';
const BASE = OLLAMA.baseUrl.replace(/\/v1\/?$/, '');
const MAX_REPLY = 160;
const LOAD_MS = 150_000, SAY_LOADING_MS = 1200;

export const localError = (code, message) => Object.assign(new Error(message), { code });
export const OFFLINE_LINE = "Qwen isn't running on this Mac. Open Ollama, then ask me again. I didn't use another model.";
export const MISSING_LINE = "Qwen isn't downloaded on this Mac any more. Pick another model, or download it in Ollama.";
export const LOADING_LINE = 'Loading Qwen on this Mac. The first answer takes about 15 seconds.';
export const localLine = (error) => error?.code === 'local_missing' ? MISSING_LINE : error?.code === 'local_down' ? OFFLINE_LINE : null;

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

const system = `You are Hydra, a voice assistant on this Mac. Answer every message with one line that starts with one of these words:
reply: = talk, facts, advice, jokes, opinions, and questions about how to do something. Then one short spoken sentence.
screen = they ask you to open, close, click, type, move, show or look at something on the Mac.
tools = they ask about their own life or data (money, mail, calendar, tasks, notes, people, earlier conversations), about news, weather, prices or anything current, or want something sent, saved, reminded, bought or changed.
You have not done anything and you see nothing, so never say you did.`;
const examples = [
  ["how's it going", 'reply: Doing well, thanks. What are you up to?'],
  ['open Safari', 'screen'],
  ['what is on my calendar tomorrow', 'tools'],
  ['who wrote Hamlet', 'reply: William Shakespeare wrote it around 1600.'],
  ['close this tab', 'screen'],
  ['how much did I earn last month', 'tools'],
  ['how do I take a screenshot', 'reply: Press Shift, Command and 4, then drag over what you want.'],
  ['text Ana that I am late', 'tools'],
  ['I am kind of tired today', 'reply: That sounds rough. Want to take it easy for a bit?'],
  ['any big news this morning', 'tools'],
  ['can you see this window', 'screen'],
  ['what did we decide about the car', 'tools'],
  ['scroll down a little', 'screen'],
];
const NO_THINKING = '<think>\n\n</think>\n\n';
const NEXT = '<|im_end|>\n<|im_start|>user\n', ANSWER = `<|im_end|>\n<|im_start|>assistant\n${NO_THINKING}`;
const plain = (text) => String(text).replace(/<\|[^|>]*\|>|<\/?think>/g, ' ');
const isQwen = (tag) => /(?:^|\/)qwen/i.test(tag);
export const qwenPrefix = `<|im_start|>system\n${system}${examples.map(([said, line]) => NEXT + said + ANSWER + line).join('')}${NEXT}`;

function earlier(context) {
  try { return JSON.parse(context || '[]').map(({ question, reply }) => [question, `reply: ${reply || 'Okay.'}`]); }
  catch { return []; }
}
function request(tag, text, context) {
  const turns = earlier(context), options = { temperature: 0.2, num_predict: 80, stop: ['<|im_end|>'] };
  if (isQwen(tag)) {
    const prompt = qwenPrefix + turns.map(([said, line]) => plain(said) + ANSWER + plain(line) + NEXT).join('') + plain(text) + ANSWER;
    return ['/api/generate', { model: tag, raw: true, stream: true, keep_alive: KEEP_WARM, options, prompt }];
  }
  return ['/api/chat', { model: tag, think: false, stream: true, keep_alive: KEEP_WARM, options: { temperature: 0.2, num_predict: 80 }, messages: [
    { role: 'system', content: system },
    ...[...examples, ...turns].flatMap(([said, line]) => [{ role: 'user', content: said }, { role: 'assistant', content: line }]),
    { role: 'user', content: text },
  ] }];
}

function spokenLine(raw) {
  const [, talk, rest] = /^(reply:?\s*)?([^\n]*)/.exec(raw.trim());
  if (!talk) return `${rest.trim()}\n`;
  const whole = rest.trim();
  const short = whole.length <= MAX_REPLY ? whole : whole.slice(0, MAX_REPLY).match(/^.*[.!?…](?=\s|$)/)?.[0] ?? '';
  return `reply ${short}\n`;
}

export async function* streamOllama({ model, text, context, signal }, { fetch = globalThis.fetch, base = BASE } = {}) {
  const tag = ollamaTag(model);
  if (!tag) throw localError('local_missing', 'not an Ollama model');
  const [path, body] = request(tag, text, context);
  const response = await post(path, body, { signal, fetch, base });
  let ended = false, said = '';
  for await (const line of streamLines(response.body, signal)) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (event.error) throw localError('local_failed', String(event.error));
    const part = event.response ?? event.message?.content;
    if (part) said += part;
    if (/\S\s*\n/.test(said.replace(/^reply:?\s*/, ''))) { ended = true; break; }
    if (event.done) { ended = true; break; }
  }
  if (!ended) throw localError('local_failed', 'the answer stopped early');
  yield spokenLine(said);
}

export function createLocalWarm({ fetch = globalThis.fetch, base = BASE, log = () => {}, now = Date.now, loadMs = LOAD_MS, sayAfterMs = SAY_LOADING_MS } = {}) {
  let tag = null, run = null, state = 'cold', readyAt = 0;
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
        const response = await post('/api/generate', { model: want, keep_alive: KEEP_WARM, stream: false, ...(isQwen(want) && { raw: true, prompt: qwenPrefix, options: { num_predict: 1 } }) }, { signal: AbortSignal.timeout(loadMs), fetch, base });
        await response.arrayBuffer();
        if (tag === want) { state = 'ready'; readyAt = now(); }
        log('ready', { ms: now() - started, had: had === true });
      } catch (error) {
        if (tag === want) state = error.code === 'local_down' ? 'down' : error.code === 'local_missing' ? 'missing' : 'failed';
        log('failed', { ms: now() - started, state });
      }
      return state;
    })().finally(() => { if (run === mine) run = null; });
    return mine;
  }
  async function whenReady(model, { signal, onLoading } = {}) {
    if (tag === ollamaTag(model) && state === 'ready' && now() - readyAt < 30_000) return;
    const timer = setTimeout(async () => { if (await loaded(ollamaTag(model)) === false && state === 'loading') onLoading?.(LOADING_LINE); }, sayAfterMs);
    let stop;
    try {
      const end = await Promise.race([warm(model), new Promise((resolve) => { stop = () => resolve('stopped'); signal?.addEventListener('abort', stop, { once: true }); })]);
      signal?.throwIfAborted();
      if (end === 'down') throw localError('local_down', 'Ollama is not running');
      if (end === 'missing') throw localError('local_missing', 'model not found');
      if (end !== 'ready') throw localError('local_failed', 'the model did not load');
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
  }
  return { warm, whenReady, get state() { return state; } };
}
