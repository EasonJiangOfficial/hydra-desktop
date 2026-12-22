import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnTrace, quantile, summarize } from '../turntrace.mjs';

function rig() {
  let clock = 1000;
  const rows = [];
  const trace = createTurnTrace({ write: (r) => rows.push(r), now: () => clock, setTimer: () => 1, clearTimer: () => {} });
  return { trace, rows, at: (ms) => { clock = 1000 + ms; } };
}

test('one row per turn, timed from the end of speech, first marks win', () => {
  const { trace, rows, at } = rig();
  trace.begin('wake');
  trace.mark('voice_start');
  at(900); trace.mark('voice_end', { at: 1000 + 700 });
  trace.mark('words_final');
  at(1100); trace.mark('first_audio', { filler: true });
  at(1500); trace.mark('first_audio');
  at(1600); trace.mark('last_audio');
  at(2600); trace.mark('last_audio');
  trace.begin('wake');
  assert.deepEqual(rows, [{ via: 'wake', how: '', filler: true, voice_start: -700, voice_end: 0, words_final: 200, first_audio: 400, last_audio: 1900 }]);
});

test('speech left over from the turn before is not this turn\'s first sound, and a take with no words is no turn', () => {
  const { trace, rows, at } = rig();
  trace.begin('wake');
  trace.mark('first_audio');
  trace.flush();
  assert.equal(rows.length, 0);
  trace.begin('wake');
  trace.mark('first_audio');
  at(300); trace.mark('words_final');
  at(800); trace.mark('first_audio');
  trace.flush();
  assert.equal(rows[0].first_audio, 500);
});

test('the summary reports nearest-rank quantiles', () => {
  assert.equal(quantile([], 0.75), null);
  assert.equal(quantile([4, 1, 3, 2], 0.75), 3);
  assert.deepEqual(summarize([{ first_audio: 10 }, { first_audio: 20 }]), { first_audio: { n: 2, p50: 10, p75: 20, p95: 20 } });
});
