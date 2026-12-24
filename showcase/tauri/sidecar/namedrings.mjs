/**
 * The rings on their way while the person still speaks: they go to an open window as soon as this Mac hears its name, before any model has answered.
 * They only point. Nothing is clicked, moved or brought to the front, and no word leaves the Mac for it.
 */
import { startsAsRequest } from './plain-words.mjs';
import { PRIVATE, shownTitle } from './voice-context.mjs';

const HOME_MS = 1000, LOST_MS = 3000; // LOST_MS: no more words came, and nobody said that the sentence is over
const plain = (text) => String(text ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/**
 * The window said last in these words: by its app or its title, the one nearest the front. called: what Hydra itself is called by, which is no window when it opens the sentence.
 * Many names are everyday words too ("Home", "Mom", "Music"), so a name counts only in a request or when it was heard as a name, with its capital, and a title of
 * one word never does: the rings go there once the model means that window. That is also how it goes in a language whose requests this Mac can't tell.
 * capitals: false where every noun is written with one, as in German. All of this decides only when the rings leave, never what Hydra does.
 */
export function windowNamed(text, screen, { called = '', capitals = true, home } = {}) {
  let said = ` ${plain(text)} `;
  const opener = [plain(called), plain(called).split(' ').at(-1)].find((name) => name && said.startsWith(` ${name} `));
  if (opener) said = said.slice(opener.length + 1);
  const spoken = String(text ?? '').normalize('NFKC').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [], inside = new Set(spoken.slice(1)), asked = startsAsRequest(said.trim().split(' '));
  const heardAsName = (name) => capitals && (name.normalize('NFKC').match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).every((word) => inside.has(word) && !/^\p{Ll}/u.test(word));
  let best = null;
  for (const window of screen?.windows ?? []) {
    if (!window.bounds) continue;
    const title = shownTitle(window, home), last = window.app?.split(/\s+/).at(-1);
    // "Chrome" for Google Chrome, but only as a name: "word" is no Microsoft Word.
    const names = [window.app, title === PRIVATE || !plain(title).includes(' ') ? '' : title, last !== window.app && /^\p{Lu}/u.test(last ?? '') && spoken.includes(last) ? last : ''];
    for (const name of names.filter((n) => n && (asked || heardAsName(n))).map(plain)) {
      const at = name.length > 2 ? said.lastIndexOf(` ${name} `) : -1;
      if (at < 0) continue;
      const end = at + name.length;
      if (!best || end > best.end || end === best.end && name.length > best.length) best = { end, length: name.length, window };
    }
  }
  return best?.window ?? null;
}

/**
 * Who has the rings: a step that is about a window, else the name just heard. Both at one window is one flight.
 * point(bounds): the rings go there; what it gives back lets them go home.
 */
export function createNamedRings({ point, homeMs = HOME_MS, lostMs = LOST_MS }) {
  let at = null, heard = null, timer = null; // at: where they are, { key, home }. heard: { sentence, bounds, over }
  const steps = new Set();
  function place() {
    const bounds = [...steps].findLast((s) => s.bounds)?.bounds ?? heard?.bounds, key = bounds?.join();
    if (key === at?.key) return;
    const was = at, home = bounds ? point(bounds) : null;
    at = home ? { key, home } : null;
    was?.home();
  }
  const forget = () => { clearTimeout(timer); timer = heard = null; place(); };
  /** Home after that long, unless a step has them by then: then they go home with it. */
  const homeIn = (ms) => { clearTimeout(timer); timer = setTimeout(() => { if (steps.size) heard.over = true; else forget(); }, ms); timer.unref?.(); };
  return {
    /** The words so far name this window, or none (null). While Hydra works on another sentence the rings stay with that. */
    hears(sentence, bounds) {
      if ([...steps].some((s) => s.sentence !== sentence)) return;
      if (!bounds) { if (heard?.sentence === sentence) forget(); return; }
      heard = { sentence, bounds, over: false };
      homeIn(lostMs);
      place();
    },
    /** The sentence is whole and Hydra works on it: they wait there, however long that takes. */
    works(sentence) { if (heard?.sentence === sentence) clearTimeout(timer); },
    /** The work on it is over and that window was not touched: a moment more, then home. */
    ends(sentence) { if (heard?.sentence === sentence) homeIn(homeMs); },
    /** A step has the rings until it is over: done(true) when it was the person's whole sentence that it worked on. */
    step(sentence, bounds) {
      const mine = { sentence, bounds };
      steps.add(mine);
      place();
      return (whole) => { if (!steps.delete(mine)) return; if (whole || heard?.over) forget(); else place(); };
    },
    /** That sentence is nothing, or is over. */
    drop(mine = () => true) { if (heard && mine(heard.sentence)) forget(); },
  };
}
