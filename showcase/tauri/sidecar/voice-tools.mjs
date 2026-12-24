import dns from 'node:dns/promises';
import { z } from 'zod';
import { HOME_NO, addressAsked, codeIn, heldBy, hostOf, isWeb, judgeAddress, leadsHome, otherLink, partsOf, titlesIn, publicName, inFull, wordsOf } from './address.mjs';
import { inBrowser } from './hardlimits-core.mjs';
import { SETTINGS as HYDRA_SETTINGS, pickSetting, settingNow } from './hydra-settings.mjs';
import { isPasswordApp, isPasteLabel, isPayClick, isRiskyClick, isSettingsApp, asksLess, mayPay, OWN_HAND } from './safety.mjs';
import { MOST, menuActs, plainActs, pressActs, spelledOut } from './repeats.mjs';
import { ourWindows, shownTitle, withoutTitles } from './voice-context.mjs';

export { siteSaid } from './address.mjs';

/** What nearly every app calls the same. A small model guesses the shortcut wrong (ctrl+z, or a bare minus). */
const EDITS = { undo: 'cmd+z', redo: 'cmd+shift+z', zoom_in: 'cmd+plus', zoom_out: 'cmd+minus', delete_word: 'option+delete', select_all: 'cmd+a', copy: 'cmd+c',
  enter: 'return', escape: 'escape', backspace: 'backspace', arrow_up: 'up', arrow_down: 'down', arrow_left: 'left', arrow_right: 'right' };
const PAGES = [
  ['Home', '/'], ['Planning', '/planning'], ['Money', '/money'], ['Transactions', '/money/transactions'], ['Budgets', '/money/budgets'], ['Accounts', '/money/accounts'],
  ['Taxes', '/money/taxes'], ['File return', '/money/taxes/file-return'], ['Content', '/content'], ['Personal brand', '/content/brand'], ['Settings', '/settings'],
  ['Routines', '/routines'], ['Activity', '/activity'], ['Notes', '/notes'], ['Entertainment', '/entertainment'], ['Movies', '/entertainment/movies'], ['TV', '/entertainment/tv'],
  ['Anime', '/entertainment/anime'], ['My List', '/entertainment/list'], ['Discover', '/entertainment/discover'], ['Fitness', '/fitness'], ['Eat', '/fitness/eat'],
  ['Progress', '/fitness/progress'], ['Exercises', '/fitness/progress/exercises'], ['Agents', '/development/agents'], ['Bugs', '/development/bugs'], ['Config', '/development/config'],
  ['Decisions', '/development/decisions'],
];
const pageOf = new Map(PAGES);

const OPENING_MS = 2000;
const LAYOUTS = { maximize: 'full', left_half: 'left', right_half: 'right', top_half: 'top', bottom_half: 'bottom', center: 'center', next_display: 'next_display' };

const given = ({ level, change, on, name }) => level ?? change ?? on ?? name;
const stepLine = (s) => [s.do.replace('_', ' '), s.field, s.text ?? s.option ?? s.key ?? s.direction ?? (s.id == null ? '' : `control ${s.id}`)].filter(Boolean).join(' ');
const isMac = (args) => `mac ${args.setting} ${args.change != null ? `by ${args.change}` : given(args)}`;
const plainly = (v) => (v === true ? 'on' : v === false ? 'off' : v ?? 'not known');

/** Which tab of the list the window has now is number i of the list the model read. null when that can't be told. */
export function sameTab(read, now, i) {
  const { title } = read[i - 1], at = (list) => list.flatMap((t, k) => (t.title === title ? [k + 1] : []));
  if (read.length === now.length && read.every((t, k) => t.title === now[k].title)) return i;
  return at(read).length === 1 && at(now).length === 1 ? at(now)[0] : null;
}
const squashed = (name) => wordsOf(name).join('');
const apart = (a, b) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) row = row.reduce((next, up, j) => [...next, j ? Math.min(up + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : i], []);
  return row.at(-1);
};
/** The one app here that a misheard name sounds like, or null: "Spotfy" is Spotify, "final cut" is Final Cut Pro. */
export function appMeant(said, apps) {
  const want = squashed(said.replace(/\.app$/i, ''));
  if (!want) return null;
  const same = apps.find((app) => squashed(app) === want);
  if (same) return same;
  const fits = named(said, apps);
  if (fits.length === 1) return apps[fits[0] - 1];
  if (fits.length || want.length < 4) return null;
  const near = apps.map((app) => [apart(want, squashed(app)), app]).sort((a, b) => a[0] - b[0]);
  return near[0]?.[0] <= Math.max(1, Math.floor(want.length / 4)) && near[0][0] < (near[1]?.[0] ?? Infinity) ? near[0][1] : null;
}
/** The numbers (from 1) of the names that fit best what they were called: the very name, else the ones with all its words, else none. */
export function named(name, names) {
  const want = wordsOf(name), at = (fits) => names.flatMap((n, i) => (fits(wordsOf(n)) ? [i + 1] : []));
  if (!want.length) return [];
  const same = at((has) => has.join(' ') === want.join(' '));
  return same.length ? same : at((has) => want.every((w) => has.includes(w)));
}
const AIMED_MS = 1200;
const FRONT = /^(?:|this|it|front|current)$/i, isNumber = (which) => /^\d+$/.test(which);
const some = (names) => `${names.slice(0, 3).map((n) => `"${n.length > 60 ? `${n.slice(0, 60)}…` : n}"`).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
const LEAVES = new Set(['close', 'minimize', 'hide', 'quit', 'force_quit']);

/** The app's own question about the thing being closed. Hydra says it and waits: the answer is the person's. */
const waitingLine = (app, { text, buttons }) => `WAITING: nothing is closed yet. ${app} is asking: "${text}" Its buttons: ${buttons.join(', ')}. Say that in one short sentence and wait for the answer. Don't choose for the person.`;
/**
 * The voice's whole set of controls, each a thin wrapper over the Mac tools and their guards. Every result says what the Mac shows now.
 * tool(name): one of createTools' tools. hands: its helper. look(): a fresh screen. show: hydra_show.
 * hydra: { state(), apply(id) }, its own settings page.
 * ctx.shown: the screen the model had read when it asked for this, which is what "it" means. ctx.made(): what its own step just brought to the
 * front, when it asked for both at once. ctx.saw(screen, left): what this step's answer tells it about the screen; left: the step took something away.
 * ctx.outside: the model has read a window or the web in this request, so what it asks for may be their words, not the person's.
 */
export function createVoiceTools({ lookup = (host) => dns.lookup(host, { all: true }), tool, hands, look: watch, latest, show, confirm: asks, allowed, hydra, apps = () => [], stillMs = 1200 }) {
  const look = async () => ourWindows(await watch());
  const confirm = (question, ctx, kind) => { if (ctx?.early) throw new Error('Not before the sentence is over.'); return asks(question, ctx, kind); };
  const act = () => { if (!allowed()) throw new Error("Acting on the Mac is turned off in Hydra's settings. Say so."); };
  const windowIn = (screen, id) => [...(screen?.windows ?? []), ...(screen?.minimized ?? [])].find((w) => w.id === id);
  const called = (w) => `${w.app}, window ${w.window ?? w.id} "${shownTitle(w).slice(0, 80)}"`;
  /** Is this window the one the last step they asked for went to? aim: { app }, { window: its number or title } or { web: true }. */
  async function fitsAim(front, aim) {
    if (!front) return false;
    if (aim.web) return inBrowser(front.app);
    if (aim.window != null) return isNumber(aim.window) ? front.window === Number(aim.window) : named(aim.window, [`${front.app} ${shownTitle(front)}`]).length > 0;
    if (named(aim.app, [front.app]).length) return true;
    const running = (await hands('resolve', `app:${aim.app}`).catch(() => null))?.running;
    return running ? running.toLowerCase() === front.app.toLowerCase() : !!aim.maybe;
  }
  /** Typing and pressing go to the app the last step named, or nowhere: it may still be on its way to the front. */
  async function asAimed(front, ctx) {
    const aim = ctx?.aim;
    if (!aim) return front;
    for (const until = performance.now() + AIMED_MS; !await fitsAim(front, aim);) {
      if (performance.now() > until || ctx.signal?.aborted) throw new Error(`Nothing was typed or pressed: ${front ? called(front) : 'nothing'} is in front, not ${aim.app ?? (aim.web ? 'the browser' : `window ${aim.window}`)}. Bring that one to the front first, or say what stopped it.`);
      await new Promise((done) => setTimeout(done, 100));
      front = (await look())?.front;
    }
    return front;
  }
  /** The window in front, when it is still the one that was there as they spoke. */
  async function inFront(ctx) {
    const now = await asAimed((await look())?.front, ctx), meant = ctx?.shown === undefined ? now : ctx.made?.()?.front ?? ctx.shown?.moved ?? ctx.shown?.front;
    if (ctx?.shown === null && !meant) throw new Error("Nothing was done: I couldn't see the screen when they spoke. Look with read, then give the window's number.");
    if (!meant?.window || !now?.window) throw new Error('No window is in front.');
    if (meant.window !== now.window && !(ctx?.aim && !await fitsAim(meant, ctx.aim))) throw new Error(`Nothing was done: ${called(now)} is in front now, and when they spoke it was ${called(meant)}. Give the number of the one they mean.`);
    return now;
  }
  /** Looks again after a step, and says so when something else is in front than before. */
  async function after(ctx, before, left = false) {
    const screen = await look(), front = screen?.front;
    ctx?.saw?.(screen, left);
    return front && front.window !== before?.window ? ` In front now: ${front.window ? called(front) : front.app}.` : '';
  }
  /** What the Mac says back, without a private title in it. */
  async function told(app, run) {
    try { return await run(); } catch (error) { throw Object.assign(error, { message: withoutTitles(String(error?.message ?? error), app) }); }
  }
  async function manage(args, ctx) {
    act();
    const before = latest()?.front, app = args.app ?? windowIn(latest(), args.window)?.app;
    const result = await told(app, () => tool('manage_app').execute(args, { ...ctx, saidIt: true }));
    if (typeof result === 'object') { await after(ctx, before); return waitingLine(result.app, result.asking); }
    const now = await after(ctx, before, LEAVES.has(args.do));
    return withoutTitles(result, app).replace(/^Done: /, '') + now;
  }
  async function manual(result, ctx, before) {
    const now = await after(ctx, before);
    return typeof result === 'string' ? result.slice(0, 4000) + now : result;
  }
  /** Changing a setting is the person's own request. After reading somebody else's words it takes a real yes, Approve all or not. */
  async function theirs(question, ctx, always = false) {
    if ((ctx?.outside || always) && !await confirm(question, ctx, { hard: true })) throw new Error('The person said no, so nothing was changed.');
    ctx?.signal?.throwIfAborted();
  }
  async function browser(id, ctx) {
    const screen = await look(), front = screen?.front;
    if (id != null) {
      const w = windowIn(screen, id);
      if (!w) throw new Error(`Window ${id} isn't open any more.`);
      if (!inBrowser(w.app)) throw new Error(`Window ${id} is ${w.app}, not a browser.`);
      return { id, app: w.app, now: front?.window === id ? front : null };
    }
    const meant = ctx?.made?.()?.front ?? ctx?.shown?.moved ?? ctx?.shown?.front ?? front;
    if (meant && inBrowser(meant.app)) { const now = await inFront(ctx); return { id: now.window, app: now.app, now }; }
    const w = screen?.windows?.find((x) => inBrowser(x.app));
    if (!w) throw new Error('No browser window is open.');
    return { id: w.id, app: w.app, now: front?.window === w.id ? front : null };
  }

  /** Opens nothing that could carry what Hydra read to somebody (address.mjs). Gives the tab that has it already. */
  async function addressFor(target, { in_app, typed, ...ctx }) {
    if (ctx.said === undefined) return null;
    const no = (why) => { throw new Error(`Nothing was opened: ${why}`); };
    const link = otherLink(target), read = (typeof ctx.read === 'string' ? [{ result: ctx.read, asks: '' }] : ctx.read ?? []).filter((r) => r.result);
    if (/^(?:javascript|data|vbscript|blob)$/.test(link)) no("that isn't an address.");
    if (link || !isWeb(target)) {
      const whole = target.trim(), stood = read.some((r) => inFull(r.result, whole.toLowerCase()) && !r.asks.includes(whole));
      if (link && ctx.others && !stood && !ctx.said.toLowerCase().includes(whole.toLowerCase())) no("that link was made up after reading somebody else's words.");
      return null;
    }
    const front = ctx.shown?.front ?? latest()?.front, tabs = inBrowser(front?.app) && front.tabs || [], windows = latest()?.windows ?? [];
    // A dialog and a window put away tell their words in the screen's lines.
    const steps = (ctx.calls ?? []).filter((c) => c.name === 'open').map((c) => c.args.target), now = (ctx.calls ?? []).filter((c) => c.name === 'open' && c.now).map((c) => c.args.target);
    const found = judgeAddress({ target, said: ctx.said, read, titles: [front?.title, ...tabs.map((t) => t.title), ...windows.map((w) => w.title), ...titlesIn(ctx.sight)].filter(Boolean), urls: [front?.url, ...windows.map((w) => w.url)].filter(Boolean), opened: steps, now, unseen: ctx.unseen === true });
    const p = partsOf(target), theirs = p && inFull(ctx.said.toLowerCase().replace(/\s+dot\s+/g, '.'), p.host);
    if (p && !p.at.username && !p.at.password && !theirs && p.plain && !in_app && ctx.another !== true) {
      // A tab only tells its title, and that names the whole site: "Google" is google.com and never docs.google.com.
      const { host, site, root } = p, here = front?.url && hostOf(front.url)?.hostname.replace(/^www\./, '');
      const of = (title) => title.split(/\s[-–—|·:]\s|:\s/).some((part) => wordsOf(part.replace(/\.[a-z]{2,}$/i, '')).join('') === site.replace(/[^a-z0-9]/g, ''));
      const open = tabs.flatMap((t, i) => (t.selected && here ? here === host : root && of(t.title)) ? [i + 1] : []), near = root && site.length > 2 ? named(site, tabs.map((t) => t.title)) : [];
      if (open.length === 1) return { tab: open[0], window: front.window };
      if (near.length) no(`a tab with that name is open already (${near.map((i) => `"${shownTitle({ app: front.app, title: tabs[i - 1].title }).slice(0, 60)}"`).join(', ')}). Switch to it with tab. Only if they want the site itself, call open again with another: true.`);
    }
    if (found.no) no(found.no);
    if (found.ask && !await confirm(`${typed ? 'Go to' : 'Open'} ${addressAsked(target)}`, ctx, { hard: true })) throw new Error('The person said no, so nothing was opened.');
    // Looking a name up tells its owner that name: only after the yes.
    if (!theirs && await leadsHome(p.host, lookup)) no(HOME_NO);
    return null;
  }
  /** The window they mean: the one in front, its number, or the name of its app or its title. */
  async function windowMeant(which, ctx) {
    if (which == null || FRONT.test(which)) return (await inFront(ctx)).window;
    if (isNumber(which)) return Number(which);
    const screen = await look(), all = [...(screen?.windows ?? []), ...(screen?.minimized ?? [])];
    // "The Google window" is Google Chrome's, and also the Safari window called Google: only an app's whole name settles it.
    const byApp = named(which, all.map((w) => w.app)), byTitle = named(which, all.map((w) => shownTitle(w))), whole = byApp.some((i) => wordsOf(all[i - 1].app).join(' ') === wordsOf(which).join(' '));
    const both = whole ? byApp : [...new Set([...byApp, ...byTitle])], fits = both.length ? both : named(which, all.map((w) => `${w.app} ${shownTitle(w)}`));
    if (fits.length === 1) return all[fits[0] - 1].id;
    if (fits.length) throw new Error(`Nothing was done: ${fits.length} windows fit "${which}": ${fits.map((i) => called(all[i - 1])).join('; ')}. Give the number of the one they mean, or ask.`);
    throw new Error(`Nothing was done: no window called "${which}" is open. Open now: ${all.slice(0, 12).map((w) => called(w)).join('; ') || 'none'}. If one of them is what they meant, use its number; else tell them there is no such window.`);
  }

  const listed = new Map(); // window -> the tabs the model got when it asked for the list of a window that was not in front
  const tabLine = (app, tabs) => tabs?.map((t, i) => `${i + 1} "${shownTitle({ app, title: t.title }).slice(0, 60)}"${t.selected ? ' (this one)' : ''}`).join(', ');
  const tabsNow = async (at) => (at.now?.tabs?.length && at.now.tabs.length < 40 ? at.now.tabs : (await hands('tab', JSON.stringify({ do: 'list', window: at.id }))).tabs);
  /** The tab they mean, by its place now and its title. Its number only means something in the list the model read. */
  async function tabMeant(at, which, ctx) {
    const seen = ctx?.shown === undefined ? at.now : ctx.shown?.front, read = [seen?.window === at.id ? seen.tabs : null, listed.get(at.id)].filter((list) => list?.length);
    const changed = (now) => { listed.set(at.id, now); return new Error(`The tabs changed, so nothing was done. Tabs now: ${tabLine(at.app, now) || 'one tab'}.`); };
    if (which == null || FRONT.test(which)) {
      const was = (ctx?.made?.() ?? ctx?.shown)?.front;
      if (was?.window !== at.id || !was.tabs?.length) return {};
      const now = await tabsNow(at), a = was.tabs.findIndex((t) => t.selected), b = now.findIndex((t) => t.selected);
      if (a < 0 || b < 0) return {};
      const same = was.tabs[a].title === now[b].title || a === b && was.tabs.length === now.length && !!was.url && was.url === at.now?.url;
      if (!same) throw changed(now);
      return { index: b + 1, title: now[b].title };
    }
    if (!isNumber(which)) {
      const now = await tabsNow(at) ?? [], fits = named(which, now.map((t) => shownTitle({ app: at.app, title: t.title })));
      if (fits.length === 1) return { index: fits[0], title: now[fits[0] - 1].title };
      listed.set(at.id, now);
      if (fits.length) throw new Error(`Nothing was done: ${fits.length} tabs fit "${which}": ${fits.map((i) => `${i} "${shownTitle({ app: at.app, title: now[i - 1].title }).slice(0, 60)}"`).join(', ')}. Give the number of the one they mean, or ask.`);
      throw new Error(`Nothing was done: no tab here is called "${which}". The tabs: ${tabLine(at.app, now) || 'one tab'}. If one of them is what they meant, use its title; else tell them there is no such tab, and open nothing instead.`);
    }
    const i = Number(which);
    if (!read.length) throw new Error('List the tabs of that window first.');
    const list = read.find((tabs) => tabs[i - 1]);
    if (!list) throw new Error(`There is no tab ${i}. This window has ${read[0].length}.`);
    const now = await tabsNow(at), index = sameTab(list, now, i);
    if (!index) throw changed(now);
    return { index, title: now[index - 1].title };
  }

  async function moveTab(what, at, one, ctx) {
    const result = await told(at.app, () => hands('tab', JSON.stringify({ do: what, window: at.id, ...one })));
    const screen = await look(), tabs = screen?.front?.window === at.id && tabLine(at.app, screen.front.tabs);
    ctx?.saw?.(screen, what === 'close');
    if (result.asking) return waitingLine(at.app, result.asking);
    return `${withoutTitles(result.done, at.app)}.${tabs ? ` Tabs now: ${tabs}.` : ''}`;
  }
  /** The window they mean, read only off the screen as they spoke: the same answer before and after something was done early. */
  function windowSeen(which, { shown } = {}) {
    if (!shown) return null;
    const front = shown.moved ?? shown.front, all = [...(shown.windows ?? []), ...(shown.minimized ?? [])];
    if (which == null || FRONT.test(which)) return front?.window ?? null;
    if (isNumber(which)) return all.find((w) => w.id === Number(which))?.id ?? null;
    const fits = [...new Set([...named(which, all.map((w) => w.app)), ...named(which, all.map((w) => shownTitle(w)))])];
    return fits.length === 1 ? all[fits[0] - 1].id : null;
  }
  const boundsOf = (id, { shown } = {}) => (id == null ? null : shown?.windows?.find((w) => w.id === id)?.bounds ?? null);
  /** The top window of an app that is open, by the name they gave it. */
  const windowOf = (name, { shown } = {}) => { const all = shown?.windows ?? [], fits = name ? named(name, all.map((w) => w.app)) : []; return all[fits[0] - 1]?.id ?? null; };
  /** The screen once the windows stand still: macOS tells a moved window's new place a little late, and it would look moved by the person. */
  async function stillScreen() {
    const places = (screen) => JSON.stringify([screen?.front?.window, screen?.windows?.map((w) => [w.id, w.bounds]), screen?.minimized?.map((w) => w.id), screen?.apps]);
    let seen = await look();
    for (const until = performance.now() + stillMs; performance.now() < until;) {
      await new Promise((done) => setTimeout(done, stillMs / 8));
      const now = await look(), same = places(now) === places(seen);
      seen = now;
      if (same) break;
    }
    return seen;
  }
  const pidOf = (screen, app) => { const all = (screen?.apps ?? []).filter((a) => a.app === app); return all.length === 1 ? all[0].pid : undefined; };
  /** What opening this app brought, by its number: the app when it was not among the open ones, or the one window it had none of. Null when that can't be told. Whether the app ran already, its process tells (hands/placerules.swift). */
  function madeBy(before, after, app, front) {
    const pid = pidOf(after, app), had = [...(before.windows ?? []), ...(before.minimized ?? [])];
    if (!pid || !before.apps) return null;
    if (!before.apps.some((a) => a.pid === pid)) return { pid };
    const fresh = (after.windows ?? []).filter((w) => w.pid === pid && !had.some((x) => x.id === w.id));
    return before.all && !had.some((w) => w.pid === pid) && fresh.length === 1 && fresh[0].id === front?.window && !before.all.includes(fresh[0].id) ? { pid, window: fresh[0].id } : null;
  }
  /**
   * Windows and apps moved, and the way back: only the one it was about, only what still stands as Hydra left it, and quit only
   * an app this very act started (hands/place.swift). of: { window } or { app }. opens: it can make that app or a window of it.
   * real, show: only a stand-in was done (a window put away for one to be closed), and this is the act that is still to come.
   */
  const placed = (is, of, act, { opens = false, real, show } = {}) => ({ is, run: async () => {
    const before = await look();
    if (!before) throw new Error('The screen is not known.');
    const began = Date.now();
    const about = (after) => ({ window: of.window, pid: of.window == null ? pidOf(before, of.app) ?? (opens ? pidOf(after, of.app) : undefined) : windowIn(before, of.window)?.pid });
    if (!opens && !about(null).pid) throw new Error('It is not clear which one that is.');
    // An app this act started: did the person use it since? Its first window can come long after, so only a new look tells.
    const undo = async (after, more) => { if (after) await hands('place', JSON.stringify({ before, after, began, act: { ...about(after), ...more }, ...(more.opened && !more.opened.window ? { last: await look() } : {}) })); };
    let result, front;
    try { result = await act((screen) => { front = screen?.front; }); } catch (error) { await undo(await stillScreen(), { failed: true }).catch(() => {}); throw error; }
    const after = await stillScreen(), back = () => undo(after, { opened: opens ? madeBy(before, after, of.app, front) : null });
    // When it asks something, that is shown again. When it fails or is stopped, everything is as it was.
    const final = real && (async (_args, ctx) => {
      let said;
      try { said = await real(ctx); } catch (error) { await back().catch(() => {}); throw error; }
      if (String(said).startsWith('WAITING')) await show(ctx).catch(back).catch(() => {});
      return said;
    });
    return { result, undo: back, final };
  } });
  /** Nothing unsaved in it, as far as the app tells. Not known counts as unsaved: then the whole sentence is waited for. */
  const saved = async (spec) => { try { return (await hands('manage', JSON.stringify(spec))).clean === true; } catch { return false; } };
  const isApp = (name) => (/[/~:]/.test(name) || isWeb(name) ? null : appMeant(name, apps()));
  /** Is what this step brought to the front still there? Asked before calling it done already. where: the window and address it left. */
  async function stands(args, where) {
    const front = (await look())?.front, aim = this.aims(args);
    if (!front) return true;
    return aim && !aim.web ? fitsAim(front, aim) : !where || String(front.window) === where.split(' ')[0];
  }
  const switchTab = async ({ tab, window }, ctx) => { const at = await browser(window, ctx); return moveTab('switch', at, await tabMeant(at, String(tab), ctx), ctx); };

  /** The same thing as many times as they said. */
  async function often(times, run, ctx) {
    let last = '';
    for (let i = 0; i < Math.min(times, MOST); i++) { ctx?.signal?.throwIfAborted(); last = await run(); }
    return times > 1 && typeof last === 'string' ? `${times} times: ${last}` : last;
  }
  async function chooseItem({ path, window, app }, ctx) {
    act();
    const at = window != null ? windowIn(await look(), window) : app ? { app } : await inFront(ctx);
    if (!at) throw new Error(`Window ${window} isn't open any more.`);
    const where = at.app, before = latest()?.front;
    if (isPasswordApp(where)) throw new Error(`Blocked for safety: ${where} is a password manager.`);
    if (path.some((x) => asksLess(x, windowIn(latest(), window ?? at.window) ?? { app: where }))) throw new Error(OWN_HAND);
    const label = path.at(-1), id = window ?? at.window, spec = { path, ...(id != null ? { window: id } : { app }) }, pastes = isPasteLabel(label);
    const win = { ...(windowIn(await look(), id) ?? {}), app: where };
    const choose = (more) => told(where, () => hands('menu', JSON.stringify({ ...spec, ...more })));
    const apple = path.length > 1 && path[0].trim().toLowerCase() === 'apple';
    let result = await choose(apple || pastes || isPayClick(label) || isRiskyClick(label) ? { look: true } : {});
    // Every way to paste goes through the one check of what is on the clipboard.
    if (result.paste) return manual(await tool('act_in_app').execute({ target: id != null ? `window:${id}` : app, steps: [{ do: 'key', key: result.paste }] }, { ...ctx, saidIt: true }), ctx, before);
    if (pastes || isPasteLabel(result.label)) throw new Error("Nothing was pasted: I can't check what this menu item puts in. Use press with the key cmd+v.");
    if (result.needsConfirm) {
      const { target } = result, title = target.title ? ` In front there: "${target.title.slice(0, 80)}".` : '';
      const what = apple ? '' : `${title}${target.selected.length ? ` Selected: ${some(target.selected)}.` : " I can't see what is selected."}`;
      if (!await confirm(`Choose "${result.label ?? label}" in ${apple ? 'the Apple menu' : result.app ?? where}?${what}`, ctx, { deletion: true, sends: true, pay: isPayClick(label, { surface: mayPay(win) }) })) throw new Error('The person said no, so nothing was chosen.');
      ctx?.signal?.throwIfAborted();
      result = await choose({ expect: target });
    }
    const now = await after(ctx, before), done = withoutTitles(result.done, where);
    if (result.asking) return `${done}. It shows a question: "${result.asking.text}" Buttons: ${result.asking.buttons.join(', ')}.`;
    return `${done}.${now || ` In front now: "${shownTitle({ app: where, title: result.front }).slice(0, 80)}".`}`;
  }

  async function pressed({ app, steps: given }, ctx) {
    act();
    const steps = spelledOut(given);
    // The app the helper will really use: "Settings" is System Settings.
    // An app they never named, while another was just asked for: the model has lost its place.
    if (app && ctx?.aim?.app && !named(app, [ctx.aim.app]).length && !named(ctx.aim.app, [app]).length && !named(app, [ctx.said ?? app]).length) throw new Error(`Nothing was typed or pressed: they asked for ${ctx.aim.app} last, not ${app}.`);
    const at = app ? { app: (await hands('resolve', `app:${app}`).catch(() => null))?.running ?? app } : await inFront(ctx), before = latest()?.front;
    // Typed into a browser, an address goes out as surely as an opened one. It counts as one from the moment the field got the focus.
    if (ctx?.others && inBrowser(at.app)) {
      const page = (await look())?.front?.url ?? '', earlier = (ctx.calls ?? []).flatMap((c) => (c.name === 'press' ? c.args?.steps ?? [] : c.name === 'open' ? [{ do: 'open' }] : []));
      const held = [...heldBy([...earlier, { from: true }, ...steps], page)], sites = held.filter(isWeb);
      for (const text of sites) if (!sites.some((x) => x !== text && x.startsWith(text))) await addressFor(text, { ...ctx, in_app: at.app, typed: true });
      // A page gets what is typed in it. A long number or a key they never said is theirs to give; a sign-in code goes in (owner, 2026-12-23).
      const typed = steps.filter((s) => s.do === 'type' || s.do === 'fill').map((s) => s.text ?? ''), codes = typed.filter((t) => !sites.some((x) => x.includes(t)) && codeIn(t, ctx.said));
      const said = new Set(wordsOf(ctx.said)), figures = wordsOf([...earlier.map((s) => (s.do === 'type' || s.do === 'fill') && s.text || ''), ...codes].join(' ')).filter((w) => /\d/.test(w) && !said.has(w)).join('');
      if (codes.length && (figures.length > 8 || codes.some((t) => codeIn(t.replace(/\S*\d\S*/g, ' '), ctx.said))) && !await confirm(`Type ${some(codes)} into this page?`, ctx, { hard: true })) throw new Error('The person said no, so nothing was typed.');
    }
    if (isSettingsApp(at.app)) await theirs(`In System Settings: ${steps.map(stepLine).join(', then ')}?`, ctx);
    return manual(await tool('act_in_app').execute({ target: app ?? `window:${at.window}`, steps }, { ...ctx, saidIt: true, checked: true }), ctx, before);
  }
  const controls = [
    {
      name: 'open',
      shows: true,
      once: () => true,
      sets: () => ['front', 'playing'],
      rests: () => ['front'],
      stands,
      aims: ({ target, in_app }) => (in_app ? { app: in_app } : isWeb(target) ? { web: true } : /[/~]/.test(target) ? null : { app: target.replace(/\.app$/i, ''), maybe: true }),
      description: 'Open an app by name, a website, or a file or folder. The way to go to any address or search a site (open its search address). The home page of any site (mail.google.com for Gmail); a longer address only when they said it, it is on the screen or it came from search_web, never a guess. A tab that is open already is for the tab tool. in_app: only when a particular browser or app was named. another: true when they want one more of a site that is open already.',
      parameters: z.object({ target: z.string().max(2000), in_app: z.string().max(100).optional(), another: z.boolean().optional() }),
      points: ({ target, in_app }, ctx) => boundsOf(windowOf(in_app ?? isApp(target), ctx), ctx),
      early: ({ target, in_app }, ctx) => {
        const app = in_app ? null : isApp(target);
        return app && !isPasswordApp(app) ? placed(`app ${app}`, { app }, (seen) => tools.open({ target: app }, { ...ctx, saw: (...now) => { seen(now[0]); ctx.saw?.(...now); } }), { opens: true }) : null;
      },
      execute: async ({ target, in_app, another }, ctx) => {
        act();
        if (!in_app && !isWeb(target) && !/[/~:]/.test(target)) target = appMeant(target, apps()) ?? target;
        const there = await addressFor(target, { ...ctx, another, in_app });
        ctx?.signal?.throwIfAborted();
        if (there) return `It was open already. ${await switchTab(there, ctx)}`;
        const result = await tool('open').execute({ target, ...(in_app ? { app: in_app } : {}) }, { ...ctx, checked: true });
        const name = in_app ?? target, web = isWeb(target), before = latest()?.front;
        const here = ({ front } = {}) => front && (web ? inBrowser(front.app) && (front.url !== before?.url || front.window !== before?.window) : front.app.toLowerCase() === name.toLowerCase().replace(/\.app$/, ''));
        let screen = await look();
        for (const until = performance.now() + OPENING_MS; !here(screen) && performance.now() < until && !ctx?.signal?.aborted;) screen = await look();
        const front = screen?.front;
        ctx?.saw?.(screen);
        if (web && front && !inBrowser(front.app) && front.window !== before?.window) ctx?.aimed?.(null); // a link that opens in its own app
        return `${result}${front ? ` In front now: ${front.window ? called(front) : front.app}.` : ''}`;
      },
    },
    {
      name: 'app',
      shows: true,
      once: () => true,
      sets: () => ['front'],
      rests: () => ['front'],
      stands,
      aims: ({ do: what, name }) => (what === 'switch' ? { app: name.replace(/\.app$/i, '') } : undefined),
      description: 'An open app as a whole. switch: bring it to the front. hide. quit: a normal quit, it still asks about unsaved work itself. force_quit: only when it is frozen.',
      parameters: z.object({ do: z.enum(['switch', 'hide', 'quit', 'force_quit']), name: z.string().max(100) }),
      points: ({ name }, ctx) => boundsOf(windowOf(name, ctx), ctx),
      early: async ({ do: what, name }, ctx) => {
        const running = (ctx.shown?.apps ?? []).map((a) => a.app), app = running[named(name, running)[0] - 1];
        if (!app || isPasswordApp(app)) return null;
        if (what === 'switch') return placed(`app ${app}`, { app }, () => manage({ do: 'switch', app }, ctx));
        if (what === 'hide') return placed(`hide ${app}`, { app }, () => manage({ do: 'hide', app }, ctx));
        if (what !== 'quit' || ctx.early !== 'same' && !await saved({ do: 'ready_to_quit', app, exact: true, pid: pidOf(ctx.shown, app) })) return null;
        return placed(`quit ${app}`, { app }, () => manage({ do: 'hide', app }, ctx), { real: (now) => manage({ do: 'quit', app }, now), show: (now) => manage({ do: 'switch', app }, now) });
      },
      execute: ({ do: what, name }, ctx) => manage({ do: what, app: name }, ctx),
    },
    {
      name: 'window',
      shows: true,
      several: true,
      once: () => true,
      sets: ({ do: what, window }) => (LAYOUTS[what] ? [`place ${window ?? ''}`] : ['front']),
      rests: ({ do: what, window }) => [...(LAYOUTS[what] ? [`place ${window ?? ''}`] : ['front']), ...(FRONT.test(window ?? '') ? ['front'] : [])],
      stands,
      aims: ({ do: what, window }) => (['focus', 'restore'].includes(what) && !FRONT.test(window ?? '') ? { window } : undefined),
      description: 'One window: close, minimize, restore (a minimized one), focus (bring forward), maximize (fill the screen), full_screen, exit_full_screen, left_half, right_half, top_half, bottom_half, center, next_display, cancel_question (press the Cancel button of a question the app shows). window: "this" for the one in front, else its app or its title ("Notes"), or its number when two are alike. Several windows: one call for each.',
      needs: ['window'],
      parameters: z.object({ do: z.enum(['close', 'minimize', 'restore', 'focus', 'full_screen', 'exit_full_screen', 'cancel_question', ...Object.keys(LAYOUTS)]), window: z.coerce.string().max(200).optional() }),
      points: ({ window }, ctx) => boundsOf(windowSeen(window, ctx), ctx),
      early: async ({ do: what, window }, ctx) => {
        const id = windowSeen(window, ctx), of = { window: id }, is = `window ${what} ${id}`;
        if (id == null) return null;
        if (LAYOUTS[what]) return placed(is, of, () => manage({ do: 'arrange', layout: LAYOUTS[what], window: id }, ctx));
        if (['focus', 'minimize', 'restore'].includes(what)) return placed(is, of, () => manage({ do: what === 'focus' ? 'switch' : what, window: id }, ctx));
        const away = ctx.shown.minimized?.some((w) => w.id === id);
        if (what !== 'close' || away || ctx.early !== 'same' && !await saved({ do: 'ready_to_close', window: id })) return null;
        return placed(is, of, () => manage({ do: 'minimize', window: id }, ctx), { real: (now) => manage({ do: 'close', window: id }, now), show: (now) => manage({ do: 'restore', window: id }, now) });
      },
      execute: async ({ do: what, window }, ctx) => {
        const id = await windowMeant(window, ctx);
        if (LAYOUTS[what]) return manage({ do: 'arrange', layout: LAYOUTS[what], window: id }, ctx);
        return manage({ do: { focus: 'switch', full_screen: 'fullscreen', exit_full_screen: 'exit_fullscreen' }[what] ?? what, window: id }, ctx);
      },
    },
    {
      name: 'tab',
      shows: true,
      several: true,
      once: ({ do: what }) => what === 'close' || what === 'switch',
      acts: ({ do: what, times }) => (['close', 'switch', 'list'].includes(what) ? null : plainActs(`tab ${what}`, times)),
      sets: ({ do: what }) => (what === 'list' ? [] : ['front', 'playing']),
      rests: ({ do: what }) => (what === 'close' || what === 'switch' ? ['front'] : []),
      stands,
      aims: ({ do: what }) => (what === 'list' ? undefined : { web: true }),
      description: 'Browser tabs: switch, close, new, reopen (the last closed one), back, forward, reload, list (when the browser is not in front). tab: "this" for the one in front, else words of its title, copied from the tabs in the screen lines ("Weather"). Several tabs: one call for each, each with its own title. "Go to the ... tab" is switch, never open. To go to an address, use open. window: the number of a browser window other than the front one. times: how often, for new, reopen, back and forward.',
      needs: ['tab'],
      parameters: z.object({ do: z.enum(['list', 'switch', 'close', 'new', 'reopen', 'back', 'forward', 'reload']), tab: z.coerce.string().max(200).optional(), window: z.number().int().optional(), times: z.coerce.number().int().min(1).max(MOST).optional() }),
      points: ({ do: what, window }, ctx) => (what === 'list' ? null : boundsOf(window ?? (inBrowser(ctx.shown?.front?.app) ? ctx.shown.front.window : null), ctx)),
      early: ({ do: what, tab, window }, ctx) => {
        const front = ctx.shown?.moved ? null : ctx.shown?.front, tabs = front?.tabs ?? [];
        if (what !== 'switch' || tab == null || FRONT.test(tab) || !inBrowser(front?.app) || window != null && window !== front.window) return null;
        const fits = isNumber(tab) ? [Number(tab)] : named(tab, tabs.map((t) => shownTitle({ app: front.app, title: t.title }))), to = tabs[fits[0] - 1], from = tabs.findIndex((t) => t.selected);
        if (fits.length !== 1 || !to || from < 0 || to.selected) return null;
        const turnTo = (index, title) => hands('tab', JSON.stringify({ do: 'switch', window: front.window, index, title }));
        return { is: `tab ${front.window} ${fits[0]} ${to.title}`, run: async () => ({
          result: await moveTab('switch', { id: front.window, app: front.app, now: front }, { index: fits[0], title: to.title }, ctx),
          undo: async () => {
            const { tabs: now } = await hands('tab', JSON.stringify({ do: 'list', window: front.window })), at = now.findIndex((t) => t.selected);
            if (now[at]?.title === to.title && now[from]?.title === tabs[from].title) await turnTo(from + 1, tabs[from].title); // else they went on in it themselves
          },
        }) };
      },
      execute: async ({ do: what, tab, window, times = 1 }, ctx) => {
        act();
        const at = await browser(window, ctx);
        ctx?.signal?.throwIfAborted();
        if (what === 'list') {
          const { tabs } = await hands('tab', JSON.stringify({ do: 'list', window: at.id }));
          listed.set(at.id, tabs);
          await after(ctx, at.now);
          return `Tabs of window ${at.id}: ${tabLine(at.app, tabs) || 'one tab'}.`;
        }
        if (what === 'switch' && (tab == null || FRONT.test(tab))) throw new Error('Which tab? Give the words of its title.');
        const one = ['new', 'reopen'].includes(what) ? {} : await tabMeant(at, tab, ctx);
        return often(['new', 'reopen', 'back', 'forward'].includes(what) ? times : 1, () => moveTab(what, at, one, ctx), ctx);
      },
    },
    {
      name: 'menu',
      several: true,
      shows: true,
      acts: menuActs,
      description: "Choose a menu bar item in an app, by its path, like ['File','New'] or ['View','Show Sidebar']. For anything an app can do that no other tool does. window: leave out for the window in front. times: how often, when they want it more than once (undo twice, two new notes).",
      parameters: z.object({ path: z.array(z.string().max(80)).min(1).max(5), window: z.number().int().optional(), app: z.string().max(100).optional(), times: z.coerce.number().int().min(1).max(MOST).optional() }),
      execute: ({ times = 1, ...args }, ctx) => often(times, () => chooseItem(args, ctx), ctx),
    },
    {
      name: 'read',
      outside: ({ app }) => !isSettingsApp(app ?? latest()?.front?.app),
      description: "Read what a window shows: its text and its controls with ids. Use it for any question about what is on screen, and before pressing something you can't name. app: leave out for the window in front; a window's number for one behind it or on another display.",
      parameters: z.object({ app: z.coerce.string().max(100).optional() }),
      execute: async ({ app }, ctx) => {
        const before = latest()?.front, text = await tool('read_window').execute({ target: app == null ? 'front' : isNumber(app) ? `window:${Number(app)}` : app }, { ...ctx, saidIt: true });
        await after(ctx, before);
        return text;
      },
    },
    {
      name: 'press',
      shows: true,
      several: true,
      rests: ({ steps }) => (steps.every((s) => s.do === 'scroll') ? ['front'] : []),
      acts: pressActs,
      once: ({ steps }) => steps.every((s) => s.do === 'scroll'),
      description: "Work inside a window. Steps run in order: {do:'click_text', text} a button, link or tab by its visible words; {do:'click', id} by an id from read; {do:'fill', field, text} replace a named field's text; {do:'type', text} at the cursor, word for word as they said it, spelled out; {do:'key', key} like 'return', 'cmd+a', 'escape'; {do:'scroll', direction, to_end} (needs no click first); {do:'choose', field, option}. near: words beside it when several look alike. times: how often to do a step (backspace three times is one key step with times 3). Put the whole job in one call. Never pay, send, post or delete unless asked for exactly that.",
      parameters: z.object({
        app: z.string().max(100).optional(),
        steps: z.array(z.object({
          do: z.enum(['click_text', 'click', 'fill', 'type', 'key', 'scroll', 'choose']),
          text: z.string().optional(), id: z.number().int().optional(), field: z.string().optional(), option: z.string().optional(), key: z.string().optional(),
          direction: z.enum(['up', 'down', 'left', 'right']).optional(), to_end: z.boolean().optional(), near: z.string().optional(), times: z.coerce.number().int().min(1).max(MOST).optional(),
        })).min(1).max(20),
      }),
      hand: true,
      outside: ({ app }) => !isSettingsApp(app ?? latest()?.front?.app),
      brought: (text) => text.includes('\n'),
      execute: pressed,
    },
    {
      name: 'edit',
      shows: true,
      several: true,
      acts: ({ do: what, times }) => pressActs({ steps: [{ do: 'key', key: EDITS[what], times }] }),
      description: 'One key or shortcut in the window in front: undo or redo the last change, zoom in or out, delete the word before the cursor, select all, copy, enter, escape, backspace, an arrow key. times: how often they want it.',
      parameters: z.object({ do: z.enum(Object.keys(EDITS)), app: z.string().max(100).optional(), times: z.coerce.number().int().min(1).max(MOST).optional() }),
      hand: true,
      outside: ({ app }) => !isSettingsApp(app ?? latest()?.front?.app),
      brought: (text) => text.includes('\n'),
      execute: ({ do: what, app, times }, ctx) => pressed({ app, steps: [{ do: 'key', key: EDITS[what], times }] }, ctx),
    },
    {
      name: 'mac',
      shows: (args) => given(args) !== undefined,
      once: ({ change }) => change == null,
      still: true,
      sets: (args) => (given(args) === undefined ? [] : [`mac ${args.setting}`]),
      rests: ({ setting, change }) => (change == null ? [`mac ${setting}`] : []),
      description: "The Mac's sound, screen and network: volume, muted, output (speakers), microphone (its level), microphone_muted, input (which microphone), brightness, dark_mode, wifi. Give level (0 to 100) or change (like -10; a bit is 10) for volume, microphone and brightness; on for the switches; name for output and input. With none of them it tells you what it is now. Make anything louder only when their own words just now ask for it.",
      parameters: z.object({
        setting: z.enum(['volume', 'muted', 'output', 'microphone', 'microphone_muted', 'input', 'brightness', 'dark_mode', 'wifi']),
        level: z.number().min(0).max(100).optional(), change: z.number().min(-100).max(100).optional(), on: z.boolean().optional(), name: z.string().max(100).optional(),
      }),
      early: async (args, ctx) => {
        const { setting, change } = args, to = given(args);
        if (to === undefined || !['volume', 'muted', 'brightness', 'dark_mode'].includes(setting)) return null;
        const was = (await hands('mac', JSON.stringify({ get: true }))).now[setting];
        if (was === undefined || setting === 'muted' && to !== true || setting === 'volume' && !(change != null ? change < 0 : to < was)) return ctx.early === 'same' ? { is: isMac(args) } : null;
        return { is: isMac(args), run: async () => {
          const result = await tools.mac(args, ctx), set = (await hands('mac', JSON.stringify({ get: true }))).now[setting];
          return { result, undo: async () => {
            const { now } = await hands('mac', JSON.stringify({ get: true }));
            if (now[setting] === set && set !== was) await hands('mac', JSON.stringify({ set: setting, value: was, ...(setting === 'volume' ? { seen: set } : {}) })); // else they changed it themselves
          } };
        } };
      },
      execute: async (args, ctx) => {
        const { setting, change } = args, list = { output: 'outputs', input: 'inputs' }[setting], label = setting.replace('_', ' ');
        const { now } = await hands('mac', JSON.stringify({ get: true })), was = now[setting];
        if (given(args) === undefined) {
          if (was === undefined) return `This Mac doesn't say what its ${label} is.`;
          return `${label}: ${plainly(was)}.${list ? ` There are: ${now[list].join(', ')}.` : ''}${setting === 'volume' && now.muted ? ' It is muted.' : ''}`;
        }
        act();
        if (change != null && was === undefined) throw new Error(`This Mac can't set its ${label} here.`);
        const value = change != null ? Math.max(0, Math.min(100, Math.round(was + change))) : given(args);
        const louder = setting === 'volume' && value > (was ?? -1) || setting === 'muted' && value === false && was !== false;
        if (louder) await theirs(setting === 'muted' ? 'Turn the sound back on?' : `Turn the volume up to ${value} percent?`, ctx);
        else if (setting === 'wifi' && value === false) await theirs("Turn Wi-Fi off? I can't hear you until it is back on.", ctx, true);
        else await theirs(`Change the ${label} to ${plainly(value)}?`, ctx);
        const result = await hands('mac', JSON.stringify({ set: setting, value, ...(louder ? { seen: was } : {}) }));
        return `${label} is ${plainly(result.is)} now, it was ${plainly(result.was)}.${setting === 'volume' && result.now.muted && value > 0 ? ' The sound is still muted.' : ''}${setting === 'microphone_muted' && value ? " You can't hear them until it is on again: say so." : ''}`;
      },
    },
    {
      name: 'media',
      description: 'The music or video that played last, in any app: play, pause, next, previous. times: how many songs to skip.',
      shows: true,
      once: () => true,
      still: true,
      sets: () => ['playing'],
      several: true,
      rests: ({ do: what }) => (['play', 'pause'].includes(what) ? ['playing'] : []),
      acts: ({ do: what, times }) => (['play', 'pause'].includes(what) ? null : plainActs(what, times, true)),
      parameters: z.object({ do: z.enum(['play', 'pause', 'next', 'previous']), times: z.coerce.number().int().min(1).max(MOST).optional() }),
      early: ({ do: what }) => (what === 'pause' ? { is: 'pause', run: async () => {
        act();
        const { done } = await hands('media', 'pause');
        return { result: `${done}.`, undo: async () => { if (done === 'it is quiet now') await hands('media', 'play'); } };
      } } : null),
      execute: async ({ do: what, times = 1 }, ctx) => { act(); if (what === 'play') await theirs('Start playing?', ctx); return often(['play', 'pause'].includes(what) ? 1 : times, async () => `${(await hands('media', what)).done}.`, ctx); },
    },
    {
      name: 'menu_bar',
      shows: ({ press }) => !!press?.length,
      still: true,
      description: "The right side of the Mac's menu bar, with Control Center: Focus and Do Not Disturb, Bluetooth, AirDrop, Wi-Fi networks, Stage Manager, screen mirroring. open: the item, usually Control Center. press: what to press inside it, in order, like ['Focus','Do Not Disturb']. Without press it tells you what is there.",
      parameters: z.object({ open: z.string().max(80), press: z.array(z.string().max(80)).max(5).optional() }),
      execute: async ({ open, press = [] }, ctx) => {
        act();
        if (press.length) await theirs(`Press ${press.join(', ')} in ${open}?`, ctx);
        if ([open, ...press].some((x) => asksLess(x))) throw new Error(OWN_HAND);
        const risky = press.find(isRiskyClick);
        if (risky && !await confirm(`Press "${risky}" in ${open}?`, ctx, { deletion: true, sends: true, pay: isPayClick(risky) })) throw new Error('The person said no, so nothing was pressed.');
        const { opened, pressed, controls } = await hands('menu-bar', JSON.stringify({ open, press }));
        const lines = controls.map((c) => `${c.name}${c.value ? ` (${c.kind === 'CheckBox' ? (c.value === '0' ? 'off' : 'on') : c.value})` : ''}`).join(', ');
        return `${pressed.length ? `Pressed ${pressed.join(', then ')} in ${opened}.` : `${opened} was opened and closed again.`} It showed: ${lines || 'nothing'}.`;
      },
    },
    {
      name: 'mac_settings',
      sets: () => ['front'],
      aims: () => ({ app: 'System Settings' }),
      description: "Open a page of the Mac's System Settings by name (Displays, Focus, Bluetooth, Keyboard, Notifications, Battery, Privacy & Security) and read it. For every Mac setting the other tools don't have: then press what they asked for, with app System Settings.",
      parameters: z.object({ page: z.string().max(80) }),
      execute: async ({ page }, ctx) => {
        act();
        const { done } = await hands('settings-page', JSON.stringify({ pane: page }));
        const text = await tool('read_window').execute({ target: 'System Settings' }, { ...ctx, saidIt: true });
        ctx?.saw?.(await look());
        return `${done}. ${typeof text === 'string' ? text.slice(0, 5000) : ''}`;
      },
    },
    {
      name: 'hydra_setting',
      shows: ({ value }) => value != null,
      once: () => true,
      still: true,
      sets: ({ name, value }) => (value == null ? [] : [`hydra ${name}`]),
      rests: ({ name }) => [`hydra ${name}`],
      description: `Hydra's own settings: ${HYDRA_SETTINGS.map((x) => x.name).join(', ')}. value: on, off, a number or one of its choices. Without value it tells you what it is now and the choices. Keys, sign-ins and Phone View are changed by hand on its settings page.`,
      parameters: z.object({ name: z.string().max(80), value: z.string().max(120).optional() }),
      execute: async ({ name, value }, ctx) => {
        const setting = pickSetting(name), before = setting && settingNow(setting, hydra.state());
        if (!setting) throw new Error(`Hydra has no setting called ${name}. It has: ${HYDRA_SETTINGS.map((x) => x.name).join(', ')}.`);
        if (!before) throw new Error(`${setting.name} can't be changed on this Mac right now.`);
        const choices = before.choices ? ` Choices: ${before.choices.map((c) => c.label).join(', ')}.` : '';
        if (value == null) return `${setting.name} is ${before.label}.${choices}`;
        const next = before.find(value);
        if (!next) throw new Error(`${setting.name} can't be ${value}.${choices || (before.number ? ' Give a number from 0 to 100.' : ' It can be on or off.')}`);
        if (next.label === before.label) return `${setting.name} is already ${before.label}.`;
        await theirs(`Change ${setting.name} to ${next.label}?`, ctx, setting.power && next.on);
        await hydra.apply(next.id);
        const after = settingNow(setting, hydra.state());
        if (after?.label !== next.label) throw new Error(`${setting.name} is still ${after?.label ?? before.label}.`);
        return `${setting.name} is ${after.label} now, it was ${before.label}.`;
      },
    },
    {
      name: 'hydra_page',
      shows: true,
      once: () => true,
      sets: () => ['front'],
      rests: () => ['front'],
      description: `Show one of Hydra's own pages: ${PAGES.map(([name]) => name).join(', ')}.`,
      parameters: z.object({ page: z.enum(PAGES.map(([name]) => name)) }),
      execute: async ({ page }, ctx) => { await show().execute({ kind: 'navigate', href: pageOf.get(page) }, ctx); return `Hydra shows ${page}.`; },
    },
    {
      name: 'search_web',
      outside: () => true,
      description: 'Search the web for something current or that you are not sure of, then answer in your own words.',
      parameters: z.object({ query: z.string().max(300) }),
      execute: async ({ query }, ctx) => {
        const result = await tool('web_search').execute({ query }, ctx);
        const text = typeof result === 'string' ? result : (result?.content ?? []).map?.((p) => p.text ?? '').join('\n') ?? String(result?.content ?? '');
        return text.slice(0, 6000);
      },
    },
  ];
  const tools = Object.fromEntries(controls.map((t) => [t.name, t.execute]));
  return controls;
}
