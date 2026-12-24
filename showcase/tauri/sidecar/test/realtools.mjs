/**
 * The Mac tools for a voice test, made by the app's own createTools: its questions, its rules and the wait until nobody speaks are the real ones.
 * A stand-in written by hand once hid that every early act was refused (2026-12-24).
 * helper(kind, arg): what the hands helper says. opens(target): what `open` does.
 * answer(name, args, ctx): how a step ends that a test doesn't play out on its Mac. It must be a real tool with arguments that tool takes. An early act never gets it: that always runs the real tool.
 */
import './nohands.mjs';
import assert from 'node:assert/strict';
import { createTools } from '../tools.mjs';

export function realTools({ helper = async () => ({}), opens = async () => {}, answer = null, ...options } = {}) {
  const exec = async (cmd, args) => {
    if (cmd === 'open') await opens(args.at(-1));
    else assert.equal(cmd, '/nowhere/hands');
    return { err: null, stdout: cmd === 'open' ? '' : JSON.stringify({ ok: true, ...await helper(...args) }), stderr: '' };
  };
  const real = createTools({ exec, localOwner: () => true, allowActions: () => true, ui() {}, ask: async () => "Don't allow", openUrl: async () => {}, onCommitments() {}, showList() {}, fmtWhen: String, commitmentsText: () => '', userName: 'Sam', ...options });
  const tool = (name) => {
    const own = real.tools.find((t) => t.name === name);
    assert.ok(own, `${name} is no tool of the Mac`);
    return answer ? { ...own, execute: async (args, ctx) => { own.parameters?.parse?.(args); return ctx?.early ? own.execute(args, ctx) : answer(name, args, ctx); } } : own;
  };
  return { ...real, tool };
}
