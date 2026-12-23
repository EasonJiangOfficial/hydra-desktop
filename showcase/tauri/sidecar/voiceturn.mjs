// The voice side of a turn (W5 voice contract 2 and 3), out of sidekick.mjs so it is tested by behavior
// (test/voiceturn.test.mjs): what the owner really heard of a reply when he talked over it, the filler when no answer
// has started, and words added while Hydra thinks.
import { createHash } from 'node:crypto';
import { ADDED_PREFIX as INPUT_PREFIX } from './relayschema.mjs';
import { spokenText } from './sysvoice.mjs';
import { PROGRESS, pickFiller } from './speaker.mjs';
import { isRiskyClick, riskyWords } from './safety.mjs';
import { AMOUNT } from './hardlimits-core.mjs';

export const FILLER_MS = 1100;
// A progress line after this long with nothing new (no model text, no audio still playing): every 5 to 6 s (E4).
export const PROGRESS_MS = 5500;

// Freefall EarlyTranscriber.feed/take and session.listen, adapted to Apple's partial words.
// Reuse the first lookup only for an exact final. After an edit, wait Freefall's 250 ms quiet period before preparing again.
export function createEarlyFront({ read, prepare, signals, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const keyOf = (text) => createHash('sha256').update(text.trim()).digest('hex');
  let key = null, task = null, timer = null, heard = false, retired = false;
  const life = AbortSignal.any(signals);
  function discard() {
    clearTimer(timer);
    timer = null;
    task?.controller.abort();
    task = null;
    key = null;
  }
  function start(text) {
    clearTimer(timer);
    timer = null;
    if (task || retired || life.aborted || (heard && !key)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([life, controller.signal]);
    const p = (async () => {
      try { return await read(signal); }
      catch { return ''; }
    })();
    task = { at: now(), p, signal, controller, prepared: text && prepare?.(text, signal) };
  }
  return {
    feed(text) {
      heard = true;
      if (retired || life.aborted || typeof text !== 'string' || !text.trim() || voiceInstruction(text) === 'stop' ||
          isStandaloneApprovalAnswer(text)) return discard();
      const next = keyOf(text);
      if (next === key) return;
      const revised = !!task || timer !== null;
      discard();
      key = next;
      if (revised) timer = setTimer(() => start(text), 250);
      else start(text);
    },
    processing: start,
    take(text) {
      const result = task && !life.aborted && (!key || key === keyOf(text)) ? task : null;
      retired = true;
      if (result) task = null;
      discard();
      return result;
    },
    cancel() { retired = true; discard(); },
  };
}

/** One model run: internal retries are logged too, but only announced delays count toward the cap. */
export function retryGate({ capMs = 30_000 } = {}) {
  let total = 0, announced = false, reasonWords = '';
  return {
    on({ reason, delayMs, silent, advisedCapacity }) {
      if (silent === true) return 'log';
      reasonWords = reason === 'rate_limit' ? 'rate limit' : reason === 'overloaded' ? 'overloaded' : 'provider error';
      // The Responses SDK has already enforced its separate, single capacity retry budget.
      if (!advisedCapacity && Number.isFinite(delayMs) && delayMs > 0) total += delayMs;
      if (total >= capMs) return 'give_up';
      if (announced) return 'log';
      announced = true;
      return 'announce';
    },
    get reasonWords() { return reasonWords; },
    message(provider) { return `${provider} isn't answering right now (${reasonWords}). Try again in a minute, or pick another model.`; },
  };
}

// ponytail: a fixed speaking rate (characters a second) turns played time into heard text; per-sentence play reports
// from the voice helper would be exact.
export const CHARS_PER_SEC = 14;

/** How long a speech chunk ({ pcm: base64 16-bit mono, rate }) plays, in seconds. */
export const pcmSecs = (msg) => Buffer.byteLength(String(msg?.pcm ?? ''), 'base64') / 2 / (Number(msg?.rate) || 24_000);

/**
 * The reply being spoken. start(id) per reply; line(text) for each sentence handed to the voice (cue-tag-only lines
 * make no audio and are left out); audio(msg) for each speech chunk ({ id, pcm base64 16-bit, rate, filler });
 * finished() when the helper said it all; interrupted() at a barge-in: the whole sentences he heard, '' if none.
 */
export function createSpokenTrack({ now = Date.now, cps = CHARS_PER_SEC } = {}) {
  let cur = null, last = null;
  return {
    start(id) { cur = { id, said: [], playing: [], pausedAt: null, secs: 0, finished: false }; last = null; },
    /** Every line of the reply handed to the voice so far (the one interrupted() just ended, too): what Hydra's own
     *  voice could put back in the mic. */
    said() { return (cur ?? last)?.said.join(' ') ?? ''; },
    line(t) { if (cur && spokenText(t)) cur.said.push(spokenText(t)); },
    audio(msg) {
      if (!cur || msg?.id !== cur.id || !msg.pcm) return;
      const secs = pcmSecs(msg);
      const start = Math.max(cur.pausedAt ?? now(), cur.playing.at(-1)?.end ?? 0);
      cur.playing.push({ start, end: start + secs * 1000, offset: cur.secs * 1000, filler: msg.filler });
      if (!msg.filler) cur.secs += secs;
    },
    pause(on) {
      if (!cur || on === (cur.pausedAt !== null)) return;
      if (on) { cur.pausedAt = now(); return; }
      const gap = now() - cur.pausedAt;
      for (const item of cur.playing) {
        if (item.end > cur.pausedAt) { item.start += gap; item.end += gap; }
      }
      cur.pausedAt = null;
    },
    finished() { if (cur) cur.finished = true; },
    get id() { return cur?.id ?? null; },
    /** The answer's own audio is playing (a progress line does not count: filler is not the answer). */
    get playing() { return !!cur && !cur.finished && cur.secs > 0; },
    interrupted() {
      const s = cur;
      cur = null; last = s;
      if (!s || s.finished || !s.secs) return '';
      // OpenBot websocket.ts truncates at the active chunk's offset. Hydra's helper plays queued PCM in milliseconds.
      const time = s.pausedAt ?? now();
      const active = s.playing.find((item) => item.end > time);
      const heard = active ? Math.floor(active.offset + (active.filler ? 0 : Math.max(0, time - active.start))) / 1000 : s.secs;
      const out = [];
      let used = 0;
      for (const line of s.said) {
        used += line.length / cps;
        if (used > heard) break;
        out.push(line);
      }
      return out.join(' ').slice(0, 1000);
    },
  };
}

export function actionLine(name, fallback = false) {
  const inApp = typeof name === 'string' && name.startsWith('hydra_');
  return ACTION_LINES.get(name) ?? (inApp ? ACTION_LINES.get('hydra') : fallback ? ACTION_LINES.get('other') : null);
}

const ACTION_LINES = new Map([
  ['web_search', 'I’m searching the web.'],
  ['read_window', 'I’m checking the window.'],
  ['open', 'Okay, I’m opening it.'],
  ['youtube', 'I’m opening YouTube.'],
  ['youtube_search', 'I’m searching YouTube.'],
  ['type', 'I’m typing it in.'],
  ['scroll', 'I’m scrolling.'],
  ['click', 'I’m clicking it.'],
  ['manage_app', 'I’m checking the app.'],
  ['close', 'I’m closing the window.'],
  ['list_windows', 'I’m checking the open windows.'],
  ['take_screenshot', 'I’m checking the screen.'],
  ['see_photo', 'I’m looking at the image.'],
  ['web_fetch', 'I’m checking the page.'],
  ['list_files', 'I’m checking the folder.'],
  ['write_file', 'I’m preparing the file.'],
  ['draw', 'I’m lining that up.'],
  ['send_agent', 'I’m getting that task ready.'],
  ['remember_commitment', 'I’m getting the reminder ready.'],
  ['update_commitment', 'I’m checking the reminder.'],
  ['list_commitments', 'I’m checking your reminders.'],
  ['snooze_reminder', 'I’m checking the timing.'],
  ['schedule_job', 'I’m getting the schedule ready.'],
  ['update_job', 'I’m checking the schedule.'],
  ['list_jobs', 'I’m checking your scheduled tasks.'],
  ['start_focus', 'I’m getting focus mode ready.'],
  ['stop_focus', 'I’m checking focus mode.'],
  ['hydra_show', 'I’m finding that view.'],
  ['hydra', 'I’m working on that in Hydra.'],
  ['other', 'I’m on it.'],
  ['read_file', 'I’m checking the file.'],
  ['search_files', 'I’m looking through the files.'],
]);

/**
 * The opener and the progress lines of a spoken turn (owner: "it's still not saying phrases like "still checking"
 * "almost there""). The opener ("Let me check.", voice.beat()) after ms when nothing has come yet, as before; then each
 * time `every` passes with no new model text and no audio still playing while live(), one PROGRESS line
 * (voice.progress), never the same twice in a row, shown too (onLine). Nothing while muted() (the owner talking, the
 * voice muted) or waiting() (an Allow ask: the ask speaks instead). touch(secs) on each text delta (0) and each chunk of
 * audio (its length); stop() when the turn ends. pause() at the end of a model turn (its answer: nothing over it);
 * resume() when the run works on after it (a tool for an addition, a new turn of the same run), while live().
 */
export function startProgress({ voice, live, muted = () => false, waiting = () => false, onLine = () => {}, ms = FILLER_MS, every = PROGRESS_MS, lines = PROGRESS,
  random = Math.random, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  if (!voice) return { touch() {}, stop() {}, pause() {}, resume() {}, action() { return false; }, say() { return false; } };
  let lastAction = null, pendingAudio = false;
  let t = null, stopped = false, paused = false, opened = false, quietFrom = now(), last = null;
  const arm = (at) => { if (t) clearTimer(t); t = stopped || paused ? null : setTimer(fire, Math.max(0, at - now())); t?.unref?.(); };
  const stop = () => { stopped = true; if (t) clearTimer(t); t = null; };
  function fire() {
    t = null;
    if (stopped || paused) return;
    if (!live()) return stop();
    const due = quietFrom + (opened ? every : ms);
    if (now() < due) return arm(due); // audio queued since: it is still playing
    const hush = muted() || waiting();
    if (!opened) { opened = true; if (!hush) voice.beat(); }
    else if (!hush) {
      const line = pickFiller(last, lines, random);
      if (!voice.progress?.(line)) return stop();
      last = line; onLine(line);
    }
    quietFrom = now(); arm(quietFrom + every);
  }
  arm(quietFrom + ms);
  return {
    action(name, fallback = false) { return this.say(actionLine(name, fallback)); },
    say(line) {
      if (!line || stopped || paused || !live() || muted() || waiting() || pendingAudio || quietFrom > now() || line === lastAction) return false;
      if (!voice.progress?.(line, 'action')) return false;
      pendingAudio = true;
      lastAction = line;
      opened = true;
      quietFrom = now();
      arm(quietFrom + every);
      return true;
    },
    touch(secs = 0) {
      if (secs > 0) pendingAudio = false;
      if (stopped) return;
      opened = true; // something came: no opener after it
      quietFrom = Math.max(quietFrom, now()) + Math.max(0, secs) * 1000;
      arm(quietFrom + every);
    },
    stop,
    pause() { if (stopped) return; paused = true; if (t) clearTimer(t); t = null; },
    resume() {
      if (stopped || !paused || !live()) return;
      paused = false; opened = true;
      quietFrom = Math.max(quietFrom, now());
      arm(quietFrom + every);
    },
  };
}

/** What a wake does (build 4 E4; owner: "when I wake hydra up from sleep it should go into listenting for my commands").
 *  Every wake opens a take at once and says no greeting (it delayed the take, and the mic heard it): the wake chime
 *  and a silent take (via 'wake') for a clap, the orb, the web, the panel or the tray. A phrase wake's take is already
 *  open in the voice helper, with its own listen chime; a talk wake is a take. The orb's wake burst (overlay and web)
 *  is for a double clap or the key phrase. */
export function wakeActions(why) {
  const own = why === 'phrase' || why === 'talk';
  return { cue: !own, listen: !own, woke: why === 'clap' || why === 'phrase' };
}

/** The startup sound (owner, 2026-11-26: "there should be an audio when hydra starts up along with the loading
 *  animation"): asked for once, at the sidecar's start, with sound on and volume above zero. The app (main.rs) plays
 *  the bundled file itself, so it never waits for the voice helper, and keeps the once-per-launch latch. The message
 *  to send, or null. */
export function startupCue({ mac, sound, volume }) {
  if (!mac || !sound || !(volume > 0)) return null;
  return { type: 'cue', name: 'startup', v: Math.min(1, volume / 100) };
}

/** The soft pending sound (the voice helper's loop) and the orb's pending look (E4): a spoken turn at work, from its
 *  start until its answer is said (a tool after it starts again), never while the owner talks or a yes/no waits. */
/** A turn the owner started himself (typed, said, clicked): not a system turn (news from the agents, a reminder, a
 *  focus nudge: their text starts with "(") nor the get-to-know-you chat. Only his own turns get the pending sound and
 *  the progress lines: a sound with no trigger from him was "sounds play randomly". */
export const ownTurn = ({ submitted = true, news = null, intro = false }) => submitted && !news && !intro;
export const pendingWanted = ({ voice, busy, answerSaid, listening, asking }) => !!voice && !!busy && !answerSaid && !listening && !asking;

/** One phase for every orb. Checked top-down: the first match wins. An approval wait is asking, never working. */
export function phaseOf({ asleep = false, listening = false, asking = false, busy = false, answerSaid = false, playing = false } = {}) {
  if (asleep) return 'asleep';
  if (listening) return 'listening';
  if (asking) return 'asking';
  if (busy && !answerSaid) return 'working';
  if ((busy && answerSaid) || playing) return 'talking';
  return 'idle';
}

/** Whether a take that starts while Hydra works adds on (owner: "speech added while Hydra thinks is added onto the
 *  prompt, never cancelled"): every take, whatever opened it (the phrase, a clap, the talk keys, barge-in). */
export const whileBusy = ({ busy }) => (busy ? 'add_on' : 'new');

/** Build 4 C7 (owner: "the agent speaks and is interupted by my laptop fans or sounds not by my speach"): a take that
 *  starts over the last reply while it is still being said holds the reply ('hold'), it doesn't cut it; with no reply
 *  playing there is nothing to keep ('stop'). When the take ends, words keep the reply cut ('stop'); no words (a noise
 *  opened it) let it go on from where it was ('resume'), never silence. */
/** Second verify pass: only a take a noise could open holds the reply (via 'clap', or 'barge', the helper's check over
 *  Hydra's voice); one the owner opened on purpose (the talk keys, the orb, the phrase, auto-listen) cuts it as before,
 *  and a word-less one of those still says "I didn't hear anything". Words that are only Hydra's own (its voice left in
 *  the mic after echo cancellation: every word is in the reply, and none is a stop word) are 'echo': dropped, and the
 *  reply goes on. */
// A fan or a key can open the talk-over check. That take holds the reply until words confirm it.
// A double clap is the owner asking Hydra to stop. It cuts the reply.
export const NOISE_TAKES = new Set(['barge']);
export const overReply = ({ saying, voiceOn, via }) => (saying && voiceOn && NOISE_TAKES.has(via) ? 'hold' : 'stop');
/** Every line Hydra's voice was given lately, progress lines and questions included: what a microphone could hear back. */
export function createVoicedLines({ now = Date.now, keepMs = 60_000, most = 12 } = {}) {
  let lines = [];
  return {
    add(text) { if (typeof text === 'string' && text.trim() && lines.at(-1)?.text !== text) lines = [...lines.slice(1 - most), { text, at: now() }]; },
    said() { lines = lines.filter((line) => now() - line.at < keepMs); return lines.map((line) => line.text).join(' '); },
  };
}
/** Hydra's own voice back in the microphone: its words, in the order it said them. A bare yes or no after "yes or no" is
 *  the person's; one Hydra said in any other line ("Okay, I'm on it") could be either, so it is dropped. */
export function isEcho({ words, reply = '' }) {
  if (afterHeld({ words, reply }) !== 'echo') return false;
  const bare = spokenAnswer(words) !== null, said = wordsOf(bare ? reply.replace(/\byes or no\b/gi, ' ') : reply);
  let at = -1;
  return wordsOf(words).every((word) => (at = said.indexOf(word, at + 1)) >= 0);
}
const LISTENING = new Set(['mm', 'mhm', 'mmhm', 'uhhuh', 'hm', 'hmm', 'uh', 'huh', 'yeah', 'yep', 'ok', 'okay', 'right', 'wow', 'nice', 'cool', 'oh', 'ah', 'aha']);
/** "Mm-hm", "yeah" while Hydra talks: they are listening, and want to hear the rest. After a question it is an answer. */
export const justListening = (text, reply = '') => { const w = wordsOf(text); return w.length > 0 && w.length <= 3 && w.every((x) => LISTENING.has(x)) && !/\?\s*$/.test(reply); };
const STOP_WORDS = new Set(['stop', 'wait', 'pause', 'cancel', 'enough', 'quiet', 'hold', 'shush', 'nevermind']);
export const afterHeld = ({ words, reply = '' }) => {
  const w = wordsOf(words);
  if (!w.length) return 'resume';
  const said = new Set(wordsOf(reply));
  return said.size && !w.some((x) => STOP_WORDS.has(x)) && w.every((x) => said.has(x)) ? 'echo' : 'stop';
};

// ---- Allow asks in a voice turn (owner: "sometimes it cancels and doesnt warn me or do anything") ----
export const ASK_DEADLINE_MS = 60_000;
// A clear yes or no: every word from its side's words (fillers, the action's verb, the question's own words), one strong
// one among them (or a whole yes phrase: "do it", "go for it", "please do"), nothing from the other side.
const YES_STRONG = new Set(['yes', 'yeah', 'yea', 'yep', 'yup', 'sure', 'ok', 'okay', 'alright', 'allow', 'absolutely', 'definitely', 'course', 'ahead']);
const ACK = new Set(['ok', 'okay', 'alright']), THANKS = new Set(['thanks', 'thank', 'thx', 'cheers']);
const YES_PHRASES = new Set(['do it', 'go for it', 'please do', 'go on', 'yes please']);
const FILLER = ['it', 'please', 'hydra', 'um', 'uh', 'oh', 'well', 'that', 'thanks', 'thank', 'you', 'i', 'and', 'so', 'just', 'now', 'then', 'this', 'the', 'one'];
const YES_WORDS = new Set([...YES_STRONG, ...FILLER, 'go', 'do', 'of', 'fine', 'thing', 'for', 'right', 'all', 'can', 'may', 'am', 'that\'s', 'is', 'good']);
const NO_STRONG = new Set(['no', 'nope', 'nah', "don't", 'dont', 'not', 'skip', 'cancel', 'never', 'stop']);
const NO_WORDS = new Set([...NO_STRONG, ...FILLER, 'do', 'allow', 'mind', 'leave', 'way', 'need', 'want', 'to', 'need', 'actually']);
const VERBS = /^(open|search|fetch|bring|put|save|create|drop|change|forget|snooze|schedule|remove|replace|delete|list|install|quit|close|hide|minimize|run|read|send|type|move|copy|write|restore|overwrite|connect|start|use|remember)\b/i;
const VERB_WORDS = new Set(VERBS.source.slice(2, VERBS.source.indexOf(')')).split('|'));
const wordsOf = (t) => String(t ?? '').toLowerCase().replace(/[’]/g, "'").split(/[^\p{L}\p{N}']+/u).filter(Boolean);
/** A take's words as the answer to a waiting yes/no: 'yes', 'no', or null when they aren't a clear one (then they're
 *  words for the turn): "yeah, do it", "go ahead", "yes open it", "yes you can", "go for it", "no thanks", "don't allow
 *  it". question: the ask itself, whose words ("open", "ui.elevenlabs.io") may follow the yes or no. */
// Consent said with a negative word: "I don't mind" is a yes (a clear one: a thanks beside it never cancels it);
// "never mind" alone says nothing either way.
const CONSENT = [[/\b(?:don'?t|do not) mind\b/g, 'yes'], [/\bnever ?mind\b/g, '']];
const listed = (text) => text.split(/[|\n]/).map((phrase) => phrase.trim()).filter(Boolean);
// The only answers that approve a delete, a send, a post or a payment. `unsure` words open or quit an app, and are asked again for those.
const SAID_YES = {
  strong: listed(`yes|yeah|yea|yep|yup|sure|absolutely|definitely
    sí|si|claro|oui|ouais|ja|jawohl|klar|natürlich|sì|certo|sim|はい|네|예|응|是|是的|对|對|हाँ|हां|जी|जी हाँ|जी हां|نعم|أيوه|ايوه|أيوة|حاضر|כן|בטח
    да|конечно|oczywiście|jasne|evet|elbette|tabii|visst|javisst|zeker|jazeker`),
  weak: listed(`ok|okay|alright
    vale|d'accord|in ordnung|va bene|好|好的|可以|行|좋아|좋아요|그래|ठीक है|حسنا|حسنًا|تمام|موافق|בסדר|хорошо|ладно|dobrze|tamam|olur|okej|oké|baik|boleh`),
  phrase: listed(`proceed|please proceed|go ahead|please go ahead|go ahead and do it|do it|go for it|sounds good|of course|please do|i approve|approve|approved|confirm|confirmed|allow
    hazlo|claro que sí|por supuesto|dale|adelante|bien sûr|vas y|allez y|mach das|procedi|pode sim|claro que sim|com certeza|faça isso|お願い|お願いします|はいお願いします|いいよ|いいですよ|やって
    해줘|해주세요|네해줘|네해주세요|确认|確認|कर दो|אישור|תעשה את זה|да давай|zrób to|yap|gör det|doe maar|graag`),
  whole: listed(`yes do it now|yes right now|yes that's right|yes correct|yes you can|yes i'm sure|of course yes|okay yes|yes okay|please yes|uh yes|oh yes`),
  unsure: listed('ええ|うん|対|嗯|pode|fallo|ya|proszę bardzo|давай|tak|أجل'),
};
const POLITE = listed(`please|thanks|thank you|ma'am|sir|por favor|gracias|s'il te plaît|s'il vous plaît|merci|bitte|danke|per favore|grazie|obrigado|obrigada|कृपया|من فضلك|בבקשה
  пожалуйста|спасибо|proszę|dziękuję|lütfen|teşekkürler|tack|alsjeblieft|alstublieft|bedankt|dank je`);
const REFUSALS = new Set(`no not don't dont nope nah never stop cancel skip wait hold later but instead unless except only just
  non nein nicht nö não nao pero mais aber ma mas nur solo sólo seulement espera attends warte aspetta para stopp luego después später dopo depois plus sauf außer
  नहीं मत लेकिन रुको बाद لا كلا لكن انتظر لاحقا فقط לא אבל חכה רק нет не но стой подожди потом только nie ale czekaj później tylko hayır ama dur bekle sonra sadece nej inte men vänta senare bara nee niet wacht alleen stoppen`.split(/\s+/));
const REFUSED_JOINED = /不|别|別|但|等|只|先|いいえ|いや|だめ|ダメ|待|でも|けど|後|아니|안돼|잠깐|나중|근데|지만/u;
const answerWords = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}\p{M}\p{N}']+/gu)?.join(' ') ?? '';
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const together = (said) => unspaced.test(said) ? said.replace(/ /g, '') : said;
const anyOf = (phrases) => `(?:${phrases.map(answerWords).sort((a, b) => b.length - a.length).join('|')})`;
const [STRONG, WEAK, PHRASE, ANY_POLITE] = [SAID_YES.strong, SAID_YES.weak, SAID_YES.phrase, POLITE].map(anyOf);
const PLAIN_YES = new RegExp(`^(?:${STRONG}(?: ${STRONG})*(?: ${ANY_POLITE})?|(?:${STRONG} )*${PHRASE}(?: ${ANY_POLITE})?|${WEAK}(?: ${PHRASE}(?: ${ANY_POLITE})?)?)$`, 'u');
const YES_JOINED = new Set([...SAID_YES.strong, ...SAID_YES.weak, ...SAID_YES.phrase].filter((phrase) => unspaced.test(phrase)));
const LANGUAGE_YES = new Set(Object.values(SAID_YES).flat().filter((phrase) => !/^(?:yes|yeah|yea|yep|yup|sure|absolutely|definitely|ok|okay|alright|please|go|do|sounds|of|i|approve|approved|confirm|confirmed|allow|uh|oh)(?: |$)/.test(phrase)));
const LANGUAGE_NO = new Set(listed(`no|non|nein|nö|não|nao|cancelar|annule|abbrechen|annulla|cancela|no lo hagas|ne le fais pas|mach das nicht|non farlo|não faça isso|いいえ|いや|だめ|ダメ|やめて|キャンセル|아니|아니요|아니오|안돼|안돼요|취소|不|不是|不要|不行|不用|不可以|取消|नहीं|जी नहीं|मत करो|रद्द करो|لا|كلا|إلغاء|לא|ביטול
  нет|не надо|отмена|nie|nie rób tego|anuluj|hayır|yapma|iptal|nej|gör det inte|avbryt|nee|niet doen|annuleren`));
function otherLanguageAnswer(text) {
  const words = answerWords(text).split(' '), said = together(words.join(' ').replace(new RegExp(` ${ANY_POLITE}$`, 'u'), ''));
  const once = words.length > 1 && words.every((word) => word === words[0]) ? words[0] : said;
  return LANGUAGE_YES.has(once) ? 'yes' : LANGUAGE_NO.has(once) ? 'no' : null;
}

const OWN_VERB = /^(?:can i |ok to )?(delete|send|post|pay|buy|transfer|publish|empty)(?: |$)/;
/** The verb of the one risky thing asked about, or null when there is more than one. */
function ownVerb(question) {
  const named = [...question.matchAll(/(?:click|press|choose) "([^"\n]+)"/gi)].map((match) => match[1]);
  if (!named.length) {
    const [, call] = /^[^:;?\n]+: ([^:;?\n{]+)/.exec(question) ?? [], first = answerWords((call ?? question.split(/[?:\n]/)[0]).replace(/_/g, ' '));
    if (/ (?:and|then|or) /.test(first)) return null;
    return first.match(/\b(?:delete|send|post|pay|buy|transfer|publish|empty)\b/g)?.length === 1 ? OWN_VERB.exec(first)?.[1] : null;
  }
  const risky = named.filter(isRiskyClick), notes = question.split('\n\n').slice(1).join('\n').split('\n').filter(Boolean);
  if (risky.length !== 1 || notes.some((note) => !note.includes(`"${risky[0]}"`) && !/^Pays /.test(note))) return null;
  return OWN_VERB.exec(answerWords(risky[0]))?.[1];
}
function plainYes(text, question) {
  if (/[?？؟]\s*$/.test(String(text ?? ''))) return false;
  const said = answerWords(text).replace(/^(?:hey )?hydra | hydra$/g, ''), joined = together(said);
  if (said.split(' ').some((word) => REFUSALS.has(word)) || unspaced.test(said) && REFUSED_JOINED.test(joined)) return false;
  if (/\b(confirm|approv|allow)/.test(said) && answerWords(question).includes(/\b(confirm|approv|allow)/.exec(said)[1])) return false;
  if (/(?:^| )ja ja(?: |$)/.test(said)) return false;
  if (PLAIN_YES.test(said) || SAID_YES.whole.includes(said) || YES_JOINED.has(joined)) return true;
  const verb = ownVerb(question);
  return !!verb && new RegExp(`^(?:${STRONG} )*(?:please )?${verb} it(?: ${ANY_POLITE})?$`, 'u').test(said);
}
const LIGHT_ASK = /^(?:can i )?(?:open|quit|close|hide|minimize|search|read|fetch|bring|start|use|list|connect|remember|create|save)\b[^\n]*$/i;
const COSTS = new RegExp(`${AMOUNT}|unsaved|lose`, 'i');
/** Opening, closing or reading something, with no money, deletion or sending in it: naming the action back approves it. */
const lightAsk = (question) => LIGHT_ASK.test(question.trim()) && !riskyWords(question.replace(/\bquit\b/gi, '')) && !COSTS.test(question);

export function spokenAnswer(text, question = '') {
  const light = !question || lightAsk(question), other = otherLanguageAnswer(text);
  if (!light && plainYes(text, question)) return 'yes';
  if (other && (light || other === 'no')) return other;
  let t = String(text ?? '').toLowerCase().replace(/[’]/g, "'");
  for (const [re, to] of CONSENT) t = t.replace(re, to);
  const w = wordsOf(t);
  if (!w.length || w.length > 8) return null;
  const obj = new Set(wordsOf(question).filter((x) => !YES_STRONG.has(x) && !NO_STRONG.has(x)));
  const fits = (set) => w.every((x) => set.has(x) || VERB_WORDS.has(x) || obj.has(x));
  const no = w.some((x) => NO_STRONG.has(x)) && fits(NO_WORDS);
  if (!light) return no && !/[?？؟]\s*$/.test(t) ? 'no' : null;
  const said = ` ${w.join(' ')} `;
  // An acknowledgement ("okay thanks", "ok, thank you hydra") answers nothing: only a yes word beyond ok/okay/alright,
  // or a yes phrase anywhere ("okay thanks, do it"), says yes next to a thanks. Asked to open or quit something, the
  // question's own verb with "it" or its target is a yes phrase too ("quit it", "quit safari" to "Can I quit Safari?").
  const thanked = w.some((x) => THANKS.has(x));
  const verb = wordsOf(question).find((x) => VERB_WORDS.has(x));
  const phrases = [...YES_PHRASES, ...(verb ? ['it', 'that', 'them', ...obj].filter((o) => o !== verb).map((o) => `${verb} ${o}`) : [])];
  const yes = (w.some((x) => YES_STRONG.has(x) && !(thanked && ACK.has(x))) || phrases.some((p) => said.includes(` ${p} `))) && fits(YES_WORDS);
  return yes && !no ? 'yes' : no && !yes ? 'no' : null;
}

const HEDGED_YES = /(?:^| )(?:correct|yes|yeah|yea|yep|yup|sure|ok|okay|alright|absolutely|definitely|confirm|approve|allow|fine|good|right|go ahead|do it|of course|go for it)(?: |$)/;
const hedgedElsewhere = (text) => {
  const said = answerWords(text), joined = together(said);
  if (unspaced.test(said)) return joined.length <= 6 && [...LANGUAGE_YES].some((phrase) => unspaced.test(phrase) && joined.startsWith(phrase));
  return said.split(' ').length <= 4 && [...LANGUAGE_YES].some((phrase) => `${said} `.startsWith(`${phrase} `));
};
/** Words that sound like an answer but are not a plain yes or no ("yes just this one", "is that okay", "delete it"):
 *  the question is asked again, and they are no new request. */
export function onlyRepeatsAsk(text, question = '') {
  const w = wordsOf(text), asked = new Set(wordsOf(question));
  if (!question || !w.length || w.length > 8 || spokenAnswer(text, question) !== null) return false;
  if (!lightAsk(question) && (HEDGED_YES.test(w.join(' ')) || hedgedElsewhere(text))) return true;
  return !w.some((x) => NO_STRONG.has(x)) &&
    w.every((x) => asked.has(x) || YES_WORDS.has(x) || VERB_WORDS.has(x) || ['them', 'those', 'these', 'should', 'could', 'we', 'click', 'post', 'pay', 'buy', 'to'].includes(x));
}

const APPROVAL_ONLY = new Set(['approve', 'approved', 'confirm', 'decline', 'declined', 'do not']);

/** A standalone answer without an action to perform. A yes/no lead-in to a command remains a request. */
export function isStandaloneApprovalAnswer(text) {
  const words = wordsOf(String(text ?? '').normalize('NFKC'));
  const phrase = words.join(' ');
  if (APPROVAL_ONLY.has(phrase) || YES_PHRASES.has(phrase)) return true;
  return !ACK.has(phrase) && !words.some((word) => VERB_WORDS.has(word)) && spokenAnswer(phrase) !== null;
}
/** The one word that works at once and offline. A model hears everything else. */
const STOP_SAID = /^(?:(?:hey )?hydra )?(?:please )?(?:stop(?: now| everything)?|para|detente|alto|arrête|stopp|halt|ferma|fermati|pare|ストップ|止まって|停|停止|멈춰|रुको|توقف|עצור|стоп|zatrzymaj|dur|stanna)(?: please)?$/u;
export function voiceInstruction(text, asked = false, interrupting = false) {
  const words = wordsOf(String(text ?? '').normalize('NFKC')).join(' ');
  if (STOP_SAID.test(words)) return 'stop';
  if (asked) return 'answer';
  if (interrupting && words && !/^(?:and|also|plus|as well as) /.test(words)) return 'redirect';
  return 'add';
}

// Adapted from OpenBot session.ts and agent-bridge.ts. Hold the action through recognition and recheck its owner at dispatch.
export function createVoiceFloor() {
  let listening = null;
  return {
    speaking(on) {
      if (on) listening ??= Promise.withResolvers();
      else { listening?.resolve(); listening = null; }
    },
    tools(items) {
      return items.map((tool) => typeof tool.execute !== 'function' ? tool : {
        ...tool,
        execute: (args, ctx) => this.dispatch(ctx.signal, () => tool.execute(args, ctx)),
      });
    },
    async connector(authorize, name, input, signal) {
      try {
        return await this.dispatch(signal, () => authorize(name, input, signal));
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      }
    },
    async dispatch(signal, send) {
      signal.throwIfAborted();
      while (listening) {
        const cancel = Promise.withResolvers();
        const aborted = () => cancel.reject(signal.reason);
        signal.addEventListener('abort', aborted, { once: true });
        try { await Promise.race([listening.promise, cancel.promise]); }
        finally { signal.removeEventListener('abort', aborted); }
        signal.throwIfAborted();
      }
      const answer = await send();
      signal.throwIfAborted();
      return answer;
    },
  };
}

const short = (q) => String(q ?? '').trim().replace(/\bhttps?:\/\//g, '').replace(/\/(?=[?\s]|$)/g, '');
const TARGET_WORDS = { '_': 'underscore', '#': 'hash', '*': 'asterisk', '`': 'backtick', '[': 'left bracket', ']': 'right bracket', '>': 'greater than', '<': 'less than' };
const sayTarget = (text) => text.replace(/[_#*`\[\]<>]/g, (mark) => ` ${TARGET_WORDS[mark]} `).replace(/ +/g, ' ').trim();
const encodedTarget = /%[0-9a-f]{2}|[\x00-\x1f\x7f]/i;

function targetSpeech({ action, kind, target, app, review }) {
  const where = app && !encodedTarget.test(app) ? ` in ${sayTarget(app)}` : '';
  const visual = (question, detail) => ({
    line: `${question} Review the ${detail} and choose Allow on screen.`,
    visual: true,
  });
  let label = target;
  if (kind === 'link') {
    let url;
    try { url = new URL(target); } catch { return visual('Can I open this link?', 'full address'); }
    if (url.protocol === 'mailto:') return visual(`Can I open this email draft${where}?`, 'recipient and full link');
    const host = url.host ? ` on ${sayTarget(url.host)}` : '';
    if (!/^https?:$/.test(url.protocol) || url.search || url.hash || url.username || url.password || encodedTarget.test(target) || encodedTarget.test(url.pathname)) {
      return visual(`Can I open this link${host}${where}?`, 'full address');
    }
    label = url.protocol === 'http:' ? `the H T T P address ${short(target)}` : short(target);
  }
  if (encodedTarget.test(label) || (app && !where)) return visual(`Can I ${action} this item${where}?`, kind === 'path' ? 'full path' : 'full details');
  const question = `Can I ${action} ${sayTarget(label)}${where}?`;
  if (question.length > 900) return visual(`Can I ${action} this item${where}?`, 'full details');
  if (review) return visual(question, 'full details');
  return { line: `${question} Say yes or no.`, visual: false };
}

// Some confirmations are only complete on screen. A preview of an address or a list of pages cannot authorize it by voice.
function speechQuestion(q, approvalTarget) {
  if (approvalTarget) return targetSpeech(approvalTarget);
  const lines = short(q).split('\n');
  const first = (lines[0] ?? '').trim(), more = lines.slice(1).some((line) => line.trim());
  const steps = /^In (.+), every step I'd take:$/.exec(first);
  if (steps) return { line: `Can I act in ${steps[1]}? The steps are on the screen. Say yes or no.`, visual: false };
  if (/^Fetch these pages:$/i.test(first) && more) {
    return { line: 'Can I fetch these pages? Review the full details and confirm on screen.', visual: true };
  }
  if (!first || first.length > 140) {
    return { line: 'Can I go ahead? Review the full details and confirm on screen.', visual: true };
  }
  const label = first.replace(/[:.]$/, '');
  const line = /^(?:open|create|overwrite)\b/i.test(label) ? sayTarget(label) : label;
  const asked = VERBS.test(line) ? `Can I ${line[0].toLowerCase()}${line.slice(1)}` : line;
  return { line: `${asked}${/\?$/.test(asked) ? '' : asked.includes('? ') ? '.' : '?'}${more ? ' The details are on the screen.' : ''} Say yes or no.`, visual: false };
}

/** Say the action and target when they fit. Complex destinations use the full visual confirmation instead. */
export function spokenQuestion(question, approvalTarget) { return speechQuestion(question, approvalTarget).line; }
const ING = { open: 'opening it', search: 'the search', fetch: 'fetching it', bring: 'bringing it forward', save: 'saving it', drop: 'dropping it', change: 'the change',
  forget: 'forgetting it', snooze: 'the snooze', schedule: 'scheduling it', remove: 'removing it', replace: 'replacing it', delete: 'deleting it', install: 'installing it',
  quit: 'quitting it', close: 'closing it', hide: 'hiding it', minimize: 'minimizing it', read: 'reading it', send: 'sending it', write: 'writing it', restore: 'restoring it' };
/** Said when a yes/no ask runs out: "I didn't hear a yes, so I skipped opening it." */
export function skippedLine(q) {
  const verb = VERBS.exec(short(q))?.[1]?.toLowerCase();
  return `I didn't hear a yes, so I skipped ${ING[verb] ?? 'that'}.`;
}
/**
 * One local ask's life (sidekick showAsk, the one function every local ask passes through): logged when shown ('ask')
 * and when done ('ask_done': yes, no, typed, cancelled or expired, never the typed words), a yes/no one said aloud in a
 * voice turn (voice.progress), and a yes/no one given up after deadlineMs: said ("I didn't hear a yes…") in a voice
 * turn, closed on screen (close()), and answered null (a no), so the turn never waits in silence. deadlineMs 0: none.
 */
export function trackAsk({ id, route, question, approvalTarget, choices = false, voice = null, deadlineMs = ASK_DEADLINE_MS, log = () => {}, resolve, close = () => {},
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const t0 = now();
  // Said aloud only when the voice took the question (it refuses once the turn's voice ended): an ask never said is
  // never answered by a spoken word, nor expires aloud. The voice gives back the question's mark, which the player
  // reports (played) once it has really played all of it: never a guess from its length.
  // For a link or path that cannot be said in full, play the instruction without an ask mark.
  // The full prompt and the Allow button stay on screen, and a spoken yes cannot answer it.
  const speech = choices ? speechQuestion(question, approvalTarget) : null;
  const said = speech && voice ? voice.progress?.(speech.line, speech.visual ? 'progress' : 'ask') : null;
  let mark = !speech?.visual && typeof said === 'string' && said ? said : null;
  let voiced = !!mark, open = true, timer = null, playedAt = null, again = false;
  log('ask', { id, route, ...(choices ? { yesno: true } : {}), ...(said ? { spoken: true } : {}) });
  const done = (answer, how, by) => {
    if (!open) return false;
    open = false;
    if (timer) clearTimer(timer);
    log('ask_done', { id, route, answer: how, ms: now() - t0, ...(by ? { by } : {}) });
    resolve(answer, by);
    return true;
  };
  if (choices && deadlineMs > 0) {
    // The line that says so is a plain one: nothing waits on its audio.
    timer = setTimer(() => { if (!open) return; if (voiced) voice?.progress?.(skippedLine(question)); close(); done(null, 'expired'); }, deadlineMs);
    timer?.unref?.();
  }
  return {
    get open() { return open; },
    get voiced() { return voiced; },
    /** When it was shown. */
    at: t0,
    question,
    /** The question's mark, as the voice's player reports it (voice_played), or null when it wasn't said. */
    get mark() { return mark; },
    /** Says "Yes or no?" once. The question stays open and is heard again when that has played. */
    askAgain() {
      if (!open || !voiced || again) return false;
      again = true;
      if (!voice) { playedAt = now(); return true; }
      const next = voice.progress?.('Yes or no?', 'ask');
      if (typeof next !== 'string' || !next) return false;
      mark = next; playedAt = null;
      return true;
    },
    /** The player played all of the question (its mark came back) at `at`. */
    played(at = now()) { if (open && voiced && playedAt == null) playedAt = at; },
    /** Muted: the question on the screen is the question, so a spoken yes or no counts from now. */
    shown(at = now()) { if (!open || !speech || speech.visual || playedAt != null) return false; voiced = true; mark = null; playedAt = at; voice = null; return true; },
    /** When its question finished playing (null while it hasn't): only a take that started after it answers it by
     *  voice (askForTake), and the ask's own take opens then. */
    get heardAt() { return voiced ? playedAt : null; },
    /** The turn's voice ended: no spoken answer, nothing said at its expiry. */
    unvoice() { voiced = false; },
    /** text: what the screen sent ('yes' for the first choice, null for the rest or a cancel); by: 'voice' when said. */
    answer(text, by) { if (speech?.visual && by === 'voice') return false; return done(text, choices ? (text === 'yes' ? 'yes' : 'no') : text == null ? 'cancelled' : 'typed', by); },
    cancel() { return done(null, 'cancelled'); },
  };
}

function canAnswerVoiceAsk(w, takeAt) {
  const from = w?.a?.heardAt;
  return Number.isFinite(takeAt) && w?.a?.voiced && w.a.open && Number.isFinite(from) && takeAt >= from;
}

/** Bind only the sole voiced approval the take could have heard when capture started. */
export function bindAskForTake(asks, takeAt) {
  let bound = null;
  for (const [id, w] of asks) {
    if (!canAnswerVoiceAsk(w, takeAt)) continue;
    if (bound) return null;
    bound = { id, w };
  }
  return bound;
}

/** The helper receives a new opaque token each time the exposed native approval changes. */
export function createVoiceApprovalScope({ token, send }) {
  let current = null;
  return {
    update(binding) {
      if (binding?.w === current?.binding.w && binding?.id === current?.binding.id) return;
      current = binding ? { token: token(), binding } : null;
      send(current?.token ?? null);
    },
    read(ack) { return ack && ack === current?.token ? current.binding : null; },
    resend() { send(current?.token ?? null); },
  };
}

/** A final voice answer can only apply to the same still-open approval, including across reused IDs. */
export function askForTake(asks, { text, takeAt, binding = bindAskForTake(asks, takeAt) }) {
  if (!binding) return null;
  const { id, w } = binding;
  const current = typeof asks.get === 'function' ? asks.get(id) : new Map(asks).get(id);
  if (current !== w || !canAnswerVoiceAsk(w, takeAt)) return null;
  const said = spokenAnswer(text, w.a.question);
  return said ? { id, w, said } : null;
}

/** The open question a take only repeated back, so it is asked again instead of approved or added to the request. */
export function repeatedAsk(asks, { text, takeAt, binding = bindAskForTake(asks, takeAt) }) {
  return binding && asks.get(binding.id) === binding.w && canAnswerVoiceAsk(binding.w, takeAt) && onlyRepeatsAsk(text, binding.w.a.question) ? binding.w : null;
}

/** One short sentence for a tool or task that timed out or failed. A bare timeout is "That timed out.";
 *  anything else is the error text already in hand, cut to its first sentence. */
export function failLine(result) {
  const raw = String(result ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return 'That failed.';
  if (/^(?:timed out|ETIMEDOUT|TimeoutError|The operation was aborted due to timeout)\.?$/i.test(raw)) return 'That timed out.';
  let line = raw.split(/(?<=[.!?])\s/)[0].trim();
  if (line.length > 160) line = `${line.slice(0, 157).trimEnd()}…`;
  if (!/[.!?…]$/.test(line)) line += '.';
  return line;
}

/** A failed or timed-out tool: stop the "still working" lines and say why. Progress stays stopped until
 *  later work calls resume(). A success does nothing. */
export function noteToolFailure({ isError = false, result = '', progress = null, say = null } = {}) {
  if (!isError) return null;
  progress?.pause?.();
  const line = failLine(result);
  say?.(line);
  return line;
}

/**
 * Why a turn ended without an answer, in one short line (owner: every turn that ends without an answer says why), or ''
 * when it answered. spoken: say it too (a voice turn; never after Stop or the sleep word, which mean silence).
 * how: 'stop' (Stop, Esc), 'sleep' (the sleep word, idle sleep), 'stall', 'retry', 'error' (with message), 'max_turns', or 'end'.
 * answered: it said something, drew, launched an agent or a tool did what was asked.
 */
export function endNote({ how, answered = false, message = '', voice = false }) {
  const line = how === 'stop' ? 'Okay, stopping.'
    : how === 'sleep' ? "I stopped that because I'm going to sleep."
      : how === 'stall' || how === 'retry' || how === 'error' ? message
        : answered ? ''
          : how === 'max_turns' ? "I ran out of steps before I finished. Say keep going and I'll carry on."
            : "I didn't get an answer back that time. Ask me again?";
  return { line, spoken: !!(line && voice && how !== 'stop' && how !== 'sleep') };
}

/** Words added while Hydra thinks: into the running session ('turn'), else as the next request ('next'); false when
 *  nothing runs (they are a new request then). */
export function addOnTo(text, { busy, addInput, enqueue }) {
  if (!busy) return false;
  if (addInput?.(`${INPUT_PREFIX}${text}`)) return 'turn';
  enqueue(text, { byVoice: true });
  return 'next';
}

/** A request retried on the next model after a usage limit (sidekick): the retry's words, each once, in the order said:
 *  the request, then what was added into its run (answered or not: the run's own messages, from `from` in the agent's
 *  history, are left out of the saved conversation, so nothing is there twice and nothing added is lost), then any
 *  added word the run never took in. */
export function retryText({ messages = [], from = -1, text, unanswered = [] }) {
  const adds = from >= 0 ? messages.slice(from).filter((m) => m.role === 'user' && m.added).map((m) => String(m.content)) : [];
  // An unanswered word that is a placed one is the same words, one for one: said twice, it is there twice.
  const placed = [...adds], rest = [];
  for (const u of unanswered.map(String)) { const i = placed.indexOf(u); if (i >= 0) placed.splice(i, 1); else rest.push(u); }
  return [text, ...adds, ...rest].join('\n\n');
}

// A run's own first message (the request prompt() just pushed), tagged so the run is found after it: the API route
// writes a hard trim back into the agent's history, so an index taken before the run goes stale. A symbol: copies of
// the message keep it ({ ...m }), the saved file and the provider never see it.
const RUN = Symbol('run');
/** Tags the message; returns the tag (null: nothing to tag). */
export function tagRun(m) { if (!m || typeof m !== 'object') return null; const tag = {}; m[RUN] = tag; return tag; }
/** Where the tagged run starts in messages now. No tag, or not found (not seen: every rewrite copies the message with
 *  its tag, and a trim cuts only up to a later user message, which the API route never adds): fallback, the index from
 *  before the run, so the saved history is never cut short. */
export function runStart(messages, tag, fallback = -1) {
  const i = tag ? messages.findIndex((m) => m?.[RUN] === tag) : -1;
  return i >= 0 ? i : fallback;
}

/** Words added into the session that its run ended before answering (agent.unanswered(): max turns, an error, Stop),
 *  named aloud and on screen, never dropped (R11e-6). '' when there are none. */
export function unansweredNote(list) {
  const said = (Array.isArray(list) ? list : []).map((t) => String(t)).map((t) => (t.startsWith(INPUT_PREFIX) ? t.slice(INPUT_PREFIX.length) : t).trim()).filter(Boolean);
  return said.length ? `\n(I didn't get to what you added: ${said.map((t) => `"${t}"`).join(', ')}. Say it again.)` : '';
}
