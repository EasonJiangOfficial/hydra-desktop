// One agent's conversation, as Hydra's chat shows it: what it was asked, and what it answered. Newest last.
import { face } from './faces.mjs';
import { SUBAGENTS } from './subagents.mjs';

const MOST = 20;
const words = (text, most) => { const t = String(text ?? '').trim(); return t.length > most ? `${t.slice(0, most - 1)}…` : t || null; };
const ofAgent = (id, agents) => (id === 'hydra' ? (job) => !agents.some((a) => a.id === job.sub) : (job) => job.sub === id);

export function agentTalk(id, jobs, { name = 'Hydra', agents = SUBAGENTS } = {}) {
  const label = id === 'hydra' ? name : agents.find((a) => a.id === id)?.label;
  if (!label) return null;
  return { id, name: label, rings: face(id), jobs: jobs.filter(ofAgent(id, agents)).sort((a, b) => a.started - b.started).slice(-MOST).map((job) => ({
    id: job.id, state: job.state, at: job.started, unread: job.told === false,
    asked: words(job.request || job.title, 2000),
    step: job.state === 'working' ? words(job.step, 200) : null,
    question: job.state === 'waiting' ? words(job.ask?.question, 1000) : null,
    said: words(job.result?.outcome ?? (['failed', 'stopped'].includes(job.state) ? job.reason : null), 1000),
    report: words(job.result?.report, 6000),
    needs: words(job.result?.needs_you, 500),
    files: (job.result?.files ?? []).slice(0, 20).map((f) => words(f.name, 200)).filter(Boolean),
  })) };
}

/** What opening it counts as read: finished work. A question stays until it is answered. */
export const readWith = (id, jobs, agents = SUBAGENTS) => jobs.filter(ofAgent(id, agents)).filter((job) => job.told === false && ['done', 'failed'].includes(job.state)).map((job) => job.id);
