// What was said and what was read in one conversation, for the rule about where an address may go (address.mjs).
// Kept in memory only. A conversation carried on from disk is compared with what it still holds. unseen: something was read that isn't here.
const KEEP = 60, LONG = 200_000;
/** Tools that bring nothing in from outside Hydra. */
const OWN = new Set(['plan_steps', 'draw', 'use_skill', 'save_skill', 'remember', 'forget', 'remember_commitment', 'schedule_job', 'update_job', 'send_agent', 'tell_agent', 'stop_agent']);
const textOf = (r) => (typeof r === 'string' ? r : Array.isArray(r) ? r.map(textOf).join('\n') : r == null ? '' : typeof r.text === 'string' ? r.text : r.content != null ? textOf(r.content) : r.type === 'image' ? '' : JSON.stringify(r));
const pictures = (r) => (Array.isArray(r) ? r : Array.isArray(r?.content) ? r.content : [r]).some((p) => p?.type === 'image');

/** What a saved conversation still holds. The model knows no more of it than this, so nothing in it is unseen. asks: what Hydra itself wrote there. */
export function heldIn(messages = []) {
  const parts = messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [m.content]).map((p) => [m.role, p]));
  const found = parts.filter(([role]) => role === 'tool').map(([, p]) => textOf(p)), wrote = parts.filter(([role]) => role !== 'tool').map(([, p]) => (p?.args !== undefined ? JSON.stringify(p.args) : textOf(p)));
  const own = wrote.join('\n');
  return [{ result: found.join('\n'), asks: own }, { result: own, asks: own }].filter((r) => r.result.trim());
}

export function createTalk({ said = '', unseen = false, held = [] } = {}) {
  const words = said ? [String(said)] : [], reads = heldIn(held), calls = [];
  let missed = unseen || held.some((m) => pictures(m.content)), sight = '', last = '';
  const push = (list, x) => { list.push(x); if (list.length > KEEP) { list.shift(); return true; } return false; };
  return {
    say(text) { last = String(text ?? ''); if (String(text ?? '').trim()) push(words, String(text)); },
    /** A call that ran, and what came back. */
    ran(name, args, result) {
      push(calls, { name, args });
      if (OWN.has(name)) return;
      const text = textOf(result);
      if (pictures(result) || text.length > LONG) missed = true;
      if (text && push(reads, { result: text.slice(0, LONG), asks: JSON.stringify(name === 'use_connection' ? args : { tool: name, ...args }) })) missed = true;
    },
    missed() { missed = true; },
    /** The line about the window in front that goes with this request: its title is somebody else's words. */
    sees(text) { sight = String(text ?? ''); },
    /** What somebody else read and this conversation is told: the voice before it handed over, news of an agent. */
    told({ said = [], read = [], unseen = false }) {
      for (const x of said) if (x && !words.includes(x)) push(words, x);
      for (const x of read) if (x.result && !reads.includes(x) && push(reads, x)) missed = true;
      missed ||= unseen;
    },
    get now() { return { said: words.join('\n'), read: [...reads], unseen: missed, sight, request: last, calls: [...calls] }; },
  };
}
/** The tool with the conversation at hand. One that is given its words already (the voice) keeps them. */
export const withTalk = (tool, talkOf) => {
  const run = tool.execute;
  return { ...tool, execute: async (args, ctx) => {
    const talk = talkOf();
    if (!talk || ctx?.said !== undefined) return run(args, ctx);
    let result;
    try { result = await run(args, { ...ctx, ...talk.now }); return result; }
    catch (error) { result = String(error?.message ?? error); throw error; }
    finally { talk.ran(tool.name, args, result); }
  } };
};
