import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openOwnerFinder } from '../owner-finder.mjs';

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
