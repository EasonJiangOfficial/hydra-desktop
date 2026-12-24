// The voices the owner can pick, and what each one still needs before it can answer. Settings and the menu read this one list, so a
// choice that isn't ready never looks like it works.
const GOOGLE = {
  missing: { short: 'needs a key', line: 'Google Gemini has no key yet.', fix: 'key' },
  untested: { short: 'not tested yet', line: 'This Google key isn’t tested yet.' },
  unreadable: { short: 'needs your OK', line: 'Hydra can’t read its saved Google key.', fix: 'allow' },
  refused: { short: 'key refused', line: 'Google refused this key. Paste it again.', fix: 'key' },
  billing: { short: 'needs another key', line: 'Google wants billing on for this key. Use a free one.', fix: 'key' },
  no_model: { short: 'needs another key', line: 'This key can’t use the live voice.', fix: 'key' },
  limit: { short: 'at its limit', line: 'Google’s limit is reached for now.' },
  offline: { short: 'not reached', line: 'Google can’t be reached.' },
};
const NAMES = { 'gemini-live': 'Google Gemini', local: 'This Mac', openai: 'ChatGPT', anthropic: 'Claude' };

/** What stops each voice: { short, line, fix } or null when it can answer. mac: { state, offText } of this Mac's own model. */
export function voiceNeeds(id, { google, mac }) {
  if (id === 'google') return GOOGLE[google] ?? null;
  if (id === 'mac') return mac?.state === 'ready' ? null : mac?.state === 'off' ? { short: 'not ready', line: mac.offText } : { short: 'waking up', line: 'This Mac’s model is waking up.' };
  return { short: 'not ready', line: 'This voice isn’t ready yet.' };
}

/** Who answers while the picked voice can't: the first way that isn't the live voice itself. */
export function standIn(routes, labels = {}) {
  const route = routes.find((r) => !r.live);
  return route ? NAMES[route.provider] ?? labels[route.provider] ?? route.provider : null;
}

export const voiceChoices = (list, have) => list.map((voice) => ({ ...voice, needs: voiceNeeds(voice.id, have) }));
export const voiceLabel = ({ name, note, needs }) => (needs ? `${name} (${needs.short})` : note ? `${name} (${note})` : name);
