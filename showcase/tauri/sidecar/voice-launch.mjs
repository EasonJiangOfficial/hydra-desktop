import { randomUUID } from 'node:crypto';
import { isPasswordApp, SAFE, checkOpen, checkUrl, parseKey } from './safety.mjs';
import { inBrowser } from './hardlimits-core.mjs';

const applications = ['Finder', 'Safari', 'Google Chrome', 'Firefox', 'Aside', 'Notes', 'Calendar', 'Reminders', 'Music', 'Calculator', 'Mail', 'Maps', 'Photos', 'Messages', 'FaceTime', 'Preview', 'Slack', 'Spotify', 'Discord', 'Zoom', 'Visual Studio Code', 'Notion', 'System Settings', 'TextEdit', 'App Store', 'Activity Monitor', 'Clock', 'Weather', 'Podcasts', 'Freeform', 'Keynote', 'Numbers', 'Pages', 'Microsoft Word', 'Microsoft Excel', 'Microsoft Edge', 'Brave Browser', 'Arc', 'browser'];
const names = new Map(applications.map(name => [name.toLowerCase(), name]));
names.set('chrome', 'Google Chrome');
names.set('web browser', 'browser');

const sites = new Map([
  ['YouTube', 'www.youtube.com'], ['Wikipedia', 'www.wikipedia.org'], ['Google', 'www.google.com'],
  ['GitHub', 'github.com'], ['Instagram', 'www.instagram.com'], ['TikTok', 'www.tiktok.com'],
  ['Reddit', 'www.reddit.com'], ['Netflix', 'www.netflix.com'], ['Gmail', 'mail.google.com'],
  ['ChatGPT', 'chatgpt.com'], ['LinkedIn', 'www.linkedin.com'], ['Facebook', 'www.facebook.com'],
]);
const siteNames = new Map();
for (const [label, host] of sites) {
  const url = 'https://' + host + '/';
  siteNames.set(url, label);
  for (const alias of [label.toLowerCase(), host, host.replace(/^www\./, '')]) names.set(alias, url);
}
for (const [label, path] of [['Google Docs', 'document'], ['Google Sheets', 'spreadsheets'], ['Google Slides', 'presentation']]) {
  const url = 'https://docs.google.com/' + path + '/';
  names.set(label.toLowerCase(), url);
  siteNames.set(url, label);
}
names.set('google doc', names.get('google docs'));
names.set('google documents', names.get('google docs'));
names.set('you tube', names.get('youtube'));

export function commandWords(text) {
  if (typeof text !== 'string' || text.length > 512 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text)) return null;
  return text.trim().toLowerCase().replace(/ +/g, ' ').replace(/[.?!]+$/, '')
    .replace(/^(?:okay|ok|um|uh),? /, '').replace(/^(?:hey )?hydra[,.:]? /, '')
    .replace(/^(?:(?:can|could|would|will) you|i (?:want|need) you to) /, '')
    .replace(/^(?:please,? )?(?:just )?(?:go ahead and )?/, '')
    .replace(/(?:,? (?:for me|please|right now)){1,2}$/, '');
}

function navigationRequest(words) {
  return words?.match(/^(open(?: up)?|launch|show(?: me)?|go (?:back )?to|navigate (?:me )?to|take me (?:back )?to|switch to|bring up|pull up|visit) (.+)$/);
}

export function launchTargets(text) {
  const words = commandWords(text);
  if (!words) return null;
  const parts = words.split(/ and (?:then )?/);
  if (parts.length > 2) return null;
  const targets = parts.map((part, index) => {
    const command = navigationRequest(part);
    if ((!command && !index) || command?.[1] === 'switch to') return null;
    const subject = (command?.[2] ?? part).replace(/^(?:my|the) /, '');
    const value = subject.replace(/ in (?:my |the )?browser$/, '');
    const target = names.get(value);
    if (siteNames.has(target)) return target;
    if (value !== subject || (command && !['open', 'open up', 'launch', 'pull up', 'bring up'].includes(command[1]))) return null;
    return target;
  });
  if (!targets.every(Boolean) || new Set(targets).size !== targets.length) return null;
  if (targets[0] === 'browser' && siteNames.has(targets[1])) return targets.slice(1);
  return targets;
}

export function prepareLaunch({ hands, current, warm, home }) {
  let started = false;
  return async (words, signal) => {
    const targets = launchTargets(words);
    if (!targets) return null;
    if (!started && targets.some(t => siteNames.has(t)) && !signal.aborted && current()) {
      const [browser] = await resolveLaunch(['browser'], hands) ?? [];
      if (browser && !started && !signal.aborted && current() && checkOpen(browser, home).level === SAFE) {
        started = true;
        warm(browser, signal);
      }
    }
    return resolveLaunch(targets, hands);
  };
}

export async function resolveLaunch(targets, hands) {
  if (!targets?.includes('browser')) return targets;
  const browser = await hands('default-browser').catch(() => null);
  if (!browser?.ok || typeof browser.app !== 'string' || !inBrowser(browser.app)) return null;
  return [...new Set(targets.map(name => name === 'browser' ? browser.app : name))];
}

const pages = new Map();
for (const [label, href, ...aliases] of [
  ['Home', '/', 'dashboard'], ['Planning', '/planning', 'plan'], ['Money', '/money', 'money overview'],
  ['Transactions', '/money/transactions'], ['Budgets', '/money/budgets'], ['Accounts', '/money/accounts'],
  ['Taxes', '/money/taxes'], ['File return', '/money/taxes/file-return'],
  ['Content', '/content'], ['UGC', '/content', 'u g c'], ['Personal brand', '/content/brand', 'brand'],
  ['Settings', '/settings'], ['Routines', '/routines'], ['Activity', '/activity'], ['Notes', '/notes'],
  ['Entertainment', '/entertainment', 'entertainment home'], ['Movies', '/entertainment/movies'],
  ['TV', '/entertainment/tv', 'tv shows', 't v'], ['Anime', '/entertainment/anime'],
  ['My List', '/entertainment/list'], ['Discover', '/entertainment/discover'],
  ['Entertainment search', '/entertainment/search'],
  ['Fitness', '/fitness', 'fitness train'], ['Eat', '/fitness/eat'], ['Progress', '/fitness/progress'],
  ['Exercises', '/fitness/progress/exercises'], ['Development', '/development/agents'],
  ['Agents', '/development/agents'], ['Bugs', '/development/bugs'], ['Config', '/development/config'],
  ['Decisions', '/development/decisions'],
]) {
  const section = href.split('/')[1];
  const destination = Object.freeze({ label, href });
  for (const name of [label.toLowerCase(), ...aliases]) {
    pages.set(name, destination);
    if (section && name !== section && !name.startsWith(section + ' ')) pages.set(section + ' ' + name, destination);
  }
}

export function hydraDestination(text) {
  const request = navigationRequest(commandWords(text));
  if (!request) return null;
  const subject = request[2];
  const target = subject.replace(/^(?:the |my (?!list\b))/, '')
    .replace(/^hydra(?:['’]s)? /, '').replace(/ (?:of|in|inside|on) (?:the )?hydra(?: app)?$/, '');
  const parts = target.match(/^(.+?)(?: (?:section|page|area|view|screen|tab|app))?(?: (?:in|under|of|on) (money|content|fitness|entertainment|development))?$/);
  if (!parts) return null;
  const [, name, section] = parts;
  if (name === 'notes' && !/\bhydra\b/.test(subject)) return null;
  return pages.get(section ? section + ' ' + name : name) ?? null;
}

const browserKeys = new Map([
  ['focus the address bar', 'cmd+l'],
  ['go back', 'cmd+['], ['go forward', 'cmd+]'], ['reload the page', 'cmd+r'], ['refresh the page', 'cmd+r'],
  ['select the address bar', 'cmd+l'], ['zoom in', 'cmd+='], ['zoom out', 'cmd+-'],
]);

function scrollCommand(words) {
  const dir = words?.match(/^scroll (up|down|left|right|to the top|to the bottom)$/)?.[1];
  if (!dir) return null;
  return { do: 'scroll', direction: dir === 'to the top' ? 'up' : dir === 'to the bottom' ? 'down' : dir, to_end: dir.startsWith('to ') };
}

export function browserCommand(text) {
  const words = commandWords(text);
  if (!words) return null;
  const scroll = scrollCommand(words);
  if (scroll) return { scroll };
  const key = browserKeys.get(words);
  if (key) return { key };
  if (/^(?:(?:open|create) )?(?:a )?new (?:browser )?tab$/.test(words)) return { key: 'cmd+t' };
  const switchTab = words.match(/^(?:(?:switch|go|move) to )?(?:the )?(next|previous) (?:browser )?tab$/);
  if (switchTab) return { key: switchTab[1] === 'next' ? 'ctrl+tab' : 'ctrl+shift+tab' };
  const close = words.match(/^close (?:out (?:of )?|down )?(?:(?:this|that|the|my) )?(?:(?:active|current|front) )?(.+)$/);
  if (!close) return null;
  const target = close[1];
  if (target === 'tab' || target === 'browser tab') return { key: 'cmd+w' };
  const name = target.replace(/ (?:browser )?tab$/, '');
  if (/^(?:youtube )?video$/.test(name)) return { key: 'cmd+w', host: 'youtube.com', video: true };
  const known = names.get(name);
  if (known?.startsWith('https://docs.google.com/')) {
    return { key: 'cmd+w', host: 'docs.google.com', path: new URL(known).pathname };
  }
  if (known && inBrowser(known) && name !== target) return { key: 'cmd+w', app: known };
  if (/^(?:all|other|it|window|windows|tabs|app|application|browser|this|that|everything|out|down|of|the|my|active|current|front|not|no|and|or|you)$/.test(name)) return null;
  if (known ? !siteNames.has(known) : !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(name)) return null;
  const host = known ? new URL(known).hostname : name;
  return { key: 'cmd+w', host: host.replace(/^www\./, '') };
}

export function matchesBrowserShortcut(command, steps) {
  if (!command || steps.length !== 1) return false;
  if (command.scroll) {
    const step = steps[0];
    return step.do === 'scroll' && command.scroll.direction === step.direction &&
      command.scroll.to_end === !!step.to_end && step.amount == null && step.id == null && !step.text;
  }
  if (steps[0].do !== 'key') return false;
  const actual = parseKey(steps[0].key), wanted = parseKey(command.key);
  return actual && wanted && actual.key === wanted.key && actual.mods.size === wanted.mods.size &&
    [...wanted.mods].every(mod => actual.mods.has(mod));
}

export function matchesBrowserWindow(command, win) {
  if (!Number.isSafeInteger(win?.id) || win.id <= 0 || !inBrowser(win.app) || win.document) return false;
  if (command.app && win.app !== command.app) return false;
  if (!command.host) return true;
  if (checkUrl(win.url).level !== SAFE) return false;
  const url = new URL(win.url);
  if (command.path && (url.hostname !== command.host || !url.pathname.startsWith(command.path))) return false;
  if (command.video && !(url.pathname === '/watch' && url.searchParams.get('v') || url.pathname.startsWith('/shorts/'))) return false;
  const host = url.hostname.replace(/^www\./, '');
  return url.protocol === 'https:' && !url.port &&
    (host === command.host || (!command.host.includes('.') && host === command.host + '.com'));
}

export function namedWindow(text, win) {
  const words = commandWords(text);
  const match = words?.match(/^close (?:out of )?(?:(?:this|that|the|my) )?(.+?)(?: (?:tab|window))?$/);
  if (!match || !win?.app || inBrowser(win.app) || isPasswordApp(win.app) ||
      !Number.isSafeInteger(win.id) || win.id <= 0 || !win.bundle) return false;
  const name = match[1];
  if (/^(?:active|front|current|window|tab|tabs|browser|all|other|it|everything|video)$/.test(name) ||
      siteNames.has(names.get(name))) return false;
  const compact = value => value.toLowerCase().replace(/ /g, '');
  return [win.app,win.app.replace(/ Player$/i,'')].some(app=>compact(app)===compact(name));
}

export async function voiceAction(text, hands, paired, signal) {
  const words = commandWords(text);
  if (!words) return null;
  const dest = hydraDestination(text);
  if (dest && paired) return { name: 'hydra_show', args: { kind: 'navigate', href: dest.href }, reply: 'Opening ' + dest.label + '.' };
  const command = browserCommand(text);
  const closing = paired && signal && /^close /.test(words);
  const unmatched = { name:'act_in_app', error:'I couldn’t find a matching tab or window.' };
  const ambiguous = { name:'act_in_app', error:'I found multiple matches. Which window or tab do you mean?' };
  if (closing && (!command || command.host && !command.host.includes('.'))) {
    const list = await hands('windows','all').catch(()=>null);
    if (signal.aborted) return unmatched;
    const matches = list?.all && Array.isArray(list.windows) ? list.windows.filter(w=>namedWindow(text,w)) : [];
    if (matches.length > 1) return ambiguous;
    if (matches.length === 1) {
      const win = matches[0];
      const {id,app,bundle,title,bounds} = win;
      return {name:'manage_app',args:{do:'close',window:id},voiceWindow:{id,app,bundle,title,bounds},
        reply:'Closed the ' + app + ' window.'};
    }
  }
  const manage = !command && words.match(/^(switch to|hide|minimize|maximize|center|move) (?:my |the )?(.+?)(?: window)?(?: (?:to the |to )?(left|right|top|bottom))?$/);
  if (manage) {
    const [, verb, target, side] = manage;
    if ((verb === 'move') !== !!side) return null;
    const app = names.get(target);
    const front = ['window', 'this', 'current', 'front'].includes(target) && /\bwindow\b/.test(words);
    if (front ? verb === 'switch to' : !app || siteNames.has(app)) return null;
    const action = { 'switch to': 'switch', hide: 'hide', minimize: 'minimize' }[verb] ?? 'arrange';
    const layout = side ?? (verb === 'maximize' ? 'full' : 'center');
    const args = { do: action, ...(action === 'arrange' && { layout }) };
    if (front) {
      const win = await hands('locate', 'front').catch(() => null);
      if (!Number.isSafeInteger(win?.window?.id) || win.window.id <= 0) return null;
      args.window = win.window.id;
    } else {
      const resolved = await resolveLaunch([app], hands);
      if (!resolved) return null;
      args.app = resolved[0];
    }
    return { name: 'manage_app', args, reply: 'Done.' };
  }
  const scroll = command?.scroll;
  const key = command?.key;
  if (!key && !scroll) return null;
  let result = await hands('locate', 'front').catch(() => null);
  if (closing && command.host && key === 'cmd+w' && !matchesBrowserWindow(command,result?.window)) {
    const {host,path,video} = command;
    if (signal.aborted) return unmatched;
    result = await hands('select-tab', JSON.stringify({host,path,video}), signal, text).catch(()=>null);
    if (result?.ambiguous) return ambiguous;
    if (signal.aborted || !result?.ok || !result.browserGuard || !matchesBrowserWindow(command,result.window)) return unmatched;
  }
  const win = result?.window;
  if (key && (!matchesBrowserWindow(command, win) || (key === 'cmd+w' && !result.browserGuard))) {
    if (key !== 'cmd+w') return null;
    return { name: 'act_in_app', error: 'I couldn’t match the active tab. No tab was closed.' };
  }
  if (!Number.isSafeInteger(win?.id) || win.id <= 0 || !win.app) return null;
  const step = key ? { do: 'key', key } : scroll;
  return { name: 'act_in_app', args: { target: 'window:' + win.id, steps: [step] },
    ...(result.browserGuard && { browserGuard: result.browserGuard }), reply: key === 'cmd+w' ? 'I sent the close tab shortcut.' : 'Done.' };
}

export async function* actionEvents(action, execute, signal) {
  signal.throwIfAborted();
  if (action.error) {
    yield { type: 'text_delta', text: action.error };
    return;
  }
  const { name, args, reply } = action;
  const toolCallId = randomUUID();
  yield { type: 'tool_call_start', toolCallId, name, args };
  signal.throwIfAborted();
  const start = Date.now();
  let ok = false;
  try {
    const result = await execute(args, { signal, browserGuard: action.browserGuard });
    ok = name === 'hydra_show' ? result === 'Shown.' : name === 'manage_app' ? /^Done: .+/.test(result) :
      name === 'act_in_app' && /^In .+: .+/.test(result);
  } catch {
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  const line = ok ? reply : action.browserGuard ? 'I couldn’t verify the active tab. Check the browser and try again.'
    : 'I couldn’t confirm that action. Check the window and try again.';
  yield { type: 'tool_call_end', toolCallId, name, isError: !ok, result: line, durationMs: Date.now() - start };
  yield { type: 'text_delta', text: line };
}

export async function* launchEvents(targets, open, signal) {
  const opened = [];
  for (const target of targets) {
    signal.throwIfAborted();
    const toolCallId = randomUUID(), args = { target };
    yield { type: 'tool_call_start', toolCallId, name: 'open', args };
    signal.throwIfAborted();
    const start = Date.now();
    let ok = false;
    try {
      const result = await open(args, { signal });
      ok = result === `Opened ${target}.`;
    } catch {
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    const label = siteNames.get(target) ?? target;
    const line = ok ? `Opened ${label}.` : `I couldn’t confirm that ${label} opened.`;
    yield { type: 'tool_call_end', toolCallId, name: 'open', isError: !ok, result: line, durationMs: Date.now() - start };
    if (!ok) {
      yield { type: 'text_delta', text: opened.length ? `Opened ${opened[0]}. ${line}` : line };
      return;
    }
    opened.push(label);
  }
  yield { type: 'text_delta', text: `Opened ${opened.join(' and ')}.` };
}
