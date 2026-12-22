import { stream } from '@kenkaiiii/gg-ai';
import { agentEvents } from './agentstream.mjs';
import { ClaudeCodeAgent, claudeAiEnv } from './claudecode.mjs';
import { seesImages } from './providers.mjs';
import { createLimits, limitFrom } from './limits.mjs';
import { streamOllama } from './ollama-live.mjs';

function unavailable(error) {
  const failure = new Error('Freefall request unavailable');
  const limit = subscriptionLimit(error);
  if (limit) failure.subscriptionLimit = limit;
  return failure;
}

export function subscriptionLimit(error, now = Date.now()) {
  if (error?.subscriptionLimit) return error.subscriptionLimit;
  if (error?.code === 'mac_chatgpt_limit') return { ...limitFrom('rate limit', now), ...(error.resetAt > now && { until: error.resetAt }) };
  if (['mac_signed_out','mac_chatgpt_auth_unavailable'].includes(error?.code)) return limitFrom('signed out', now);
  if (error?.name === 'AbortError' || error?.openAIResponsesFailure?.noReplay) return null;
  return limitFrom(error, now);
}

function subscription(route) {
  return route?.provider === 'openai' && route.chatgptPlan === true && !route.cc && typeof route.credsFor === 'function'
    || route?.provider === 'anthropic' && !!route.cc?.executable && !route.chatgptPlan;
}

export function subscriptionStream({ alternate, now = Date.now, limits = createLimits({ now }), request = streamFreefall, log }) {
  return async function* streamWithBackup(route) {
    const { signal, provider, model, system, text, images } = route;
    signal?.throwIfAborted();
    if (!subscription(route)) return yield* request(route);
    const fast = model === 'gpt-6-luna' || model === 'claude-haiku-5-5';
    const blocked = r => limits.isLimited(r.provider) || limits.isLimited(r.provider + ':' + r.model);
    async function* attempt(r) {
      let started = false;
      try {
        for await (const chunk of request(r)) {
          signal?.throwIfAborted();
          started = true;
          yield chunk;
        }
        return true;
      } catch (error) {
        signal?.throwIfAborted();
        const limit = subscriptionLimit(error, now());
        if (!limit) throw error;
        limits.mark(limit.kind === 'missing' ? r.provider + ':' + r.model : r.provider, limit.until, limit.kind);
        log?.('unavailable', { provider:r.provider, model:r.model, kind:limit.kind });
        if (started) throw unavailable(error);
        return false;
      }
    }
    if (!blocked(route) && (yield* attempt(route))) return;
    signal?.throwIfAborted();
    const other = await alternate(provider);
    signal?.throwIfAborted();
    if (subscription(other) && other.provider !== provider) {
      const next = { provider:other.provider, model:fast ? (other.cc ? 'claude-haiku-5-5' : 'gpt-6-luna') : other.model,
        ...(other.cc ? { cc:other.cc, cwd:other.cwd } : { chatgptPlan:true, credsFor:other.credsFor }), system, text, images, signal };
      if (!blocked(next)) {
        log?.('fallback', { provider:next.provider, model:next.model });
        if (yield* attempt(next)) return;
      }
    }
    throw Object.assign(unavailable(), { code:'voice_subscriptions_unavailable' });
  };
}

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

export const fastModel = route => route.local || route.live ? route.model : route.cc || route.provider === 'anthropic' ? 'claude-haiku-5-5' : 'gpt-6-luna';

function sideAgent({ model, system, cwd, signal, query, cc }) {
  return new ClaudeCodeAgent({
    model, system, cwd, signal, query, executable: cc.executable, env: claudeAiEnv(cc.env ?? process.env),
    maxTurns: 1, acceptFinalText: true, tools: [], persistSession: false, connectors: false, pooled: !query,
  });
}

export function warmRequest(route) {
  if (route?.provider !== 'anthropic' || !route.cc?.executable || route.chatgptPlan) return false;
  sideAgent(route).warm();
  return true;
}

function openRequest({ provider, model, cc, cwd, chatgptPlan, system }, content, signal, credentials, query) {
  if (!provider || !model || !system?.trim()) throw unavailable();
  if (cc) {
    if (provider !== 'anthropic' || !cc.executable || chatgptPlan) throw unavailable();
    return sideAgent({ model, system, cwd, signal, query, cc }).prompt(content);
  }
  if (!credentials?.accessToken) throw unavailable();
  if (credentials.usageExhaustedUntil > Date.now()) throw unavailable({ code:'mac_chatgpt_limit', resetAt:credentials.usageExhaustedUntil });
  if (chatgptPlan && (provider !== 'openai' || !credentials.accountId)) throw unavailable();
  return stream({
    provider, model, signal, apiKey: credentials.accessToken, accountId: credentials.accountId,
    baseUrl: credentials.baseUrl, tools: [], webSearch: false, supportsImages: Array.isArray(content),
    messages: [{ role: 'system', content: system }, { role: 'user', content }],
  });
}

export async function* streamFreefall(route, { query } = {}) {
  if (route.local) return yield* streamOllama(route);
  if (route.live) return yield* route.live.say(route);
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
      } else if (event.type === 'final_text' && route.cc && !received) {
        yield event.text;
        return;
      } else if (event.type === 'done' || event.type === 'turn_end') {
        if (event.stopReason !== 'end_turn' || !received) throw unavailable();
        return;
      } else if (event.type === 'retry') throw unavailable(event.reason);
      else if (event.type === 'error') throw unavailable(event.error);
      else if (!['thinking_delta', 'checkpoint', 'message_start', 'model'].includes(event.type)) throw unavailable();
    }
    throw unavailable();
  } catch (error) {
    signal.throwIfAborted();
    throw unavailable(error);
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!signal.aborted) {
      stop.abort();
      await events?.return?.();
    }
  }
}
