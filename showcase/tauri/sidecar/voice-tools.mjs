import { z } from 'zod';
import { inBrowser } from './hardlimits-core.mjs';
import { SETTINGS as HYDRA_SETTINGS, pickSetting, settingNow } from './hydra-settings.mjs';
import { isPasswordApp, isPayClick, isRiskyClick, isSettingsApp } from './safety.mjs';
import { shownTitle } from './voice-context.mjs';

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
const plainly = (v) => (v === true ? 'on' : v === false ? 'off' : v ?? 'not known');

/** The app's own question about the thing being closed. Hydra says it and waits: the answer is the person's. */
const waitingLine = (app, { text, buttons }) => `WAITING: nothing is closed yet. ${app} is asking: "${text}" Its buttons: ${buttons.join(', ')}. Say that in one short sentence and wait for the answer. Don't choose for the person.`;

/**
 * The voice's whole set of controls, each a thin wrapper over the Mac tools and their guards. Every result says what the Mac shows now.
 * tool(name): one of createTools' tools. hands: its helper. look(): a fresh screen. show: hydra_show.
 * hydra: { state(), apply(id) }, its own settings page.
 * ctx.outside: the model has read a window or the web in this request, so what it asks for may be their words, not the person's.
 */
export function createVoiceTools({ tool, hands, look, latest, show, confirm, allowed, hydra }) {
  const act = () => { if (!allowed()) throw new Error("Acting on the Mac is turned off in Hydra's settings. Say so."); };
  const windowIn = (screen, id) => [...(screen?.windows ?? []), ...(screen?.minimized ?? [])].find((w) => w.id === id);
  const frontId = async () => {
    const front = (latest() ?? await look())?.front;
    if (!front?.window) throw new Error('No window is in front.');
    return front.window;
  };
  async function manage(args, ctx) {
    act();
    const result = await tool('manage_app').execute(args, { ...ctx, saidIt: true });
    return typeof result === 'object' ? waitingLine(result.app, result.asking) : result.replace(/^Done: /, '');
  }
  /** Changing a setting is the person's own request. After reading somebody else's words it takes a real yes, Approve all or not. */
  async function theirs(question, ctx, always = false) {
    if ((ctx?.outside || always) && !await confirm(question, ctx, { hard: true })) throw new Error('The person said no, so nothing was changed.');
    ctx?.signal?.throwIfAborted();
  }
  async function browser(id) {
    const screen = await look(), front = screen?.front;
    if (id != null) {
      const w = windowIn(screen, id);
      if (!w) throw new Error(`Window ${id} isn't open any more.`);
      if (!inBrowser(w.app)) throw new Error(`Window ${id} is ${w.app}, not a browser.`);
      return { id, app: w.app, tabs: front?.window === id ? front.tabs ?? [] : null };
    }
    if (front && inBrowser(front.app) && front.window) return { id: front.window, app: front.app, tabs: front.tabs ?? [] };
    const w = screen?.windows?.find((x) => inBrowser(x.app));
    if (!w) throw new Error('No browser window is open.');
    return { id: w.id, app: w.app, tabs: null };
  }

  // The tabs of each browser window as the model was shown them: a tab's number only means something in that list.
  const shown = { has: (id) => latest()?.front?.window === id || listed.has(id), get: (id) => (latest()?.front?.window === id ? latest().front.tabs : listed.get(id)), set: (id, tabs) => listed.set(id, tabs) };
  const listed = new Map();
  const tabLine = (app, tabs) => tabs?.map((t, i) => `${i + 1} "${shownTitle({ app, title: t.title }).slice(0, 60)}"${t.selected ? ' (this one)' : ''}`).join(', ');

  return [
    {
      name: 'open',
      shows: true,
      once: () => true,
      description: 'Open an app by name, a website, or a file or folder. The way to go to any address or search a site (open its search address). in_app: only when a particular browser or app was named.',
      parameters: z.object({ target: z.string().max(2000), in_app: z.string().max(100).optional() }),
      execute: async ({ target, in_app }, ctx) => {
        act();
        const result = await tool('open').execute({ target, ...(in_app ? { app: in_app } : {}) }, ctx);
        const name = in_app ?? target, web = /^(?:https?:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,})/i.test(target), before = latest()?.front;
        const here = ({ front } = {}) => front && (web ? inBrowser(front.app) && (front.url !== before?.url || front.window !== before?.window) : front.app.toLowerCase() === name.toLowerCase().replace(/\.app$/, ''));
        let screen = await look();
        for (const until = performance.now() + OPENING_MS; !here(screen) && performance.now() < until && !ctx?.signal?.aborted;) screen = await look();
        const front = screen?.front;
        return `${result}${front ? ` In front now: ${front.app}${front.title ? ` "${shownTitle(front).slice(0, 80)}"` : ''}.` : ''}`;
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
      once: ({ window }) => window != null,
      description: 'One window: close, minimize, restore (a minimized one), focus (bring forward), maximize (fill the screen), full_screen, exit_full_screen, left_half, right_half, top_half, bottom_half, center, next_display, cancel_question (press the Cancel button of a question the app shows). window: its number from the screen lines; leave it out for the window in front.',
      parameters: z.object({ do: z.enum(['close', 'minimize', 'restore', 'focus', 'full_screen', 'exit_full_screen', 'cancel_question', ...Object.keys(LAYOUTS)]), window: z.number().int().optional() }),
      execute: async ({ do: what, window }, ctx) => {
        const id = window ?? await frontId();
        if (LAYOUTS[what]) return manage({ do: 'arrange', layout: LAYOUTS[what], window: id }, ctx);
        return manage({ do: { focus: 'switch', full_screen: 'fullscreen', exit_full_screen: 'exit_fullscreen' }[what] ?? what, window: id }, ctx);
      },
    },
    {
      name: 'tab',
      shows: true,
      description: 'Browser tabs: list (when the browser is not in front), switch (to tab number `tab`), close, new, reopen (the last closed one), back, forward, reload. tab: its number in the tab list; leave it out for the tab in front. To go to an address, use open. window: a browser window other than the front one.',
      parameters: z.object({ do: z.enum(['list', 'switch', 'close', 'new', 'reopen', 'back', 'forward', 'reload']), tab: z.number().int().optional(), window: z.number().int().optional() }),
      execute: async ({ do: what, tab, window }, ctx) => {
        act();
        const at = await browser(window);
        ctx?.signal?.throwIfAborted();
        // The number came from the list the model was shown, so the title in that list is the one that must still be there.
        const title = tab != null ? shown.get(at.id)?.[tab - 1]?.title : undefined;
        if (what === 'switch' && tab == null) throw new Error('Which tab? Give its number.');
        if (what !== 'list' && tab != null && title === undefined && !shown.has(at.id)) throw new Error('List the tabs of that window first.');
        const result = await hands('tab', JSON.stringify({ do: what, window: at.id, ...(tab != null ? { index: tab } : {}), ...(title !== undefined ? { title } : {}) }));
        if (what === 'list') { shown.set(at.id, result.tabs); return `Tabs of window ${at.id}: ${tabLine(at.app, result.tabs) || 'one tab'}.`; }
        if (result.asking) return waitingLine(at.app, result.asking);
        const now = await look();
        const tabs = tabLine(at.app, now?.front?.tabs);
        return `${result.done}.${tabs ? ` Tabs now: ${tabs}.` : ''}`;
      },
    },
    {
      name: 'menu',
      description: "Choose a menu bar item in an app, by its path, like ['File','New'] or ['View','Show Sidebar']. For anything an app can do that no other tool does. window: leave out for the window in front.",
      parameters: z.object({ path: z.array(z.string().max(80)).min(1).max(5), window: z.number().int().optional(), app: z.string().max(100).optional() }),
      execute: async ({ path, window, app }, ctx) => {
        act();
        const where = window != null ? windowIn(latest(), window)?.app : app ?? latest()?.front?.app;
        if (isPasswordApp(where)) throw new Error(`Blocked for safety: ${where} is a password manager.`);
        const label = path.at(-1), spec = { path, ...(window != null || !app ? { window: window ?? await frontId() } : { app }) };
        const apple = path.length > 1 && path[0].trim().toLowerCase() === 'apple';
        const ask = async () => {
          if (!await confirm(`Choose "${label}" in ${apple ? 'the Apple menu' : where}?`, ctx, { deletion: true, pay: isPayClick(label) })) throw new Error('The person said no, so nothing was chosen.');
        };
        const risky = apple || isPayClick(label) || isRiskyClick(label);
        if (risky) await ask();
        let result = await hands('menu', JSON.stringify({ ...spec, ...(risky ? { confirmed: true } : {}) }));
        if (result.needsConfirm) { await ask(); result = await hands('menu', JSON.stringify({ ...spec, confirmed: true })); }
        if (result.asking) return `${result.done}. It shows a question: "${result.asking.text}" Buttons: ${result.asking.buttons.join(', ')}.`;
        return `${result.done}. In front now: "${shownTitle({ app: where, title: result.front }).slice(0, 80)}".`;
      },
    },
    {
      name: 'read',
      outside: ({ app }) => !isSettingsApp(app ?? latest()?.front?.app),
      description: "Read what a window shows: its text and its controls with ids. Use it for any question about what is on screen, and before pressing something you can't name. app: leave out for the window in front.",
      parameters: z.object({ app: z.string().max(100).optional() }),
      execute: ({ app }, ctx) => tool('read_window').execute({ target: app ?? 'front' }, { ...ctx, saidIt: true }),
    },
    {
      name: 'press',
      shows: true,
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
        if (isSettingsApp(app ?? latest()?.front?.app)) await theirs('Change this in System Settings?', ctx);
        const result = await tool('act_in_app').execute({ target: app ?? `window:${await frontId()}`, steps }, { ...ctx, saidIt: true });
        return typeof result === 'string' ? result.slice(0, 4000) : result;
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
        else await theirs(`Change the ${label}?`, ctx);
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
        await look();
        const text = await tool('read_window').execute({ target: 'System Settings' }, { ...ctx, saidIt: true });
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
