import { CONNECTOR_WRITE, snakeName } from './relay.mjs';

const READS = new Set(`take_screenshot list_windows read_window see_photo read_file list_files search_files list_deleted list_commitments list_jobs show_list draw plan_steps use_skill
  about_roamies agent_report connection_tools hydra_show web_search web_fetch get_weather`.split(/\s+/));
const READ_NAME = /^(?:hydra_)?(?:get|list|search|read|find|fetch|describe|show|view|count|lookup|check_(?:status|availability|balance|calendar|weather|inbox|e?mails?|messages|updates?|progress|quota|limits?|health|connections?|access|permissions?|for|if))(?:_|$)/;
const ALSO_CHANGES = /_(?:and|or|then)_(?!(?:get|list|search|read|find|fetch|describe|show|view|count|lookup)(?:_|$))/;
const NOT_ONLY_READS = /_(?:(?:un)?subscribe|replace|reset|add|insert|purge|clear)(?:_|$)/;
const DRAWN_ACTION = new Set(['copy', 'open', 'type', 'handoff']);
const REFUSED = /\bsaid no, so\b|did not answer in time, so it was not done|did not allow \S+, so it was not run/;
const NOT_DONE = /"(?:successful|success|ok)"\s*:\s*false\b/;
const SENT_THINGS = ['invoice', 'payment', 'receipt', 'quote', 'contract', 'page', 'article', 'video', 'photo', 'story', 'comment', 'document', 'file', 'report', 'form', 'release', 'site', 'event'];
const toolOf = (name, args) => snakeName(args?.tool ?? (name === 'use_connection' ? 'call' : String(name).split('__').at(-1)));
const has = (tool, words) => new RegExp(`(?:^|_)(?:${words})(?:_|$)`).test(tool);

/** Whether stopping this tool halfway could leave something sent, changed or deleted. A tool nobody listed does. */
export function changesSomething(name, args) {
  const tool = toolOf(name, args);
  if (tool === 'draw') return [args, ...(args?.beats ?? [])].some((beat) => beat?.marks?.some?.((mark) => DRAWN_ACTION.has(mark?.kind)));
  return !READS.has(tool) && !(READ_NAME.test(tool) && !CONNECTOR_WRITE.test(tool) && !ALSO_CHANGES.test(tool) && !NOT_ONLY_READS.test(tool));
}

function stepOf(name, args) {
  const tool = toolOf(name, args), all = `${snakeName(name)}_${snakeName(args?.server ?? '')}_${tool}`;
  const given = args?.to ?? args?.args?.to;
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
    start(id, name, args) { if (changesSomething(name, args)) steps.set(id, { ...stepOf(name, args), state: 'running' }); },
    end(id, isError, result = '') {
      const step = steps.get(id);
      if (step?.state !== 'running') return false;
      const text = typeof result === 'string' ? result : JSON.stringify(result) ?? '';
      step.state = !isError && !NOT_DONE.test(text) ? 'done' : REFUSED.test(text) && !text.includes('done first:') ? 'refused' : 'failed';
      return true;
    },
    get running() { return of('running').length; },
    get started() { return [...steps.values()].some((step) => step.state !== 'refused'); },
    cutOff() { const [step] = of('running'); return step ? `${cutOff(step)} Should I check?` : null; },
    mayHave: () => [...steps].filter(([id, step]) => step.state !== 'refused' && !(step.state === 'running' && questions.get(id) === 'open')).map(([, step]) => step).map(({ kind, what }) => (kind === 'send' ? `${what[0].toUpperCase()}${what.slice(1)} may already have gone out.` : MAY[kind])),
    unfinished(why) {
      const done = of('done'), sent = done.filter((step) => step.sure).map((step) => step.what), deleted = done.some((step) => step.kind === 'delete');
      const others = done.filter((step) => !step.sure && step.kind !== 'delete').length, running = of('running');
      return [
        sent.length && `I sent ${sent.join(' and ')}.`,
        deleted && 'The delete is done.',
        others && `${others === 1 ? 'One' : others}${sent.length || deleted ? ' other' : ''} ${others === 1 ? 'step is' : 'steps are'} done.`,
        ...of('failed').map((step) => (step.kind === 'send' ? `Sending ${step.what} gave an error.` : 'One step gave an error partway.')),
        ...running.map(cutOff),
        why,
        `The rest of your request isn't finished.${running.length ? ' Should I check what went through?' : ''}`,
      ].filter(Boolean).join(' ');
    },
  };
}
