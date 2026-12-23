// Is this step one the request did already? The same step means the same action, with the same content, in the same window or field.
// How strict that is goes by the harm: what sends, posts, submits or closes happens once; the same text stands in the same field once;
// a key, Undo, zoom or a new note may come again when the model asks for it in one answer, or gives a count, and not in a later answer.
import { isPayClick, isRiskyClick } from './safety.mjs';

const MOVES = /^(?:(?:shift|option|alt)\+)?(?:up|down|left|right|tab|page_?up|page_?down|home|end|escape|esc|space)$/i;
const RETURN = /^(?:(?:cmd|ctrl|command|control)\+)?(?:return|enter)$/i, CLOSES = /^(?:cmd|command|ctrl|control)\+(?:shift\+)?[wq]$/i;
const NEXT_FIELD = /^(?:shift\+)?tab$/i;
const label = (what, text) => ({ what, content: String(text ?? '').trim().toLowerCase(), harm: isRiskyClick(text) || isPayClick(text) || /^(?:close|quit)\b/i.test(String(text).trim()) ? 'once' : 'again' });
export const MOST = 20;

/** "Press enter twice" typed as two line ends is two presses of Return. */
const returns = (steps) => steps.map((s) => (s.do === 'type' && /^(?:\r\n?|\n)+$/.test(s.text ?? '') ? { do: 'key', key: 'return', times: (s.times ?? 1) * s.text.match(/\r\n?|\n/g).length } : s));
/** What each step of a press does. field: the cursor goes somewhere else. */
export const pressActs = ({ steps }) => returns(steps).map((s) => {
  const n = s.times ?? 1, counted = s.times != null;
  if (s.do === 'scroll') return { what: 'scroll', harm: 'free', n, counted };
  if (s.do === 'type') return { what: 'text', content: s.text ?? '', harm: 'text', n, counted };
  if (s.do === 'fill') return { what: 'text', content: `${s.field ?? ''}: ${s.text ?? ''}`, words: s.text ?? '', harm: 'text', n, counted };
  if (s.do === 'choose') return { what: 'choose', content: `${s.field ?? ''}: ${s.option ?? s.text ?? ''}`, words: s.option ?? s.text ?? '', harm: 'text', n, counted };
  if (s.do === 'key') { const key = String(s.key ?? '').trim().toLowerCase(); return MOVES.test(key) ? { what: 'move', harm: 'free', field: NEXT_FIELD.test(key), n } : { what: 'key', content: RETURN.test(key) ? 'return' : key, harm: RETURN.test(key) || CLOSES.test(key) ? 'once' : 'again', n, counted }; }
  if (s.do === 'click_text' && s.text) { const it = label('click', s.text); return { ...it, harm: it.harm === 'once' ? 'once' : 'free', field: true, n, counted }; }
  return { what: 'click', content: `control ${s.id}`, harm: 'again', field: true, n, counted };
});
export const menuActs = ({ path, times }) => [{ ...label('menu', path.at(-1)), n: times ?? 1, counted: times != null }];
/** everywhere: it belongs to no window, like the song that plays. */
export const plainActs = (what, times, everywhere = false) => [{ what, content: what, harm: 'again', everywhere, n: times ?? 1, counted: times != null }];

const plain = (text) => String(text ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
/** Do their own words have this at least twice? */
const saidTwice = (words, said) => { const all = plain(said).split(' ').join('  '); return !!plain(words) && ` ${all} `.split(` ${plain(words).split(' ').join('  ')} `).length > 2; };

/**
 * acts: the new step's. done: [{ acts, place, round }], what this request did so far, in order. asked: how many of these very calls the
 * sentence asked for, where the model said so. calls: how many calls of this tool there were.
 * Gives how often each act still has to be done: 0 when it is there already. A count in a later call means that many in all.
 */
export function stillToDo(acts, { done, place, app, round, said, asked: count, calls }) {
  // "In Mail type hello, then open Notes": what they said between the two names belongs to the first one only.
  const between = (act) => act.what === 'text' && done.some((s) => {
    if (s.place === place || !s.acts.some((a) => a.what === 'text' && a.content === act.content)) return false;
    const [first, words, next] = [s.app, act.words ?? act.content, app].map((x) => (plain(x) ? ` ${plain(said)} `.indexOf(` ${plain(x)} `) : -1));
    return first >= 0 && first < words && words < next;
  });
  const past = done.flatMap((s) => s.acts.map((a) => ({ ...a, place: s.place, round: s.round })));
  return acts.map((act) => {
    // What sends or closes is once for the request, in whatever window: the next one needs something new of its own to send.
    const wide = act.everywhere || act.harm === 'once', same = past.filter((a) => a.what === act.what && a.content === act.content && (wide || a.place === place));
    const since = past.slice(past.lastIndexOf(same.at(-1)) + 1).filter((a) => a.place === place), n = act.n ?? 1;
    const asked = wide || same.length ? count : undefined;
    let left = !asked && between(act) && !saidTwice(act.words ?? act.content, said) ? 0 : n;
    if (left && same.length && act.harm !== 'free' && !(asked > (act.harm === 'again' ? same.length : calls))) {
      const twice = !asked && act.harm !== 'once' && saidTwice(act.words ?? act.content, said), fresh = since.filter((a) => a.fresh !== false);
      const again = twice || (act.harm === 'text' ? since.some((a) => a.field)
        : act.harm === 'once' ? fresh.length > 0 || same.at(-1).round === round && same.at(-1).place === place && act.content === 'return' && !past.some((a) => a.harm === 'text')
        : same.at(-1).round === round && !act.counted || fresh.some((a) => a.harm === 'text'));
      if (!again) left = act.counted ? Math.max(0, n - same.reduce((sum, a) => sum + (a.n ?? 1), 0)) : 0;
    }
    past.push({ ...act, n: left, place, round, fresh: left > 0 });
    return left;
  });
}
/** What was typed before a call failed, by what the failure says was done first. */
export function landed(acts, failure) {
  const first = /\(done(?: first)?: ([\s\S]*)\)/.exec(failure)?.[1] ?? '', texts = acts.filter((a) => a.what === 'text'), typed = first.split('typed text').length - 1;
  return texts.filter((a, i) => i < typed || !!plain(a.words ?? a.content) && first.includes(a.words ?? a.content));
}
/** Each step as often as it says, for the Mac's own tools, which take them one by one. */
export const spelledOut = (steps) => returns(steps).flatMap(({ times = 1, ...step }) => Array.from({ length: Math.min(times, MOST) }, () => step));
