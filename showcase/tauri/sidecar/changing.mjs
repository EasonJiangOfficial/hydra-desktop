import { CONNECTOR_WRITE, snakeName } from './relay.mjs';

const READS = new Set(`take_screenshot list_windows read_window see_photo read_file list_files search_files list_deleted list_commitments list_jobs show_list draw plan_steps use_skill
  about_roamies agent_report connection_tools hydra_show web_search web_fetch get_weather`.split(/\s+/));
const READ_NAME = /^(?:get|list|search|read|find|fetch|describe|show|view|count|check|lookup)(?:_|$)/;
const toolOf = (name, args) => snakeName(args?.tool ?? (name === 'use_connection' ? 'call' : String(name).split('__').at(-1)));

/** Whether stopping this tool halfway could leave something sent, changed or deleted. A tool nobody listed does. */
export function changesSomething(name, args) {
  const tool = toolOf(name, args);
  return !READS.has(tool) && !(READ_NAME.test(tool) && !CONNECTOR_WRITE.test(tool));
}

/** What Hydra says when a step that changes something was cut off: it may have happened. */
export function cutOffLine(name, args) {
  const tool = toolOf(name, args), all = `${snakeName(name)}_${snakeName(args?.server ?? '')}_${tool}`;
  const to = [args?.to, args?.args?.to].flat().find((value) => typeof value === 'string' && value.length <= 60)?.split('@')[0];
  if (/(?:^|_)(?:send|reply|forward|post|publish)(?:_|$)/.test(tool) || to)
    return `I stopped while sending the ${/mail/.test(all) || /@/.test(String(args?.to ?? args?.args?.to ?? '')) ? 'mail' : 'message'}${to ? ` to ${to}` : ''}. It may have gone out. Should I check?`;
  if (/(?:^|_)(?:delete|remove|trash)(?:_|$)/.test(tool)) return 'I stopped while deleting something. It may already be gone. Should I check?';
  return 'I stopped partway through a step. It may already be done. Should I check?';
}
