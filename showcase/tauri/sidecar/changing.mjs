import { CONNECTOR_WRITE, snakeName } from './relay.mjs';

const READS = new Set(`take_screenshot list_windows read_window see_photo read_file list_files search_files list_deleted list_commitments list_jobs show_list draw plan_steps use_skill
  about_roamies agent_report connection_tools hydra_show web_search web_fetch get_weather`.split(/\s+/));
const READ_NAME = /^(?:hydra_)?(?:get|list|search|read|find|fetch|describe|show|view|count|lookup|check_(?:status|availability|balance|calendar|weather|inbox|e?mails?|messages|updates?|progress|quota|limits?|health|connections?|access|permissions?|for|if))(?:_|$)/;
const ALSO_CHANGES = /_(?:and|or|then)_(?!(?:get|list|search|read|find|fetch|describe|show|view|count|lookup)(?:_|$))/;
const NOT_ONLY_READS = /_(?:(?:un)?subscribe|replace|reset|add|insert|purge|clear)(?:_|$)/;
const DRAWN_ACTION = new Set(['copy', 'open', 'type', 'handoff']);
const REFUSED = /\bsaid no, so\b|did not answer in time, so it was not done|did not allow \S+, so it was not run/;
const NOT_DONE = /"(?:successful|success|ok)"\s*:\s*false\b/;
const WAITING = /^(?:(?:pending|needs?|awaiting|waiting(?:_(?:for|on))?|requires?)_(?:\w+_)?(?:approval|confirmation|permission|consent)|(?:approval|confirmation|permission)_(?:required|needed|pending|requested))$/;
const WAITING_FLAG = /^(?:needs|requires|pending|awaiting)_(?:approval|confirmation)$|^(?:approval|confirmation)_(?:required|needed|pending)$/;
const DECLINED = /^(?:declined|rejected|denied|not_approved|disapproved|approval_(?:declined|rejected|denied))$/;
const FAILED = /^(?:failed|failure|error|errored|bounced|undelivered|undeliverable)$/;
const UNSURE = /^(?:queued|pending|processing|in_progress|submitted|accepted|unknown)$/;
const CALLED_OFF = /^(?:cancell?ed|expired)$/;
const SAYS_WAITING = /\b(?:needs?|requires?|pending|await(?:s|ing)|waiting (?:for|on)|(?:sent|submitted|queued) for)\b[^.\n]{0,40}\b(?:approval|confirmation|a yes)\b|\b(?:approval|confirmation) (?:is )?(?:required|needed|pending)\b/i;
const SAYS_DECLINED = /^(?:declined|rejected|denied)\b|\b(?:was|were|been|is) (?:declined|rejected|denied)\b/i;
const SAYS_FAILED = /^(?:error|failed|couldn['’]t|could not|unable to)\b|(?:\bnot|n['’]t)(?: yet)?(?: been| be)?(?: yet)? (?:sent|delivered|posted|published|paid|deleted)\b/i;
const SAYS_DONE = /(?<!\b(?:not|be|n['’]t|been|once|until|yet) )\b(?:sent|delivered|posted|published|paid|deleted)\b(?! for\b)/i;
const PAYS = 'pay|payment|charge|transfer|purchase|buy|checkout|order|refund|payout|invite|invitation';
const ANSWERS = 'respond|rsvp|decline|reject|deny';
const SENT_THINGS = ['invoice', 'payment', 'receipt', 'quote', 'contract', 'page', 'article', 'video', 'photo', 'story', 'comment', 'document', 'file', 'report', 'form', 'release', 'site', 'event'];
const toolOf = (name, args) => snakeName(args?.tool ?? (name === 'use_connection' ? 'call' : String(name).split('__').at(-1)));
const has = (tool, words) => new RegExp(`(?:^|_)(?:${words})(?:_|$)`).test(tool);

/** Whether stopping this tool halfway could leave something sent, changed or deleted. A tool nobody listed does. */
export function changesSomething(name, args) {
  const tool = toolOf(name, args);
  if (tool === 'draw') return [args, ...(args?.beats ?? [])].some((beat) => beat?.marks?.some?.((mark) => DRAWN_ACTION.has(mark?.kind)));
  return !READS.has(tool) && !(READ_NAME.test(tool) && !CONNECTOR_WRITE.test(tool) && !ALSO_CHANGES.test(tool) && !NOT_ONLY_READS.test(tool));
}

const parsed = (text) => {
  for (const part of [text, text.slice(text.search(/[[{]/), Math.max(text.lastIndexOf('}'), text.lastIndexOf(']')) + 1)])
    try { const value = JSON.parse(part); if (value && typeof value === 'object') return value; if (typeof value === 'string' && value !== text) return parsed(value) ?? value; } catch {}
  return null;
};
function reported(value, depth = 0, said = []) {
  if (depth > 5 || value === null || typeof value !== 'object') return said;
  if (Array.isArray(value)) { for (const item of value) reported(item, depth + 1, said); return said; }
  if (value.type === 'text' && typeof value.text === 'string') return reported(parsed(value.text), depth + 1, said);
  for (const [key, inner] of Object.entries(value)) {
    const at = snakeName(key);
    if (WAITING_FLAG.test(at) && inner === true) said.push('needs_approval');
    else if (at === 'sent' && inner === false) said.push('unknown');
    else if (typeof inner === 'string' && /^(?:status|state|outcome|result|approval|approval_(?:status|state))$/.test(at) && inner.length <= 60) said.push((at.startsWith('approval') && inner.toLowerCase() === 'pending' ? 'pending_approval' : snakeName(inner.trim().replace(/[\s-]+/g, '_'))));
    else if (/^(?:data|result|response|output|content|structured_content)$/.test(at)) reported(typeof inner === 'string' ? parsed(inner) : inner, depth + 1, said);
  }
  return said;
}

export function outcomeOf(name, args, isError, result) {
  const text = (typeof result === 'string' ? result : JSON.stringify(result) ?? '').trim();
  const failed = REFUSED.test(text) && !text.includes('done first:') ? 'refused' : 'failed';
  if (!changesSomething(name, args)) return isError ? 'failed' : 'done';
  if (isError && failed === 'refused') return failed;
  const tool = toolOf(name, args), { kind } = stepOf(name, args), goesOut = kind === 'send' || has(tool, PAYS);
  const object = typeof result === 'object' ? result : parsed(text), said = reported(object), any = (words) => said.some((word) => words.test(word));
  const plain = object || text.length > 300 ? '' : text.replace(/["“][^"”]*["”]/g, '');
  if (any(WAITING)) return 'waiting';
  if (SAYS_WAITING.test(plain)) return SAYS_DONE.test(plain) ? 'unknown' : 'waiting';
  if (!has(tool, ANSWERS) && (any(DECLINED) || (!isError && SAYS_DECLINED.test(plain)))) return 'declined';
  if (isError || NOT_DONE.test(text)) return failed;
  if (any(FAILED) || SAYS_FAILED.test(plain)) return 'failed';
  if (goesOut && any(CALLED_OFF)) return 'failed';
  if ((goesOut || kind === 'delete') && any(UNSURE)) return 'unknown';
  if (kind === 'send' && (!text || /^(?:null|\{\}|\[\])$/.test(text))) return 'unknown';
  return 'done';
}

const thingOf = ({ kind, sure, what }) => (sure ? what : kind === 'delete' ? 'the delete' : 'one step');
const NOT_YET = {
  waiting: (step) => `${thingOf(step)} is waiting for a yes.`,
  declined: (step) => (step.sure ? `${step.what} was declined, so it didn't go out.` : `${thingOf(step)} was declined.`),
  unknown: (step) => (step.sure ? `I can't tell if ${step.what} went out.` : `I can't tell if ${thingOf(step)} went through.`),
};
const notYet = (step) => { const line = NOT_YET[step.state](step); return line[0].toUpperCase() + line.slice(1); };

export function notDoneLine(name, args, outcome) {
  return NOT_YET[outcome] ? notYet({ ...stepOf(name, args), state: outcome }) : null;
}

export function stepReport(name, args, isError, text, done) {
  const outcome = outcomeOf(name, args, isError, text), line = isError ? null : notDoneLine(name, args, outcome);
  return { status: isError || outcome === 'failed' || outcome === 'declined' ? 'error' : 'done', summary: line ?? (isError || outcome === 'failed' ? text.slice(0, 160) : done) };
}

export const NOT_DONE_RULE = "A result that says pending approval, declined, queued or unknown isn't done: say in one short sentence that it's waiting for a yes, that it was declined, or that you can't tell. Never say sent, posted, paid, invited or deleted until a result says it happened.";

function stepOf(name, args) {
  const tool = toolOf(name, args), all = `${snakeName(name)}_${snakeName(args?.server ?? '')}_${tool}`;
  const given = args?.to ?? (typeof args?.args === 'string' ? parsed(args.args) : args?.args)?.to;
  const to = [given].flat().find((value) => typeof value === 'string' && value.length <= 60)?.split('@')[0];
  const sends = has(tool, 'send|reply|forward|post|publish');
  if (tool === 'send_agent' || has(tool, 'draft|schedule')) return { kind: 'other' };
  const byMail = /@/.test(String(given ?? '')), thing = SENT_THINGS.find((word) => has(tool, word)) ?? (/mail/.test(all) || byMail ? 'mail' : 'message');
  if (sends || byMail) return { kind: 'send', sure: sends, what: `the ${thing}${to ? ` to ${to}` : ''}` };
  return { kind: has(tool, 'delete|remove|trash') ? 'delete' : 'other' };
}
const CUT = { delete: 'I stopped while deleting something. It may already be gone.', other: 'I stopped partway through a step. It may already be done.' };
const cutOff = ({ kind, what }) => (kind === 'send' ? `I stopped while sending ${what}. It may have gone out.` : CUT[kind]);

const MAY = { delete: 'Something may already be deleted.', other: 'Part of it may already be done.' };

/** What Hydra says when a step that changes something was cut off: it may have happened. */
export const cutOffLine = (name, args) => `${cutOff(stepOf(name, args))} Should I check?`;

/** The steps of one request that change something: which still run, and what to say when the request ends early. */
export function createChanging() {
  const steps = new Map(), questions = new Map();
  const of = (state) => [...steps.values()].filter((step) => step.state === state);
  return {
    clear() { steps.clear(); questions.clear(); },
    /** The step waits for a yes, and had none before: nothing of it has happened. */
    asks(id) { if (questions.get(id) !== 'yes') questions.set(id, 'open'); },
    answered(id, yes) { if (yes) questions.set(id, 'yes'); },
    start(id, name, args) { if (changesSomething(name, args)) steps.set(id, { ...stepOf(name, args), name, args, state: 'running' }); },
    end(id, isError, result) {
      const step = steps.get(id);
      if (step?.state !== 'running') return false;
      step.state = outcomeOf(step.name, step.args, isError, result);
      return true;
    },
    outcome: (id) => steps.get(id)?.state ?? null,
    notDone(id) { const step = steps.get(id); return step && NOT_YET[step.state] ? notYet(step) : null; },
    get running() { return of('running').length; },
    get started() { return [...steps.values()].some((step) => step.state !== 'refused'); },
    cutOff() { const [step] = of('running'); return step ? `${cutOff(step)} Should I check?` : null; },
    mayHave: () => [...steps].filter(([id, step]) => !['refused', 'declined'].includes(step.state) && !(step.state === 'running' && questions.get(id) === 'open')).map(([, step]) => step).map((step) => { const { kind, what } = step; return step.state === 'waiting' ? notYet(step) : kind === 'send' ? `${what[0].toUpperCase()}${what.slice(1)} may already have gone out.` : MAY[kind]; }),
    unfinished(why) {
      const done = of('done'), sent = done.filter((step) => step.sure).map((step) => step.what), deleted = done.some((step) => step.kind === 'delete');
      const others = done.filter((step) => !step.sure && step.kind !== 'delete').length, running = of('running');
      return [
        sent.length && `I sent ${sent.join(' and ')}.`,
        deleted && 'The delete is done.',
        others && `${others === 1 ? 'One' : others}${sent.length || deleted ? ' other' : ''} ${others === 1 ? 'step is' : 'steps are'} done.`,
        ...of('failed').map((step) => (step.kind === 'send' ? `Sending ${step.what} gave an error.` : 'One step gave an error partway.')),
        ...[...steps.values()].filter((step) => NOT_YET[step.state]).map(notYet),
        ...running.map(cutOff),
        why,
        `The rest of your request isn't finished.${running.length ? ' Should I check what went through?' : ''}`,
      ].filter(Boolean).join(' ');
    },
  };
}
