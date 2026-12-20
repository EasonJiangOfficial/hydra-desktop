import { stream } from '@kenkaiiii/gg-ai';
import { agentEvents } from './agentstream.mjs';
import { ClaudeCodeAgent, claudeAiEnv } from './claudecode.mjs';
import { seesImages } from './providers.mjs';

const unavailable = () => new Error('Freefall request unavailable');

function promptContent({ provider, model, cc, text, images = [] }) {
  if (!Array.isArray(images) || !text?.trim()) throw unavailable();
  if (!images.length) return text;
  if (!cc && !seesImages(provider, model)) throw unavailable();
  const frames = images.map(({ type, mediaType, data }) => {
    if (type !== 'image' || !['image/jpeg', 'image/png', 'image/webp'].includes(mediaType)
      || typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw unavailable();
    return { type, mediaType, data };
  });
  return [{ type: 'text', text }, ...frames];
}

function openRequest({ provider, model, cc, cwd, chatgptPlan, system }, content, signal, credentials, query) {
  if (!provider || !model || !system?.trim()) throw unavailable();
  if (cc) {
    if (provider !== 'anthropic' || !cc.executable || chatgptPlan) throw unavailable();
    const claude = new ClaudeCodeAgent({
      model, system, cwd, signal, query, executable: cc.executable, env: claudeAiEnv(cc.env ?? process.env),
      maxTurns: 1, tools: [], persistSession: false, connectors: false,
    });
    return claude.prompt(content);
  }
  if (!credentials?.accessToken || credentials.usageExhaustedUntil > Date.now()) throw unavailable();
  if (chatgptPlan && (provider !== 'openai' || !credentials.accountId)) throw unavailable();
  return stream({
    provider, model, signal, apiKey: credentials.accessToken, accountId: credentials.accountId,
    baseUrl: credentials.baseUrl, tools: [], webSearch: false, supportsImages: Array.isArray(content),
    messages: [{ role: 'system', content: system }, { role: 'user', content }],
  });
}

export async function* streamFreefall(route, { query } = {}) {
  const stop = new AbortController();
  const signal = route.signal ? AbortSignal.any([route.signal, stop.signal]) : stop.signal;
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers();
  const onAbort = () => cancelled.resolve();
  signal.addEventListener('abort', onAbort, { once: true });
  let events;
  try {
    const content = promptContent(route);
    const credentials = route.cc ? null : await Promise.race([
      route.credentials ?? route.credsFor(route.model), cancelled.promise,
    ]);
    signal.throwIfAborted();
    events = agentEvents(openRequest(route, content, signal, credentials, query));
    let received = false;
    while (true) {
      signal.throwIfAborted();
      const step = await Promise.race([events.next(), cancelled.promise]);
      signal.throwIfAborted();
      if (step.done) break;
      const event = step.value;
      if (event.type === 'text_delta') {
        if (typeof event.text !== 'string') throw unavailable();
        received ||= !!event.text.trim();
        yield event.text;
      } else if (event.type === 'done' || event.type === 'turn_end') {
        if (event.stopReason !== 'end_turn' || !received) throw unavailable();
        return;
      } else if (event.type !== 'thinking_delta' && event.type !== 'checkpoint') throw unavailable();
    }
    throw unavailable();
  } catch {
    signal.throwIfAborted();
    throw unavailable();
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!signal.aborted) {
      stop.abort();
      await events?.return?.();
    }
  }
}
