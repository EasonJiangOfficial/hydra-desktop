import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { pointRings } from '../tools.mjs';

test('the rings are sent to a real window only, each time under a new number, and home again under the same one', () => {
  const sent = [], ring = (event) => sent.push(event), first = pointRings(ring, [10, 20, 300, 200]), second = pointRings(ring, [0, 0, 50, 50]);
  first();
  const [a, , b] = sent;
  assert.deepEqual(sent, [{ id: a.id, on: true }, { id: a.id, on: true, i: 0, bounds: [10, 20, 300, 200] }, { id: b.id, on: true }, { id: b.id, on: true, i: 0, bounds: [0, 0, 50, 50] }, { id: a.id, on: false }]);
  assert.ok(b.id > a.id, 'what comes later has the rings (ring_cursor.rs)');
  second();
  for (const bad of [null, undefined, [], [0, 0, 0, 5], [0, NaN, 5, 5], 'x']) assert.equal(pointRings(ring, bad), null);
  assert.equal(pointRings(null, [0, 0, 5, 5]), null);
  assert.equal(sent.length, 6);
});
