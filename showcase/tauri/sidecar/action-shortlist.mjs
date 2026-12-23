import { z } from 'zod';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { indexActions } from './action-rank.mjs';
import { ACTION_SYNONYMS, ACTION_WORDS } from './action-words.mjs';
import { SIGNATURE_WORDS, signatureOf } from './voice-hydra.mjs';

/** Everyday words for this Mac's own controls, for the ranking only. Hydra's actions bring theirs from Hydra web (action-words.mjs). */
export const CONTROL_WORDS = {
  open: 'open launch start go website app site address visit pull bring up show folder file youtube google browser',
  app: 'app program switch go back to over bring front quit close exit leave hide out of',
  window: 'window close minimize restore bring back maximize full screen whole fill bigger smaller left right half side by top bottom middle center next display monitor move put away out way document other one',
  tab: 'tab tabs browser safari chrome switch close new fresh reopen bring back forward go back page reload refresh again',
  menu: 'menu bar file new document save as view zoom print duplicate rename bookmark export',
  read: 'what does say read window page screen document answer summarize shows about error look at this',
  press: 'click press button link type write fill scroll scrolling down up top bottom select choose check box field enter return key shortcut paste',
  edit: 'undo redo take back bring back oops zoom in out bigger smaller larger text page delete remove erase word last words select all copy change press hit enter return escape backspace arrow key left right up down',
  mac: 'volume sound loud louder quiet quieter turn up down mute unmute percent bit brightness brighter dim dimmer dark light mode wifi internet speakers headphones output microphone mac computer',
  media: 'play pause resume stop music song track video skip next last previous spotify podcast',
  menu_bar: 'do not disturb focus bluetooth airdrop control center stage manager screen mirroring airplay menu bar turn on off',
  mac_settings: 'system settings display keyboard trackpad mouse printer notifications battery wallpaper privacy sleep screen saver mac',
  hydra_setting: 'hydra your voice you deafen listening quiet settings own',
  hydra_page: 'show open go hydra page pages',
  search_web: 'news weather price score latest look up online google search current today',
};
/** What the model on this Mac always has. Everything else it may do comes with the sentence, or through hydra_find. */
export const ALWAYS = ['open', 'app', 'window', 'tab', 'press', 'edit', 'read', 'mac', 'media', 'search_web', 'hydra_get_planning', 'hydra_create_task', 'hydra_undo', 'hand_off'];
/** What deletes is only offered when nothing fits better: beside any other request it would be one slip away. hydra_find still has it. */
const ERASES = /^hydra_(?:delete|clear|discard|forget)(?:_|$)/;
const FITS = 8, NEAR = 12, FOUND = 4, RECENT = 3, PLACE = 0.4, LAST = 0.3, LINES_CHARS = 8000, ABOUT_CHARS = 100;
const SAID = '\n\nThey said: ', FIT_LINE = 'What fits this best, each ready for hydra_do in one call:';
const bare = (name) => name.replace(/^hydra_/, '');

const wordsIn = (node) => (Array.isArray(node) ? node.flatMap(wordsIn) : !node || typeof node !== 'object' ? [] : [...Object.entries(node.properties ?? {}).flatMap(([name, value]) => [name.replace(/([a-z])([A-Z])/g, '$1 $2'), value.description ?? '', ...wordsIn(value)]), ...['anyOf', 'oneOf', 'allOf', 'items'].flatMap((key) => wordsIn(node[key]))]);

/** Where they are and what was just done only make a match stronger. They never bring in something the words don't touch, except what goes with the last steps. */
export function rankActions(actions) {
  const find = indexActions(actions.map(({ name, description, schema }) => ({ name, description: `${description} ${ACTION_SYNONYMS[bare(name)] ?? ''}`, words: CONTROL_WORDS[name] ?? ACTION_WORDS[bare(name)] ?? '', args: wordsIn(schema).join(' ') })));
  const known = new Map(), search = (text) => find(text, { limit: actions.length });
  const placed = (text) => { if (!known.has(text)) known.set(text, search(text)); return known.get(text); };
  return (said, { place = '', recent = [] } = {}) => {
    const scores = new Map(search(said).map(({ name, share }) => [name, share])), here = place ? placed(place) : [];
    for (const { name, share } of here) if (scores.has(name)) scores.set(name, scores.get(name) * (1 + PLACE * share / here[0].share));
    recent.slice(0, RECENT).forEach((last, i) => { for (const { name, share } of placed(bare(last).replaceAll('_', ' '))) scores.set(name, (scores.get(name) ?? 0) + LAST * share / (i + 1)); });
    return [...scores].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([name]) => name);
  };
}

/** The lines the model reads (voice-context.mjs, webpage.mjs) also say where they are. */
function placeOf(content) {
  const app = /^In front: ([^,\n]+)/m.exec(content)?.[1] ?? '', page = /^- Hydra window: (\S+)/m.exec(content)?.[1];
  return page && (!app || app === 'Hydra') ? page.split('/').filter(Boolean).join(' ') : `${app}${/^Its tabs:/m.test(content) ? ' browser tab' : ''}`;
}
const recentOf = (messages = []) => messages.flatMap(({ content }) => (Array.isArray(content) ? content : [])).filter((part) => part.type === 'tool_call').map(({ name, args }) => (name === 'hydra_do' ? args?.tool ?? name : name)).reverse();

const about = (text) => (text.length > ABOUT_CHARS ? `${text.slice(0, ABOUT_CHARS).replace(/\s+\S*$/, '')}…` : text);
const jsonOf = (input) => (typeof input === 'string' ? JSON.parse(input || '{}') : input ?? {});

function prepare(tools) {
  const run = tools.find((tool) => tool.name === 'hydra_do'), held = run?.holds ?? [];
  if (!held.length) return null;
  let room = LINES_CHARS;
  const lines = [], later = [];
  for (const { name, line } of held) if ((room -= line.length + 1) >= 0) lines.push(line); else later.push(name);
  const list = `${SIGNATURE_WORDS}\n${lines.join('\n')}${later.length ? `\nThese need hydra_find first: ${later.join(', ')}` : ''}`;
  const live = tools.map((tool) => (tool === run ? { ...tool, description: `Do one of these in Hydra, in this one call, without hydra_find. input: what it needs, as JSON text. ${list}` }
    : tool.name === 'hydra_find' ? { ...tool, description: 'All that one to three of the actions of hydra_do need, only for when their line there is not enough.' } : tool));
  return { live, lines: `\n\nhydra_do does each of these in one call, without hydra_find. ${list}`, here: onThisMac(tools, run, held) };
}

/** The same tools behind the same steps and the same asks: this only decides which of them the model sees written out. */
function onThisMac(tools, run, held) {
  const kept = ALWAYS.map((name) => tools.find((tool) => tool.name === name)).filter(Boolean);
  const own = tools.filter((tool) => tool !== run && tool.name !== 'hydra_find').map((tool) => { const schema = resolveToolSchema(tool); return { name: tool.name, description: tool.description, schema, line: `${signatureOf(tool.name, schema)}: ${tool.description}`, tool }; });
  const all = new Map([...own, ...held.map((action) => ({ ...action, name: `hydra_${action.name}`, line: `hydra_${action.line}: ${about(action.description)}` }))].map((action) => [action.name, action]));
  const rank = rankActions([...all.values()]), always = new Set(kept.map((tool) => tool.name));
  const named = (name) => all.get(name) ?? all.get(`hydra_${bare(name)}`);
  const pair = [{
    name: 'hydra_find', description: 'Anything else this Mac or Hydra can do that you have no tool for. words: what they want done, in plain words. You get what fits, for hydra_do.', parameters: z.object({ words: z.string().max(200) }),
    execute: async ({ words }) => [...new Set([...words.split(/[\s,]+/).map((word) => named(word)?.name).filter((name) => name?.includes('_')), ...rank(words)])].slice(0, FOUND).map((name) => { const { description, schema } = all.get(name); return `${name}: ${description} Needs: ${JSON.stringify(schema)}`; }).join('\n\n') || 'Nothing here does that. Use hand_off.',
  }, {
    name: 'hydra_do', description: 'Do one thing you have no tool for: one of the lines that came with their words, or one from hydra_find. tool: its name. input: what it needs.', parameters: z.object({ tool: z.string().max(60), input: z.looseObject({}).or(z.string()).optional() }),
    rawInputSchema: { type: 'object', properties: { tool: { type: 'string' }, input: { type: 'object' } }, required: ['tool', 'input'] },
    execute: async ({ tool: name, input }, ctx) => {
      const action = named(name);
      if (!action) return run.execute({ tool: name, input: '{}' }, ctx);
      if (!action.tool) return run.execute({ tool: bare(action.name), input: typeof input === 'string' ? input : JSON.stringify(input ?? {}) }, ctx);
      let args;
      try { args = action.tool.parameters.parse(jsonOf(input)); } catch { throw new Error(`Not done: ${name} needs ${JSON.stringify(action.schema)}`); }
      return action.tool.execute(args, ctx);
    },
  }].map((tool) => ({ ...tool, executionMode: 'sequential' }));
  return { tools: [...kept, ...pair], fits: (said, where) => rank(said, where).slice(0, NEAR).filter((name, at) => !always.has(name) && (at === 0 || !ERASES.test(name))).slice(0, FITS).map((name) => all.get(name).line) };
}

const ready = new WeakMap();
/**
 * The same request, with what the model may do put where this kind of model reads it best, so that its first step can be the action itself.
 * A live session: once, in the tool, because its tools stay as they are. A model on a server: in the system text, where long lists may go.
 * The model on this Mac reads slowly: a few tools that never change, and only what fits these words at the very end.
 */
export function fitted(route, request) {
  try {
    if (!ready.has(request.tools)) ready.set(request.tools, prepare(request.tools));
    const made = ready.get(request.tools);
    if (!made) return request;
    if (route.live) return { ...request, tools: made.live };
    if (route.provider !== 'local') return { ...request, system: `${request.system}${made.lines}` };
    const mine = { ...request, system: `${request.system}\n\nA tool named here that is not in your list goes through hydra_do, by the same name.`, tools: made.here.tools }, { content } = request;
    const at = typeof content === 'string' ? content.lastIndexOf(SAID) : -1;
    if (at < 0) return mine;
    const lines = made.here.fits(content.slice(at + SAID.length), { place: placeOf(content), recent: recentOf(request.messages) });
    return lines.length ? { ...mine, content: `${content.slice(0, at)}\n${FIT_LINE}\n${lines.join('\n')}${content.slice(at)}` } : mine;
  } catch (error) {
    console.error('voice shortlist', error.message);
    return request;
  }
}
