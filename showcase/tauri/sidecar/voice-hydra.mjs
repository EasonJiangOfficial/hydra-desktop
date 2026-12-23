import { z } from 'zod';
import { ourId, secretSaid } from './leaves-mac.mjs';

/**
 * What the voice's own model may do in Hydra by itself. The tools, their words, their asks and their Undo are the server's (localHydraTools);
 * this is only the permission. A tool that isn't named here, a new one too, goes to Hydra's full agent: money, mail, messages, drawing, Activity.
 */
export const AT_ONCE = ['get_planning', 'create_task', 'complete_task', 'update_task', 'move_task', 'delete_task', 'set_reminder', 'create_event', 'update_event', 'delete_event',
  'search_notes', 'read_note', 'create_note', 'update_note', 'log_water', 'navigate', 'set_scope'];
export const WHEN_FOUND = ['clear_reminder', 'create_goal', 'update_goal', 'delete_goal', 'attach_note', 'detach_note', 'create_status', 'update_status', 'delete_status', 'set_status_done', 'create_property', 'set_task_value',
  'reorder_planning', 'set_day_note', 'delete_note', 'link_note', 'remember', 'forget', 'open_panel', 'highlight', 'get_app_map', 'list_views', 'save_view', 'mark_notifications_read', 'set_quiet_hours',
  'list_routines', 'run_routine_now', 'pause_routine', 'resume_routine', 'search_foods', 'get_nutrition_day', 'get_nutrition_trend', 'log_food', 'update_food_entry', 'delete_food_entry', 'log_saved_meal', 'delete_water_entry', 'log_body_weight',
  'get_body_weights', 'get_fitness_summary', 'get_schedule', 'plan_day', 'move_plan_day', 'list_templates', 'start_workout', 'get_active_workout', 'log_sets', 'update_set', 'search_exercises', 'add_exercise_to_workout', 'set_rest_timer',
  'finish_workout', 'discard_workout', 'get_records', 'ent_search', 'ent_title', 'ent_discover', 'ent_library', 'ent_open_title', 'ent_mark', 'ent_episode'];

const PREFIX = 'hydra_', LOOKS = /^(?:get|list|search|read)_|^ent_(?:search|title|discover|library)$/, MOVES = new Set(['navigate', 'open_panel', 'set_scope', 'highlight', 'ent_open_title']);
const BOARD_MS = 5 * 60_000, FRESH_MS = 10_000, SKEW_MS = 3000, READ_CHARS = 5000, WEEK = 7;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOISE = new Set(['createdAt', 'updatedAt', 'position', 'doc', 'appearance', 'googleEventId', 'repeatSeriesId', 'inverse', 'values']);
const wordsOf = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const two = (n) => String(n).padStart(2, '0');
const dayOf = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
const hourOf = (iso) => { const d = new Date(iso); return `${dayOf(d)} ${two(d.getHours())}:${two(d.getMinutes())}`; };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'], AWAY = { today: 0, tonight: 0, tomorrow: 1, yesterday: -1 };
const DAY_HOW = 'today, tomorrow, a weekday like thursday, or +3 for three days on. A date like 2027-01-31 only when they said a date.';

/** A day as it was said, counted on this Mac: a model on a server may already live in tomorrow. A weekday is the next one to come. */
export function dayFrom(said, now = Date.now()) {
  const word = String(said).trim().toLowerCase().replace(/^(?:on|next|this) /, ''), day = new Date(now), at = WEEKDAYS.indexOf(word);
  if (/^\d{4}-\d\d-\d\d$/.test(word)) { if (dayOf(new Date(`${word}T12:00`)) === word) return word; }
  else if (word in AWAY || at >= 0 || /^[+-]\d{1,3}$/.test(word)) { day.setDate(day.getDate() + (AWAY[word] ?? (at >= 0 ? (at - day.getDay() + 7) % 7 || 7 : Number(word)))); return dayOf(day); }
  throw new Error(`Not done: "${String(said).slice(0, 40)}" is not a day. Give ${DAY_HOW}`);
}
/** "tomorrow 15:00" as this Mac means it: with the offset of that very day. */
export function timeFrom(said, now = Date.now()) {
  const text = String(said).trim();
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(text) && !Number.isNaN(Date.parse(text))) return text;
  const at = /^(.*?)(?:T|(?: at)? +)([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/i.exec(text);
  if (!at) throw new Error(`Not done: "${text.slice(0, 40)}" is not a time. Give the day and the time, like "tomorrow 15:00".`);
  const local = `${dayFrom(at[1], now)}T${at[2].padStart(2, '0')}:${at[3]}:00`, minutes = -new Date(local).getTimezoneOffset(), size = Math.abs(minutes);
  return `${local}${minutes < 0 ? '-' : '+'}${two(Math.floor(size / 60))}:${two(size % 60)}`;
}

/** Hydra's answer without its label. An answer the server cut short keeps every row that came whole. */
export function dataOf(result) {
  const said = typeof result === 'string' ? result : String(result?.content ?? ''), at = said.search(/[{[]/);
  if (at < 0) return said;
  const text = said.slice(at);
  try { return JSON.parse(text); } catch { /* cut */ }
  const open = [];
  let quoted = false, whole = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === '{' || c === '[') open.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') { open.pop(); if (open.length) whole = [i + 1, [...open]]; }
  }
  if (!whole) return said;
  try { return Object.assign(JSON.parse(text.slice(0, whole[0]) + whole[1].reverse().join('')), { cut: true }); } catch { return said; }
}

/** Only what a person would say about it, a counted number with its commas so that it isn't taken for a code, and never a password or a card number that stands in a note. */
function tidy(value) {
  if (Array.isArray(value)) return value.map(tidy);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k, v]) => !NOISE.has(k) && v !== null && v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, tidy(v)]));
  if (typeof value === 'number' && value >= 1000) return value.toLocaleString('en-US');
  if (UUID.test(value)) ourId(value);
  if (typeof value !== 'string' || UUID.test(value) || /^\d{4}-\d\d-\d\d(?:T|$)/.test(value)) return value;
  return value.split('\n').map((line) => (secretSaid(line) ? '(a secret, kept on this Mac)' : line)).join('\n');
}

const KIND = { taskId: 'tasks', afterTaskId: 'tasks', goalId: 'goals', statusId: 'statuses', noteId: 'notes' };
const ONE = { tasks: 'task', events: 'event', goals: 'goal', statuses: 'column', notes: 'note' };
const kindFor = (tool, key, args) => KIND[key] ?? (key !== 'id' ? null : /_reminder$/.test(tool) ? { task: 'tasks', event: 'events' }[args?.kind] ?? 'tasks'
  : /_task(?:_value)?$/.test(tool) ? 'tasks' : /_event$/.test(tool) ? 'events' : /_goal$/.test(tool) ? 'goals' : /_status(?:_done)?$/.test(tool) ? 'statuses' : /_note$/.test(tool) ? 'notes' : null);
const single = (schema) => { const some = schema?.anyOf?.filter((s) => s.type !== 'null'); return some?.length === 1 ? { ...some[0], ...(schema.description && { description: schema.description }), clears: some.length < schema.anyOf.length } : schema; };

/** The server's schema without its patterns and limits, which the server checks anyway. A title does where it wants an id. */
export function spokenSchema(tool, schema) {
  const walk = (given, key, making) => {
    const { clears, ...s } = single(given) ?? {};
    if (s.type === 'object' && s.properties) {
      const props = Object.entries(s.properties).filter(([k, v]) => k !== 'approvalId' && k !== 'position' && k !== 'doc' && !(making && k === 'id' && v.format === 'uuid'));
      return { type: 'object', properties: Object.fromEntries(props.map(([k, v]) => [k, walk(v, k, false)])), ...(s.required?.length && { required: s.required.filter((k) => props.some(([name]) => name === k)) }) };
    }
    const about = [s.description, s.format === 'uuid' && (kindFor(tool, key) ? `The ${ONE[kindFor(tool, key)]}'s title, or its id.` : 'Its id.'), s.format === 'date-time' && (tool === 'update_event' ? 'Only the time, like "19:00", keeps the event on its day. For another day: "thursday 19:00".' : `The day and the time, like "tomorrow 15:00". The day: ${DAY_HOW}`), s.format === 'date' && `As they said it: ${DAY_HOW}`, clears && '"none" clears it.'].filter(Boolean).join(' ');
    return { type: s.type ?? 'string', ...(s.enum && { enum: s.enum }), ...(s.items && { items: walk(s.items, key, false) }), ...(about && { description: about }) };
  };
  return walk({ type: 'object', properties: {}, ...schema }, '', /^create_/.test(tool));
}

/** The same as one short line, "log_water(amount: number, unit: floz|ml, day?: day)": enough to call it without asking for its schema first. */
const ENUM_CHARS = 200;
export const SIGNATURE_WORDS = `? may be left out. … means there are more choices. day: ${DAY_HOW} time: "tomorrow 15:00". title: the title of the thing they mean, or its id.`;
export function signatureOf(tool, schema) {
  const shape = (given, key, making) => {
    const { clears, ...s } = single(given) ?? {};
    if (s.type === 'object' && s.properties) {
      const props = Object.entries(s.properties).filter(([k, v]) => k !== 'approvalId' && k !== 'position' && k !== 'doc' && !(making && k === 'id' && v.format === 'uuid'));
      return `{${props.map(([k, v]) => `${k}${s.required?.includes(k) ? '' : '?'}: ${shape(v, k, false)}`).join(', ')}}`;
    }
    const type = s.enum ? (s.enum.join('|').length > ENUM_CHARS ? `${s.enum.slice(0, 3).join('|')}|…` : s.enum.join('|')) : s.type === 'array' ? `[${shape(s.items, key, false)}]` : { uuid: kindFor(tool, key) ? 'title' : 'id', date: 'day', 'date-time': 'time' }[s.format] ?? (s.anyOf ? s.anyOf.map((one) => shape(one, key, false)).join(' or ') : s.type ?? 'text');
    return `${type === 'string' ? 'text' : type}${clears ? ' or none' : ''}`;
  };
  return `${tool}(${shape({ type: 'object', properties: {}, ...schema }, '', /^create_/.test(tool)).slice(1, -1)})`;
}

/** What the server would throw away or refuse, found before anything is asked or changed: a needed part that is missing, or one it doesn't have. */
function misfit(tool, schema, args) {
  const walk = (given, needed, value) => {
    const s = single(given) ?? {}, n = single(needed) ?? {};
    if (s.type === 'array') return Array.isArray(value) && value.some((one) => walk(s.items, n.items, one));
    if (s.type !== 'object' || !s.properties || !value || typeof value !== 'object') return false;
    return (n.required ?? []).some((k) => value[k] === undefined) || Object.entries(value).some(([k, v]) => k !== 'approvalId' && (!Object.hasOwn(s.properties, k) || walk(s.properties[k], n.properties?.[k], v)));
  };
  return walk({ type: 'object', properties: {}, ...schema }, spokenSchema(tool, schema), args);
}

/** The next day in [from, to] on which it happens, or null. */
export function happensOn({ startsAt, repeat }, from, to) {
  const start = new Date(startsAt);
  if (!repeat) { const day = dayOf(start); return day >= from && day <= to ? start : null; }
  const day = new Date(`${from}T00:00`), step = new Date(start);
  for (step.setFullYear(day.getFullYear(), day.getMonth(), day.getDate()); dayOf(step) <= to; step.setDate(step.getDate() + 1)) {
    if (dayOf(step) < dayOf(start)) continue;
    const last = new Date(step.getFullYear(), step.getMonth() + 1, 0).getDate();
    if (repeat === 'daily' || repeat === 'weekdays' && step.getDay() % 6 || repeat === 'weekly' && step.getDay() === start.getDay() || repeat === 'monthly' && step.getDate() === Math.min(start.getDate(), last)) return step;
  }
  return null;
}

const PLANNING = z.object({
  about: z.string().max(200).optional().describe('Words from the title, to look for one thing.'),
  from: z.string().optional().describe(`First day: ${DAY_HOW} Today when left out.`), to: z.string().optional().describe('Last day, said the same way. A week on when left out.'),
  done: z.boolean().optional().describe('true: tasks already done.'),
});

/**
 * Hydra's own tools for the voice's model.
 * source(): the agent's Hydra tools for the turn under way. quiet(): the same for a read outside a turn. revision(): changes when the server's list does.
 * seen(): Hydra's window is on the screen. confirm(question, ctx, kind): a real yes on this Mac.
 */
export function createVoiceHydra({ source, quiet = source, revision, seen = () => false, confirm, log = () => {}, now = Date.now }) {
  let built = null, builtFor = null, board = null, boardAt = -Infinity, loading = null, life = 0, changes = [];

  const plain = (tool) => tool.name.slice(PREFIX.length);
  async function call(name, args, ctx) {
    const tool = source().find((t) => t.name === PREFIX + name);
    if (!tool) throw new Error("Hydra doesn't have that right now. Use hand_off.");
    return tool.execute(args, ctx);
  }
  async function planning(ctx, { maxAge = 0 } = {}) {
    if (board && now() - boardAt < maxAge) return board;
    const mine = life, at = now(), data = dataOf(ctx ? await call('get_planning', {}, ctx) : await quiet().find((t) => t.name === `${PREFIX}get_planning`).execute({}, {}));
    if (!Array.isArray(data?.tasks)) throw new Error("Hydra's planning can't be read right now.");
    if (mine === life) { board = data; boardAt = at; }
    return data;
  }

  /** The one row they named. Two that fit are told apart by the person or the model, never by this Mac. */
  async function find(kind, said, ctx, { open = false } = {}) {
    if (UUID.test(said)) return said;
    const wanted = wordsOf(said);
    const rowsOf = async (maxAge) => (kind === 'notes' ? [dataOf(await call('search_notes', { query: said, limit: 8 }, ctx))].flatMap((d) => (Array.isArray(d) ? d : d?.notes ?? d?.results ?? d?.rows ?? [])) : (await planning(ctx, { maxAge }))[kind] ?? [])
      .map((row) => ({ row, id: row.id, name: row.title ?? row.name ?? '', words: wordsOf(row.title ?? row.name) })).filter(({ row }) => !open || !row.completedAt);
    const pick = (rows) => {
      if (!wanted) return [];
      const same = rows.filter((r) => r.words === wanted);
      if (same.length) return same;
      const parts = wanted.split(' ');
      const more = rows.filter((r) => { const has = new Set(r.words.split(' ')); return parts.every((p) => has.has(p)); });
      return more.length ? more : rows.filter((r) => r.words && r.words.split(' ').every((w) => parts.includes(w))); // "my gym session" is Gym
    };
    let rows = await rowsOf(BOARD_MS), fits = pick(rows);
    if (fits.length !== 1 && kind !== 'notes') { rows = await rowsOf(FRESH_MS); fits = pick(rows); }
    if (fits.length === 1) return fits[0].id;
    const near = fits.length ? fits : rows.map((r) => ({ ...r, share: wanted.split(' ').filter((p) => p.length > 2 && r.words.includes(p)).length })).filter((r) => r.share).sort((a, b) => b.share - a.share);
    const list = near.slice(0, 6).map((r) => `"${tidy(r.name)}"${r.row.dueDate ? ` due ${r.row.dueDate}` : r.row.startsAt ? ` at ${hourOf(r.row.startsAt)}` : ''} (${(ourId(r.id), r.id)})`).join(', ');
    throw new Error(fits.length ? `Not done: ${fits.length} ${kind === 'statuses' ? 'columns' : kind} fit "${said}": ${list}. Ask which one, unless their words say it.`
      : `Not done: there is no ${open ? 'open ' : ''}${ONE[kind]} called "${said}".${list ? ` Closest: ${list}. Use the id if one is clearly what they said.` : ''}`);
  }

  /** Their words as the server wants them: titles to ids, local times to exact ones, "none" to nothing. */
  async function exact(name, schema, args, ctx) {
    const walk = async (given, value, key) => {
      const s = single(given) ?? {};
      if (s.type === 'object' && s.properties && value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) if (v !== undefined && k !== 'approvalId') out[k] = await walk(s.properties[k], v, k);
        return out;
      }
      if (typeof value !== 'string') return value;
      if (s.clears && /^(?:none|null|)$/i.test(value.trim())) return null;
      if (s.format === 'date-time') return timeFrom(value, now());
      if (s.format === 'date') return dayFrom(value, now());
      const kind = s.format === 'uuid' && kindFor(name, key, args);
      return kind ? find(kind, value, ctx, { open: name === 'complete_task' && key === 'id' && args.done !== false }) : value;
    };
    return walk(schema, args, '');
  }

  /** "to seven" keeps the event on its day, and what hung on its start moves along. */
  async function moved(args, ctx) {
    const { startsAt, endsAt, alertAt } = args.patch ?? {}, alone = (time) => typeof time === 'string' && /^\d{1,2}:\d\d$/.test(time.trim());
    if (!startsAt && !alone(endsAt) && !alone(alertAt)) return args;
    const eventId = await find('events', String(args.id ?? ''), ctx), event = (await planning(ctx, { maxAge: BOARD_MS })).events?.find((e) => e.id === eventId);
    if (!event) return args;
    const day = dayOf(new Date(event.startsAt)), at = (time) => (alone(time) ? timeFrom(`${day} ${time.trim()}`, now()) : time);
    const patch = { ...args.patch, ...(startsAt && { startsAt: at(startsAt) }), ...(endsAt && { endsAt: at(endsAt) }), ...(alertAt && { alertAt: at(alertAt) }) };
    if (startsAt) {
      const by = Date.parse(timeFrom(patch.startsAt, now())) - Date.parse(event.startsAt);
      for (const key of ['endsAt', 'alertAt']) if (event[key] && patch[key] === undefined) patch[key] = new Date(Date.parse(event[key]) + by).toISOString();
    }
    return { ...args, id: eventId, patch };
  }

  const looks = (name) => LOOKS.test(name);
  const spoken = (text) => { for (const read of [timeFrom, dayFrom]) try { return read(text, now()); } catch { /* other words */ } return wordsOf(text) || text; };
  const ordered = (value) => (typeof value === 'string' ? spoken(value) : value && typeof value === 'object' ? Object.keys(value).sort().map((k) => [k, ordered(value[k])]) : value);
  /** The same change said again, in other capitals or another order, is the same change. */
  const keyOf = (name, args) => (looks(name) ? false : `${name} ${JSON.stringify(ordered(args ?? {}))}`);
  async function run(tool, args, ctx) {
    const name = plain(tool);
    const meant = name === 'complete_task' ? { done: true, ...args } : name === 'update_event' ? await moved(args, ctx) : args;
    const input = await exact(name, tool.rawInputSchema, meant, ctx);
    ctx?.signal?.throwIfAborted();
    // They read a page or a window first, so this may be its words. Moving Hydra's own window changes nothing.
    if (ctx?.strangers && !looks(name) && !MOVES.has(name)) {
      const about = Object.values({ ...args, ...args?.patch }).filter((v) => typeof v === 'string' && !UUID.test(v)).join(', ').slice(0, 160);
      if (!await confirm(`${name[0].toUpperCase()}${name.slice(1).replaceAll('_', ' ')} in Hydra${about ? `: ${about}` : ''}?`, ctx, { hard: true })) throw new Error('The person said no, so nothing was changed.');
      ctx?.signal?.throwIfAborted();
    }
    let result;
    const started = now();
    try { result = await call(name, input, ctx); } finally { if (!looks(name) && !MOVES.has(name)) boardAt = -Infinity; }
    const { writeSummary, actionId } = result?.details ?? {};
    if (actionId && UUID.test(actionId)) changes = [...changes.slice(-19), { what: writeSummary, from: started - SKEW_MS, to: now() + SKEW_MS, name: [input.title, input.patch?.title, input.name].find((v) => typeof v === 'string') }];
    const data = dataOf(result);
    if (writeSummary) return `Done in Hydra: ${tidy(writeSummary)}${UUID.test(data?.id) ? ` (${(ourId(data.id), data.id)})` : ''}.${seen() ? '' : " Hydra isn't on the screen, so say in a few words that it is done."}`;
    const text = typeof data === 'string' ? tidy(data) : JSON.stringify(tidy(data));
    return text.length > READ_CHARS ? `${text.slice(0, READ_CHARS)}… (more was left out: ask for less)` : text;
  }

  /** The line in Activity that this change made. Another change at the same moment is never undone in its place. */
  async function entryOf({ from, to, name }, ctx) {
    const { entries = [] } = dataOf(await call('list_activity', { limit: 50 }, ctx));
    const then = entries.filter((e) => e.actor === 'hydra' && !e.undoOf && Date.parse(e.at) >= from && Date.parse(e.at) <= to);
    const named = then.length > 1 && name ? then.filter((e) => [e.summary, ...(e.details ?? [])].some((line) => String(line).includes(`"${name}"`))) : then;
    if (named.length !== 1) throw new Error("Nothing was undone: Activity doesn't show for sure which change it was. Tell them to press Undo in Activity.");
    return named[0];
  }

  async function readPlanning({ about, from: first = 'today', to: final, done = false }, ctx) {
    const from = dayFrom(first, now()), to = final && dayFrom(final, now()), all = await planning(ctx, { maxAge: FRESH_MS }), next = new Date(`${from}T00:00`);
    next.setDate(next.getDate() + WEEK);
    const last = to ?? dayOf(next), wanted = about ? wordsOf(about).split(' ') : null, today = from <= dayOf(new Date(now()));
    const names = [...all.tasks, ...(all.events ?? [])].map((x) => wordsOf(x.title)), whole = wanted && names.some((n) => wanted.every((w) => n.includes(w)));
    const fits = (title) => !wanted || (whole ? wanted.every((w) => wordsOf(title).includes(w)) : wordsOf(title).split(' ').every((w) => wanted.includes(w))), column = new Map((all.statuses ?? []).map((s) => [s.id, s.name]));
    const tasks = all.tasks.filter((t) => fits(t.title) && !!t.completedAt === done && (wanted || done || (!t.dueDate ? today : t.dueDate <= last && (today || t.dueDate >= from))))
      .sort((a, b) => String(a.dueDate ?? '9').localeCompare(String(b.dueDate ?? '9')));
    const events = (all.events ?? []).map((e) => ({ e, at: happensOn(e, from, wanted && !to ? `${next.getFullYear() + 1}-12-31` : last) })).filter(({ e, at }) => at && fits(e.title)).sort((a, b) => a.at - b.at);
    const line = (list, most) => `${list.slice(0, most).join('\n')}${list.length > most ? `\nand ${list.length - most} more` : ''}`;
    return [`Tasks${done ? ' done' : ' open'}: ${tasks.length}`, line(tasks.map((t) => `- ${tidy(t.title)}${t.dueDate ? `, due ${t.dueDate}` : ''}${column.has(t.statusId) ? `, in ${column.get(t.statusId)}` : ''}${t.alertAt ? `, reminder ${hourOf(t.alertAt)}` : ''}`), 40),
      ...(done ? [] : [`Events ${from} to ${last}: ${events.length}`, line(events.map(({ e, at }) => `- ${tidy(e.title)}, ${e.allDay ? `${dayOf(at)} all day` : hourOf(at)}${e.repeat ? `, ${e.repeat}` : ''}`), 40)]),
      ...(all.goals?.length ? [`Goals: ${all.goals.filter((g) => !g.achievedAt).map((g) => tidy(g.title)).join(', ')}`] : []), ...(all.cut ? ['Hydra has more than it could send, so something may be missing: say so if they asked for all of it.'] : [])].filter(Boolean).join('\n').slice(0, READ_CHARS);
  }

  function build() {
    const all = new Map(source().map((t) => [plain(t), t])), more = WHEN_FOUND.filter((n) => all.has(n));
    const described = (t) => String(t.description).replace(/\n\(Hydra's own data:[^]*$/, '');
    const direct = AT_ONCE.filter((n) => all.has(n)).map((name) => {
      const tool = all.get(name);
      if (name === 'get_planning') return { name: tool.name, description: 'Their tasks, events, reminders and goals in Hydra. To change one, its title is enough: no need to look first.', parameters: PLANNING, outside: () => 'hydra', execute: readPlanning };
      return {
        name: tool.name, description: `${described(tool)}${name === 'navigate' ? ' Only for a page with a filter, in its address: /money/transactions?q=amazon, /planning?view=calendar. A page alone: hydra_page.' : ''}`,
        parameters: z.looseObject({}), rawInputSchema: spokenSchema(name, tool.rawInputSchema), chatGPTPlanStrict: false,
        once: (args) => keyOf(name, args), ...(looks(name) ? { outside: () => 'hydra' } : { shows: () => MOVES.has(name) || seen() }), execute: (args, ctx) => run(tool, args ?? {}, ctx),
      };
    });
    if (!direct.length) return [];
    return [...direct,
      ...(more.length ? [{
        name: 'hydra_find', description: `More that Hydra can do, for hydra_do. Name one to three of: ${more.join(', ')}. You get what each one needs.`,
        parameters: z.object({ tools: z.array(z.string().max(60)).min(1).max(3) }),
        execute: async ({ tools }) => tools.map((n) => n.replace(/^hydra_/, '')).map((n) => (more.includes(n) ? `${n}: ${described(all.get(n))} Needs: ${JSON.stringify(spokenSchema(n, all.get(n).rawInputSchema))}` : `${n}: not here. Use hand_off.`)).join('\n\n').slice(0, 9000),
      }, {
        name: 'hydra_do', description: 'Do one of the things from hydra_find. input: what it needs, as JSON text.', holds: more.map((n) => ({ name: n, description: described(all.get(n)), schema: spokenSchema(n, all.get(n).rawInputSchema), line: signatureOf(n, all.get(n).rawInputSchema) })), parameters: z.object({ tool: z.string().max(60), input: z.string().max(20_000) }),
        outside: ({ tool }) => looks(tool.replace(/^hydra_/, '')) && 'hydra', shows: ({ tool } = {}) => !!tool && !looks(tool.replace(/^hydra_/, '')) && (MOVES.has(tool.replace(/^hydra_/, '')) || seen()),
        once: ({ tool, input }) => { try { return keyOf(tool.replace(/^hydra_/, ''), JSON.parse(input || '{}')); } catch { return false; } },
        execute: async ({ tool, input }, ctx) => {
          const name = tool.replace(/^hydra_/, '');
          if (!more.includes(name)) throw new Error(`${name} can't be done here. ${AT_ONCE.includes(name) ? `Call hydra_${name}.` : 'Use hand_off.'}`);
          let args;
          try { args = JSON.parse(input || '{}'); } catch { throw new Error('input was not JSON. Send it again.'); }
          if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('input has to be a JSON object.');
          if (misfit(name, all.get(name).rawInputSchema, args)) throw new Error(`Not done: ${name} needs ${JSON.stringify(spokenSchema(name, all.get(name).rawInputSchema))} Send it again like that.`);
          return run(all.get(name), args, ctx);
        },
      }] : []),
      ...(all.has('undo_activity') && all.has('list_activity') ? [{
        name: 'hydra_undo', description: 'Take back the last thing you changed in Hydra in this call ("undo that", "put it back"). how_many: only when they said more than one.', shows: () => seen(), once: () => 'undo',
        parameters: z.object({ how_many: z.number().int().min(1).max(10).optional() }),
        execute: async ({ how_many: many = 1 }, ctx) => {
          if (!changes.length) throw new Error('You changed nothing in Hydra in this call. For an older change use hand_off.');
          const undone = [];
          for (const last of changes.slice(-many).reverse()) {
            ctx?.signal?.throwIfAborted();
            try {
              const entry = await entryOf(last, ctx);
              await call('undo_activity', { id: entry.id, ...(entry.kind && { kind: entry.kind }) }, ctx);
            } catch (error) { if (!undone.length) throw error; return `Undone in Hydra: ${undone.join(', ')}. Not the one before it: ${error.message}`; }
            changes = changes.filter((c) => c !== last);
            boardAt = -Infinity;
            undone.push(tidy(last.what ?? 'the last change'));
          }
          return `Undone in Hydra: ${undone.join(', ')}.`;
        },
      }] : [])];
  }

  return {
    /** The same list until the server's changes, so a live conversation keeps its tools. */
    tools() { if (builtFor !== revision()) { builtFor = revision(); built = build(); log('hydra', { tools: built.length }); } return built; },
    /** They start to speak: the titles are read now, onto this Mac only, so "check off the dentist" needs no look first. */
    warm() {
      if (loading || now() - boardAt < BOARD_MS || !quiet().some((t) => t.name === `${PREFIX}get_planning`)) return;
      loading = planning(null).catch(() => {}).finally(() => { loading = null; });
    },
    clear() { life++; board = null; boardAt = -Infinity; changes = []; builtFor = null; },
  };
}
