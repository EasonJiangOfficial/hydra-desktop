import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { openLive } from './cloudgate.mjs';
import { justListening } from './voiceturn.mjs';

export const GEMINI_LIVE = 'gemini-live-1';
export const THINKING = ['minimal', 'low', 'medium', 'high'];
const HOST = 'generativelanguage.googleapis.com';
const OPEN_MS = 5000, QUIET_MS = 1200, IDLE_MS = 5 * 60_000, HEAR_MS = 1500, RECENT_MS = 2000, PARKED_MS = 50 * 60_000, AGAIN_MS = 10_000, WAITING = 30;
/** Google starts to answer after this much quiet, long before anybody hears it: this Mac still decides whether the sentence sounds finished
 *  (voice/turnend.swift), and an answer to half a sentence is thrown away. */
const QUIET_BEFORE_ANSWER_MS = 300;
const count = (text) => String(text ?? '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).length;

const hasText = (heard) => count(heard.text) > 0;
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
/** "Close both windows" and a model that closes a second one by itself look the same from here, so it says how many were asked for. */
const TIMES = 'asked_for', TIMES_ABOUT = 'How many they asked for in this sentence: 1, or more when they named several ("close both windows" and "scroll down twice" are 2). One call for each, with the same number.';
/** Now and then the model's thinking runs into a field (seen on 2026-12-22: "thursday<ctrl94>thought ..."). What it meant is not known then. */
const garbled = (args) => /<ctrl\d+>/.test(JSON.stringify(args));
const shows = (tool, args) => (typeof tool?.shows === 'function' ? tool.shows(args) : !!tool?.shows);
/** Kept silent, it has no way to end its turn and does the step again and again. So it says one word, and nobody hears it. */
const told = (tool, args, result, more) => (!shows(tool, args) || result.startsWith('WAITING') ? result : more ? `Done: ${result}` : `Done: ${result} Do the rest of what they asked, if there is any. If that was all, say only "Done".`);

/** Google takes a plain part of JSON Schema: no $schema, additionalProperties or null types. */
function schemaFor(schema) {
  if (Array.isArray(schema)) return schema.map(schemaFor);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema).filter(([k]) => !['$schema', 'additionalProperties', 'minLength', 'maxLength', 'exclusiveMinimum', 'exclusiveMaximum'].includes(k))
    .map(([k, v]) => [k, k === 'properties' ? Object.fromEntries(Object.entries(v).map(([name, x]) => [name, schemaFor(x)])) : schemaFor(v)]));
}

function declared(tool) {
  const schema = schemaFor(resolveToolSchema(tool));
  return tool.shows ? { ...schema, properties: { ...schema.properties, ...(tool.several ? { [TIMES]: { type: 'integer', description: TIMES_ABOUT } } : {}), [SPEAK]: { type: 'boolean', description: SPEAK_ABOUT } }, required: [...new Set([...schema.required ?? [], ...tool.needs ?? [], ...(tool.several ? [TIMES] : [])])] } : schema;
}

/**
 * One Gemini Live conversation (Live Interactions API over WebSocket, docs/live-api/live-interactions). Google keeps the conversation while
 * the session lives; `earlier` starts a new one where the last ended. While listening() it hears the microphone, decides itself when a sentence
 * may be over and answers with its own voice; its answer waits in `now` until turn() takes it, so nothing is done or said before Hydra's own rules
 * had their say. Without sound it gets the words this Mac heard. onAnswer(heard): it began to answer and nobody took it yet. onSpeech(text): they
 * talk while it does; text: what they said, once it is known.
 */
export function createGeminiLive({ key, thinking = () => 'minimal', voice = () => null, WebSocketImpl = globalThis.WebSocket, log = () => {}, openMs = OPEN_MS, quietMs = QUIET_MS, idleMs = IDLE_MS, hearMs = HEAR_MS,
  listening = () => false, onAnswer = () => {}, onSpeech = () => {}, onTrouble = () => {} }) {
  let setup = null, parked = null, waiting = [], soundAt = 0, soundFrom = 0, retryAt = 0, sessions = 0;
  let lately = [], typedAt = 0; // what Google heard last, and when it last got words instead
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
    // Left alone, Google keeps the conversation for an hour: the next words go on in it instead of using up another session.
    parked = why === 'idle' && old.id ? { ...old.setup, id: old.id, level: old.level, at: Date.now() } : null;
  }
  const hearing = () => listening() && Date.now() - soundAt < RECENT_MS;
  function resting() {
    clearTimeout(rest);
    rest = setTimeout(() => { if (!turn && !hearing()) drop('idle'); else resting(); }, idleMs);
    rest.unref?.();
  }

  function open(given, resume = null, idle) {
    if (link) return link.ready.promise.then(() => link);
    setup = given;
    if (resume || !parked) return connect(given, resume, idle);
    const { id, tools, level, at } = parked;
    parked = null;
    if (tools !== given.tools || level !== thinking() || Date.now() - at > PARKED_MS) return connect(given);
    return connect(given, id, true).catch((error) => { if (error.code !== 'gemini_error' && error.code !== 'gemini_closed') throw error; return open(given); });
  }
  function connect({ system, tools, earlier = '' }, resume = null, idle) {
    const mine = link = { out: null, ready: Promise.withResolvers(), id: resume, gone: false, level: thinking(), of: new Set(), theirs: new Set(), idle };
    mine.ready.promise.catch(() => {});
    const started = performance.now();
    const timer = setTimeout(() => { mine.ready.reject(failure('slow', 'no answer yet')); if (link === mine) drop('slow'); }, openMs);
    void Promise.resolve(key()).then((secret) => {
      if (mine.gone) return;
      if (!secret) throw failure('gemini_key', 'invalid api key');
      const out = mine.out = openLive({ url: `wss://${HOST}/v1beta/interactions/live`, headers: { 'x-goog-api-key': secret }, listening, WebSocketImpl });
      const opened = () => (resume ? out.resume(resume) : out.create({ model: GEMINI_LIVE, store: false, quiet: QUIET_BEFORE_ANSWER_MS, system, earlier, tools, declare: declared,
        generation_config: { thinking_level: mine.level, ...(voice() ? { speech_config: [{ voice: voice() }] } : {}) } }));
      const message = ({ data }) => {
        if (link !== mine) return;
        let event;
        try { event = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()); } catch { return; }
        const type = event.event_type;
        if (type === 'interaction.status_update') mine.idle = event.status === 'idle';
        if (type === 'interaction.created' || type === 'interaction.connected') {
          mine.id = event.interaction_id ?? mine.id;
          if (!resume) sessions++;
          log('live_open', { ms: Math.round(performance.now() - started), resumed: !!resume, sessions });
          mine.up = true;
          for (const pcm of waiting.splice(0)) mine.out.sound(pcm);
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
        if (mine.sound && utterance(mine, event, type) || /^output\.transcript/.test(type) && mine.theirs.has(event.transcript_id)) return;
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

  /** What Google heard and what it says to it, as one thing. True: the event was about that. */
  function utterance(on, event, type) {
    const fresh = () => { lately = [...lately.slice(-3), on.now = { events: [], text: '', at: Date.now(), last: 0, claimed: 0, answered: 0, over: false, closed: false, turn: null }]; return on.now; };
    const starts = type === 'output.transcript.start' && event.source === 'user';
    if (starts) on.theirs.add(event.transcript_id);
    if (/^output\.transcript/.test(type) && on.theirs.has(event.transcript_id)) {
      let heard = on.now;
      // Over its answer. "Mm-hm" is no stop: Google cut itself off, and goes on in the same turn (GO_ON). Anything else ends that turn.
      if (heard?.turn && heard.answered && !heard.over) {
        if (starts) { heard.aside = ''; onSpeech(); return true; }
        if (heard.aside != null) {
          if (event.text && event.transcription_type !== 'interim') { heard.aside += event.text; onSpeech(heard.aside); }
          if (type !== 'output.transcript.stop') return true;
          const { aside, turn: theirs } = heard;
          heard.aside = null;
          if (!aside.trim() || justListening(aside, heard.said)) return true;
          heard.over = true;
          theirs.push({ event_type: 'output.interrupted' });
          Object.assign(fresh(), { text: aside, last: Date.now() });
          return true;
        }
      }
      // They went on: what it began about the first half is not done and not said.
      if (starts && heard?.answered && !heard.turn) discard(on, heard);
      if (!heard || heard.over || heard.closed) heard = fresh();
      if (!heard.answered) { heard.at = Date.now(); if (starts) heard.events.length = 0; } // a pause inside the sentence: "idle" was for the first half only
      if (starts) onSpeech();
      if (event.text && event.transcription_type !== 'interim') { heard.text += event.text; heard.last = Date.now(); onSpeech(heard.text); }
      return true;
    }
    if (turn?.typed) return false;
    let heard = on.now;
    if (type === 'interaction.status_update' && event.status === 'in_progress' && (!heard || heard.over || heard.closed)) heard = fresh();
    if (!heard || heard.closed) { if (type === 'function_call') refuse(on, event); return true; }
    if (heard.turn && heard.aside != null && (type === 'output.interrupted' || type === 'output.audio.stop' || event.status === 'idle')) return true; // the words decide
    if (type === 'output.interrupted') { onSpeech(); if (heard.turn?.calls()) return true; heard.over = true; if (!heard.turn) discard(on, heard); }
    else if (type === 'interaction.status_update' && event.status === 'idle') heard.over = !!heard.answered && !heard.turn?.calls();
    else if (!heard.answered && (type === 'function_call' || type === 'output.audio.append' || type === 'output.transcript.start')) {
      heard.answered = Date.now();
      if (!heard.turn) onAnswer(heard);
    }
    if (type === 'output.transcript.delta' && event.text) heard.said = `${heard.said ?? ''}${event.text}`;
    if (heard.turn) heard.turn.push(event); else heard.events.push(event);
    return true;
  }
  const refuse = (on, { call_id, name }) => { if (!on.gone) on.out.result({ call_id, name, is_error: true, result: 'Not done: they were still speaking, or moved on. Go by everything they said.' }); };
  /** Nobody answers this one: what Google still says to it is dropped, and what it asks for is not done. The conversation goes on. */
  function discard(on, heard = on?.now) {
    if (!heard || heard.closed) return;
    heard.closed = true;
    for (const event of heard.events.splice(0)) if (event.event_type === 'function_call') refuse(on, event);
  }
  /** What Google heard of the sentence that began at `since`, or null when it heard nothing. */
  async function heardSince(since, signal) {
    for (const until = Date.now() + hearMs; ; await new Promise((done) => setTimeout(done, 15))) {
      signal.throwIfAborted();
      if (link?.now && !link.now.closed && link.now.at >= since) return link.now;
      if (!link || Date.now() > until) return null;
    }
  }

  /**
   * Google often hears two sentences as one and does both at once, or answers before this Mac has its own words. So a sentence this Mac heard
   * from `from` on was already dealt with when Google heard words in that time that no earlier sentence accounts for. The words themselves are
   * never compared: the two recognisers hear one of them differently all the time. part: also when it had only some of them.
   */
  function had(from, text, part = false) {
    const heard = from && lately.findLast((h) => h.last >= from && h.answered && !h.cut && (h.turn || h.alone || h.whole)), left = heard ? count(heard.text) - heard.claimed : 0;
    if (left <= 0 || !part && left < 0.6 * count(text)) return false;
    heard.claimed += count(text);
    return true;
  }

  function forget(id) {
    if (link?.of.has(id)) drop('take dropped');
  }

  return {
    get open() { return !!link; },
    get hearing() { return hearing(); },
    get sessions() { return sessions; },
    get typedAt() { return typedAt; },
    had: (from, text) => had(from, text),
    /** The microphone, a tenth of a second at a time, from awake to asleep. */
    hear(pcm) {
      if (!listening()) { waiting = []; return; }
      if (link) link.resting = false;
      if (Date.now() - soundAt > RECENT_MS) soundFrom = Date.now();
      soundAt = Date.now();
      if (link?.up) { link.sound = true; link.out.sound(pcm); return; }
      waiting = [...waiting.slice(1 - WAITING), pcm];
      if (link) link.sound = true;
      if (link || !setup || Date.now() < retryAt) return;
      retryAt = Date.now() + AGAIN_MS;
      open(setup).then((on) => { on.sound = true; }, onTrouble);
    },
    /** The microphone stopped: asleep, or a password field has the keyboard. */
    hush() { waiting = []; soundAt = 0; if (link?.up && link.sound) link.out.hush(); },
    /** The call is over, or Hydra sleeps: the connection closes, now or right after the answer under way. The next call goes on in the same
     *  conversation, unless Google has a sentence of this one that nobody took. */
    rest() {
      waiting = []; soundAt = 0;
      if (!link) return;
      if (link.up && link.sound) link.out.hush();
      if (turn) link.resting = true; else drop(link.now && !link.now.closed && !link.now.turn && hasText(link.now) ? 'call over' : 'idle');
    },
    /** The microphone was switched off: half a sentence must not wait at Google for the next one. */
    micOff() { waiting = []; soundAt = 0; if (!link) return; if (turn) { if (link.up) link.out.hush(); link.over = true; } else drop('mic off'); },
    /** Hydra looked again: the screen has to be there before the voice. */
    show(system, screen) { if (link?.up && link.sound) link.out.screen(system, screen); },
    /** The last thing Google heard is not for it. */
    discard(heard) { if (link && !link.now?.turn) discard(link, heard); },
    warm(setup) { return open(setup).then(() => {}, () => {}); },
    /** The sentence is not for the model. What was sent of it goes with the session. No id: every sentence. */
    forgetTake(...ids) { if (!ids.length) { if (link?.of.size) drop('take dropped'); } else ids.forEach(forget); },
    /** The sentence is over and was answered: what Google has of it stays in the conversation. */
    done(id) { link?.of.delete(id); },
    /** Words already said must leave Google too: the session ends. */
    renew() { drop('taken out'); },
    close() { drop('closed'); setup = parked = null; waiting = []; lately = []; },
    /**
     * One sentence. Yields words, sound and tool calls; the tools run themselves.
     */
    async *turn({ system, tools, earlier, screen, text, signal, sentence, since = Date.now() - 8000, from, soundOnly = false }) {
      const setup = { system, tools, earlier }, events = [], before = last, over = Promise.withResolvers();
      last = over.promise;
      await before;
      let wake = Promise.withResolvers(), quiet = null, whole = false, calls = 0, acted = false, talking = false, spoke = false, mute = false;
      const push = (event) => {
        events.push(event); wake.resolve();
      };
      const mine = { push, sentence, typed: false, calls: () => calls };
      let heard = null;
      const stop = () => push({ gone: signal.reason ?? failure('aborted') });
      try {
        if (link && (link.leaving || link.level !== thinking() || link.setup?.tools !== setup.tools)) drop('new session');
        await open(setup);
        signal.throwIfAborted();
        if (!(link?.now && !link.now.closed && !link.now.turn && hasText(link.now)) && had(from, text)) { whole = true; return; }
        if (hearing()) heard = await heardSince(since - 1500, signal);
        // They began before the microphone was open to Google ("Hey Hydra, close it" in one breath): the words it missed go as words.
        if (heard && since < soundFrom + RECENT_MS && count(heard.text) < 0.6 * count(text)) { discard(link, heard); heard = null; }
        if (!link || !heard && soundOnly) throw failure('gemini_closed', 'socket hang up');
        if (!heard) discard(link);
        mine.typed = !heard;
        turn = mine;
        signal.addEventListener('abort', stop, { once: true });
        const on = mine.on = link;
        // The last answer can still be on its way when the next sentence goes: until Google starts on this one, what comes belongs to that.
        let late = on.idle === false;
        if (heard) { late = false; heard.turn = mine; if (!heard.alone) heard.claimed += count(text); events.push(...heard.events.splice(0)); }
        else {
          on.out.screen(system, screen);
          on.of.add(sentence);
          typedAt = Date.now();
          on.out.words(had(from, text, true) ? `You already did the first part of this. Do only what is left. They said: ${text}` : text);
        }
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
          // "Done", which nobody hears: the next sentence need not wait for the end of it.
          if (mute && /^output\.(?:audio|transcript)/.test(type)) { if (calls || type !== 'output.transcript.delta') continue; whole = true; return; }
          if (type === 'output.audio.append' && event.data) { talking = spoke = true; yield { type: 'audio', pcm: event.data }; }
          else if (type === 'output.transcript.delta' && event.transcription_type !== 'interim' && event.text) yield { type: 'text_delta', text: event.text };
          else if (type === 'output.interrupted') { whole = true; return; }
          else if (type === 'function_call') {
            calls++;
            mute = false;
            const { [SPEAK]: more, [TIMES]: times, ...args } = event.arguments ?? {};
            const tool = tools.find((t) => t.name === event.name);
            yield { type: 'tool_call_start', name: event.name };
            void Promise.resolve().then(() => { if (!tool) throw new Error(`There is no tool ${event.name}.`); if (garbled(args)) { log('live_garbled', { tool: event.name }); throw new Error('Nothing was done: that call came through garbled. Make the same call again, with only the values.'); } return tool.execute(tool.parameters.parse(args), { signal, ...(tool.several ? { times: times > 1 ? times : 1 } : {}) }); })
              .then((r) => ({ result: told(tool, args, typeof r === 'string' ? r : (r?.content ?? []).map?.((p) => p.text ?? '').join('\n') ?? String(r), more) }), (error) => ({ is_error: true, result: String(error?.message ?? error) }))
              .then(({ is_error = false, result }) => { calls--; acted = true; mute = shows(tool, args) && !is_error && !more && !result.startsWith('WAITING'); if (!on.gone) on.out.result({ call_id: event.call_id, name: event.name, is_error, result }); push({ answered: true }); });
          }
          else if (type === 'output.audio.stop') talking = false;
          else if (type === 'interaction.status_update' && event.status === 'idle' && !calls && (acted || spoke || heard?.text)) { whole = true; return; }
          // After a step with nothing to say, "idle" comes five seconds late. A short silence ends the turn; at higher thinking levels it only pauses.
          if ((acted || spoke) && !calls && !talking && on.level === 'minimal') { quiet = setTimeout(push, quietMs, { quiet: true }); }
        }
      } finally {
        clearTimeout(quiet);
        signal.removeEventListener('abort', stop);
        if (turn === mine) {
          turn = null;
          // Cut off: the rest of that answer would come in the middle of the next one. A new session hears the call so far, and no half sentence.
          if (heard) { heard.turn = null; heard.whole = whole; heard.cut = !whole; if (link === mine.on) discard(link, heard); }
          else if (!whole && link && link === mine.on) drop('cut off');
        }
        over.resolve();
        if (link?.over) drop('mic off'); else if (link?.resting) drop('idle');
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
