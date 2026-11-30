import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRelay } from '../relay.mjs';

test('only a relay recovery requests an extra notification pull', async () => {
  const settled = Promise.withResolvers();
  let requests = 0;
  let connected = 0;
  let reconnects = 0;
  const relay = createRelay({
    api: { async req(_path, { signal }) {
      requests++;
      if (requests === 2) throw new Error('offline');
      if (requests <= 4) return { status: 204 };
      settled.resolve();
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ status: 204 }), { once: true }));
    } },
    runTurn: () => { throw new Error('no turn was returned'); },
    slots: ['live'], sleep: async () => {},
    onAuth: (ok) => { if (ok) connected++; },
    onReconnect: () => { reconnects++; },
  });
  relay.start();
  await settled.promise;
  try {
    assert.equal(connected, 3);
    assert.equal(reconnects, 1);
  } finally {
    await relay.stop();
  }
});
