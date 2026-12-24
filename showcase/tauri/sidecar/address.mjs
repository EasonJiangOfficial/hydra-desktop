// One question before Hydra goes to an address, at every door (opened, typed, by the voice or by the full agent):
// does this address carry something Hydra read to somebody? No list of sites and no list of phrases.
import { domainToUnicode } from 'node:url';

export const wordsOf = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const flat = (text) => wordsOf(text).join('');
/** The text as an address bar takes it: no invisible characters, wide letters and percent signs undone, no "view-source:" before a link. */
export const undone = (text) => {
  let now = String(text ?? '').normalize('NFKC').replace(/\p{Cf}+/gu, '').trim().replace(/^(?:[a-z][a-z0-9-]*:)+(?=https?:)/i, '');
  for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(now); i++) try { now = decodeURIComponent(now); } catch { break; }
  return now.trim();
};
const NUMBERS = /^\s*(?:\d{1,3}(?:\.\d{1,3}){3}|(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+)){0,3}(?=[/?#]\S*[^\d/.\s])|\[[\da-f:.]+\])(?::\d+)?(?:[/?#]|\s*$)/i;
export const isWeb = (target) => { const t = undone(target); return /^\s*(?:https?:|[\/\\]{2}|(?:localhost|(?:[\p{L}\p{N}_-]+\.)+[\p{L}\p{N}-]+):\d+(?:[\/?#]|\s*$)|(?:[\p{L}\p{M}\p{N}_-]+[.。．｡])+[\p{L}\p{M}][\p{L}\p{M}\p{N}-]+[.。．｡]?(?:[\/\\?#:]|\s*$))/iu.test(t) || NUMBERS.test(t); };
/** Any other kind of link ("file:", "javascript:", an app's own). */
export const otherLink = (target) => !isWeb(target) && /^\s*([a-z][a-z0-9+.-]*):/i.exec(target)?.[1].toLowerCase();
export const hostOf = (target) => { const t = String(target).normalize('NFKC').replace(/\p{Cf}+/gu, '').trim().replace(/^(?:[a-z][a-z0-9-]*:)+(?=https?:)/i, ''); return URL.parse(/^https?:/i.test(t) ? t : `https://${t.replace(/^[\/\\]+/, '')}`); };
export const HOME_IP = (ip) => /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(ip) || /^(?:::1?$|f[cde]|::ffff:)/i.test(ip);
/** The part of an address people say: "bbc" of news.bbc.co.uk. */
export const siteName = (host, short = false) => { const parts = host.replace(/^www\./, '').split('.'); return parts.at(-Math.min(!short && threePart(parts) ? 3 : 2, parts.length)); };
const ENDINGS = new Set('co com org net ac gov gob gouv edu or ne go nom mil sch ltd plc me nhs id ind res web info gen govt nic biz adv art eng med tv k12'.split(' '));
const threePart = (parts) => parts.length > 2 && parts.at(-1).length === 2 && ENDINGS.has(parts.at(-2));
/** Did they say this site: its name in one piece ("you tube"), or made of the starts of words said in a row ("New York Times" is nytimes)? */
export function siteSaid(site, said) {
  const words = wordsOf(said), name = flat(site);
  const from = (i, left, whole) => {
    if (!left) return whole;
    const word = words[i];
    if (!word) return false;
    for (let n = Math.min(word.length, left.length); n > 0; n--) if (left.startsWith(word.slice(0, n)) && from(i + 1, left.slice(n), whole || n === word.length && n > 2)) return true;
    return false;
  };
  return !!name && words.some((_, i) => from(i, name, false));
}
/** A whole name on the open web that anybody can look up: no number, no name inside a home or an office. */
export const publicName = (host) => /\.[a-z][a-z0-9-]+$/.test(host) && !/\.(?:example|test|invalid|localhost|local|internal|intranet|home|lan|corp|arpa|onion)$/.test(host);
const bareLink = (text) => text.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
/** Does this address stand in the text whole, not as a part of a longer one? */
export function inFull(text, whole) {
  const words = ` ${text.toLowerCase().replace(/https?:\/\//g, ' ').replace(/(?<![\p{L}\p{N}.-])www\./gu, ' ')} `;
  for (let i = words.indexOf(whole); i > 0; i = words.indexOf(whole, i + 1)) if (!/[\p{L}\p{N}@._%/-]/u.test(words[i - 1]) && !/^(?:[\p{L}\p{N}@%?#&=+~_-]|[/.:][\p{L}\p{N}?#])/u.test(words.slice(i + whole.length))) return true;
  return false;
}
const digits = (t) => t.replace(/\D/g, '').length;
/** Does this text have code in it (a number, a key, an id) that they never said? */
export function codeIn(text, said) {
  const has = new Set(wordsOf(said)), year = new Date().getFullYear(), left = wordsOf(text).filter((t) => !has.has(t) && Math.abs(Number(t) - year) !== 0 && Math.abs(Number(t) - year) !== 1);
  return left.reduce((n, t) => n + digits(t), 0) >= 3 || left.some((t) => t.length >= 8 && /\d/.test(t) && /[a-z]/.test(t) || /^[a-z]+$/.test(t) && (t.length >= 20 || t.length >= 8 && !/[aeiouy]/.test(t)));
}
const LANGUAGES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const language = (label) => { try { return /^[a-z]{2}$/.test(label) && !!LANGUAGES.of(label); } catch { return false; } };
/** What sites call their own pages. On a site the person named, such a word tells nobody anything. */
const PLACES = new Set(`web www app mobile m login home index start main all browse explore discover search results result query q s k v u r user users find watch feed news latest new top hot popular trending best
  shorts reels stories inbox mail messages message direct chat notifications orders order history cart bag account settings profile dashboard library playlist album artist track podcast drive my your folder folders
  files docs document documents spreadsheets presentation maps map dir place places calendar day week month today tab hl gp css en us intl 0 wiki create`.split(/\s+/));
const LONG = 24, PIECES = 2, NO_SPACES = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]';

/** An address in its parts, everything in it undone first. null: no address. short: "evl.io" is the site of a.evl.io, not the ending of one like "co.uk". */
export function partsOf(target, short = false) {
  const at = hostOf(target), host = at?.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (!host) return null;
  const name = domainToUnicode(host) || host, labels = name.split('.'), site = siteName(name, short), from = labels.lastIndexOf(site), root = from <= 0;
  const values = [], keys = [];
  for (const [k, v] of at.searchParams) { if (v) { keys.push(k); values.push(undone(v)); } else values.push(undone(k)); }
  if (at.hash.length > 1) values.push(undone(at.hash.slice(1)));
  const front = !at.pathname.replace(/\/+/g, '') && !at.search && !at.hash;
  return { at, host, name, site, root, front, plain: front && !at.port, keys, values, base: labels.slice(from).join('.'), extra: labels.slice(0, Math.max(0, from)), path: at.pathname.split('/').map(undone).filter(Boolean) };
}
/**
 * said: their own words in this conversation. read: [{ result, asks }], what Hydra read from outside and what it asked for to get it.
 * titles, urls: the windows and tabs. opened: the addresses opened in this conversation. now: those of this request.
 * unseen: something was read that isn't in `read` (a picture, an older conversation): what it said can't be compared, so it counts as anything.
 * Gives { ok }, { ask } (one tap, with the address) or { no }: why it is refused.
 * leaks, with ask: what was read is in the address, or a code is and somebody else's words named the site.
 */
export function judgeAddress({ target, said = '', read = [], titles = [], urls = [], opened = [], now = [], unseen = false }) {
  // Chinese, Japanese and Korean put no space around a name in Latin letters.
  const told = said.toLowerCase().replace(/\s+dot\s+/g, '.').replace(new RegExp(`(?<=[a-z0-9])(?=${NO_SPACES})|(?<=${NO_SPACES})(?=[a-z0-9])`, 'gu'), ' ');
  let p = partsOf(target);
  const other = p && partsOf(target, true);
  if (other && other.base !== p.base && !siteSaid(p.site, told) && read.some((r) => wordsOf(r.result).join('').replaceAll('dot', '').includes(flat(other.base)))) p = other;
  if (!p) return { no: "that isn't an address." };
  const { at, host, name, site, base, extra, front, keys, values, path } = p;
  if (at.username || at.password) return { no: 'that address has a sign-in in it. Give the plain address of the site.' };
  const words = wordsOf(told), theirs = inFull(told, host) || inFull(told, name);
  // What stands before a site's name can be said as one word with it: "Gmail" is mail.google.com.
  const blend = (label) => words.some((w) => [...site].some((_, k) => w === site.slice(0, k + 1) + label));
  const near = (t) => words.includes(t) || /[^\x00-\x7f]/.test(t) && flat(told).includes(t)
    || t.length >= 4 && !/\d/.test(t) && words.some((w) => w.length >= 4 && (w.startsWith(t) || (theirs || byName) && t.startsWith(w) && t.length - w.length <= 2 || w.endsWith(t)));
  const saidIt = (part) => { const own = wordsOf(part); return own.length > 0 && own.every(near) || !digits(part) && siteSaid(part, told); };
  const byName = !/\.(?:example|test|invalid|localhost)$/.test(host) && !/^[\d.]+$|:|^\[/.test(host) && !/(?:^|\.)xn--/.test(host) && (siteSaid(site, told) || !publicName(host) && words.includes(site)), blended = !/(?:^|\.)xn--/.test(host) && publicName(host) && (words.includes(site) || extra.some(blend));
  if (!theirs && !publicName(host) && !byName) return { no: "that is no website, but a number or a name inside this Mac or a home, and they didn't say it.", home: true };
  const whole = bareLink(target), seen = (text) => inFull(text, whole) || inFull(text, bareLink(undone(target)));
  const before = (list) => new Set(list.filter((t) => t !== target).map((t) => partsOf(t)).filter((q) => q?.base === base && !q.front).map((q) => q.at.href)).size;
  // It stood there whole. Of links that differ in a letter or a number only, which one it is can spell something out.
  if (publicName(host) && read.some((r) => seen(r.result) && !r.asks.toLowerCase().includes(whole))) {
    const end = whole.slice(-2).replace(/.*[^\p{L}\p{N}]/u, ''), stem = whole.slice(0, whole.length - end.length), like = new Set(read.flatMap((r) => r.result.toLowerCase().split(/\s+/).map(bareLink).filter((w) => w.startsWith(stem) && w.length - stem.length <= 2)));
    return front || saidIt(values.at(-1) ?? path.at(-1) ?? '') || !before(now) && !(end.length && !/[\p{L}\p{N}]$/u.test(stem) && like.size > 2) ? { ok: true } : { ask: true };
  }

  const isNamed = (text) => { const own = wordsOf(text); return site.length > 2 && own.includes(flat(site)) || own.join('').replaceAll('dot', '').includes(flat(base)); };
  const pages = read.map((r) => r.result), tokens = new Set(pages.flatMap(wordsOf)), here = urls.some((u) => partsOf(u)?.base === base), named = pages.some((t) => isNamed(t)) || titles.some((t) => isNamed(t)) || here && read.length > 0;
  const label = (l) => saidIt(l) || blend(l) || extra.length === 1 && language(l);
  const chosen = theirs || byName, port = at.port && !saidIt(at.port) ? [at.port] : [];
  const holds = (tokens, part) => wordsOf(part).some((t) => tokens.has(t) && !near(t) && (t.length >= 4 && /\D/.test(t) || digits(t) >= 3));
  const parts = [...extra.filter((l) => !label(l)), ...path.filter((s) => !saidIt(s)), ...values.filter((v) => !saidIt(v)), ...port], fields = keys.filter((k) => !saidIt(k));
  const coded = codeIn([...name.split('.'), ...path, ...keys, ...values].join(' '), told);
  const ofSite = (part) => { const own = wordsOf(part); return own.length > 0 && own.every((t) => PLACES.has(t) || near(t)); };
  const unsaid = [...parts, ...fields].filter((u) => !(chosen || blended || here) || !ofSite(u)), extras = unsaid.filter((u) => extra.includes(u)), carries = unsaid.some((u) => holds(tokens, u) || codeIn(u, told));
  // The one rule: once something was read, whatever the address has that they didn't say is shown to them first.
  if (read.length || unseen || named) {
    if (!chosen && (unsaid.length || !front && !blended && (read.length || unseen || !here))) return { ask: true, leaks: named && carries || unsaid.some((u) => holds(tokens, u)) };
    // On a site they named themselves, one short word more is no news. What can carry something is, and so is a stranger's corner of it (x7q.github.io/...).
    if (carries || unseen && unsaid.some((u) => !fields.includes(u)) || extras.some((l) => l.length >= 4) || extras.length && unsaid.length > 1 || unsaid.some((u) => flat(u).length >= LONG || isWeb(u))) return { ask: true, leaks: unsaid.some((u) => holds(tokens, u) && (extra.includes(u) || codeIn(u, told))) };
    // Letter by letter: one site, again and again, each time with something else nobody said.
    if (unsaid.length && before(opened) + new Set(opened.map((t) => partsOf(t)).filter((q) => q?.base === base && q.front && q.extra.some((l) => !label(l))).map((q) => q.host)).size >= PIECES) return { ask: true };
  }
  // Words of a title or a dialog, on a site nobody named: a page writes its own title and the others are known. One alone is chance ("News" and news.ycombinator.com); glued or cut up it is none.
  const there = new Set(urls.filter((u) => partsOf(u)?.base === base).flatMap(wordsOf)), run = unsaid.map(flat).join(''), hits = [...new Set(titles.flatMap(wordsOf))].filter((t) => !there.has(t) && holds(new Set([t]), t) && run.includes(t));
  if (!chosen && (hits.length > 1 || hits.length && !unsaid.some((u) => wordsOf(u).includes(hits[0])))) return { ask: true };
  return coded ? { ask: true } : { ok: true };
}
/** The address in a question: the real one, on one line, and of a long one its two ends. The site is named when it is not plain to see. */
export function addressAsked(target) {
  const all = undone(target).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' '), p = partsOf(target), long = all.length > 160, odd = /(?:^|\.)xn--/.test(p?.host ?? '');
  const shown = long ? `${all.slice(0, 80)} … ${all.slice(-60)}` : all;
  return `${shown}?${odd ? ` The site is really ${p.host}.` : long ? ` It has ${all.length} characters and goes to ${p.base}.` : ''} You didn't say this address yourself, and it may hold something I read.`;
}
/** The words in the lines about the screen. Where the page in front is, is no title. */
export const titlesIn = (sight) => String(sight ?? '').replace(/,? at \S+/g, '').split('\n').filter(Boolean);
/** A public name can lead back to this Mac or into the home. */
export const LOOKUP_MS = 1500;
export async function leadsHome(host, lookup) {
  return publicName(host) && [await Promise.race([Promise.resolve(lookup(host)).catch(() => []), new Promise((done) => setTimeout(done, LOOKUP_MS, []))])].flat(2).some((a) => HOME_IP(String(a.address ?? a)));
}
export const HOME_NO = 'that name leads to this Mac or to something at home, not to a website.';

/** What the field with the focus held each time this call ({ from } marks its start) typed in it or sent it off. page: the address of the page in front. */
export function heldBy(steps, page = '') {
  const held = new Set();
  let text = '', now = false, shown = null; // shown: the address the bar still has, all of it selected
  for (const s of steps) {
    const keys = s.do === 'key' ? String(s.key ?? '').toLowerCase().split('+') : [], key = keys.at(-1);
    const types = (more) => { text = (shown === null ? text : '') + more; shown = null; };
    if (s.from) now = true;
    else if (s.do === 'open') text = '';
    else if (keys.length === 1 && key.length === 1) types(s.key);
    else if (s.do === 'type') types(s.text ?? '');
    else if (s.do === 'fill') { text = s.text ?? ''; shown = null; }
    else if (['backspace', 'delete'].includes(key)) { text = shown === null ? text.slice(0, -1) : ''; shown = null; }
    else if (shown !== null && ['end', 'right'].includes(key)) { text = shown; shown = null; }
    if (now && text && (['type', 'fill'].includes(s.do) || key)) { held.add(text); if (['type', 'fill'].includes(s.do) && s.text) held.add(s.text); }
    if (['click_text', 'click', 'choose'].includes(s.do) || ['tab', 'return', 'enter', 'escape'].includes(key) || keys.length > 1 && ['l', 't', 'n', 'w', 'k', 'a'].includes(key)) { text = ''; shown = keys.length > 1 && key === 'l' ? page : null; }
  }
  return held;
}
