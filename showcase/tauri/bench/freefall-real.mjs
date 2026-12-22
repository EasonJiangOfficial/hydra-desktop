import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

process.env.ROAMIES_HANDS ||= '/Applications/Hydra.app/Contents/MacOS/roamies-hands';
const side = new URL('../sidecar/', import.meta.url);
const load = (name) => import(new URL(name, side));
const { createTools } = await load('tools.mjs');
const { freefallWorker } = await load('freefall.mjs');
const { macTool } = await load('usemac.mjs');
const { closeSpares } = await load('claudecode.mjs');

const task = process.argv[2] ?? 'open Calculator';
const app = process.argv[3];
let t0 = performance.now();
const at = () => Math.round(performance.now() - t0);
const asked = [], trace = [];
const { tools, hands, nextTurn } = createTools({
  localOwner: () => true, localCommand: () => task, allowActions: () => true, remote: () => false,
  userName: 'the owner', ui() {}, openUrl() {}, ask: async (opts) => { asked.push(opts.placeholder); return null; },
});
nextTurn();
const front = await hands('locate', 'front');
const { brainPool } = await load('freefall-plan.mjs');
const { warmRequest } = await load('freefall-transport.mjs');
const worker = Object.assign(freefallWorker(homedir()), { brains: brainPool() });
const executable = execFileSync('/bin/zsh', ['-lc', 'which claude']).toString().trim();
const cc = { executable, env: process.env };
const stop = AbortSignal.timeout(55_000);
const tool = macTool({
  worker, home: homedir(), local: { hands }, tools, current: () => true, allowImages: () => false,
  route: async () => ({ provider: 'anthropic', model: 'claude-haiku-5-5', cc, cwd: '/tmp' }),
  execute: async ({ name, args, browserGuard }, ctx) => {
    const from = at();
    const result = await tools.find((t) => t.name === name).execute(args, { ...ctx, browserGuard });
    trace.push({ at: from, ms: at() - from, name, args: JSON.stringify(args).slice(0, 160), result: String(result).slice(0, 90) });
    return result;
  },
  log: (phase, _early, why) => trace.push({ at: at(), phase, ...(why && { why }) }),
  timing: (questions, ms, received) => trace.push({ at: at(), decision: questions.join('+'), ms, received }),
});
worker.start();
worker.brains.warm(worker.python);
if (!process.argv.includes('--cold')) await new Promise((r) => setTimeout(r, 2500));
t0 = performance.now();
try { console.log('result', await tool.execute({ task, app }, { signal: stop })); }
catch (error) { console.log('failed', error.message); }
console.table(trace);
console.log({ total_ms: at(), approvals_asked: asked.length });
worker.close();
worker.brains.drop();
closeSpares();
if (front?.window?.app) await hands('manage', JSON.stringify({ do: 'activate', app: front.window.app })).catch(() => {});
setTimeout(() => process.exit(0), 300);
