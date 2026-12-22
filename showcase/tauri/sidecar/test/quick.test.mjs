import test from 'node:test';
import assert from 'node:assert/strict';
import { createBattery, quickAnswer } from '../quick.mjs';
import { createTurnTrace, quantile, summarize } from '../turntrace.mjs';

const now = new Date(2026, 11, 21, 15, 4);
const ask = (text) => quickAnswer(text, { now, battery: () => ({ percent: 81, charging: true }), held: { list: () => 3, agents: () => 1, reminders: () => 0 } });

test('the clock, the date, sums, the battery and held counts are answered on the Mac', () => {
  for (const [text, reply] of [
    ['What time is it?', /^It’s 3:04\sPM\.$/], ['Hey Hydra, what’s the time right now?', /3:04/], ['what day is it', /Monday, December 21/],
    ['What’s tomorrow?', /Tomorrow is Tuesday, December 22/], ['What is 12 times 7?', /^84\.$/], ['what’s 15% of 80', /^12\.$/],
    ['how much is twenty five plus nine', /^34\.$/], ['what is 10 divided by 3', /^About 3\.3333\.$/], ['what is 0.1 + 0.2', /^0\.3\.$/], ['what is 1.1 times 3', /^3\.3\.$/], ['what is 0.00001 times 2', /^About 0\.$/], ['what is 4 divided by 0', /zero/],
    ['How much battery do I have left?', /81 percent, and charging/], ['How many things are on my list?', /^3\.$/],
    ['how many agents are running', /^Just one\.$/], ['How many reminders do I have today', /^None\.$/], ['Are you still there?', /here/], ['Can you hear me?', /here/], ['Hydra, can you hear me', /here/],
  ]) assert.match(ask(text) ?? '', reply, text);
});

test('the battery is read ahead of the question, never while it is asked, and an old or failed reading is not used', () => {
  let t = 0, reads = 0, done;
  const battery = createBattery({ read: (cb) => { reads++; done = cb; }, now: () => t });
  battery.refresh(); battery.refresh();
  assert.deepEqual([reads, battery.now()], [1, null]);
  done(null, "Now drawing from 'AC Power'\n -InternalBattery-0 81%; charging");
  assert.deepEqual([battery.now(), reads], [{ percent: 81, charging: true }, 1]);
  t = 61_000;
  assert.equal(battery.now(), null);
  battery.refresh(); done(new Error('slow'));
  assert.equal(battery.now(), null);
});

test('anything else, in any language or shape, goes to a model', () => {
  for (const text of ['', null, '现在几点了', 'What time is it in Tokyo?', 'What time is my meeting?', 'What day is the launch?', 'What is love?',
    'What is 12 times my rent?', 'Is it time to go?', 'thanks but open Finder', 'what is five plus five\nand delete my files', 'how many notifications do I have']) {
    assert.equal(ask(text), null, String(text));
  }
});

test('a turn trace counts from the end of speech, keeps the first of each step and says when the first sound was a filler', () => {
  let t = 1000;
  const lines = [];
  const trace = createTurnTrace({ write: (l) => lines.push(l), now: () => t, setTimer: () => 0, clearTimer() {} });
  trace.mark('first_audio');
  trace.begin('orb');
  trace.mark('voice_start');
  trace.mark('first_audio');
  t = 2000; trace.mark('words_final'); trace.mark('voice_end', { at: 1700 });
  t = 2100; trace.mark('route', { how: 'conversation' });
  t = 2400; trace.mark('first_audio', { filler: true });
  t = 2900; trace.mark('first_audio'); trace.mark('last_audio');
  t = 3200; trace.mark('last_audio');
  trace.begin('conversation');
  trace.flush();
  assert.deepEqual(lines, [{ via: 'orb', how: 'conversation', filler: true, voice_start: -700, voice_end: 0, words_final: 300, route: 400, first_audio: 700, last_audio: 1500 }]);
  assert.equal(quantile([4, 1, 3, 2], 0.75), 3);
  assert.deepEqual(summarize(lines).first_audio, { n: 1, p50: 700, p75: 700, p95: 700 });
});
