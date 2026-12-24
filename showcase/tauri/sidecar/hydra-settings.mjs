// Hydra's own settings as the voice changes them: the names on its settings page, read from the same state the page shows and changed by
// the same menu action a click sends. What needs a key, a sign-in or the person's own hand (Phone View) is not here.

const plain = (s) => String(s ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const ON = 'on', OFF = 'off';

const toggle = (name, read, id, more = {}) => ({ name, read, id: typeof id === 'function' ? id : () => id, toggle: true, ...more });
/** choices(state): [value, label] pairs. id(value): the menu action. */
const choice = (name, read, choices, id) => ({ name, read, choices, id });
const number = (name, read, id) => ({ name, read, id, number: true });
const models = (s) => s.providers?.flatMap((p) => p.models.map((m) => [`${p.id}:${m.id}`, m.name])) ?? [];

export const SETTINGS = [
  choice('Model', (s) => s.model && `${s.model.provider}:${s.model.id}`, (s) => [
    ...models(s), ...(s.macQwen ? [[`local:${s.macQwen.id}`, `${s.macQwen.name} on this Mac`]] : []), ...(s.vpsModel?.available ? [[`${s.vpsModel.provider}:${s.vpsModel.id}`, `${s.vpsModel.name} on the VPS`]] : [])], (v) => `model:${v}`),
  choice('Thinking effort', (s) => s.efforts?.default ?? '', (s) => {
    const levels = s.model?.sharedEfforts ?? s.providers?.find((p) => p.id === s.model?.provider)?.models.find((m) => m.id === s.model.id)?.levels ?? [];
    return levels.length ? [...(s.model?.sharedEfforts ? [] : [['', 'automatic']]), ...levels.map((l) => [l, l])] : null;
  }, (v) => `effort_default:${v}`),
  choice('Live voice thinking', (s) => s.live?.thinking, (s) => s.live && [['minimal', 'fastest'], ['low', 'low'], ['medium', 'medium'], ['high', 'high']], (v) => `livethinking:${v}`),
  toggle('Hydra voice muted (it still hears and acts)', (s) => s.voiceMuted, 'voice:mute'),
  toggle('Mic off (Hydra hears nothing)', (s) => s.deafened, 'voice:deafen'),
  number('Hydra volume', (s) => s.volume, (v) => `volume:${v}`),
  toggle('Sound effects', (s) => s.sound, 'sound'),
  choice('Replies', (s) => s.replies, () => [['voice', 'voice and text'], ['text', 'text only']], (v) => `replies:${v}`),
  choice('Voice service', (s) => s.tts, () => [['fish', 'Fish Audio'], ['gemini', 'Gemini'], ['voicestudio', "the Mac's voice"]], (v) => `tts:${v}`),
  choice('Size', (s) => s.size, (s) => s.sizes, (v) => `size:${v}`),
  toggle('Detached orb', (s) => s.hydra?.detached, (on) => (on ? 'orb:detach' : 'orb:attach')),
  choice('Where I appear', (s) => s.notch, (s) => [['off', 'beside the cursor'], ['drop', 'capsule'], ...(s.notchReal ? [['spread', 'notch']] : [])], (v) => `notch_${v}`),
  toggle('Voice control', (s) => s.voice?.on, 'voice'),
  choice('Hydra microphone', (s) => s.voice?.mic, (s) => s.voice && [['', 'automatic'], ...(s.voice.mics ?? []).map((m) => [m.id, m.name])], (v) => `mic:${v}`),
  toggle('Key phrase', (s) => s.voice?.wakeWord, 'wakeword'),
  { name: 'Wake phrase', read: (s) => s.voice?.wakePhrase, id: (v) => `wakephrase:${v}`, words: true },
  toggle('Clap to talk', (s) => s.voice?.clapTalk, 'claptalk'),
  toggle('Point as you speak', (s) => s.voice?.pointEarly, 'pointearly'),
  choice('Clap sensitivity', (s) => (s.hydra?.clap == null ? undefined : ['0.2', '0.5', '0.8'].reduce((a, b) => (Math.abs(b - s.hydra.clap) < Math.abs(a - s.hydra.clap) ? b : a))), () => [['0.2', 'low'], ['0.5', 'medium'], ['0.8', 'high']], (v) => `clapsens:${v}`),
  toggle('Interrupt by talking', (s) => s.voice?.barge, 'barge'),
  toggle('Auto-listen', (s) => s.voice?.autoListen, 'autolisten'),
  toggle('After every reply', (s) => s.voice?.listenEvery, 'listenevery'),
  choice('Mic waits for you', (s) => s.voice && String(s.voice.listenSecs), (s) => s.voice?.listenChoices?.map((n) => [String(n), `${n} seconds`]), (v) => `listensecs:${v}`),
  toggle('Listen after reminders', (s) => s.voice?.snoozeListen, 'snoozelisten'),
  toggle('Morning briefing', (s) => s.brief?.on, 'morningbrief'),
  toggle('Game mode', (s) => s.gameMode ?? undefined, 'gamemode'),
  toggle('Learn skills', (s) => s.learnSkills, 'learnskills'),
  toggle('Open at login', (s) => s.login?.on, 'login'),
  toggle('Lite mode', (s) => s.lite, 'lite'),
  toggle('Hybrid models', (s) => s.hybrid?.on, 'hybrid'),
  toggle('Backup models', (s) => s.fallbacks?.on, 'backups'),
  toggle('Subagents', (s) => s.subagents?.on, 'subagents'),
  toggle('Allow file edits and commands', (s) => s.actions, 'actions', { power: true }),
];

/** The one a person named, by its whole name or by words only one of them holds. */
function named(list, nameOf, want) {
  const w = plain(want);
  if (!w) return null;
  const same = list.find((x) => plain(nameOf(x)) === w);
  if (same) return same;
  const part = list.filter((x) => ` ${plain(nameOf(x))} `.includes(` ${w} `));
  return part.length === 1 ? part[0] : null;
}
export const pickSetting = (name) => named(SETTINGS, (x) => x.name, name);

/** What a setting is now: { label, choices, find(value) → { label, id, on } }. null: this Mac doesn't have it. */
export function settingNow(setting, state) {
  const now = setting.read(state);
  if (now === undefined || now === null) return null;
  if (setting.toggle) {
    return { label: now ? ON : OFF, find: (v) => { const on = plain(v); return [ON, OFF, 'true', 'false'].includes(on) ? { label: [ON, 'true'].includes(on) ? ON : OFF, id: setting.id([ON, 'true'].includes(on)), on: [ON, 'true'].includes(on) } : null; } };
  }
  if (setting.number) return { label: String(now), number: true, find: (v) => { const n = Number(String(v).replace('%', '')); return String(v).trim() && Number.isInteger(n) && n >= 0 && n <= 100 ? { label: String(n), id: setting.id(n) } : null; } };
  if (setting.words) return { label: String(now), find: (v) => ({ label: String(v).trim(), id: setting.id(String(v).trim()) }) };
  const choices = (setting.choices(state) ?? []).map(([value, label]) => ({ value, label: String(label) }));
  if (!choices.length) return null;
  return { label: choices.find((c) => c.value === now)?.label ?? String(now), choices, find: (v) => { const c = named(choices, (x) => x.label, v) ?? choices.find((x) => x.value === v); return c ? { label: c.label, id: setting.id(c.value) } : null; } };
}
