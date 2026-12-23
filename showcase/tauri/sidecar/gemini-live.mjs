import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { openLive } from './cloudgate.mjs';

export const GEMINI_LIVE = 'gemini-live-1';
export const THINKING = ['minimal', 'low', 'medium', 'high'];
const HOST = 'generativelanguage.googleapis.com';
const OPEN_MS = 5000, QUIET_MS = 1200, IDLE_MS = 5 * 60_000;

const failure = (code, message = code) => Object.assign(new Error(message), { code });
/** Google's own words for it, as the kinds the voice knows (limits.mjs reads the text). */
function refused(message = '', code = '') {
  const text = `${code} ${message}`;
  if (/api.?key|unauthenticated|permission|\b40[13]\b/i.test(text)) return failure('gemini_key', 'invalid api key');
  if (/billing|payment/i.test(text)) return failure('gemini_billing', 'billing');
  if (/quota|exhausted|rate.?limit|\b429\b/i.test(text)) return failure('gemini_quota', 'quota');
  return failure('gemini_error', 'internal server error');
}

/**
 * Asked to stay silent, a live model says that it will. So each action that shows on the screen carries one more answer: is there something left
 * to say after it. Without it, what the model says once the action worked is dropped.
 */
const SPEAK = 'then_answer', SPEAK_ABOUT = 'true only when they also asked a question that you will answer aloud after this action.';
/** Now and then the model's thinking runs into a field (seen on 2026-12-22: "thursday<ctrl94>thought ..."). What it meant is not known then. */
const garbled = (args) => /<ctrl\d+>/.test(JSON.stringify(args));
const shows = (tool, args) => (typeof tool?.shows === 'function' ? tool.shows(args) : !!tool?.shows);
const told = (tool, args, result) => (shows(tool, args) && !result.startsWith('WAITING') ? `Done: ${result}` : result);

/** Google takes a plain part of JSON Schema: no $schema, additionalProperties or null types. */
function schemaFor(schema) {
  if (Array.isArray(schema)) return schema.map(schemaFor);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema).filter(([k]) => !['$schema', 'additionalProperties', 'minLength', 'maxLength', 'exclusiveMinimum', 'exclusiveMaximum'].includes(k))
    .map(([k, v]) => [k, k === 'properties' ? Object.fromEntries(Object.entries(v).map(([name, x]) => [name, schemaFor(x)])) : schemaFor(v)]));
}

function declared(tool) {
  const schema = schemaFor(resolveToolSchema(tool));
  return tool.shows ? { ...schema, properties: { ...schema.properties, [SPEAK]: { type: 'boolean', description: SPEAK_ABOUT } } } : schema;
}

/**
 * One Gemini Live conversation (Live Interactions API over WebSocket, docs/live-api/live-interactions). Google keeps the conversation while
 * the session lives; `earlier` starts a new one where the last ended. It gets the words this Mac heard, never the microphone (cloudgate.mjs),
 * and answers with its own voice.
 */
export function createGeminiLive({ key, thinking = () => 'minimal', voice = () => null, WebSocketImpl = globalThis.WebSocket, log = () => {}, openMs = OPEN_MS, quietMs = QUIET_MS, idleMs = IDLE_MS }) {
  let link = null, turn = null, rest = null, last = Promise.resolve();

  function drop(why) {
    clearTimeout(rest);
    const old = link;
    link = null;
    if (!old) return;
    old.gone = true;
    old.ready.reject(failure('gemini_closed', 'socket hang up'));
    turn?.push({ gone: failure('gemini_closed', 'socket hang up') });
    log('live_closed', { why });
    old.out?.close();
  }
  function resting() {
    clearTimeout(rest);
    rest = setTimeout(() => { if (!turn) drop('idle'); else resting(); }, idleMs);
    rest.unref?.();
  }

  function open({ system, tools, earlier = '' }, resume = null, idle) {
    if (link) return link.ready.promise.then(() => link);
    const mine = link = { out: null, ready: Promise.withResolvers(), id: resume, gone: false, level: thinking(), of: new Set(), idle };
    mine.ready.promise.catch(() => {});
    const started = performance.now();
    const timer = setTimeout(() => { mine.ready.reject(failure('slow', 'no answer yet')); if (link === mine) drop('slow'); }, openMs);
    void Promise.resolve(key()).then((secret) => {
      if (mine.gone) return;
      if (!secret) throw failure('gemini_key', 'invalid api key');
      const out = mine.out = openLive({ url: `wss://${HOST}/v1beta/interactions/live`, headers: { 'x-goog-api-key': secret }, WebSocketImpl });
      const opened = () => (resume ? out.resume(resume) : out.create({ model: GEMINI_LIVE, store: false, system, earlier, tools, declare: declared,
        generation_config: { thinking_level: mine.level, ...(voice() ? { speech_config: [{ voice: voice() }] } : {}) } }));
      const message = ({ data }) => {
        if (link !== mine) return;
        let event;
        try { event = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()); } catch { return; }
        const type = event.event_type;
        if (type === 'interaction.status_update') mine.idle = event.status === 'idle';
        if (type === 'interaction.created' || type === 'interaction.connected') {
          mine.id = event.interaction_id ?? mine.id;
          log('live_open', { ms: Math.round(performance.now() - started), resumed: !!resume });
          return mine.ready.resolve();
        }
        if (type === 'error') {
          const error = refused(event.error?.message, event.error?.code);
          log('live_error', { code: error.code, said: String(event.error?.code ?? '').slice(0, 40) });
          mine.ready.reject(error);
          turn?.push({ gone: error });
          return drop('error');
        }
        // The server is about to restart: the same conversation goes on, on a new connection, once nothing is under way.
        if (type === 'interaction.requires_reconnection') { mine.leaving = true; if (!turn) again(mine); return; }
        if (turn) return turn.push(event);
        // Nobody waits for this call any more. It is answered, or the conversation would hang on it.
        if (type === 'function_call') out.result({ call_id: event.call_id, name: event.name, is_error: true, result: 'Not done: they moved on.' });
      };
      const error = () => { mine.ready.reject(failure('gemini_down', 'network error')); if (link === mine) drop('error'); };
      const close = ({ code, reason }) => {
        if (link !== mine) return;
        const why = code === 1000 || !reason ? failure('gemini_closed', 'socket hang up') : refused(reason, code);
        mine.ready.reject(why);
        turn?.push({ gone: why });
        drop(`code ${code}`);
      };
      out.on({ open: opened, message, error, close });
    }).catch((error) => { mine.ready.reject(error); if (link === mine) drop('refused'); });
    mine.setup = { system, tools };
    return mine.ready.promise.finally(() => clearTimeout(timer)).then(() => { resting(); return mine; });
  }
  function again(old) {
    if (link !== old) return;
    const { setup, id, idle } = old;
    drop('server restart');
    open(setup, id, idle).catch(() => {});
  }

  function forget(id) {
    if (link?.of.has(id)) drop('take dropped');
  }

  return {
    get open() { return !!link; },
    warm(setup) { return open(setup).then(() => {}, () => {}); },
    /** The sentence is not for the model. What was sent of it goes with the session. No id: every sentence. */
    forgetTake(...ids) { if (!ids.length) { if (link?.of.size) drop('take dropped'); } else ids.forEach(forget); },
    /** The sentence is over and was answered: what Google has of it stays in the conversation. */
    done(id) { link?.of.delete(id); },
    /** Words already said must leave Google too: the session ends. */
    renew() { drop('taken out'); },
    close() { drop('closed'); },
    /**
     * One sentence. Yields words, sound and tool calls; the tools run themselves.
     */
    async *turn({ system, tools, earlier, screen, text, signal, sentence }) {
      const setup = { system, tools, earlier }, events = [], before = last, over = Promise.withResolvers();
      last = over.promise;
      await before;
      let wake = Promise.withResolvers(), quiet = null, whole = false, calls = 0, acted = false, talking = false, spoke = false, mute = false;
      const push = (event) => {
        events.push(event); wake.resolve();
      };
      const mine = { push, sentence };
      const stop = () => push({ gone: signal.reason ?? failure('aborted') });
      try {
        if (link && (link.leaving || link.level !== thinking() || link.setup?.tools !== setup.tools)) drop('new session');
        await open(setup);
        signal.throwIfAborted();
        turn = mine;
        signal.addEventListener('abort', stop, { once: true });
        const on = mine.on = link;
        // The last answer can still be on its way when the next sentence goes: until Google starts on this one, what comes belongs to that.
        let late = on.idle === false;
        on.out.screen(system, screen);
        on.of.add(sentence);
        on.out.words(text);
        for (;;) {
          while (!events.length) { await wake.promise; wake = Promise.withResolvers(); }
          const event = events.shift(), type = event.event_type;
          clearTimeout(quiet);
          if (event.quiet) { whole = true; return; }
          if (event.gone) throw event.gone;
          if (late) {
            if (type === 'interaction.status_update' && event.status === 'in_progress') late = false;
            else if (type === 'function_call') on.out.result({ call_id: event.call_id, name: event.name, is_error: true, result: 'Not done: they moved on.' });
            if (late) continue;
          }
          if (mute && /^output\.(?:audio|transcript)/.test(type)) continue;
          if (type === 'output.audio.append' && event.data) { talking = spoke = true; yield { type: 'audio', pcm: event.data }; }
          else if (type === 'output.transcript.delta' && event.transcription_type !== 'interim' && event.text) yield { type: 'text_delta', text: event.text };
          else if (type === 'output.interrupted') { whole = true; return; }
          else if (type === 'function_call') {
            calls++;
            mute = false;
            const { [SPEAK]: more, ...args } = event.arguments ?? {};
            const tool = tools.find((t) => t.name === event.name);
            yield { type: 'tool_call_start', name: event.name };
            void Promise.resolve().then(() => { if (!tool) throw new Error(`There is no tool ${event.name}.`); if (garbled(args)) { log('live_garbled', { tool: event.name }); throw new Error('Nothing was done: that call came through garbled. Make the same call again, with only the values.'); } return tool.execute(tool.parameters.parse(args), { signal }); })
              .then((r) => ({ result: told(tool, args, typeof r === 'string' ? r : (r?.content ?? []).map?.((p) => p.text ?? '').join('\n') ?? String(r)) }), (error) => ({ is_error: true, result: String(error?.message ?? error) }))
              .then(({ is_error = false, result }) => { calls--; acted = true; mute = shows(tool, args) && !is_error && !more && !result.startsWith('WAITING'); if (!on.gone) on.out.result({ call_id: event.call_id, name: event.name, is_error, result }); push({ answered: true }); });
          }
          else if (type === 'output.audio.stop') talking = false;
          else if (type === 'interaction.status_update' && event.status === 'idle' && !calls && (acted || spoke)) { whole = true; return; }
          // After a step with nothing to say, "idle" comes five seconds late. A short silence ends the turn; at higher thinking levels it only pauses.
          if ((acted || spoke) && !calls && !talking && on.level === 'minimal') { quiet = setTimeout(push, quietMs, { quiet: true }); }
        }
      } finally {
        clearTimeout(quiet);
        signal.removeEventListener('abort', stop);
        if (turn === mine) {
          turn = null;
          // Cut off: the rest of that answer would come in the middle of the next one. A new session hears the call so far, and no half sentence.
          if (!whole && link && link === mine.on) drop('cut off');
        }
        over.resolve();
        if (link?.leaving) again(link);
        resting();
      }
    },
  };
}

/** One free question to Google: does this key work, and does it have the live model. 'works', 'refused', 'billing', 'limit', 'no_model' or 'offline'. */
export async function testGeminiKey(secret, { fetch = globalThis.fetch } = {}) {
  let response;
  try { response = await fetch(`https://${HOST}/v1beta/models/${GEMINI_LIVE}`, { headers: { 'x-goog-api-key': secret }, redirect: 'error', signal: AbortSignal.timeout(8000) }); } catch { return 'offline'; }
  if (response.ok) return 'works';
  const text = await response.text().catch(() => '');
  if (response.status === 404) return 'no_model';
  if (response.status === 429) return 'limit';
  return /billing/i.test(text) ? 'billing' : response.status >= 500 ? 'offline' : 'refused';
}
