import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { openOwnerFinder } from '../owner-finder.mjs';
import { ASK, SAFE, checkOpen, isPasswordApp } from '../safety.mjs';

const session = '00000000-0000-4000-8000-000000000001';

function fixture() {
  const state = { live: true, safe: true, approved: true, result: 'Opened Finder.', launches: 0, events: [] };
  const controller = new AbortController();
  const hooks = {
    alive: async () => state.live,
    safeSession: (id) => id === session && state.safe,
    signal: controller.signal,
    emit: (event) => state.events.push(event),
    done: async () => [],
    open: async (args, ctx) => {
      assert.deepEqual(args, { target: 'Finder' });
      if (!state.approved) throw new Error('Declined');
      await ctx.beforeOwnerFinderOpen();
      state.launches++;
      return state.result;
    },
  };
  const run = (over = {}) => openOwnerFinder({ ownerFinderSession: session, ...over }, hooks);
  return { state, hooks, controller, run };
}

test('the exact Finder request reports success only from the existing open tool result', async () => {
  const { state, run } = fixture();
  await run({ target: 'Terminal' });
  assert.equal(state.launches, 1);
  assert.deepEqual(state.events.map((event) => [event.type, event.status ?? event.delta]), [
    ['tool', 'start'], ['tool', 'done'], ['text', 'Opened Finder.'],
  ]);
});

test('decline, Stop, stale claim and protected session issue no launch or success', async () => {
  for (const block of ['declined', 'stop', 'stale', 'protected']) {
    const { state, controller, hooks, run } = fixture();
    const launch = hooks.open;
    hooks.open = (...args) => {
      if (block === 'declined') state.approved = false;
      if (block === 'stop') controller.abort();
      if (block === 'stale') state.live = false;
      if (block === 'protected') state.safe = false;
      return launch(...args);
    };
    await assert.rejects(run());
    assert.equal(state.launches, 0, block);
    assert.deepEqual(state.events.map((event) => event.status), ['start'], block);
  }
});

test('a forged viewer ID or uncertain open result never emits a success receipt', async () => {
  const { state, run } = fixture();
  await assert.rejects(run({ ownerFinderSession: '00000000-0000-4000-8000-000000000002' }));
  assert.equal(state.launches, 0);
  state.result = 'The owner is still in control.';
  await assert.rejects(run());
  assert.deepEqual(state.events.map((event) => event.status), ['start']);
});

test('the approved remote Finder uses the system launcher and keeps ordinary app launches intact', async () => {
  const source = readFileSync(new URL('../tools.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('execute: async ({ target, app }, ctx) => {');
  const end = source.indexOf('\n      },', start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start + 'execute: '.length, end + '\n      }'.length);
  const questions = [], launches = [], events = [];
  let approved = false;
  const actions = [];
  const dispatchStart = source.indexOf('  function dispatch(');
  const dispatchEnd = source.indexOf('\n  }', dispatchStart);
  assert.ok(dispatchStart >= 0 && dispatchEnd > dispatchStart);
  const dispatch = source.slice(dispatchStart, dispatchEnd + '\n  }'.length);
  const pointStart = source.indexOf('  async function pointAtOpenedWindow(');
  const pointEnd = source.indexOf('\n  }', pointStart);
  assert.ok(pointStart >= 0 && pointEnd > pointStart);
  const point = source.slice(pointStart, pointEnd + '\n  }'.length);
  const execute = vm.runInNewContext(`${dispatch}\n${point}\n(${body})`, {
    HANDS: true, mayPoint: () => true, remote: () => true,
    withWindowCursor: () => assert.fail('Remote opens must leave the local rings docked'),
    URL, voiceFloor: null, onAction: (name) => actions.push(name),
    process: { platform: 'darwin' }, path, HOME: '/tmp/finder-fixture',
    userName: 'Fixture owner', lastShot: null, checkOpen, isPasswordApp, ASK, SAFE,
    allowed: (verdict) => assert.equal(verdict.level, SAFE),
    confirm: async (question) => { questions.push(question); return approved; },
    toolCall: { getStore: () => ({}) }, exec: async (cmd, args) => { launches.push({ cmd, args: [...args] }); return { err: null }; },
  });
  const context = {
    open: execute, alive: async () => true, safeSession: (id) => id === session, signal: new AbortController().signal,
    emit: (event) => events.push(event), done: async () => [],
  };
  await assert.rejects(openOwnerFinder({ ownerFinderSession: session }, context), /said no/);
  assert.deepEqual(launches, []);
  assert.deepEqual(actions, []);
  assert.deepEqual(events.map((event) => event.status), ['start']);
  approved = true;
  await openOwnerFinder({ ownerFinderSession: session }, context);
  assert.deepEqual(questions, ['Open the app Finder?', 'Open the app Finder?']);
  assert.deepEqual(launches, [{ cmd: '/usr/bin/open', args: ['-a', '/System/Library/CoreServices/Finder.app'] }]);
  assert.deepEqual(events.slice(-2).map((event) => [event.type, event.summary ?? event.delta]), [
    ['tool', 'Opened Finder.'], ['text', 'Opened Finder.'],
  ]);
  await execute({ target: 'Notes' }, {});
  assert.deepEqual(launches.at(-1), { cmd: 'open', args: ['-a', 'Notes'] });
  assert.deepEqual(actions, ['open', 'open']);
  await assert.rejects(execute({ target: 'Notes' }, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(launches.length, 2);
  assert.equal(actions.length, 2);
});
