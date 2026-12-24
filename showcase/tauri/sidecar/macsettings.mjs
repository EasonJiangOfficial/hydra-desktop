// The settings of this Mac that Hydra's Settings page may see and change. Every change is on this list, is checked against
// what the Mac offers now, and is read back: a change the Mac did not take is answered as one, never as done.
const no = (error) => ({ ok: false, error });
export const NOT_CHANGED = Object.freeze(no('not_changed'));

const flag = (v) => (v === 'on' ? true : v === 'off' ? false : undefined);
const has = (list, id) => list.some((x) => x.id === id);
const cut = (v) => { const at = v.indexOf(':'); return at < 1 ? null : [v.slice(0, at), v.slice(at + 1)]; };
const combo = (v) => /^[A-Za-z0-9+]{1,60}$/.test(v);
const known = (s, model) => model === '' || has(s.models, model);
const turn = (key, id) => (s, v) => { const on = flag(v); return on === undefined ? null : { run: s[key] === on ? [] : [id], took: (n) => n[key] === on }; };
const pick = (key, allowed, id) => (s, v) => (allowed(s).includes(v) ? { run: String(s[key]) === v ? [] : [id(v)], took: (n) => String(n[key]) === v } : null);

const KEEP = { off: [false, null], talk: [true, false], every: [true, true] };
const PLACE = { cursor: 'notch_off', capsule: 'notch_drop', notch: 'notch_spread' };

/** One change: (what the Mac says now, the value) => { run: the menu actions, took: did it land, elsewhere: kept outside the settings file } or null for a value it never takes. */
const DOES = {
  replies: pick('replies', () => ['voice', 'text'], (v) => `replies:${v}`),
  volume: (s, v) => (/^\d{1,3}$/.test(v) && Number(v) <= 100 ? { run: [`volume:${Number(v)}`], took: (n) => n.volume === Number(v) } : null),
  effects: turn('effects', 'sound'),
  mic: (s, v) => (v === '' || has(s.mics, v) ? { run: [`mic:${v}`], took: (n) => n.mic === v } : null),
  voice: turn('voiceOn', 'voice'), wake: turn('wakeOn', 'wakeword'), clap: turn('clapOn', 'claptalk'),
  interrupt: turn('interrupt', 'barge'), reminders: turn('reminders', 'snoozelisten'), point: turn('point', 'pointearly'),
  lang: pick('lang', (s) => s.langs, (v) => `speechlang:${v}`),
  keep: (s, v) => {
    if (!Object.hasOwn(KEEP, v)) return null;
    const [auto, every] = KEEP[v], now = KEEP[s.keep];
    return { run: [...(now[0] !== auto ? ['autolisten'] : []), ...(every !== null && s.listenEvery !== every ? ['listenevery'] : [])], took: (n) => n.keep === v };
  },
  wait: pick('wait', (s) => s.waits.map(String), (v) => `listensecs:${v}`),
  quality: (s, v) => (has(s.speech.models, v) ? { run: [`fishmodel:${v}`], took: (n) => n.speech.model === v } : null),
  shortcut: (s, v) => {
    const [which, keys] = cut(v) ?? [], now = s.shortcuts.find((x) => x.id === which);
    if (!now || !combo(keys) || (now.pairs && keys !== 'off' && !now.pairs.includes(keys)) || (keys === 'off' && which !== 'write')) return null;
    return { run: [now.pairs ? `${which}:${keys}` : `shortcut:${which}:${keys}`], took: (n) => (n.shortcuts.find((x) => x.id === which)?.keys ?? 'off') === keys };
  },
  place: (s, v) => (Object.hasOwn(PLACE, v) && (v !== 'notch' || s.notch) ? { run: [PLACE[v]], took: (n) => n.place === v } : null),
  orb: pick('orb', () => ['window', 'desktop'], (v) => (v === 'desktop' ? 'orb:detach' : 'orb:attach')),
  size: pick('size', () => ['small', 'default', 'large'], (v) => `size:${v}`),
  game: turn('game', 'gamemode'), lite: turn('lite', 'lite'),
  jobs: turn('jobsOn', 'hybrid'), agents: turn('agentsOn', 'subagents'), backup: turn('backupOn', 'backups'),
  handOff: pick('handOff', () => ['ask', 'auto'], (v) => `delegate_${v}`),
  allJobs: (s, v) => (v && known(s, v) ? { run: [`heavyall:${v}`], took: (n) => n.jobs.every((j) => j.model === v) } : null),
  job: slot('jobs', (id, model) => `heavy_${id}:${model}`),
  agent: slot('agents', (id, model) => `crew_${id}:${model}`, true),
  backupModel: (s, v) => {
    const [n, model] = cut(v) ?? [];
    return ['1', '2'].includes(n) && known(s, model) ? { run: [`fallback_${n}:${model}`], took: (now) => now.backups[n - 1] === model } : null;
  },
  effort: (s, v) => {
    const [where, level] = cut(v) ?? [], agent = where?.startsWith('sub_') ? where.slice(4) : null;
    const of = (n) => (agent ? n.agents.find((x) => x.id === agent) : n.jobs.find((x) => x.id === where));
    const row = of(s), offers = s.models.concat(s.textModels).find((m) => m.id === row?.model)?.efforts ?? [];
    return offers.includes(level) ? { run: [`effort_${where}:${level}`], took: (n) => of(n)?.effort === level } : null;
  },
  signIn: (s, v) => (s.accounts.some((a) => a.id === v && a.signIn) ? { run: [`login:${v}`], waits: true } : null),
  signOut: (s, v) => (s.accounts.some((a) => a.id === v && a.on) ? { run: [`signout:${v}`], elsewhere: true, took: (n) => !n.accounts.find((a) => a.id === v)?.on } : null),
  app: (s, v) => {
    const [what, name] = cut(v) ?? [];
    if (!has(s.apps, name) || !['on', 'off', 'login', 'remove'].includes(what)) return null;
    const of = (n) => n.apps.find((a) => a.id === name);
    return what === 'login' ? { run: [`mcp:login:${name}`], waits: true }
      : { run: [], app: [what, name], elsewhere: true, took: (n) => (what === 'remove' ? !of(n) : (of(n)?.state === 'off') === (what === 'off')) };
  },
  connectApp: (s, v) => (v === '' ? { run: ['askconnect'], waits: true } : null),
  allow: (s, v) => (v === '' && s.keys !== 'open' ? { run: ['keys_allow'], waits: true } : null),
  forgetSpeechKey: (s, v) => (v === '' && s.speech.key !== 'missing' ? { run: ['fishkey_remove'], elsewhere: true, took: (n) => n.speech.key === 'missing' } : null),
};
export const CHANGES = Object.freeze([...Object.keys(DOES), 'server']);

function slot(list, id, text = false) {
  return (s, v) => {
    const [who, model] = cut(v) ?? [];
    if (!has(s[list], who) || !(known(s, model) || (text && has(s.textModels, model)))) return null;
    return { run: [id(who, model)], took: (n) => n[list].find((x) => x.id === who)?.model === model };
  };
}

const NO_DISK = Object.freeze({ save: async () => true, saved: async () => true, mark: () => () => {} });
/**
 * view(): what the page shows. change({ do, value }): one change at a time, answered with that view, or why it was not taken.
 * disk: save() keeps the settings now, saved() waits for the last save asked for (both: did it land), mark() returns what puts them back.
 */
export function createMacSettings({ view, run, saveKey, server, app = async () => 'not_changed', disk = NO_DISK, held = () => false }) {
  let turn = Promise.resolve();
  async function one({ do: what, value = '', for: slotName } = {}) {
    if (held()) return no('phone_view');
    if (typeof value !== 'string') return NOT_CHANGED;
    if (what === 'key') {
      if (!(await disk.save())) return no('not_taken');
      const why = await saveKey(slotName, value);
      return why ? no(why) : view();
    }
    if (what === 'server') {
      const [act, id] = cut(value) ?? [];
      if (!['connect', 'remove'].includes(act) || !has(view().servers, id)) return NOT_CHANGED;
      if (!(await disk.save())) return no('not_taken');
      const why = await server[act](id);
      return why ? no(why) : view();
    }
    const plan = Object.hasOwn(DOES, what) ? DOES[what](view(), value) : null;
    if (!plan) return NOT_CHANGED;
    if (plan.app) {
      const why = await app(...plan.app);
      if (why) return no(why);
    } else if (!plan.waits && !(await disk.save())) return no('not_taken');
    const back = disk.mark();
    for (const id of plan.run) {
      const done = run(id);
      if (plan.waits) Promise.resolve(done).catch(() => {}); else await done;
    }
    if (!plan.waits && !plan.elsewhere && !(await disk.saved())) { await back(); return no('not_taken'); }
    const now = view();
    return plan.waits || plan.took(now) ? now : no('not_taken');
  }
  return {
    view,
    change(change) {
      const next = turn.then(() => one(change ?? {})).catch(() => NOT_CHANGED);
      turn = next;
      return next;
    },
  };
}

const STATE = { connected: 'on', connecting: 'on', idle: 'on', off: 'off', 'needs-login': 'sign-in', 'needs-key': 'key', error: 'error' };
const effortOf = (levels, value) => { const all = levels?.length ? ['off', ...levels.filter((x) => x !== 'off')] : []; return all.includes(value) ? value : all.includes('low') ? 'low' : all[1] ?? ''; };

/** The panel's own state as the page gets it: only these fields, so no key, address, error text or memory can come along. */
export function macSettingsView(s, { face, limits = [], speechTested = false, speechLocked = false, micName = '', signingIn = null }) {
  const v = s.voice ?? {}, on = s.providers.filter((p) => p.on);
  const list = (key) => on.flatMap((p) => (p[key] ?? []).map((m) => ({ id: `${p.id}:${m.id}`, name: m.name, efforts: m.levels?.length ? ['off', ...m.levels.filter((x) => x !== 'off')] : [] })));
  const models = list('models'), textModels = list('textModels'), all = [...models, ...textModels];
  const picked = (model, value) => ({ model, effort: model ? effortOf(all.find((m) => m.id === model)?.efforts, value) : '' });
  const main = s.model ? `${s.model.provider}:${s.model.id}` : '';
  const limit = limits.find((l) => l.key === main) ?? limits.find((l) => l.key === s.model?.provider) ?? limits[0];
  return {
    keys: s.keysAsking ? 'asking' : s.keysShut ? 'shut' : 'open',
    replies: s.replies, volume: s.volume, effects: !!s.sound,
    mic: v.mic ?? '', micName, micAuto: v.micAuto ?? '', mics: (v.mics ?? []).map(({ id, name }) => ({ id, name })),
    voiceOn: !!v.on, wakeOn: !!v.wakeWord, clapOn: !!v.clapTalk, interrupt: !!v.barge, canInterrupt: !v.bargeNA, reminders: !!v.snoozeListen, point: !!v.pointEarly,
    lang: v.lang ?? 'auto', langs: s.langs ?? [], langOnline: v.langOnline === true || (v.langOnline == null && ['ar-SA', 'he-IL'].includes(v.lang)),
    keep: !v.autoListen ? 'off' : v.listenEvery ? 'every' : 'talk', listenEvery: !!v.listenEvery, wait: v.listenSecs ?? 8, waits: v.listenChoices ?? [],
    speech: { by: s.tts === 'fish' && s.fishKey ? 'fish' : 'mac', key: speechLocked ? 'locked' : !s.fishKey ? 'missing' : speechTested ? 'works' : 'saved',
      model: s.fishModel, models: s.fishModels.map(({ id, name, perM }) => ({ id, name, perM })) },
    shortcuts: [
      ...(s.shortcuts?.talk ? [{ id: 'talk', keys: s.shortcuts.talk.value, pairs: s.shortcuts.talk.pairs.map(([id]) => id) }] : []),
      ...(s.writeKeys ? [{ id: 'write', keys: s.writeKeys.value === 'off' ? null : s.writeKeys.value, pairs: s.writeKeys.pairs.map(([id]) => id) }] : []),
      ...(s.shortcuts?.keys ?? []).map(({ id, accel }) => ({ id, keys: accel })),
    ],
    place: { off: 'cursor', drop: 'capsule', spread: 'notch' }[s.notch] ?? 'cursor', notch: !!s.notchReal,
    orb: s.hydra?.detached ? 'desktop' : 'window', size: s.size, game: s.gameMode ?? null,
    models, textModels, macModel: s.model ? { id: main, name: s.model.name } : null, lite: !!s.lite,
    jobsOn: !!s.hybrid?.on, jobs: (s.hybrid?.jobs ?? []).map((j) => ({ id: j.kind, ...picked(j.value, s.efforts?.[j.kind]) })),
    agentsOn: !!s.subagents?.on, handOff: s.subagents?.delegate ?? 'ask',
    agents: (s.subagents?.crew ?? []).map((c) => ({ id: c.id, name: c.label, rings: face(c.id), ...picked(c.value, s.efforts?.[`sub_${c.id}`]) })),
    backupOn: !!s.fallbacks?.on, main, backups: s.fallbacks?.slots ?? ['', ''], using: s.fallbacks?.using || null,
    limited: limit ? { model: limit.key.includes(':') ? limit.key : main.startsWith(`${limit.key}:`) ? main : '', until: limit.until, since: limit.since ?? null } : null,
    accounts: s.providers.filter((p) => p.id !== 'local' && p.method).map((p) => ({ id: p.id, name: p.label, on: !!p.on, signIn: p.method === 'oauth', key: !!p.key, keySaved: !!p.keySaved, busy: signingIn === p.id,
      kinds: (p.kinds ?? []).map(({ id, label }) => ({ id, label })) })),
    servers: s.localServers.map((x) => ({ id: x.id, name: x.label, on: !!x.on, custom: !!x.custom })),
    apps: s.connections.map((a) => ({ id: a.name, name: a.name, state: STATE[a.state] ?? 'error', busy: a.state === 'connecting' })),
  };
}
