import assert from 'node:assert/strict';
import test from 'node:test';
import { menuItems } from '../menubar.mjs';

const row = (items, id) => items.find((i) => i.id === `agent:${id}`);

test('the menu is talk, the agents, and the ways in and out, with no settings in it', () => {
  assert.deepEqual(menuItems({ talk: ['control', 'option'] }).map((i) => i.sep ? '-' : i.id),
    ['talk', '-', 'agent:hydra', 'agent:scout', 'agent:builder', 'agent:writer', 'agent:reviewer', 'agent:tidier', '-', 'open_main', 'settings', 'quit']);
});
test('a question is shown on its agent, never its words, and nothing in the menu answers it', () => {
  const items = menuItems({ jobs: [{ sub: 'builder', state: 'waiting', ask: { question: 'Delete the folder?' } }, { sub: 'builder', state: 'working' }] });
  assert.deepEqual(row(items, 'builder'), { id: 'agent:builder', label: 'Builder', face: 'builder', working: false, unread: true, said: 'Builder, has a question', note: 'Has a question' });
  assert.ok(!JSON.stringify(items).includes('Delete'));
});
test('work with no specialist is Hydra’s own; finished and untold is unread; told is not', () => {
  const items = menuItems({ jobs: [{ state: 'working' }, { sub: 'writer', state: 'done', told: false }, { sub: 'scout', state: 'done', told: true }] });
  assert.equal(row(items, 'hydra').working, true);
  assert.equal(row(items, 'writer').unread, true);
  assert.equal(row(items, 'scout').unread, false);
});
