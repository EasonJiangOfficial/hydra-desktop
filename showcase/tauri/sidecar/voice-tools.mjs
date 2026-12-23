import { z } from 'zod';
import { inBrowser } from './hardlimits-core.mjs';
import { SETTINGS as HYDRA_SETTINGS, pickSetting, settingNow } from './hydra-settings.mjs';
import { isPasswordApp, isPasteLabel, isPayClick, isRiskyClick, isSettingsApp } from './safety.mjs';
import { ourWindows, shownTitle, withoutTitles } from './voice-context.mjs';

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
const plainly = (v) => (v === true ? 'on' : v === false ? 'off' : v ?? 'not known');

/** Which tab of the list the window has now is number i of the list the model read. null when that can't be told. */
export function sameTab(read, now, i) {
  const { title } = read[i - 1], at = (list) => list.flatMap((t, k) => (t.title === title ? [k + 1] : []));
  if (read.length === now.length && read.every((t, k) => t.title === now[k].title)) return i;
  return at(read).length === 1 && at(now).length === 1 ? at(now)[0] : null;
}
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
export function createVoiceTools({ tool, hands, look: watch, latest, show, confirm, allowed, hydra }) {
  const look = async () => ourWindows(await watch());
  const act = () => { if (!allowed()) throw new Error("Acting on the Mac is turned off in Hydra's settings. Say so."); };
  const windowIn = (screen, id) => [...(screen?.windows ?? []), ...(screen?.minimized ?? [])].find((w) => w.id === id);
  const called = (w) => `${w.app}, window ${w.window ?? w.id} "${shownTitle(w).slice(0, 80)}"`;
  /** The window in front, when it is still the one that was there as they spoke. */
  async function inFront(ctx) {
    const screen = await look(), now = screen?.front, meant = ctx?.shown === undefined ? now : ctx.made?.()?.front ?? ctx.shown?.moved ?? ctx.shown?.front;
    if (ctx?.shown === null && !meant) throw new Error("Nothing was done: I couldn't see the screen when they spoke. Look with read, then give the window's number.");
    if (!meant?.window || !now?.window) throw new Error('No window is in front.');
    if (meant.window !== now.window) throw new Error(`Nothing was done: ${called(now)} is in front now, and when they spoke it was ${called(meant)}. Give the number of the one they mean.`);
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

  /** Several to close, asked for in one call: by the numbers they were shown with, stopping at the first that asks or fails. */
  async function each(numbers, ctx, one) {
    const results = [];
    for (const n of new Set(numbers)) {
      ctx?.signal?.throwIfAborted();
      try { results.push(await one(n)); } catch (error) {
        if (!results.length || ctx?.signal?.aborted) throw error;
        results.push(`The next one stayed open: ${String(error?.message ?? error)}`);
      }
      if (/^(?:WAITING|The next one)/.test(results.at(-1))) break;
    }
    return results.join(' ');
  }

  const listed = new Map(); // window -> the tabs the model got when it asked for the list of a window that was not in front
  const tabLine = (app, tabs) => tabs?.map((t, i) => `${i + 1} "${shownTitle({ app, title: t.title }).slice(0, 60)}"${t.selected ? ' (this one)' : ''}`).join(', ');
  const tabsNow = async (at) => (at.now?.tabs?.length && at.now.tabs.length < 40 ? at.now.tabs : (await hands('tab', JSON.stringify({ do: 'list', window: at.id }))).tabs);
  /** The tab they mean, by its place now and its title. Its number only means something in the list the model read. */
  async function tabMeant(at, i, ctx) {
    const seen = ctx?.shown === undefined ? at.now : ctx.shown?.front, read = [seen?.window === at.id ? seen.tabs : null, listed.get(at.id)].filter((list) => list?.length);
    const changed = (now) => { listed.set(at.id, now); return new Error(`The tabs changed, so nothing was done. Tabs now: ${tabLine(at.app, now) || 'one tab'}.`); };
    if (i == null) {
      const was = (ctx?.made?.() ?? ctx?.shown)?.front;
      if (was?.window !== at.id || !was.tabs?.length) return {};
      const now = await tabsNow(at), a = was.tabs.findIndex((t) => t.selected), b = now.findIndex((t) => t.selected);
      if (a < 0 || b < 0) return {};
      const same = was.tabs[a].title === now[b].title || a === b && was.tabs.length === now.length && !!was.url && was.url === at.now?.url;
      if (!same) throw changed(now);
      return { index: b + 1, title: now[b].title };
    }
    if (!read.length) throw new Error('List the tabs of that window first.');
    const list = read.find((tabs) => tabs[i - 1]);
    if (!list) throw new Error(`There is no tab ${i}. This window has ${read[0].length}.`);
    const now = await tabsNow(at), index = sameTab(list, now, i);
    if (!index) throw changed(now);
    return { index, title: now[index - 1].title };
  }

  return [
    {
      name: 'open',
      shows: true,
      once: () => true,
      description: 'Open an app by name, a website, or a file or folder. The way to go to any address or search a site (open its search address). Only an address they said, one on the screen or one you are sure exists, never a guess. in_app: only when a particular browser or app was named.',
      parameters: z.object({ target: z.string().max(2000), in_app: z.string().max(100).optional() }),
      execute: async ({ target, in_app }, ctx) => {
        act();
        const result = await tool('open').execute({ target, ...(in_app ? { app: in_app } : {}) }, ctx);
        const name = in_app ?? target, web = /^(?:https?:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,})/i.test(target), before = latest()?.front;
        const here = ({ front } = {}) => front && (web ? inBrowser(front.app) && (front.url !== before?.url || front.window !== before?.window) : front.app.toLowerCase() === name.toLowerCase().replace(/\.app$/, ''));
        let screen = await look();
        for (const until = performance.now() + OPENING_MS; !here(screen) && performance.now() < until && !ctx?.signal?.aborted;) screen = await look();
        const front = screen?.front;
        ctx?.saw?.(screen);
        return `${result}${front ? ` In front now: ${front.window ? called(front) : front.app}.` : ''}`;
      },
    },
    {
      name: 'app',
      shows: true,
      once: () => true,
      description: 'An open app as a whole. switch: bring it to the front. hide. quit: a normal quit, it still asks about unsaved work itself. force_quit: only when it is frozen.',
      parameters: z.object({ do: z.enum(['switch', 'hide', 'quit', 'force_quit']), name: z.string().max(100) }),
      execute: ({ do: what, name }, ctx) => manage({ do: what, app: name }, ctx),
    },
    {
      name: 'window',
      shows: true,
      once: () => true,
      description: 'One window: close, minimize, restore (a minimized one), focus (bring forward), maximize (fill the screen), full_screen, exit_full_screen, left_half, right_half, top_half, bottom_half, center, next_display, cancel_question (press the Cancel button of a question the app shows). window: its number from the screen lines; leave it out for the window in front. also: only when they asked to close several, the numbers of the others, all in this one call.',
      parameters: z.object({ do: z.enum(['close', 'minimize', 'restore', 'focus', 'full_screen', 'exit_full_screen', 'cancel_question', ...Object.keys(LAYOUTS)]), window: z.number().int().optional(), also: z.array(z.number().int()).max(20).optional() }),
      execute: async ({ do: what, window, also = [] }, ctx) => {
        if (what === 'close' && also.length) return each([window ?? (await inFront(ctx)).window, ...also], ctx, (id) => manage({ do: 'close', window: id }, ctx));
        const id = window ?? (await inFront(ctx)).window;
        if (LAYOUTS[what]) return manage({ do: 'arrange', layout: LAYOUTS[what], window: id }, ctx);
        return manage({ do: { focus: 'switch', full_screen: 'fullscreen', exit_full_screen: 'exit_fullscreen' }[what] ?? what, window: id }, ctx);
      },
    },
    {
      name: 'tab',
      shows: true,
      once: ({ do: what }) => what === 'close' || what === 'switch',
      description: 'Browser tabs: list (when the browser is not in front), switch (to tab number `tab`), close, new, reopen (the last closed one), back, forward, reload. tab: its number in the tab list; leave it out for the tab in front. "Go to the ... tab" is switch, with the number of the tab whose title fits best, never open. To go to an address, use open. window: a browser window other than the front one. also: only when they asked to close several, the numbers of the others, all in this one call.',
      parameters: z.object({ do: z.enum(['list', 'switch', 'close', 'new', 'reopen', 'back', 'forward', 'reload']), tab: z.number().int().optional(), window: z.number().int().optional(), also: z.array(z.number().int()).max(40).optional() }),
      execute: async function run({ do: what, tab, window, also = [] }, ctx) {
        if (what === 'close' && also.length) {
          const here = ctx?.shown?.front?.tabs?.findIndex((t) => t.selected) + 1;
          return each([tab ?? (here || undefined), ...also], ctx, (one) => run({ do: 'close', tab: one, window }, ctx));
        }
        act();
        const at = await browser(window, ctx);
        ctx?.signal?.throwIfAborted();
        if (what === 'list') {
          const { tabs } = await hands('tab', JSON.stringify({ do: 'list', window: at.id }));
          listed.set(at.id, tabs);
          await after(ctx, at.now);
          return `Tabs of window ${at.id}: ${tabLine(at.app, tabs) || 'one tab'}.`;
        }
        if (what === 'switch' && tab == null) throw new Error('Which tab? Give its number.');
        const one = ['new', 'reopen'].includes(what) ? {} : await tabMeant(at, tab, ctx);
        const result = await told(at.app, () => hands('tab', JSON.stringify({ do: what, window: at.id, ...one })));
        const screen = await look(), tabs = screen?.front?.window === at.id && tabLine(at.app, screen.front.tabs);
        ctx?.saw?.(screen, what === 'close');
        if (result.asking) return waitingLine(at.app, result.asking);
        return `${withoutTitles(result.done, at.app)}.${tabs ? ` Tabs now: ${tabs}.` : ''}`;
      },
    },
    {
      name: 'menu',
      description: "Choose a menu bar item in an app, by its path, like ['File','New'] or ['View','Show Sidebar']. For anything an app can do that no other tool does. window: leave out for the window in front.",
      parameters: z.object({ path: z.array(z.string().max(80)).min(1).max(5), window: z.number().int().optional(), app: z.string().max(100).optional() }),
      execute: async ({ path, window, app }, ctx) => {
        act();
        const at = window != null ? windowIn(await look(), window) : app ? { app } : await inFront(ctx);
        if (!at) throw new Error(`Window ${window} isn't open any more.`);
        const where = at.app, before = latest()?.front;
        if (isPasswordApp(where)) throw new Error(`Blocked for safety: ${where} is a password manager.`);
        const label = path.at(-1), id = window ?? at.window, spec = { path, ...(id != null ? { window: id } : { app }) }, pastes = isPasteLabel(label);
        const choose = (more) => told(where, () => hands('menu', JSON.stringify({ ...spec, ...more })));
        const apple = path.length > 1 && path[0].trim().toLowerCase() === 'apple';
        let result = await choose(apple || pastes || isPayClick(label) || isRiskyClick(label) ? { look: true } : {});
        // Every way to paste goes through the one check of what is on the clipboard.
        if (result.paste) return manual(await tool('act_in_app').execute({ target: id != null ? `window:${id}` : app, steps: [{ do: 'key', key: result.paste }] }, { ...ctx, saidIt: true }), ctx, before);
        if (pastes || isPasteLabel(result.label)) throw new Error("Nothing was pasted: I can't check what this menu item puts in. Use press with the key cmd+v.");
        if (result.needsConfirm) {
          const { target } = result, title = target.title ? ` In front there: "${target.title.slice(0, 80)}".` : '';
          const what = apple ? '' : `${title}${target.selected.length ? ` Selected: ${some(target.selected)}.` : " I can't see what is selected."}`;
          if (!await confirm(`Choose "${result.label ?? label}" in ${apple ? 'the Apple menu' : result.app ?? where}?${what}`, ctx, { deletion: true, pay: isPayClick(label) })) throw new Error('The person said no, so nothing was chosen.');
          ctx?.signal?.throwIfAborted();
          result = await choose({ expect: target });
        }
        const now = await after(ctx, before), done = withoutTitles(result.done, where);
        if (result.asking) return `${done}. It shows a question: "${result.asking.text}" Buttons: ${result.asking.buttons.join(', ')}.`;
        return `${done}.${now || ` In front now: "${shownTitle({ app: where, title: result.front }).slice(0, 80)}".`}`;
      },
    },
    {
      name: 'read',
      outside: ({ app }) => !isSettingsApp(app ?? latest()?.front?.app),
      description: "Read what a window shows: its text and its controls with ids. Use it for any question about what is on screen, and before pressing something you can't name. app: leave out for the window in front.",
      parameters: z.object({ app: z.string().max(100).optional() }),
      execute: async ({ app }, ctx) => {
        const before = latest()?.front, text = await tool('read_window').execute({ target: app ?? 'front' }, { ...ctx, saidIt: true });
        await after(ctx, before);
        return text;
      },
    },
    {
      name: 'press',
      shows: true,
      once: ({ steps }) => steps.every((s) => s.do === 'scroll'),
      description: "Work inside a window. Steps run in order: {do:'click_text', text} a button, link or tab by its visible words; {do:'click', id} by an id from read; {do:'fill', field, text} replace a named field's text; {do:'type', text} at the cursor; {do:'key', key} like 'return', 'cmd+a', 'escape'; {do:'scroll', direction, to_end} (needs no click first); {do:'choose', field, option}. near: words beside it when several look alike. Put the whole job in one call. Never pay, send, post or delete unless asked for exactly that.",
      parameters: z.object({
        app: z.string().max(100).optional(),
        steps: z.array(z.object({
          do: z.enum(['click_text', 'click', 'fill', 'type', 'key', 'scroll', 'choose']),
          text: z.string().optional(), id: z.number().int().optional(), field: z.string().optional(), option: z.string().optional(), key: z.string().optional(),
          direction: z.enum(['up', 'down', 'left', 'right']).optional(), to_end: z.boolean().optional(), near: z.string().optional(),
        })).min(1).max(20),
      }),
      hand: true,
      outside: ({ app }) => !isSettingsApp(app ?? latest()?.front?.app),
      execute: async ({ app, steps }, ctx) => {
        act();
        // The app the helper will really use: "Settings" is System Settings.
        const at = app ? { app: (await hands('resolve', `app:${app}`).catch(() => null))?.running ?? app } : await inFront(ctx), before = latest()?.front;
        if (isSettingsApp(at.app)) await theirs(`In System Settings: ${steps.map(stepLine).join(', then ')}?`, ctx);
        return manual(await tool('act_in_app').execute({ target: app ?? `window:${at.window}`, steps }, { ...ctx, saidIt: true }), ctx, before);
      },
    },
    {
      name: 'mac',
      shows: (args) => given(args) !== undefined,
      once: ({ change }) => change == null,
      description: "The Mac's sound, screen and network: volume, muted, output (speakers), microphone (its level), microphone_muted, input (which microphone), brightness, dark_mode, wifi. Give level (0 to 100) or change (like -10; a bit is 10) for volume, microphone and brightness; on for the switches; name for output and input. With none of them it tells you what it is now. Make anything louder only when their own words just now ask for it.",
      parameters: z.object({
        setting: z.enum(['volume', 'muted', 'output', 'microphone', 'microphone_muted', 'input', 'brightness', 'dark_mode', 'wifi']),
        level: z.number().min(0).max(100).optional(), change: z.number().min(-100).max(100).optional(), on: z.boolean().optional(), name: z.string().max(100).optional(),
      }),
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
      description: 'The music or video that played last, in any app: play, pause, next, previous.',
      shows: true,
      once: () => true,
      parameters: z.object({ do: z.enum(['play', 'pause', 'next', 'previous']) }),
      execute: async ({ do: what }, ctx) => { act(); if (what === 'play') await theirs('Start playing?', ctx); return `${(await hands('media', what)).done}.`; },
    },
    {
      name: 'menu_bar',
      shows: ({ press }) => !!press?.length,
      description: "The right side of the Mac's menu bar, with Control Center: Focus and Do Not Disturb, Bluetooth, AirDrop, Wi-Fi networks, Stage Manager, screen mirroring. open: the item, usually Control Center. press: what to press inside it, in order, like ['Focus','Do Not Disturb']. Without press it tells you what is there.",
      parameters: z.object({ open: z.string().max(80), press: z.array(z.string().max(80)).max(5).optional() }),
      execute: async ({ open, press = [] }, ctx) => {
        act();
        if (press.length) await theirs(`Press ${press.join(', ')} in ${open}?`, ctx);
        const risky = press.find(isRiskyClick);
        if (risky && !await confirm(`Press "${risky}" in ${open}?`, ctx, { deletion: true, pay: isPayClick(risky) })) throw new Error('The person said no, so nothing was pressed.');
        const { opened, pressed, controls } = await hands('menu-bar', JSON.stringify({ open, press }));
        const lines = controls.map((c) => `${c.name}${c.value ? ` (${c.kind === 'CheckBox' ? (c.value === '0' ? 'off' : 'on') : c.value})` : ''}`).join(', ');
        return `${pressed.length ? `Pressed ${pressed.join(', then ')} in ${opened}.` : `${opened} was opened and closed again.`} It showed: ${lines || 'nothing'}.`;
      },
    },
    {
      name: 'mac_settings',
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
}
