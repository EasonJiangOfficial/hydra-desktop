// Speaks replies with Fish Audio, Gemini or VoiceStudio (the user's pick) and hands the audio to the overlay
// ({ kind: 'speech' } messages).
// - VoiceStudio is the VoiceStudio app on this computer (voicestudio.mjs): no key, its selected engine, the user's saved
//   VoiceStudio voice. A reply that fails there is reported and stays text; it never falls back to a paid service.
//   Beats aren't made in it (each one would hold up the GPU for seconds), so its replies have none.
// - Fish Audio: the model is the one the user picked (Drama 3 or S2.1 Pro) while the account has credit, the free tier
//   otherwise (checked when the key is set, at start and after a failure). If a reply's voice fails before any
//   audio, it's retried on the next model down from the pick, never a pricier one (Drama 3 → S2.1 Pro → free;
//   S2.1 Pro → free) with everything said so far, and one that works is kept from then on; if it fails after
//   audio, the rest stays text only.
// - Each reply has its own id, so audio from one that was stopped can never play over the next.
// - Beats: when something slow starts (a web search, a page, the screen) and the model hasn't said anything,
//   a short line ("One sec.", "On it." and 32 more, picked at random) plays so it's never silent. They're made once
//   in the voice and kept, so they play instantly.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_VOICE, FISH_MODELS, FREE_MODEL, FishVoice, RATE, fishAccount } from './fish.mjs';
import { StudioVoice, studioStatus } from './voicestudio.mjs';
import { cueFeel } from './speech.mjs';
import { GEMINI_DEFAULT_VOICE, GEMINI_MODEL, GEMINI_MODELS, GEMINI_PITCH, GEMINI_RATE, GeminiVoice, geminiAccount } from './gemini.mjs';

// The services that can speak. models: priciest first, the pick and the ones after it are tried in turn; pick:
// the one used until the user picks (else the first); freeModel: the one for an account with no credit; rate:
// the PCM's sample rate; warmDelay: how long a key, voice or model must stay put before its beats are made
// (Gemini has 30 voices to try out, and making 34 beats for each one passed over would waste the allowance).
export const PROVIDERS = {
  fish: { id: 'fish', name: 'Fish Audio', Voice: FishVoice, account: fishAccount, models: FISH_MODELS, freeModel: FREE_MODEL, rate: RATE, defaultVoice: DEFAULT_VOICE },
  gemini: { id: 'gemini', name: 'Gemini', Voice: GeminiVoice, account: geminiAccount, models: GEMINI_MODELS, pick: GEMINI_MODEL, freeModel: null, rate: GEMINI_RATE, play: Math.round(GEMINI_RATE * GEMINI_PITCH), defaultVoice: GEMINI_DEFAULT_VOICE, warmDelay: 15_000 },
};

// Silence trimmed from both ends (a little kept), so a beat starts the moment it plays.
export function trimSilence(pcm, rate) {
  const s = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.byteLength & ~1))), loud = 500, pad = Math.round(rate * 0.04);
  let a = 0, b = s.length - 1;
  while (a < s.length && Math.abs(s[a]) < loud) a++;
  if (a === s.length) return Buffer.from(s.buffer); // nothing loud in it: left as it is
  while (b > a && Math.abs(s[b]) < loud) b--;
  return Buffer.from(s.slice(Math.max(0, a - pad), Math.min(s.length, b + 1 + pad)).buffer);
}

// One or two words each, so a beat never sounds canned; any of them must fit before a search, a page, the screen or a drawing.
export const BEATS = [
  'One sec.', 'On it.', 'Hang on.', 'Hold on.', 'Got it.', 'Okay.', 'Sure.', 'Right.', 'Alright.', 'Gotcha.',
  'Checking.', "Let's see.", 'Sure thing.', 'Coming up.', 'Sec.', 'One moment.', 'Bear with.', 'Hmm, okay.', 'Got you.', 'Right, sec.',
  'Sure, sec.', 'Okay, sec.', 'Roger.', 'Yep.', 'Yep, sec.', 'Two secs.', 'Hold tight.', 'Mm-hmm.', 'Will do.', 'Righto.',
  'Moment.', 'Okay, checking.', 'Sure, checking.', 'Okie-dokie.',
];
const RECENT = 8; // a beat isn't picked again until this many others have played
// Hydra's fillers (W5 contract 3), the same lines as the web (src/components/agent/words.ts FILLERS): said in Hydra's
// own voice when no answer has started within about 1.1 s or a tool starts; never the same twice in a row, never part
// of the answer (not stored, not shown), not when muted or once the answer is streaming.
export const FILLERS = ['Let me check.', 'One sec.', 'Let me see.', 'Checking that now.', 'Give me a second.', 'Let me look.', 'Hang on.', 'Just a moment.', 'Let me pull that up.'];
// Hydra's progress lines (owner: "it's still not saying phrases like "still checking" "almost there""): one each time
// about 5.5 s pass in a working turn with nothing new (voiceturn.mjs startProgress), never the same twice in a row. The web
// keeps the same list (src/components/agent/words.ts PROGRESS; docs/BRIDGE.md, Voice) so every surface says the same.
// Build 4 E4 (owner: "those phrases like "checking it now" "almost there" "looking at it now" ect every few seconds").
export const PROGRESS = ['Checking it now.', 'Looking at it now.', 'Almost there.', 'Still on it.', 'One more second.', 'Still checking.', 'Nearly there.', 'Still working on it.'];
/** A filler, never the one said last. */
export function pickFiller(last, list = FILLERS, random = Math.random) {
  const pool = list.filter((f) => f !== last);
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))] ?? list[0];
}
const PREWARM_MS = 20_000; // a socket opened ahead of a reply that nothing takes is closed after this
// VoiceStudio: how much of a reply is spoken, in characters (its text is always all shown). 0: no cap.
export const STUDIO_CAPS = { short: 160, medium: 320, full: 0 };
// VoiceStudio reaps its engine after ~5 minutes idle, so after a real reply a throwaway word goes out every 4 minutes,
// until 30 minutes pass with no real reply. Prewarm (talking or typing) pings only when the last request is older than 60 s.
const KEEP_WARM_MS = 4 * 60_000, KEEP_WARM_IDLE_MS = 30 * 60_000, STUDIO_QUIET_MS = 60_000;
const STUDIO_PING = 'Hm.';

// The beats shipped with the app (beats/make.mjs), next to this file or the bundle: (voice, model) → Map of phrase →
// { rate, pcm } (base64), or null for a voice or model not recorded. The free tier uses the S2.1 Pro takes.
export function bundledBeats(dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'beats')) {
  let index = null;
  try { index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')); } catch { return () => null; }
  const sets = new Map();
  return (voice, model) => {
    const k = `${voice}:${model === FREE_MODEL ? 's2.1-pro' : model}`, set = index.sets?.[k];
    if (!set) return null;
    if (!sets.has(k)) {
      let all = null;
      try { all = fs.readFileSync(path.join(dir, set.file)); } catch {}
      sets.set(k, all && new Map(Object.entries(set.beats).map(([phrase, [at, n]]) => [phrase, { rate: index.rate, pcm: all.subarray(at, at + n).toString('base64') }])));
    }
    return sets.get(k);
  };
}

// What the overlay says when a reply's voice fails (onProblem's argument): the service's own reason when there is one.
export const voiceWhy = (message) => String(message ?? '').replace(/^(Gemini|Fish Audio):\s*/, '').replace(/[.\s]+$/, '');
export function voiceProblemText(what, name) {
  if (what === 'key') return `My ${name} key isn't working, so replies are text for now.`;
  const why = typeof what === 'string' ? voiceWhy(what) : '';
  return why ? `My voice isn't working right now: ${why}. Replies are text for now.` : "My voice isn't working right now, so replies are text for now.";
}

// beatStore: { read(name), write(name, data) }, where beats made here are kept between runs (none: made again each run).
export function createSpeaker({ nameEchoRisk = null, emit, onProblem = () => {}, log = () => {}, FishVoiceImpl = FishVoice, account = fishAccount, providers = {}, beatPhrases = BEATS, bundled = bundledBeats(), beatStore = null, fillers = null, LocalVoiceImpl = StudioVoice, localStatus = studioStatus, prewarmMs = PREWARM_MS,
  keepWarmMs = KEEP_WARM_MS, keepWarmIdleMs = KEEP_WARM_IDLE_MS, studioQuietMs = STUDIO_QUIET_MS, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (h) => clearTimeout(h) }) {
  const all = { ...PROVIDERS, fish: { ...PROVIDERS.fish, Voice: FishVoiceImpl, account }, ...providers };
  let P = all.fish; // the service in use
  let playbackId = null;
  let key = null, voice = P.defaultVoice, pref = P.pick ?? P.models[0], model = pref, seq = 0, current = null, checking = null;
  // The pick and the cheaper ones after it (models run from priciest to free).
  const chain = () => P.models.slice(Math.max(0, P.models.indexOf(pref)));
  let beats = new Map(), recent = [], warming = null; // phrase → [base64 PCM], for the current key, voice and model
  let prewarmed = null; // Fish's socket opened ahead of a reply (prewarm), for the key, voice and model it was opened with
  // A random beat, not one of the last few: one that's already made if there is one, so it plays instantly.
  const shipped = () => bundled(voice, model);
  const ready = (p) => beats.has(p) || !!shipped()?.has(p);
  const pickBeat = () => {
    const fresh = beatPhrases.filter((p) => !recent.includes(p));
    const pool = [fresh.filter(ready), beatPhrases.filter(ready), fresh, beatPhrases].find((x) => x.length);
    const phrase = pool?.[Math.floor(Math.random() * pool.length)] ?? BEATS[0];
    recent = [...recent, phrase].slice(-Math.min(RECENT, Math.max(0, beatPhrases.length - 1)));
    return phrase;
  };

  // Make the beats once, one at a time (well under the services' concurrency limits), and keep them for next time.
  // Failures just leave a gap: that beat is then spoken live instead. Three in a row and it stops for now (no
  // credit, or too many requests): the next account check starts it again.
  function warm() {
    if (warming) return warming;
    const k = key, vo = voice, mo = model, p = P;
    const same = () => key === k && voice === vo && model === mo && P === p;
    const name = `${p.id}.${vo}.${mo}`.replace(/[^\w.-]/g, '_');
    const mine = warming = (async () => {
      if (p.warmDelay) await new Promise((r) => { setTimeout(r, p.warmDelay).unref?.(); });
      if (!same()) return;
      const kept = await Promise.resolve().then(() => beatStore?.read(name)).catch(() => null);
      if (!same()) return;
      for (const [phrase, pcm] of Object.entries(kept?.beats ?? {})) if (beatPhrases.includes(phrase) && typeof pcm === 'string' && !beats.has(phrase)) beats.set(phrase, [pcm]);
      let made = 0, failed = 0;
      for (const phrase of beatPhrases) {
        if (!same() || failed >= 3) break;
        if (beats.has(phrase) || bundled(vo, mo)?.has(phrase)) continue; // kept, or shipped with the app
        const chunks = await new Promise((done) => {
          const got = [];
          const v = new p.Voice({ key: k, voice: vo, model: mo, onAudio: (pcm) => got.push(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)), onEnd: () => done(got), onError: () => done(null) }).open();
          v.say(phrase); v.end();
        });
        if (!chunks?.length) { failed++; continue; }
        failed = 0;
        if (same()) { beats.set(phrase, [trimSilence(Buffer.concat(chunks), p.rate).toString('base64')]); made++; }
      }
      if (made && same()) await Promise.resolve().then(() => beatStore?.write(name, { rate: p.rate, beats: Object.fromEntries([...beats].map(([phrase, c]) => [phrase, c.join('')])) })).catch(() => {});
    })().finally(() => {
      if (warming !== mine) return; // the service was changed: its own key starts this again
      warming = null;
      if (key && !same()) warm(); // the key, voice or model changed meanwhile: make the new one's
    });
    return mine;
  }

  // Returns the account check: { ok, credit } or { ok: false, reason: 'key' | 'network' }.
  async function check() {
    if (!key) return { ok: false, reason: 'key' };
    if (checking) return checking;
    const p = P;
    const mine = checking = p.account(key).then((a) => {
      if (P !== p) return a; // the service was changed while this was out: its answer is about the old one
      // No credit: the free tier. Credit again: back to the best model, else keep the paid one that worked.
      if (a.ok) model = a.credit != null && a.credit <= 0.01 && p.freeModel ? p.freeModel : model === p.freeModel ? pref : model;
      log(`${p.id}_account`, { ok: a.ok, reason: a.reason, model });
      if (a.ok) warm();
      return a;
    }).finally(() => { if (checking === mine) checking = null; });
    return mine;
  }

  function stopAll(scope) {
    if (scope && scope.playback !== playbackId) return;
    playbackId = null;
    if (current) { current.abort(); current = null; }
    emit({ kind: 'speech', stop: true, ...scope });
  }
  const replyEmitter = (id, guideEpoch) => (msg) => emit({ kind: 'speech', id, ...msg, ...(guideEpoch ? { guideEpoch } : {}) });
  // An unlabelled source is conservative. Known providers supply the sounding sentence or segment.
  const echoFor = (text) => typeof text !== 'string' || nameEchoRisk?.(text) === true;
  const echoField = (risk) => nameEchoRisk ? { nameEcho: risk } : {};

  // VoiceStudio: on while picked (it needs no key); local is its last check ({ ok, reason, message, engine, voices, … }).
  let localOn = false, localVoice = null, local = null, studioMode = 'short';
  let lastReq = -Infinity, lastReply = -Infinity; // VoiceStudio: when its last request went out, and its last real reply
  let warmTimer = null, pinging = null; // the keep-warm schedule (null: off); the throwaway request in flight
  // Is VoiceStudio up, with a usable engine selected? Never throws; the answer is kept for the panel.
  async function checkLocal() {
    const s = await localStatus().catch((e) => ({ ok: false, reason: 'offline', message: e.message }));
    local = s;
    log('voicestudio_status', { ok: s.ok, reason: s.reason, engine: s.engine });
    return s;
  }
  // One throwaway request: a short word whose audio is thrown away and nothing is emitted. Best effort: it never
  // throws or logs, and it's skipped while a reply runs or another throwaway is still out.
  function ping() {
    if (pinging || current) return false;
    lastReq = now();
    let v = null;
    const done = () => { if (pinging === v) pinging = null; };
    try {
      v = new LocalVoiceImpl({ voice: localVoice, onAudio() {}, onEnd: done, onError: done });
      pinging = v;
      v.open?.(); v.say(STUDIO_PING); v.end();
    } catch { done(); }
    return true;
  }
  // Keep-warm: a real reply starts the schedule (never before the first one); each tick pings while there's no reply in
  // flight, and the schedule ends once 30 minutes have passed since the last real reply.
  function keepWarm() {
    if (!localOn) return;
    lastReply = now();
    if (warmTimer === null) armWarm();
  }
  function armWarm() {
    warmTimer = setTimer(warmTick, keepWarmMs);
    warmTimer?.unref?.();
  }
  function warmTick() {
    warmTimer = null;
    if (!localOn || now() - lastReply >= keepWarmIdleMs) return;
    if (!current) ping();
    armWarm();
  }
  // Ends the keep-warm schedule (the provider changed, or voice replies were turned off).
  function stopWarm() {
    if (warmTimer !== null) clearTimer(warmTimer);
    warmTimer = null;
  }
  // A reply in VoiceStudio: its socket opens now, one request per sentence, played as each streams in.
  let lastFiller = null;
  function startLocal(guideEpoch) {
    stopAll();
    lastReq = now(); keepWarm();
    const id = `s${++seq}`, said = [], kinds = [], t0 = Date.now();
    playbackId = id;
    const publish = replyEmitter(id, guideEpoch);
    let heard = false, done = false, v = null, filled = false, asks = 0, playing = null, passed = false; // the sentence whose audio is coming, and whether it is left out
    const finish = (whole = false) => {
      if (done) return;
      done = true;
      const chars = whole && heard ? said.join(' ').replace(/\[[^\]]*\]\s*/g, '').length : 0;
      publish({ end: true, ...(chars ? { chars } : {}) });
      if (current === me) current = null;
    };
    const me = {
      id,
      say(s) { if (done) return; said.push(s); if (String(s).replace(/\[[^\]]*\]/g, '').trim()) kinds.push(false); v.say(s); },
      // A filler (fillers given: Hydra's server voice), once, before anything of the answer.
      beat() {
        if (done || filled || said.length || heard || !fillers?.length) return false;
        filled = true;
        const made = fillers.filter((line) => LocalVoiceImpl.ready?.(line));
        lastFiller = pickFiller(lastFiller, made.length > 1 ? made : fillers);
        kinds.push(true);
        log('speech_beat', { id, ms: Date.now() - t0, filler: true });
        v.say(lastFiller);
        return true;
      },
      // A progress line or an ask said in the turn (voiceturn.mjs): allowed after the answer began, never once it ended.
      // An ask returns its mark, sent after the last audio of its sentence (VoiceStudio says when each one is done), so
      // the player reports when it has played it (voice_played); a progress line, true.
      progress(line, kind = 'progress') {
        if (done || !String(line ?? '').trim()) return false;
        if (kind === 'action' && kinds.length) return false;
        if (kind === 'action') filled = true;
        kinds.push(kind);
        log('speech_beat', { id, ms: Date.now() - t0, [kind]: true });
        if (kind !== 'ask') { v.say(line); return true; }
        const m = `${id}q${++asks}`;
        v.say(line, () => { if (!done) publish({ mark: m }); });
        return m;
      },
      /** Sound a live model made itself, in this reply's place in the player. */
      sound(pcm, rate) {
        if (done) return;
        if (!heard) { heard = true; log('speech_first_audio', { id, provider: 'live', ms: Date.now() - t0 }); }
        publish({ rate, pcm });
      },
      end() { if (!done) v.end(); },
      abort() { if (done) return; done = true; v?.abort(); if (current === me) current = null; },
    };
    v = new LocalVoiceImpl({
      voice: localVoice,
      onAudio: (pcm, rate, text, { more = false } = {}) => {
        if (done) return;
        if (!more) { playing = kinds.shift(); passed = playing === 'action' && (kinds.includes(false) || kinds.includes('ask')); }
        if (passed) return;
        const kind = playing;
        if (!heard) { heard = true; log('speech_first_audio', { id, provider: 'voicestudio', ms: Date.now() - t0 }); if (local && !local.ok) checkLocal(); } // working again: refresh the panel's status
        const filler = !!kind;
        publish({ rate, pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64'), ...echoField(echoFor(text)), ...(filler ? { filler: true } : {}) });
      },
      onEnd: () => finish(true),
      onError: (err) => {
        if (done) return;
        log('speech_error', { id, provider: 'voicestudio', heard: !!err.heard, reason: err.reason, message: err.message });
        if (err.reason) local = { ...(local ?? {}), ok: false, reason: err.reason, message: err.message };
        if (!heard) onProblem({ provider: 'voicestudio', reason: err.reason ?? 'error', message: err.message });
        finish();
      },
    });
    log('speech_start', { id, provider: 'voicestudio', voice: localVoice });
    v.open?.(); // opening costs a moment: do it while the model thinks
    current = me;
    return me;
  }

  // Fish only: open the socket now, while the user is still talking, so the reply's first sentence doesn't wait for
  // the connection (0.4-1.4 s). The socket has placeholder callbacks until start() takes it; one nothing takes is
  // closed after prewarmMs.
  function prewarm() {
    // VoiceStudio: its engine is woken with a throwaway word when the last request is old enough (and no reply runs).
    if (localOn) { if (!current && now() - lastReq > studioQuietMs) ping(); return; }
    if (!key || P.id !== 'fish') return;
    const w = prewarmed;
    if (w && w.key === key && w.voice === voice && w.model === model && w.p === P && w.v.state !== 'done') return;
    dropPrewarm();
    try {
      const v = new P.Voice({ key, voice, model, onAudio() {}, onEnd() {}, onError() {} }).open();
      const timer = setTimeout(dropPrewarm, prewarmMs);
      timer.unref?.();
      prewarmed = { key, voice, model, p: P, v, timer };
    } catch (e) { log('speech_prewarm_error', { message: e.message }); }
  }
  function dropPrewarm() {
    const w = prewarmed;
    if (!w) return;
    prewarmed = null;
    clearTimeout(w.timer);
    w.v.abort?.();
  }
  // The warm socket for a reply on model m, if it still matches the key, voice and model; otherwise it's closed.
  function takePrewarm(m) {
    const w = prewarmed;
    if (!w) return null;
    prewarmed = null;
    clearTimeout(w.timer);
    if (w.key !== key || w.voice !== voice || w.model !== m || w.p !== P || w.v.state === 'done') { w.v.abort?.(); return null; }
    return w.v;
  }

  /** A new reply's voice, its socket opening now. say(sentence) as they come, then end(). */
  function start({ guideEpoch } = {}) {
    if (localOn) return startLocal(guideEpoch);
    if (!key) return null;
    stopAll();
    const id = `s${++seq}`, said = [];
    playbackId = id;
    const publish = replyEmitter(id, guideEpoch);
    let ended = false, heard = false, done = false, beat = false, t0 = Date.now(), asks = 0;
    // The face follows the voice: a sentence whose feeling differs from the last one's (speech.mjs cueFeel) is marked
    // with where it starts, in characters spoken so far (cues left out); the overlay times it by the audio played.
    let spoken = 0, feel = null;
    const mark = (s) => {
      const f = cueFeel(s);
      if (f !== feel) { feel = f; publish({ feel: f, at: spoken }); }
      spoken += s.replace(/\[[^\]]*\]\s*/g, '').length + 1;
    };
    const play = (rate, pcm, risk) => publish({ rate, pcm, ...echoField(risk) });
    // The reply's sockets, oldest first. An ask's question ends the socket that says it (sealed), so that socket's end
    // is exactly when all of the question's audio has come: its mark ({ kind: 'speech', id, mark }) follows its last
    // chunk, and the player reports when it has played it (voice_played). The reply goes on in a new socket, whose
    // audio waits (held) until the older ones have ended, so it plays in the order said. Each: { v, said (for a
    // retry), held, tries, heard, sealed, over, mark }.
    const segs = [];
    const seg = () => segs.at(-1);
    const out = (s, rate, pcm, risk) => { if (segs[0] === s) play(rate, pcm, risk); else s.held.push([rate, pcm, risk]); };
    const over = (s) => {
      s.over = true;
      while (segs[0]?.over) {
        const o = segs.shift();
        if (o.mark) publish({ mark: o.mark });
        if (!segs.length) return finish(true);
        for (const [r, p, risk] of segs[0].held.splice(0)) play(r, p, risk);
      }
    };
    // Fish sends unlabelled PCM on a continuous socket. Group text with the same risk on one socket so a queued
    // name cannot change an earlier chunk's label, and an unrelated later chunk has its own playback range.
    const segmentFor = (text) => {
      const prev = seg();
      if (!nameEchoRisk || P.id !== 'fish') return prev;
      const risk = echoFor(text);
      if (!prev.said.length || prev.echoRisk === risk) { prev.echoRisk = risk; return prev; }
      const next = { said: [], held: [], tries: 0, echoRisk: risk };
      prev.sealed = true;
      connect(next, model, true);
      prev.v.end();
      return next;
    };
    const me = {
      id,
      say(t) {
        if (done) return;
        mark(t); said.push(t);
        const s = segmentFor(t);
        s.said.push(t); s.v.say(t);
      },
      /** Something slow is starting: a short beat, unless it's already said something. */
      beat() {
        if (done || beat || said.length || heard) return false;
        beat = true;
        const phrase = pickBeat(), shippedBeat = shipped()?.get(phrase), chunks = beats.get(phrase);
        if (!shippedBeat && !chunks) { me.say(phrase); return true; }
        log('speech_beat', { id, ms: Date.now() - t0 });
        const risk = echoFor(phrase);
        spoken += phrase.length + 1; // played ahead of the reply, so the feelings after it start later
        if (shippedBeat) out(seg(), shippedBeat.rate, shippedBeat.pcm, risk);
        else for (const pcm of chunks) out(seg(), P.play ?? P.rate, pcm, risk);
        return true;
      },
      // A progress line or an ask said in the turn (voiceturn.mjs): allowed after the answer began, never once it ended.
      // An ask returns its mark (the socket that said it is sealed); a progress line, true.
      // ponytail: its audio counts as answer audio in the heard track; a filler flag per chunk would make that exact.
      progress(line, kind = 'progress') {
        if (done || ended || !String(line ?? '').trim()) return false;
        log('speech_beat', { id, ms: Date.now() - t0, [kind]: true });
        const s = segmentFor(line);
        mark(line); s.said.push(line); s.v.say(line);
        if (kind !== 'ask') return true;
        s.mark = `${id}q${++asks}`; s.sealed = true; s.v.end();
        connect({ said: [], held: [], tries: 0 }, model, true);
        return s.mark;
      },
      end() { if (done || ended) return; ended = true; const s = seg(); s.sealed = true; s.v.end(); },
      abort() { if (done) return; done = true; for (const s of segs) s.v?.abort(); if (current === me) current = null; },
    };
    // A reply that played to its end also says how much it said (without the voice cues), so the overlay can learn
    // how fast the voice talks and pace drawings to it.
    const finish = (whole = false) => {
      if (done) return;
      done = true;
      for (const s of segs) s.v?.abort();
      const chars = whole && heard ? said.join(' ').replace(/\[[^\]]*\]\s*/g, '').length : 0;
      publish({ end: true, ...(chars ? { chars } : {}) });
      if (current === me) current = null;
    };
    // lazy: a socket for after an ask opens with its first sentence (it may wait a minute for the answer).
    const connect = (s, m, lazy = false) => {
      s.tries++;
      const cbs = {
        onAudio: (pcm, _rate, text) => {
          if (done) return;
          s.heard = true;
          if (!heard) { heard = true; if (m !== model) model = m; log('speech_first_audio', { id, model: m, ms: Date.now() - t0 }); }
          out(s, P.play ?? P.rate, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64'), s.echoRisk ?? echoFor(text));
        },
        onEnd: () => { if (!done) over(s); },
        onError: async (err) => {
          if (done) return;
          log('speech_error', { id, model: m, heard: err.heard, message: err.message });
          if (!err.heard && !s.heard) {
            // Is it the key? Asked whether or not there's another model to try (Gemini has just the one).
            const a = await check();
            if (done) return;
            if (!a.ok && a.reason === 'key') { onProblem('key'); return finish(); }
            if (s.tries < chain().length) {
              // Retry: the free tier when there's no credit, else the next model down (the free one again once at the bottom).
              const c = chain();
              const next = a.ok && P.freeModel && model === P.freeModel ? P.freeModel : c[Math.min(c.indexOf(m) + 1, c.length - 1)];
              connect(s, next);
              for (const t of s.said) s.v.say(t);
              if (s.sealed) s.v.end();
              return;
            }
            onProblem(err.message);
          }
          finish();
        },
      };
      // The first try takes the socket opened ahead of the reply, if it's still the one this reply needs.
      const warm = s.tries === 1 && !segs.length ? takePrewarm(m) : null;
      if (!segs.includes(s)) segs.push(s);
      if (warm?.rebind(cbs)) s.v = warm;
      else { warm?.abort?.(); s.v = new P.Voice({ key, voice, model: m, ...cbs }); if (!lazy) s.v.open(); }
    };
    log('speech_start', { id, model });
    connect({ said: [], held: [], tries: 0 }, model);
    current = me;
    return me;
  }

  return {
    get playbackId() { return playbackId; },
    get synthesizing() { return current !== null; },
    setKey(k) { if (localOn) return; if ((k || null) !== key) { beats = new Map(); dropPrewarm(); if (!k) stopAll(); } key = k || null; if (key) check(); },
    // The user's pick. Beats are remade in it; with no credit it stays on the free tier until there is some.
    setModel(m) {
      if (!P.models.includes(m) || m === P.freeModel || m === pref) return;
      pref = m; beats = new Map();
      if (model !== P.freeModel) model = m;
      if (key) warm();
    },
    get pick() { return pref; },
    // One short line spoken with the key, voice and model now set, its audio thrown away: the account check only says
    // the key is real, not that the service will speak with it (Gemini refuses some regions; free allowances run out).
    // { ok: true } or { ok: false, status, message }.
    probe(text = 'Hi.') {
      if (localOn || !key) return Promise.resolve(localOn ? { ok: true } : { ok: false, status: null, message: 'no key' });
      return new Promise((done) => {
        const v = new P.Voice({ key, voice, model, onAudio: () => { v.abort(); done({ ok: true }); }, onEnd: () => done({ ok: true }), onError: (e) => done({ ok: false, status: e.status ?? null, message: e.message }) }).open();
        v.say(text); v.end();
      });
    },
    setVoice(v) { if ((v || P.defaultVoice) !== voice) beats = new Map(); voice = v || P.defaultVoice; if (key) warm(); },
    // Fish Audio, Gemini or VoiceStudio. Starts clean: the key, voice and model are the old service's, so set them again after.
    setProvider(id) {
      const p = all[id];
      dropPrewarm(); // a socket opened for the old service is never used for the new one
      if (id === 'voicestudio') {
        if (localOn) return;
        if (key) stopAll();
        localOn = true; key = null; checking = null; warming = null; beats = new Map();
        checkLocal();
        return;
      }
      if (!p || (p === P && !localOn)) return;
      stopWarm();
      if (key || localOn) stopAll(); // nothing can be playing without a key or VoiceStudio (and nothing is sent when the app is just starting)
      localOn = false; P = p; key = null; checking = null; warming = null; beats = new Map();
      voice = p.defaultVoice; pref = p.pick ?? p.models[0]; model = pref;
    },
    get provider() { return localOn ? 'voicestudio' : P.id; },
    // How the reply is cut for the SpeechText: VoiceStudio's first chunk is short and its spoken part is capped; others as before.
    // Fish starts on the first clause too: every say() ends in a flush, so that clause is synthesized at once.
    localOpts() { return localOn ? { early: true, cap: STUDIO_CAPS[studioMode] ?? 0 } : { early: P.id === 'fish', cap: 0 }; },
    // How much VoiceStudio speaks of a reply: 'short', 'medium' or 'full' (anything else is ignored).
    setStudioSpeak(m) { if (Object.hasOwn(STUDIO_CAPS, m)) studioMode = m; },
    get studioSpeak() { return studioMode; },
    stopWarm,
    // The VoiceStudio voice (a saved profile id; null: the engine's default voice).
    setLocalVoice(v) { localVoice = typeof v === 'string' && v ? v : null; },
    get localVoice() { return localVoice; },
    get local() { return local; },
    checkLocal,
    get ready() { return beats.size + beatPhrases.filter((p) => !beats.has(p) && shipped()?.has(p)).length; },
    get model() { return model; },
    get on() { return localOn || !!key; },
    check,
    start,
    prewarm,
    stop: stopAll,
  };
}
