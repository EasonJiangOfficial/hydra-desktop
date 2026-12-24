import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { openLive } from './cloudgate.mjs';
import { resetAt } from './limits.mjs';
import { createLiveBook, nextGoogleDay } from './live-book.mjs';
import { justListening } from './voiceturn.mjs';

export const GEMINI_LIVE = 'gemini-live-1';
export const THINKING = ['minimal', 'low', 'medium', 'high'];
const HOST = 'generativelanguage.googleapis.com';
const OPEN_MS = 5000, QUIET_MS = 1200, IDLE_MS = 2 * 60 * 60_000, TEND_MS = 10 * 60_000, HEAR_MS = 1500, RECENT_MS = 2000, REST_MS = 60 * 60_000, AGAIN_MS = 10_000, WAITING = 30;
/** Google starts to answer after this much quiet, long before anybody hears it: this Mac still decides whether the sentence sounds finished
 *  (voice/turnend.swift), and an answer to half a sentence is thrown away. */
const QUIET_BEFORE_ANSWER_MS = 300;
const wordsIn = (text) => String(text ?? '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
const count = (text) => String(text ?? '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).length;

const TAKEN_BACK = '\n\nThe last thing they said before this was taken back or broken off. Never act on it, answer it or repeat it.';
const hasText = (heard) => count(heard.text) > 0;
const failure = (code, message = code) => Object.assign(new Error(message), { code });
/** Google's own words for it, as the kinds the voice knows (limits.mjs reads the text). */
function refused(message = '', code = '') {
  const text = `${code} ${message}`;
  if (/api.?key|unauthenticated|permission|\b40[13]\b/i.test(text)) return failure('gemini_key', 'invalid api key');
  if (/billing|payment/i.test(text)) return failure('gemini_billing', 'billing');
  // "Rate limit exceeded for model gemini-live-1 (limit: 20 requests per day on Free Tier). Please retry in 22h55m9s or upgrade your tier at ..."
  if (/quota|exhausted|rate.?limit|\b429\b/i.test(text)) return Object.assign(failure('gemini_quota', 'quota'), { until: resetAt(null, text) ?? (/per day/i.test(text) ? nextGoogleDay(Date.now()) : null) });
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
 * One Gemini Live conversation (Live Interactions API over WebSocket, docs/live-api/live-interactions). It goes on for as long as Google keeps it
 * (book: live-book.mjs), also after a lost line or a pause: a new one is one of twenty a day. `earlier` starts a new one where the last
 * ended. Between calls the line stays open and still: nothing is sent on it, and what still comes is not heard and not done (still). While listening() it hears the microphone, decides itself when a sentence
 * may be over and answers with its own voice; its answer waits in `now` until turn() takes it, so nothing is done or said before Hydra's own rules
 * had their say. Without sound it gets the words this Mac heard. onAnswer(heard): it began to answer and nobody took it yet. onSpeech(text): they
 * talk while it does; text: what they said, once it is known.
 */
export function createGeminiLive({ key, thinking = () => 'minimal', voice = () => null, WebSocketImpl = globalThis.WebSocket, log = () => {}, openMs = OPEN_MS, quietMs = QUIET_MS, idleMs = IDLE_MS, hearMs = HEAR_MS,
  listening = () => false, onAnswer = () => {}, onSpeech = () => {}, onTrouble = () => {}, book = createLiveBook({ log }), tendMs = TEND_MS }) {
  let setup = null, waiting = [], soundAt = 0, soundFrom = 0, retryAt = 0, spokeAt = 0, tending = null;
  let lately = [], typedAt = 0, ended = 0; // what Google heard last, and when it last got words instead
  let link = null, turn = null, rest = null, last = Promise.resolve(), controls = null; // controls: the ones the conversation was told

  /** The line closes. The conversation stays at Google, and the next line goes on in it. */
  function drop(why) {
    clearTimeout(rest);
    const old = link;
    link = null;
    if (!old) return;
    old.gone = true;
    old.ready.reject(Object.assign(failure('gemini_closed', 'socket hang up'), { away: true }));
    turn?.push({ gone: failure('gemini_closed', 'socket hang up') });
    log('live_closed', { why });
    if (old.up) { old.out.leave(); book.seen(); }
    old.out?.close();
    tend();
  }
  /** Google forgets a conversation an hour after its line closed, so for a while after the last words a lost line is opened again. Never a new one. */
  function tend() {
    clearTimeout(tending);
    tending = setTimeout(() => { if (link || !setup || !book.current || Date.now() - spokeAt > idleMs) return; open(setup, true).then(() => { if (!hearing() && !turn) still(link); }, () => {}).finally(tend); }, tendMs);
    tending.unref?.();
  }
  /** Nothing goes out, and nothing that still comes counts, until they speak again or words are sent. */
  function still(on) {
    if (!on || on.still) return;
    if (on.up && on.sound) on.out.hush();
    if (on.now && !on.now.closed && !on.now.turn && hasText(on.now)) book.takenBack = true;
    discard(on);
    on.sound = false;
    on.still = true;
    ended = 0;
  }
  /** What is on the screen, and that something they said doesn't count, when that is so. */
  function look(on, system, screen) { on.toldBack = book.takenBack; on.out.screen(book.takenBack ? system + TAKEN_BACK : system, screen); }
  const hearing = () => (listening() || !!ended) && Date.now() - soundAt < RECENT_MS;
  function resting() {
    clearTimeout(rest);
    rest = setTimeout(() => { if (!turn && !hearing() && Date.now() - spokeAt >= idleMs) drop('idle'); else resting(); }, idleMs);
    rest.unref?.();
  }

  /** onlyKept: go on in the one there is, never begin another. */
  async function open(given, onlyKept = false) {
    if (link) { const on = link; await on.ready.promise; retool(on, given); return on; }
    setup = given;
    const kept = book.current;
    if (!kept) {
      if (onlyKept) throw failure('gemini_closed', 'no conversation');
      if (book.fullUntil) throw Object.assign(failure('gemini_quota', 'quota'), { until: book.fullUntil });
      return connect(given);
    }
    try { return await connect(given, kept); } catch (error) {
      // Google doesn't have it any more. A line that doesn't open says nothing about the conversation.
      if (!['gemini_error', 'gemini_closed'].includes(error.code) || error.away) throw error;
      book.lost('gone at Google');
      if (onlyKept) throw error;
      return open(given);
    }
  }
  /** Other controls than it knows: told in the same conversation. */
  function retool(on, given) { if (on.setup.tools === given.tools) return; on.setup = setup = given; controls = given.tools; on.out.tools(given.tools, declared); }
  function connect({ system, tools, earlier = '' }, resume = null) {
    const mine = link = { out: null, ready: Promise.withResolvers(), gone: false, level: resume?.level ?? thinking(), of: new Set(), theirs: new Set(), idle: undefined, owed: 0, still: !!resume };
    mine.ready.promise.catch(() => {});
    const started = performance.now();
    const timer = setTimeout(() => { mine.ready.reject(failure('slow', 'no answer yet')); if (link === mine) drop('slow'); }, openMs);
    void Promise.resolve(key()).then((secret) => {
      if (mine.gone) return;
      if (!secret) throw failure('gemini_key', 'invalid api key');
      const out = mine.out = openLive({ url: `wss://${HOST}/v1beta/interactions/live`, headers: { 'x-goog-api-key': secret }, listening, WebSocketImpl });
      const opened = () => (resume ? out.resume(resume.id) : out.create({ model: GEMINI_LIVE, store: false, quiet: QUIET_BEFORE_ANSWER_MS, system, earlier, tools, declare: declared,
        generation_config: { thinking_level: mine.level, ...(voice() ? { speech_config: [{ voice: voice() }] } : {}) } }));
      const message = ({ data }) => {
        if (link !== mine) return;
        let event;
        try { event = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()); } catch { return; }
        const type = event.event_type;
        if (type === 'interaction.status_update') mine.idle = event.status === 'idle';
        // Google goes on after every result (recorded 175 of 181 times): that start belongs to the step that was refused, not to what they said since.
        if (event.status === 'in_progress' && mine.owed) { mine.owed--; event.owed = true; }
        if (event.status === 'idle' || type === 'output.interrupted') mine.owed = 0;
        if (type === 'interaction.created' || type === 'interaction.connected') {
          if (resume) book.seen(); else book.began(event.interaction_id, mine.level);
          log('live_open', { ms: Math.round(performance.now() - started), resumed: !!resume });
          mine.up = true;
          if (resume && controls !== tools) out.tools(tools, declared);
          controls = tools;
          for (const pcm of waiting.splice(0)) mine.out.sound(pcm);
          return mine.ready.resolve();
        }
        if (type === 'error') {
          const error = refused(event.error?.message, event.error?.code);
          if (error.code === 'gemini_quota') book.full(error.until ?? Date.now() + REST_MS);
          log('live_error', { code: error.code, said: String(event.error?.code ?? '').slice(0, 40) });
          mine.ready.reject(error);
          turn?.push({ gone: error });
          return drop('error');
        }
        // The server is about to restart: the same conversation goes on, on a new connection, once nothing is under way.
        if (type === 'interaction.requires_reconnection') { mine.leaving = true; if (!turn) again(mine); return; }
        // It was over: what comes now belongs to what they said before that.
        if (mine.still) {
          if (type === 'function_call') return no(mine, event, 'Not done: the call was over.');
          if (!(type === 'output.transcript.start' && event.source === 'user' && mine.sound)) return;
          mine.still = false;
        }
        if (mine.sound && utterance(mine, event, type) || /^output\.transcript/.test(type) && mine.theirs.has(event.transcript_id)) return;
        if (turn) return turn.push(event);
        // Nobody waits for this call any more. It is answered, or the conversation would hang on it.
        if (type === 'function_call') no(mine, event, 'Not done: they moved on.');
      };
      const error = () => { mine.ready.reject(failure('gemini_down', 'network error')); if (link === mine) drop('error'); };
      const close = ({ code, reason }) => {
        if (link !== mine) return;
        // Only an answer from Google ("gone") says that a conversation is over. A lost line says nothing.
        const why = code === 1000 || !reason ? Object.assign(failure('gemini_closed', 'socket hang up'), { away: code !== 1000 }) : refused(reason, code);
        if (why.code === 'gemini_quota') book.full(why.until ?? Date.now() + REST_MS);
        mine.ready.reject(why);
        turn?.push({ gone: why });
        drop(`code ${code}`);
      };
      out.on({ open: opened, message, error, close });
    }).catch((error) => { mine.ready.reject(error); if (link === mine) drop('refused'); });
    mine.setup = { system, tools, earlier };
    return mine.ready.promise.finally(() => clearTimeout(timer)).then(() => { resting(); return mine; });
  }
  function again(old) {
    if (link !== old) return;
    drop('server restart');
    if (Date.now() - spokeAt < idleMs) open(old.setup, true).then((on) => { on.idle = old.idle; on.still = old.still; on.sound = old.sound && hearing(); }, () => {});
  }

  /** What Google heard and what it says to it, as one thing. True: the event was about that. */
  function utterance(on, event, type) {
    const fresh = () => { lately = [...lately.slice(-3), on.now = { events: [], text: '', at: Date.now(), last: 0, claimed: 0, taken: [], answered: 0, over: false, closed: false, turn: null }]; return on.now; };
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
    if (event.status === 'in_progress' && !event.owed && (!heard || heard.over || heard.closed)) heard = fresh();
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
  function no(on, { call_id, name }, result) { if (on.gone) return; on.owed++; on.out.result({ call_id, name, is_error: true, result }); }
  const refuse = (on, event) => no(on, event, 'Not done: they were still speaking, or moved on. Go by everything they said.');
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
   * hardly compared: the two recognisers hear one of them differently all the time. But when not one word is the same, the extra ones were an "um" or
   * a "please", and this sentence is new. part: also when it had only some of them.
   */
  function had(from, text, part = false) {
    const heard = from && lately.findLast((h) => h.last >= from && h.answered && !h.cut && (h.turn || h.alone || h.whole)), left = heard ? count(heard.text) - heard.claimed : 0;
    if (left <= 0 || !part && left < 0.6 * count(text)) return false;
    const rest = wordsIn(heard.text);
    for (const word of heard.taken) if (rest.includes(word)) rest.splice(rest.indexOf(word), 1);
    if (!part && !wordsIn(text).some((word) => rest.includes(word))) return false;
    claim(heard, text);
    return true;
  }

  function claim(heard, text) { heard.claimed += count(text); heard.taken.push(...wordsIn(text)); }

  /** It was no sentence for Hydra after all. Google has the words: it is told that they don't count. */
  function forget(id) {
    if (!link?.of.delete(id)) return;
    book.takenBack = true;
    if (!turn) still(link);
  }

  function begin() {
    if (link || !setup || Date.now() < retryAt) return;
    retryAt = Date.now() + AGAIN_MS;
    open(setup).then((on) => { if (hearing()) on.sound = true; }, onTrouble);
  }

  return {
    get open() { return !!link; },
    /** Which conversation it is, while Google still has it. */
    get conversation() { return (link ? book.id : book.current?.id) ?? null; },
    get hearing() { return hearing(); },
    /** This conversation was told a secret, and may say it again. */
    get secret() { return book.secret; },
    set secret(on) { book.secret = on; },
    get typedAt() { return typedAt; },
    had: (from, text) => had(from, text),
    /** The microphone, a tenth of a second at a time, from awake to asleep. */
    hear(pcm) {
      if (!listening()) { waiting = []; return; }
      if (link) link.resting = link.over = false;
      ended = 0;
      if (Date.now() - soundAt > RECENT_MS) soundFrom = Date.now();
      soundAt = Date.now();
      if (link?.up) { link.sound = true; link.out.sound(pcm); return; }
      waiting = [...waiting.slice(1 - WAITING), pcm];
      if (link) link.sound = true; else if (book.current) begin();
    },
    /** This Mac caught their first words: now a new conversation is worth one of the day's. */
    speaks() { spokeAt = Date.now(); if (listening()) begin(); },
    /** The microphone stopped: asleep, or a password field has the keyboard. */
    hush() { waiting = []; soundAt = 0; if (link?.up && link.sound) link.out.hush(); },
    /** One request with no call around it is over: Google hears nothing more, and what it heard is that request. */
    ends() { waiting = link?.up ? [] : waiting; if (!link) return; if (link.up && link.sound) link.out.hush(); link.resting = true; ended = Date.now(); },
    /** The call is over, or Hydra sleeps: the line goes still, now or right after the answer under way. */
    rest() {
      waiting = []; soundAt = 0;
      if (!link) return;
      if (turn) { if (link.up && link.sound) link.out.hush(); link.resting = true; } else still(link);
    },
    /** The microphone was switched off: half a sentence must not wait at Google for the next one. */
    micOff() { waiting = []; soundAt = 0; if (!link) return; if (turn) { if (link.up) link.out.hush(); link.over = true; } else still(link); },
    /** Hydra looked again: the screen has to be there before the voice. */
    show(system, screen) { if (link?.up && link.sound) look(link, system, screen); },
    /** The last thing Google heard is not for it. */
    discard(heard) { if (link && !link.now?.turn) discard(link, heard); },
    /** A call can begin: the line to the conversation there is. A new one waits for their first words, which can come before this does. */
    warm(given) { setup = given; return open(given, true).then(() => { retryAt = 0; }, () => { if (spokeAt && hearing()) begin(); }); },
    /** The sentence is not for the model. What was sent of it goes with the session. No id: every sentence. */
    forgetTake(...ids) { (ids.length ? ids : [...link?.of ?? []]).forEach(forget); },
    /** The sentence is over and was answered: what Google has of it stays in the conversation. */
    done(id) { link?.of.delete(id); },
    /** Words that went out must not come back: the conversation is told so, and what it says from here on is not kept. */
    renew() { book.secret = book.takenBack = true; if (!turn) still(link); },
    close() { drop('closed'); clearTimeout(tending); setup = null; waiting = []; lately = []; },
    /** Another key or another person's Hydra: that conversation is over. */
    forget(why) { drop(why); clearTimeout(tending); retryAt = 0; book.lost(why); setup = controls = null; waiting = []; lately = []; },
    /**
     * One sentence. Yields words, sound and tool calls; the tools run themselves.
     */
    async *turn({ system, tools, earlier, screen, text, signal, sentence, since = Date.now() - 8000, from, soundOnly = false }) {
      const setup = { system, tools, earlier }, events = [], before = last, over = Promise.withResolvers();
      last = over.promise;
      await before;
      const running = new Map();
      let wake = Promise.withResolvers(), quiet = null, whole = false, calls = 0, acted = false, talking = false, spoke = false, mute = false;
      const push = (event) => {
        events.push(event); wake.resolve();
      };
      const mine = { push, sentence, typed: false, calls: () => calls };
      let heard = null;
      const stop = () => push({ gone: signal.reason ?? failure('aborted') });
      try {
        spokeAt = Date.now();
        if (link?.leaving) drop('server restart');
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
        let late = on.idle === false || on.owed > 0;
        on.still = false;
        if (heard) { late = false; heard.turn = mine; if (!heard.alone) claim(heard, text); events.push(...heard.events.splice(0)); }
        else {
          look(on, system, screen);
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
            if (event.status === 'in_progress' && !event.owed || event.status === 'idle' || type === 'output.interrupted') late = false;
            else if (type === 'function_call') no(on, event, 'Not done: they moved on.');
            if (late || event.status !== 'in_progress') continue;
          }
          // "Done", which nobody hears: the next sentence need not wait for the end of it.
          if (mute && /^output\.(?:audio|transcript)/.test(type)) { if (calls || type !== 'output.transcript.delta') continue; whole = true; return; }
          if (type === 'output.audio.append' && event.data) { talking = spoke = true; yield { type: 'audio', pcm: event.data }; }
          else if (type === 'output.transcript.delta' && event.transcription_type !== 'interim' && event.text) yield { type: 'text_delta', text: event.text };
          else if (type === 'output.interrupted') { whole = true; return; }
          else if (type === 'function_call') {
            calls++;
            running.set(event.call_id, event);
            mute = false;
            const { [SPEAK]: more, [TIMES]: times, ...args } = event.arguments ?? {};
            const tool = tools.find((t) => t.name === event.name);
            yield { type: 'tool_call_start', name: event.name };
            void Promise.resolve().then(() => { if (!tool) throw new Error(`There is no tool ${event.name}.`); if (garbled(args)) { log('live_garbled', { tool: event.name }); throw new Error('Nothing was done: that call came through garbled. Make the same call again, with only the values.'); } return tool.execute(tool.parameters.parse(args), { signal, ...(tool.several ? { times: times > 1 ? times : 1 } : {}) }); })
              .then((r) => ({ result: told(tool, args, typeof r === 'string' ? r : (r?.content ?? []).map?.((p) => p.text ?? '').join('\n') ?? String(r), more) }), (error) => ({ is_error: true, result: String(error?.message ?? error) }))
              .then(({ is_error = false, result }) => { calls--; acted = true; mute = shows(tool, args) && !is_error && !more && !result.startsWith('WAITING'); if (running.delete(event.call_id) && !on.gone) on.out.result({ call_id: event.call_id, name: event.name, is_error, result }); push({ answered: true }); });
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
          // Cut off: the rest of that answer belongs to nobody (late, above), and a step that still runs reports to nobody.
          for (const event of running.values()) no(mine.on, event, 'They moved on. Say nothing about this one.');
          running.clear();
          if (heard) { heard.turn = null; heard.whole = whole; heard.cut = !whole; if (link === mine.on) discard(link, heard); }
          if (whole && mine.on?.toldBack) book.takenBack = mine.on.toldBack = false;
          // Its words stay in the conversation: it is told that they don't count.
          else if (!whole && mine.typed) book.takenBack = true;
        }
        over.resolve();
        book.seen();
        if (link?.over || link?.resting) { link.over = link.resting = false; still(link); }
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
