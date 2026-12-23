/**
 * A Mac for the voice's tools that behaves like the Swift helper (hands/windows.swift, hands/mac.swift): it keeps its windows, a tab that is not
 * where it was said to be stops the step, and a yes is to one window and one selection. on(step): something happens on the Mac at that moment.
 */
export function createFakeMac({ windows, settings = {}, on = () => {} }) {
  const mac = { windows: structuredClone(windows), settings: { ...settings }, did: [] };
  const front = () => mac.windows[0], byId = (id) => mac.windows.find((w) => w.id === id), fail = (text) => { throw new Error(text); };
  const raise = (w) => { if (w.stuck) fail(`I couldn't bring that ${w.app} window to the front, so nothing was chosen.`); mac.windows = [w, ...mac.windows.filter((x) => x !== w)]; };
  const screen = () => ({ displays: 1, windows: mac.windows.map(({ id, app, title }) => ({ id, app, title })), minimized: [], apps: [], front: front() ? { app: front().app, window: front().id, title: front().title, url: front().url, tabs: structuredClone(front().tabs) } : null });
  const target = (w) => ({ window: w.id, title: w.title, selected: [...w.selected ?? []] });
  const RISKY = /trash|delete|send|erase|pay/i;

  function tab({ do: what, window, index, title }) {
    const w = byId(window) ?? fail("That browser window isn't open any more.");
    if (what === 'list') return { ok: true, tabs: structuredClone(w.tabs) };
    raise(w);
    const i = index ? index - 1 : w.tabs.findIndex((t) => t.selected), one = w.tabs[i] ?? fail(`There is no tab ${index}. This window has ${w.tabs.length}.`);
    if (index && title !== undefined && title !== one.title) fail(`The tabs changed. Tab ${index} is “${one.title}” now, so nothing was done.`);
    if (what === 'close') { w.tabs.splice(i, 1); if (one.selected && w.tabs.length) w.tabs[Math.min(i, w.tabs.length - 1)].selected = true; } else if (what === 'switch') w.tabs.forEach((t) => { t.selected = t === one; });
    mac.did.push(`${what} ${one.title}`);
    return { ok: true, done: `tab “${one.title}” is ${what === 'close' ? 'gone' : 'in front'}` };
  }
  function menu({ app, window, path, look, expect, confirmed }) {
    const w = window != null ? byId(window) ?? fail("That window isn't open any more.") : mac.windows.find((x) => x.app === app) ?? fail(`${app} isn't open.`), label = path.at(-1);
    raise(w);
    if (/^(?:paste|einsetzen|coller)/i.test(label)) return { ok: false, paste: 'cmd+v', app: w.app };
    if (expect) { if (JSON.stringify(expect) !== JSON.stringify(target(w))) fail(`What is in front or selected in ${w.app} changed since the question, so nothing was chosen.`); }
    else if (!confirmed && (look || RISKY.test(label))) return { ok: false, needsConfirm: true, app: w.app, label, target: target(w) };
    mac.did.push(`${label} on ${(w.selected ?? [w.title]).join(', ')}`);
    return { ok: true, done: `chose “${label}”`, front: w.title };
  }
  function setting({ set, value, seen }) {
    const was = mac.settings[set];
    // JSON gives the helper back exactly what it read: true is true, 40 is 40.
    if (seen != null && seen !== was) fail(`It changed in the meantime: it is ${was} now. Nothing was done.`);
    if (set) { mac.settings[set] = value; mac.did.push(`${set} ${value}`); }
    return { ok: true, now: { ...mac.settings } };
  }
  const hands = async (kind, json) => { on(kind, mac); const spec = JSON.parse(json); return kind === 'tab' ? tab(spec) : kind === 'menu' ? menu(spec) : kind === 'mac' ? setting(spec) : fail(`no ${kind}`); };
  const manage = async (args) => {
    on('manage_app', mac);
    const w = args.window != null ? byId(args.window) ?? fail(`Window ${args.window} isn't open any more.`) : mac.windows.find((x) => x.app === args.app) ?? fail(`${args.app} isn't open.`);
    if (args.do === 'close' || args.do === 'quit') mac.windows = mac.windows.filter((x) => (args.do === 'quit' ? x.app !== w.app : x !== w)); else raise(w);
    mac.did.push(`${args.do} ${w.app}`);
    return `Done: ${args.do} ${w.app}.`;
  };
  return Object.assign(mac, { hands, manage, look: async () => screen(), latest: screen });
}
