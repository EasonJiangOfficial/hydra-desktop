import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { freefallWorker } from '../freefall.mjs';
import { macTool } from '../usemac.mjs';
import { createVoiceFloor } from '../voiceturn.mjs';

const ctx = () => ({ signal: new AbortController().signal });
const tool = (plan, options = {}) => macTool({ planner: () => plan, tools: [], current: () => true, execute: async () => 'Opened Notes.', ...options });

test('the spoken agent keeps one way to act on the Mac after the old screen tools are taken out', () => {
  const kept = createVoiceFloor().tools([{ name: 'act_in_app' }, { name: 'open' }, { name: 'take_screenshot' }, tool(async () => null)], true);
  assert.deepEqual(kept.map(({ name }) => name), ['use_mac']);
});

test('a finished task reports ok, its app is remembered, and an unfinished one never does', async () => {
  const seen = [];
  const done = tool(async ({ screen, committed, execute, text }) => {
    assert.equal(screen && committed(), true);
    await execute({ name: 'open', args: { target: 'Notes' } }, text, ctx().signal);
    return { failed: false, reply: 'Notes is open.', app: 'Notes' };
  }, { onResult: (r) => seen.push(r.app) });
  assert.equal(await done.execute({ task: 'open Notes' }, ctx()), 'ok: Notes is open.');
  assert.deepEqual(seen, ['Notes']);
  await assert.rejects(tool(async () => null).execute({ task: 'press Next' }, ctx()), /Nothing was changed/);
  await assert.rejects(tool(async ({ execute }) => {
    await execute({ name: 'open', args: {} }, 'x', ctx().signal);
    return { failed: true, reply: 'I couldn’t verify the last step.' };
  }).execute({ task: 'open Notes' }, ctx()), /Some steps ran/);
});

test('the tool leaves room for an approval minute on top of the work', () => {
  assert.ok(tool(async () => null).timeoutMs >= 45_000 + 2 * 90_000);
});

test('Stop during a screen task ends it without a result', async () => {
  const stop = new AbortController();
  const run = tool(async () => { stop.abort(new Error('stopped')); return { failed: false, reply: 'Done.' }; });
  await assert.rejects(run.execute({ task: 'press Next' }, { signal: stop.signal }), /stopped/);
});

const installed = { skip: !process.env.FREEFALL_TEST_HOME, timeout: 9000 };
function real(t, { frames, command }) {
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME);
  t.after(() => worker.close());
  const actions = [];
  let turn = 0, done = 0;
  return {
    actions,
    tool: macTool({
      worker, tools: [], local: {}, home: '/fixture', allowImages: () => false, current: () => true,
      route: async () => ({ chatgptPlan: true }), onScreen() {},
      observe: () => frames(actions),
      stream: async function* ({ system, text }) {
        if (system.includes('Evaluate each question')) {
          const { questions } = JSON.parse(text);
          yield JSON.stringify({ answers: questions.map((q) => q.type === 'score' ? { name: q.name, score: 0 }
            : { name: q.name, probability: q.name === 'step_done' && ++done === 1 ? 0 : 1 }) });
          return;
        }
        yield turn++ ? 'done "The general channel is open."\n' : command + '\n';
      },
      execute: async (action) => {
        actions.push(action);
        return action.name === 'open' ? `Opened ${action.args.target}.` : 'In Discord: Clicked.';
      },
    }),
  };
}

test('an app behind another window is brought forward before the first step inside it', installed, async (t) => {
  let id = 0;
  const f = real(t, { command: 'press #2', frames: (actions) => ({
    observe: async () => {
      const app = actions.length ? 'Discord' : 'Safari';
      return { stamp: String(++id), app, changed: true, target: `window:${app}`, text: `${app} ${id}`, images: [], elementIds: [2], controls: [{ id: 2, label: 'general', role: 'AXLink' }] };
    },
    matches: async (stamp) => stamp === String(id),
  }) });
  assert.match(await f.tool.execute({ task: 'open the general channel', app: 'Discord' }, ctx()), /^ok: /);
  assert.deepEqual(f.actions.map((a) => a.name), ['open', 'act_in_app']);
  assert.equal(f.actions[0].args.target, 'Discord');
  assert.equal(f.actions[1].args.target, 'window:Discord');
});

test('a decision helper that is slow to start still answers instead of being killed and started again', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'freefall-cold-'));
  const python = path.join(home, 'Library/Application Support/Hydra/Freefall/67d37571/bin/python');
  mkdirSync(path.dirname(python), { recursive: true });
  writeFileSync(python, '');
  let starts = 0, kills = 0;
  const worker = freefallWorker(home, () => {
    starts++;
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => { kills++; } });
    const warm = new Promise((r) => setTimeout(r, 1500));
    child.stdin.on('data', async (d) => {
      await warm;
      for (const line of String(d).trim().split('\n')) child.stdout.write(JSON.stringify({ addressed: true, said: JSON.parse(line).decide }) + '\n');
    });
    return child;
  });
  t.after(() => { worker.close(); rmSync(home, { recursive: true, force: true }); });
  const { signal } = new AbortController();
  assert.deepEqual(await worker.decide('first', signal), { addressed: true, said: 'first' });
  assert.deepEqual(await worker.decide('second', signal), { addressed: true, said: 'second' });
  assert.deepEqual([starts, kills], [1, 0]);
});
