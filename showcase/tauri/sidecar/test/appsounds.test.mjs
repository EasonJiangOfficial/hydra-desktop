import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAppSounds, notificationCompletionKey } from '../appsounds.mjs';

test('only a fresh supported event with live sound on and quiet voice reaches the sink', () => {
  let clock = 1000;
  const sounds = createAppSounds(() => clock);
  const state = { sound: true, volume: 37, voiceBusy: false };
  const req = { kind: 'reopen', deadline: 2000 };
  assert.deepEqual(sounds.request(req, state), { type: 'app_sound', kind: 'reopen', volume: 37, deadline: 2000 });
  assert.equal(sounds.request(req, { ...state, sound: false }), null);
  assert.equal(sounds.request(req, { ...state, volume: 0 }), null);
  assert.equal(sounds.request(req, { ...state, voiceBusy: true }), null);
  for (const kind of ['routine', 'notify', 'startup', '../done.wav']) {
    assert.equal(sounds.request({ ...req, kind }, state), null);
  }
  assert.equal(sounds.request({ ...req, kind: 'task', entity: '/done.wav' }, state), null);
  clock = 2000;
  assert.equal(sounds.request(req, state), null);
});

test('a direct completion and its matching delivery use one receipt in either order', () => {
  let clock = 1000;
  const sounds = createAppSounds(() => clock);
  const state = { sound: true, volume: 37, voiceBusy: false };
  const entity = '03e8aebb-5a66-429e-9150-000000000022';
  const workout = notificationCompletionKey({ kind: 'fitness_strength', href: '/fitness/progress?workout=' + entity });
  const goal = notificationCompletionKey({ kind: 'goal', href: '/planning?goal=' + entity });
  assert.notEqual(workout, goal);
  assert.equal(notificationCompletionKey({ kind: 'system', href: '/planning?goal=' + entity }), null);
  assert.equal(notificationCompletionKey({ kind: 'goal', href: '/planning?goal=' + entity + '&anything=1' }), null);
  const directWorkout = () => sounds.request({ kind: 'workout', entity, deadline: clock + 1000 }, state);
  assert.equal(sounds.covered(workout), false);
  const dispatched = directWorkout();
  assert.equal(dispatched.kind, 'workout');
  assert.equal(sounds.covered(workout), false, 'a dispatch is not a playback receipt');
  assert.equal(sounds.pending(workout), true);
  assert.equal(directWorkout(), null);
  sounds.result({ id: dispatched.id, played: false });
  assert.equal(sounds.covered(workout), false, 'a failed player leaves the inbox eligible');
  const retry = directWorkout();
  assert.equal(retry.kind, 'workout');
  sounds.result({ id: dispatched.id, played: true });
  assert.equal(sounds.covered(workout), false, 'a late result cannot confirm a newer request');
  sounds.result({ id: retry.id, played: true });
  assert.equal(sounds.covered(workout), true);
  sounds.remember(goal);
  assert.equal(sounds.request({ kind: 'goal', entity, deadline: 2000 }, state), null);
  clock += 120000;
  assert.equal(sounds.covered(workout), false);
  assert.equal(directWorkout().kind, 'workout');
});

test('rapid separate completions retain independent playback receipts', () => {
  const sounds = createAppSounds(() => 1000);
  const opts = { sound: true, volume: 37, voiceBusy: false };
  const entity = '03e8aebb-5a66-429e-9150-000000000022';
  const receive = (kind) => sounds.request({ kind, entity, deadline: 2000 }, opts);
  const goal = receive('goal'), workout = receive('workout');
  assert.notEqual(goal.id, workout.id);
  const goalKey = notificationCompletionKey({ kind: 'goal', href: '/planning?goal=' + entity });
  const workoutKey = notificationCompletionKey({ kind: 'fitness_strength', href: '/fitness/progress?workout=' + entity });
  sounds.result({ id: goal.id, played: true });
  assert.equal(sounds.covered(goalKey), true);
  assert.equal(sounds.covered(workoutKey), false);
  assert.equal(sounds.pending(workoutKey), true);
  sounds.result({ id: workout.id, played: false });
  assert.equal(sounds.pending(workoutKey), false);
  assert.equal(sounds.covered(workoutKey), false);
});
