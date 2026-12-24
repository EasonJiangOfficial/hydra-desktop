// The menu bar menu: talk, the agents, and the three ways in and out. No settings. While a phone sees this Mac, the way to end that comes first. main.rs builds it; agent_menu.rs draws the faces.
import { face } from './faces.mjs';
import { SUBAGENTS } from './subagents.mjs';

const HOLD = { shift: 1 << 17, control: 1 << 18, option: 1 << 19, command: 1 << 20 };
const holdMask = (keys) => (keys ?? []).reduce((mask, key) => mask | (HOLD[key] ?? 0), 0);

/** One agent's row. Work that names no specialist is Hydra's own. A question is only pointed at, never answered here. */
function agentRow({ id, label }, jobs, busy) {
  const asks = jobs.some((a) => a.state === 'waiting' && a.ask);
  const working = busy || jobs.some((a) => a.state === 'working');
  const unread = asks || jobs.some((a) => a.told === false && ['done', 'failed'].includes(a.state));
  const note = asks ? 'Has a question' : null;
  const said = [label, asks ? 'has a question' : working ? 'working' : null, unread && !asks ? 'unread' : null].filter(Boolean).join(', ');
  return { id: `agent:${id}`, label, rings: face(id), working: working && !asks, unread, said, ...(note && { note }) };
}

export function menuItems({ name = 'Hydra', talk = [], busy = false, jobs = [], phone = false, agents = SUBAGENTS } = {}) {
  const known = new Set(agents.map((a) => a.id));
  const hold = holdMask(talk);
  return [
    ...(phone ? [{ id: 'phoneview:end', label: 'End Phone View' }, { sep: true }] : []),
    { id: 'talk', label: `Talk to ${name}`, ...(hold && { hold }) },
    { sep: true },
    agentRow({ id: 'hydra', label: name }, jobs.filter((a) => !known.has(a.sub)), busy),
    ...agents.map((agent) => agentRow(agent, jobs.filter((a) => a.sub === agent.id), false)),
    { sep: true },
    { id: 'open_main', label: `Open ${name}` },
    { id: 'settings', label: 'Settings…', accel: 'Command+Comma' },
    { id: 'quit', label: `Quit ${name}` },
  ];
}
