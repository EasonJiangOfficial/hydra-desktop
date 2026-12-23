// Who a message, post or reply goes to, and who said so. With "approve everything" on, a send goes without a yes only when the person
// named where it goes: in this request or earlier in the conversation. An address, channel or link that only something Hydra read brought
// up asks first, and so does a text that holds a password, a code, a card number or a key.
import { credentialArgs, sendLabel } from './safety.mjs';
import { secretSaid } from './leaves-mac.mjs';

const plain = (s) => String(s ?? '').normalize('NFKC').toLowerCase();
const MAIL = /[^\s<>"',;:()[\]]+@[^\s<>"',;:()[\]]+\.[^\s<>"',;:()[\]]+/gu, LINK = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"')\]]+|(?<![\w@./-])(?:[\p{L}\d-]+\.)+\p{L}{2,}(?:\/[^\s<>"')\]]*)?(?![\p{L}\d@])/giu;
const PHONE = /(?<![\w.])\+?\d[\d\s().-]{5,}\d(?!\w)/gu, HANDLE = /(?<![\p{L}\d_@/.&])[@#][\p{L}\d_][\p{L}\d_.-]*/gu;
const digits = (s) => String(s ?? '').replace(/\D/g, '');
const wordsIn = (s) => plain(s).match(/[\p{L}\p{N}]+/gu) ?? [];
/** Words that name nobody. */
const NOBODY = new Set('a an and as at by for from i in is it me my new no now of off ok on or our please re so that the their them then this to up us we with yes you your send sent post reply tweet publish repost retweet forward message messages mail email chat text tell write app com www http https'.split(' '));
const REPLIES = /(?<!\p{L})(?:repl(?:y|ies|ying)|respon[ds]\p{L}*|answer\p{L}*|(?:write|text|get|message) (?:\p{L}+ )?back|antwort\p{L}*|répon\p{L}*|repond\p{L}*|respuesta|contesta\p{L}*|rispond\p{L}*|odpowie\p{L}*|ответ\p{L}*)|回复|回覆|回信|返信|返事|答え|답장/iu;
const WHO = /^(?:to|cc|bcc|recipients?|channels?|chats?|users?|user_?names?|emails?|email_address(?:es)?|phones?|phone_?numbers?|address(?:es)?|handles?|rooms?|groups?|contacts?|persons?|people|members?|accounts?|profiles?|pages?|subreddits?|networks?|platforms?|providers?|brands?|blogs?|sites?|audiences?|dm|destinations?|targets?|numbers?|teams?|spaces?|servers?|guilds?|conversations?)(?:_?(?:ids?|names?|emails?|handles?|keys?|list))?$/;
const BACK = /^(?:(?:thread|message|comment|mail|email|parent|tweet|post)(?:_?(?:id|ts|key))|in_?reply_?to(?:_\w+)?|reply_?to(?:_\w+)?_?id|thread|ts)$/;
const NAME_KEY = /^(?:name|full_?name|display_?name|real_?name|title|label|nick_?name|first_?name|user_?name)$/, FROM_KEY = /^(?:from|sender|author)$/, DIRECTORY = /contact|people|person|member|user|director|channel|chat|room|group/;
const snake = (k) => String(k).replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase().replace(/-/g, '_');

function* objects(v, deep = 0) {
  if (!v || typeof v !== 'object' || deep > 12) return;
  if (!Array.isArray(v)) yield v;
  for (const x of Object.values(v)) yield* objects(x, deep + 1);
}
const parsed = (text) => { const s = String(text ?? ''), i = s.search(/[[{]/); if (i < 0) return null; try { return JSON.parse(s.slice(i, Math.max(s.lastIndexOf('}'), s.lastIndexOf(']')) + 1)); } catch { return null; } };
const flat = (v) => (v == null ? [] : typeof v === 'object' ? Object.values(v).flatMap(flat) : [String(v)]);
const shown = (x) => plain(x).replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '').replace(/[/.,!?]+$/, '');
const addresses = (text) => {
  const s = String(text ?? ''), mails = s.match(MAIL) ?? [], rest = mails.reduce((t, m) => t.replace(m, ' '), s), links = rest.match(LINK) ?? [], left = links.reduce((t, m) => t.replace(m, ' '), rest);
  return { mails, links, phones: (left.match(PHONE) ?? []).filter((p) => digits(p).length >= 7), handles: left.match(HANDLE) ?? [] };
};

/**
 * Did the person name where this goes?
 * said: their own words, this request and earlier. read: what Hydra read since, [{ result, asks }] (asks: the call that read it).
 * unseen: something was read that is not in `read` (a picture, an older turn).
 * A connected app's call gives { server, name, args }; a press in an app gives { button, app, title, did: the steps up to it }.
 */
export function namedByThem({ said, read = [], unseen = false }, { server, name = '', args, button, app = '', title = '', did = [] }) {
  const typed = did.flatMap((s) => (['type', 'fill'].includes(s?.do) ? [s.text ?? s.value] : [])).filter(Boolean).map(String);
  const text = args ? flat(args).join('\n') : typed.join('\n');
  if (credentialArgs(args ?? { typed }) || secretSaid(text, { lone: false }) || (args ? flat(args) : typed).some((t) => secretSaid(t))) return false;
  if (!wordsIn(said).length) return false;
  if (!read.length && !unseen) return true; // nothing but their own words could have named it
  const theirs = plain(said), spoken = theirs.replace(/\s+(?:at|@)\s+/g, '@').replace(/\s+(?:dot|\.)\s+/g, '.'), saidWords = new Set(wordsIn(said)), saidDigits = new Set((theirs.match(PHONE) ?? []).map(digits));
  const exact = (x) => { const t = shown(x); return [theirs, spoken].some((s) => { for (let i = s.indexOf(t); i >= 0; i = s.indexOf(t, i + 1)) if (!/[\p{L}\d_@.-]/u.test(s[i - 1] ?? ' ') || /(?:\/\/|www\.)$/.test(s.slice(0, i))) { if (!/^(?:[\p{L}\d_@/-]|[.?#=&][\p{L}\d])/u.test(s.slice(i + t.length))) return true; } return false; }); };
  const phoneSaid = (p) => [...saidDigits].some((d) => d === digits(p) || d.length >= 10 && digits(p).endsWith(d) || digits(p).length >= 10 && d.endsWith(digits(p)));
  const hits = (label, not = NOBODY) => wordsIn(label).filter((w) => w.length > 1 && !not.has(w) && saidWords.has(w)).length;
  const seen = read.map((r) => ({ from: plain(r.asks), all: plain(r.result), data: [...objects(parsed(r.result))] }));
  const known = []; // who is behind an address or an id, as an app's own lists and headers say; a mail's text never counts
  for (const { from, data } of seen) for (const o of data) {
    const entries = Object.entries(o).map(([k, v]) => [snake(k), v]), called = entries.filter(([k, v]) => NAME_KEY.test(k) && typeof v === 'string' && v.length <= 80).map(([, v]) => v).join(' ');
    const list = DIRECTORY.test(/"tool":"([^"]*)"/.exec(from.replace(/\\/g, ''))?.[1] ?? '');
    if (called && list) for (const [k, v] of entries) if (!NAME_KEY.test(k) && ['string', 'number'].includes(typeof v) && String(v).length <= 120 && (/id$|key$|ts$/.test(k) || WHO.test(k))) known.push({ at: plain(v), called, list, one: o });
    for (const [k, v] of entries) if (FROM_KEY.test(k)) {
      const whole = typeof v === 'string' ? v : [v?.name ?? v?.display_name, `<${v?.email ?? v?.address ?? v?.id ?? ''}>`].join(' '), at = whole.match(MAIL)?.[0] ?? /<([^>]+)>/.exec(whole)?.[1] ?? '';
      const ids = entries.filter(([key, value]) => /id$|ts$/.test(key) && ['string', 'number'].includes(typeof value)).map(([, value]) => plain(value));
      known.push({ at: plain(at), called: whole.replace(MAIL, ' '), ids, list: false, one: plain(at) });
    }
  }
  const back = REPLIES.test(theirs), senders = known.filter((k) => k.ids), sender = (id) => senders.filter((k) => k.ids.includes(plain(id)));
  /** The one entry their words fit best, and only when it is one: two people called Anna are asked about. */
  const only = (entries, at) => { const best = Math.max(0, ...entries.map((k) => hits(k.called))); const fit = entries.filter((k) => best && hits(k.called) === best); return new Set(fit.map((k) => (k.list ? JSON.stringify(k.one) : k.one))).size === 1 && fit.some((k) => k.at === at); };
  // A reply goes back to whoever wrote, unless they named somebody else who wrote too.
  const replies = (at) => back && (only(senders, at) || !senders.some((k) => hits(k.called)) && new Set(senders.map((k) => k.at)).size === 1 && senders[0].at === at);
  const address = (x) => {
    const at = plain(x);
    if (exact(x) || only(known.filter((k) => k.list), at) || isReply && replies(at)) return true;
    return !unseen && !seen.some((s) => s.all.includes(shown(x))) && hits(at.split('@')[0]) > 0; // from what Hydra knows of them, never read here
  };
  const isReply = /repl|respond|answer/.test(snake(name)) || /^reply/i.test(button ?? '');
  const linksSaid = (s, but = []) => addresses(s).links.every((l) => but.includes(l) || exact(l));
  const whoIs = (x) => {
    const { mails, links, phones, handles } = addresses(x);
    if (mails.length + links.length + phones.length + handles.length) return mails.every(address) && links.every(exact) && phones.every((p) => phoneSaid(p) || only(known.filter((k) => k.list), plain(p))) && handles.every((h) => exact(h) || exact(h.slice(1)) || hits(h) > 0);
    const ids = known.filter((k) => k.at === plain(x));
    if (ids.length) return only(known.filter((k) => k.list), plain(x)) || isReply && replies(plain(x));
    return exact(x) || !/\d/.test(x) && hits(x) > 0;
  };
  if (args) {
    const who = [], ids = [], rest = [];
    const walk = (v, key) => {
      if (v == null || v === '') return;
      if (Array.isArray(v)) v.forEach((x) => walk(x, key));
      else if (typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, WHO.test(key ?? '') && !BACK.test(snake(k)) ? key : snake(k)));
      else if (BACK.test(key)) ids.push(String(v));
      else if (WHO.test(key)) who.push(String(v));
      else rest.push(String(v));
    };
    walk(args, null);
    if (!rest.every((t) => linksSaid(t))) return false;
    if (who.length) return who.every(whoIs);
    if (ids.length) return back && ids.every((id) => { const from = sender(id); return !from.length || from.some((k) => replies(k.at)); }) && (ids.some((id) => sender(id).length) || !senders.some((k) => hits(k.called)));
    return hits(server) > 0;
  }
  const picked = did.map((s) => s?.label ?? (s?.do === 'click_text' ? s.text : s?.do === 'choose' ? s.option : null)).filter(Boolean).map(String), body = typed.at(-1);
  // A field that is only an address is where it goes; the rest is what is written.
  const alone = typed.filter((t) => { const a = addresses(t), n = a.mails.length + a.phones.length + a.handles.length; return n > 0 && ![...a.mails, ...a.phones, ...a.handles].reduce((s, m) => s.replace(m, ' '), t).replace(/[\s,;]/g, ''); });
  if (!typed.every((t) => linksSaid(t))) return false;
  if (alone.length) return alone.every(whoIs);
  const posts = !/^(?:send|reply|forward)/i.test(button ?? ''), appWords = new Set([...NOBODY, ...(posts ? [] : wordsIn(app))]);
  if (typed.slice(0, -1).some((t) => t !== body && t.length <= 60 && hits(t, appWords)) || [title, ...picked, ...(posts ? [app] : [])].some((t) => hits(t, appWords))) return true;
  return back && !picked.some((p) => !/^(?:reply|send|respond|ok)/i.test(p));
}
/** Marks for a question about a send: true only when it may go unasked. ctx: said, read, unseen, calls (what ran before this one). */
export function sendMark(ctx, what) {
  const before = [];
  for (const { args } of what.button ? ctx?.calls ?? [] : []) for (const s of args?.steps ?? []) if (sendLabel(s?.label ?? s?.text)) before.length = 0; else before.push(s);
  return namedByThem({ said: ctx?.said, read: ctx?.read ?? [], unseen: ctx?.unseen === true }, { ...what, did: [...before, ...what.did ?? []] });
}
