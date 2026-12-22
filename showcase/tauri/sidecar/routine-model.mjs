import { getModel, registerRuntimeModels, getModelsForProvider, getSupportedThinkingLevels } from '@kenkaiiii/gg-core';
import { brainFor, gptRoute, sharedModelProvider } from './agentsettings.mjs';
import { resolveEffort } from './effort.mjs';
import { isOpusRetention, retentionMessage, responseFailureFields } from './errors.mjs';
import { claude56Models, EFFORTS } from './models';

registerRuntimeModels(claude56Models.filter(({ id }) => !getModel(id)).map(model => ({
  ...model, contextWindow: 1_000_000, maxOutputTokens: 128_000, costTier: model.id.includes('opus') ? 'high' : 'medium',
  provider: 'anthropic', supportsThinking: true, thinkingLevels: EFFORTS, maxThinkingLevel: 'max', supportsImages: true,
})));

const providers = ['anthropic', 'openai', 'xai'];
const OPUS = 'claude-opus-5-5';
const names = { anthropic: 'Claude', openai: 'ChatGPT', xai: 'Grok' };

const error = (code, message) => Object.assign(new Error(message), { code });
const routeFor = (model, provider, effort, note) => ({
  model,
  provider,
  thinking: provider ? resolveEffort(effort, getSupportedThinkingLevels(provider, model)) : effort,
  ...(note ? { note } : {}),
});

export const negotiatedDefaultRoutine = (turn) => turn.surface === 'routine' && turn.routineModels === 1 && turn.model === undefined;

export function routineSettingsUnavailable() {
  return error('agent_settings_unavailable', 'Hydra could not check the model settings for this routine. Try again.');
}

export function routineModelPick(turn, settings, { chatgpt = false, server = false } = {}) {
  if (turn.surface !== 'routine' || (turn.model === undefined && turn.routineModels !== 1)) return null;
  if (turn.model === undefined) {
    const { model, thinking } = brainFor(settings, 'routine');
    const route = server && sharedModelProvider(model) === 'xai'
      ? { model: OPUS, provider: 'anthropic', fallback: 'server_claude_only', note: 'Grok runs on your Mac, so this answer is from Claude.' }
      : gptRoute({ model, chatgpt, server });
    const provider = route.provider ?? sharedModelProvider(route.model);
    const selection = { route: routeFor(route.model, provider, thinking, route.note), policy: 'stop' };
    return route.fallback ? { ...selection, requestedModel: model, initialFallback: route.fallback } : selection;
  }
  if (turn.parentTurnId || typeof turn.model !== 'string' || !turn.model.trim() || turn.model.length > 100
      || !EFFORTS.includes(turn.effort) || !['stop', 'claude'].includes(turn.ifUnavailable)) {
    throw error('model_not_configured', 'Hydra could not use this routine’s selected model or effort.');
  }
  const provider = providers.find((provider) => getModelsForProvider(provider).some(({ id }) => id === turn.model));
  return { route: routeFor(turn.model, provider, turn.effort), policy: turn.ifUnavailable };
}

function routineInactive() {
  return error('model_receipt_rejected', 'This routine turn is no longer active.');
}

export function routineUnavailable(provider) {
  const message = provider === 'openai' ? 'ChatGPT is not signed in on your Mac. In Hydra on the Mac: Settings, Agent, Models, Sign in.'
    : provider === 'xai' ? 'Grok is not connected. Add an xAI key in Settings, Agent, Models.'
      : 'Claude is not signed in on your Mac.';
  return error('model_not_connected', message);
}

/** The key is used only by the active routine and is never persisted or included in errors. */
export async function fetchRoutineXaiKey(api, { signal, pairBinding }) {
  const failure = () => error('model_provider_unavailable', 'Hydra could not reach the Grok connection. Try again.');
  let response;
  try {
    response = await api.req('/api/agent/relay/keys/xai', { signal, pairBinding, timeout: 5000, redirect: 'error' });
  } catch {
    signal?.throwIfAborted();
    throw failure();
  }
  signal?.throwIfAborted();
  if (response.status === 404) throw routineUnavailable('xai');
  if (!response.ok) throw failure();
  const body = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (typeof body?.key !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(body.key)) throw failure();
  return body.key;
}

export function routineFailureReason(failure) {
  const response = responseFailureFields(failure?.openAIResponsesFailure);
  const code = failure?.code;
  // Use known provider error codes and exact SDK prefixes. A local tool or an interrupted turn must never retry as another model.
  if (code === 'E29') return null;
  const sdkStatus = /^API Error: (\d{3})\b/i.exec(failure?.message ?? '')?.[1];
  const status = response.status ?? failure?.status ?? failure?.statusCode ?? (sdkStatus ? Number(sdkStatus) : null);
  if (status === 429 || ['rate_limit_exceeded', 'rate_limit', 'mac_chatgpt_limit', 'model_quota', 'E23', 'E24', 'E2C', 'E2F'].includes(code)) return 'quota';
  if (status === 401 || ['model_not_connected', 'mac_signed_out', 'E22', 'E2D'].includes(code)) return 'not_connected';
  if (response.source === 'transport' || (status >= 500 && status <= 599)
      || ['provider_error', 'model_provider_unavailable', 'mac_claude', 'mac_chatgpt_auth_unavailable', 'E26', 'E27', 'E28', 'E2B'].includes(code)) return 'provider_error';
  return null;
}

/** Provider fallback happens once and only if the original model produced no owner-visible reply or tool work. */
export async function runRoutineModel(pick, h, { prepare, run, server = false }) {
  let worked = false, activeRoute = pick.route;
  const markWork = () => { worked = true; };
  const { signal, recordRoutineModel } = h;
  const tryRoute = async (route, reason) => {
    activeRoute = route;
    signal?.throwIfAborted();
    if (!route.provider) throw error('model_not_connected', 'The selected model is unavailable in this Hydra build.');
    if (server && route.provider !== 'anthropic') {
      throw error('model_not_connected', 'The server runs Claude only. Pick a Claude model, or set Brain to Mac.');
    }
    const connection = await prepare(route);
    const receipt = { type: 'model', model: route.model, effort: route.thinking,
      billing: route.provider === 'xai' ? 'api' : 'plan', ...(reason && { fallback: reason }),
      ...(pick.requestedModel && { requestedModel: pick.requestedModel }) };
    signal?.throwIfAborted();
    if (!(await recordRoutineModel?.(receipt))) throw routineInactive();
    signal?.throwIfAborted();
    return run(route, connection, markWork);
  };
  const report = (failure) => {
    signal?.throwIfAborted();
    const reason = routineFailureReason(failure);
    const provider = names[activeRoute.provider];
    if (reason === 'quota') {
      const limit = activeRoute.provider === 'xai' ? 'API limit' : 'plan limit';
      const resetAt = failure?.resetAt;
      const reset = Number.isFinite(resetAt) && resetAt > Date.now() && resetAt < Date.now() + 30 * 86_400_000
        ? `, resets at ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(resetAt)}`
        : '';
      throw error('model_quota', worked ? `${provider} hit its limit after it started. Nothing after that was done.` : `${provider} ${limit} reached${reset}.`);
    }
    if (reason === 'not_connected' && failure?.code !== 'model_not_connected') throw routineUnavailable(activeRoute.provider);
    if (reason === 'provider_error') {
      throw error('model_provider_unavailable', worked ? `${provider} stopped after it started. Nothing after that was done.`
        : `${provider} could not start this routine. Try again.`);
    }
    throw failure;
  };
  try {
    return await tryRoute(pick.route, pick.initialFallback);
  } catch (failure) {
    signal?.throwIfAborted();
    if (isOpusRetention(failure)) throw Object.assign(error('opus_retention', retentionMessage(failure.model ?? activeRoute.model)), { model: failure.model ?? activeRoute.model });
    const reason = routineFailureReason(failure);
    if (!reason || worked || pick.policy !== 'claude' || pick.route.model === OPUS || (server && pick.route.provider && pick.route.provider !== 'anthropic')) return report(failure);
    const fallback = routeFor(OPUS, 'anthropic', pick.route.thinking);
    try { return await tryRoute(fallback, reason); }
    catch (fallbackFailure) { return report(fallbackFailure); }
  }
}
