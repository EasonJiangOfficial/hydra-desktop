import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { safe } from './call-context.mjs';
import { maySaySecret } from './leaves-mac.mjs';

const FRESH_MS = 10 * 60_000, KEEP = 4000, SHOWN = 200;
const mayKeep = (text) => safe(text) && !maySaySecret(text);

/** The request that runs, on disk, so the next launch can say what a crash cut off. steps: what it may already have done. */
export function createOpenTurn(file, { now = Date.now } = {}) {
  let open = null, before = [];
  const drop = () => { try { rmSync(file, { force: true }); } catch {} };
  const write = () => {
    const next = `${file}.new`;
    try { rmSync(next, { force: true }); writeFileSync(next, JSON.stringify(open), { mode: 0o600, flag: 'wx' }); renameSync(next, file); } catch { drop(); }
  };
  return {
    begin(text, { goesOn = false } = {}) {
      const words = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (!words) return;
      before = goesOn ? open?.steps ?? [] : [];
      open = { at: now(), said: mayKeep(words) ? words.slice(0, KEEP) : '', steps: before };
      write();
    },
    steps(lines) {
      if (!open) return;
      const steps = [...new Set([...before, ...lines.map((line) => (mayKeep(line) ? line : 'Part of it may already be done.'))])];
      if (steps.join('\n') === open.steps.join('\n')) return;
      open = { ...open, steps };
      write();
    },
    end() { open = null; before = []; drop(); },
    /** Only what an earlier run of the app left: a request of this one is still running. */
    takeLeftOver() {
      if (open) return null;
      let left = null;
      try { left = JSON.parse(readFileSync(file, 'utf8')); } catch {}
      drop();
      if (typeof left?.said !== 'string') return null;
      const steps = Array.isArray(left.steps) ? left.steps.filter((line) => typeof line === 'string') : [];
      return steps.length || now() - left.at >= 0 && now() - left.at < FRESH_MS ? { said: left.said, steps } : null;
    },
  };
}
export function leftOverLine({ said, steps }) {
  const what = said ? `I was restarted before I finished: “${said.length > SHOWN ? `${said.slice(0, SHOWN).trimEnd()}…` : said}”.` : 'I was restarted before I finished your last request.';
  return [what, ...steps, steps.length ? (said ? 'Should I check first, or do it again?' : 'Should I check?') : said && "Say “try again” and I'll pick it up."].filter(Boolean).join(' ');
}
/** What the chat is missing after a crash: the request, unless the run was saved partway, and what Hydra said about it. */
export function leftOverMessages({ said }, line, messages = []) {
  const words = ({ content }) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join(' ')).replace(/\s+/g, ' ');
  const last = messages.at(-1), asked = messages.findLast((message) => message.role === 'user' && words(message).trim());
  const finished = last?.role === 'assistant' && (typeof last.content === 'string' || !last.content.some((part) => part.type === 'tool_call'));
  return [...(said && (finished || !asked || !words(asked).includes(said)) ? [{ role: 'user', content: said }] : []), { role: 'assistant', content: line }];
}
