import { agentEvents } from './agentstream.mjs';
import { Agent, ClaudeCodeAgent } from './cloudgate.mjs';
import { claudeAiEnv } from './claudecode.mjs';
import { fitted } from './action-shortlist.mjs';

const MAX_STEPS = 16;
/** The quick model of the same sign-in: a voice turn is one short decision, and its delay is what the person feels. */
export const voiceModel = ({ provider, model, cc, chatgptPlan }) => (cc ? 'claude-haiku-5-5' : chatgptPlan ? 'gpt-6-luna' : provider === 'anthropic' ? 'claude-haiku-5-5' : model);

const claude = (route, { system, tools, messages = [], signal, query }) => new ClaudeCodeAgent({
  model: voiceModel(route), system, tools, priorMessages: messages, signal, cwd: route.cwd, executable: route.cc.executable, env: claudeAiEnv(route.cc.env ?? process.env),
  maxTurns: MAX_STEPS, persistSession: false, pooled: !query, query, connectors: false,
});

/** Opens what the next turn needs, without sending any words: Claude's process, or the connection to the service. */
export function warmModel(route, { fetch = globalThis.fetch, ...request }) {
  const { system, tools, earlier } = fitted(route, request);
  if (route.live) return void route.live.warm({ system, tools, earlier });
  if (route.cc) return claude(route, { system, tools }).warm();
  void route.credsFor?.(voiceModel(route)).then((c) => c?.baseUrl && fetch(new URL(c.baseUrl).origin, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(3000) })).then((r) => r?.body?.cancel()).catch(() => {});
}

/** One turn on whichever kind of model the route is. */
export const runTurn = (route, request) => (route.live ? route.live.turn(fitted(route, request)) : runTextModel(route, fitted(route, request)));

/** One turn on a text model: its words and tool calls as gg-agent events. The tools run themselves. */
export async function* runTextModel(route, { system, tools, messages, content, signal, query }) {
  if (route.cc) return yield* agentEvents(claude(route, { system, tools, messages, signal, query }).prompt(content));
  const model = voiceModel(route);
  const credentials = async () => {
    const c = await route.credsFor(model);
    if (c?.usageExhaustedUntil > Date.now()) throw Object.assign(new Error('usage limit reached'), { code: 'mac_chatgpt_limit', resetAt: c.usageExhaustedUntil });
    return c;
  };
  const first = await credentials();
  signal.throwIfAborted();
  const agent = new Agent({
    provider: route.provider, model, system, tools, priorMessages: messages, signal, maxTurns: MAX_STEPS,
    apiKey: first.accessToken, accountId: first.accountId, baseUrl: first.baseUrl,
    resolveCredentials: async () => { const c = await credentials(); return { apiKey: c.accessToken, ...(c.accountId !== undefined ? { accountId: c.accountId } : {}) }; },
    webSearch: false, promptCacheKey: 'hydra-voice', cacheRetention: 'long', responsesCapacityTimeLeft: () => 0,
  });
  yield* agentEvents(agent.prompt(content));
}
