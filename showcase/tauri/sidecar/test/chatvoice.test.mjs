import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatVoice } from '../chatvoice.mjs';

function fixture() {
  const snapshots = [], actions = [], approvals = [];
  let playback = null, next = 0, time = 10;
  const state = { speech: true, mic: true, captureAvailable: true };
  const chat = createChatVoice({
    speak: () => {
      const id = playback = 's' + ++next;
      return { id, say: (text) => actions.push(['speak', id, text]), end: () => actions.push(['end', id]) };
    },
    stopVoice: () => { actions.push(['stop', playback]); playback = null; },
    playbackId: () => playback,
    canSpeak: () => state.speech,
    canListen: () => state.mic,
    openTake: (capture) => { actions.push(['listen', capture]); return state.captureAvailable; },
    cancelTake: (scope) => actions.push(['cancel', scope]),
    makeScope: () => 'scope-' + ++next,
    send: (view) => snapshots.push(view),
    now: () => time,
    approvalChanged: (token) => approvals.push(token),
    mark: (id, mark) => actions.push(['mark', id, mark]),
  });
  return { chat, state, actions, snapshots, approvals, at: (value) => { time = value; }, playExternal: () => { playback = 'orb'; chat.output({ stop: true }); } };
}

test('Chat activity alone neither speaks nor opens capture; end flushes but audio owns its scope until played', () => {
  const { chat, actions } = fixture();
  chat.output({ stop: true });
  chat.queue(11, 'Unbound.');
  chat.begin(11);
  chat.queue(10, 'Retired.');
  assert.deepEqual(actions, []);
  chat.queue(11, 'Current.');
  chat.output({ id: 's1', pcm: 'AAA=' });
  chat.end(11);
  chat.queue(11, 'Too late.');
  chat.output({ id: 's1', end: true });
  assert.equal(chat.snapshot().playing, true);
  assert.deepEqual(actions, [['speak', 's1', 'Current.'], ['end', 's1'], ['mark', 's1', 's1chat']]);
  chat.played('s1chat');
  assert.deepEqual(chat.snapshot(), { id: 11, playing: false });
});

test('native named interruption routes one take to its Chat id and never cuts unrelated orb playback', () => {
  const { chat, actions, at, approvals, playExternal } = fixture();
  chat.begin(11);
  chat.queue(11, 'Current.');
  chat.output({ id: 's1', pcm: 'AAA=' });
  chat.setApproval(11, 'previous-approval');
  const received = approvals.at(-1);
  at(30);
  assert.equal(chat.claim({ via: 'barge_name', playback: 's1', take: 'first-take', capturedAt: 25, chatApproval: received }), true);
  assert.equal(chat.claim({ via: 'barge_name', playback: 's1', take: 'duplicate' }), false);
  chat.heard('first-take', 'open Finder');
  chat.heard('first-take', 'duplicate');
  chat.finishTake('first-take');
  assert.deepEqual(chat.snapshot(), { id: 11, playing: false, interrupted: true, interruptedAt: 25, approvalScope: 'previous-approval', heard: { take: 'first-take', text: 'open Finder' } });
  chat.begin(12);
  chat.queue(12, 'Next.');
  playExternal();
  chat.stop(12, false);
  assert.equal(chat.claim({ via: 'barge_name', playback: 's1', take: 'stale' }), false);
  assert.equal(chat.claim({ via: 'barge_name', playback: 'orb', take: 'orb-take' }), undefined);
  assert.deepEqual(actions.filter(([action]) => action === 'stop'), [['stop', 's1']]);
});

test('a delayed name cannot inherit a successor approval even when clocks move backwards', () => {
  const { chat, approvals, at } = fixture();
  chat.begin(50);
  chat.queue(50, 'Existing speech.');
  chat.setApproval(50, 'initial');
  const heardUnder = approvals.at(-1);
  at(20);
  // Speech starts; the native recognizer freezes heardUnder before it gets any input.
  at(2);
  chat.setApproval(50, 'successor');
  // Its delayed recognition result arrives after the replacement, with a later wall clock.
  at(90);
  chat.claim({ via: 'barge_name', playback: 's1', take: 'delayed', capturedAt: 88, chatApproval: heardUnder });
  chat.heard('delayed', 'yes');
  assert.equal(chat.snapshot().approvalScope, null);
  assert.equal(chat.snapshot().heard.text, 'yes');
});

test('a change during a scoped capture clears the approval at final without dropping any words', () => {
  const { chat, approvals, actions } = fixture();
  chat.begin(60);
  chat.setApproval(60, 'initial');
  const heardUnder = approvals.at(-1);
  chat.stop(60, true);
  const [, capture] = actions.at(-1);
  assert.equal(chat.claim({ via: 'chat_speech', capture, take: 'tap', chatApproval: heardUnder }), true);
  assert.equal(chat.snapshot().approvalScope, 'initial');
  chat.setApproval(60, null);
  chat.setApproval(60, 'initial');
  chat.heard('tap', 'yes');
  assert.equal(chat.snapshot().approvalScope, null, 'an approval clearing and returning cannot reuse its original token');
  assert.equal(chat.snapshot().heard.text, 'yes');
});

test('Deafen blocks a scoped tap, mute blocks new output, and replaced tap tokens are discarded', () => {
  const { chat, state, actions } = fixture();
  chat.begin(20);
  state.mic = false;
  chat.queue(20, 'Speech remains available with the mic off.');
  chat.stop(20, true);
  assert.equal(chat.snapshot().unavailable, true);
  assert.equal(actions.some(([action]) => action === 'listen'), false);
  state.mic = true;
  chat.begin(21);
  chat.stop(21, true);
  const [, oldScope] = actions.findLast(([action]) => action === 'listen');
  chat.begin(22);
  assert.equal(chat.claim({ via: 'chat_speech', capture: oldScope, take: 'old' }), false);
  chat.stop(22, true);
  const [, scope] = actions.findLast(([action]) => action === 'listen');
  assert.equal(chat.claim({ via: 'chat_speech', capture: scope, take: 'current' }), true);
  chat.heard('current', 'leave the tab open');
  assert.equal(chat.snapshot().heard.text, 'leave the tab open');
  chat.begin(23);
  state.speech = false;
  chat.queue(23, 'Muted.');
  assert.deepEqual(chat.snapshot(), { id: 23, unavailable: true });
});

test('a failed native take publishes unavailability only for the current capture', () => {
  const { chat, actions } = fixture();
  chat.begin(30);
  chat.stop(30, true);
  const [, scope] = actions.at(-1);
  chat.listenFailed('retired');
  assert.equal(chat.snapshot().unavailable, undefined);
  chat.listenFailed(scope);
  assert.equal(chat.snapshot().unavailable, true);
  assert.equal(chat.claim({ via: 'chat_speech', capture: scope, take: 'late' }), false);
});
