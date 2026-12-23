import test from 'node:test';
import assert from 'node:assert/strict';
import { screenOf } from '../otherscreen.mjs';

const displays = [[0, 0, 1512, 982], [-1920, -100, 1920, 1080]];

test('screens are counted from the left, and a window on none of them is on screen 0', () => {
  assert.deepEqual([screenOf({ bounds: [-1500, 50, 900, 700] }, displays), screenOf({ bounds: [100, 100, 600, 500] }, displays), screenOf({}, displays)], [1, 2, 0]);
});
