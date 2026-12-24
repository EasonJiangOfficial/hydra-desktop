// One Google conversation for as long as Google keeps it: what is written down, what ends it, and what the app does at the day's limit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { bookFile, createLiveBook, nextGoogleDay } from '../live-book.mjs';
import { createLimits } from '../limits.mjs';

const HOUR = 3_600_000, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-book-')), file = path.join(dir, 'live-conversation.json');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a restart, a day, an hour apart or Google ends a conversation, and nothing else, and each new one is counted with its reason', () => {
  let at = Date.UTC(2026, 11, 23, 18);
  const lines = [], open = () => createLiveBook({ store: bookFile(file), log: (what, data) => lines.push([what, data]), now: () => at });
  let book = open();
  assert.equal(book.current, null);
  book.began('c1', 'minimal');
  at += 20 * 60_000; book.seen();
  at += 54 * 60_000;
  assert.deepEqual(book.current, { id: 'c1', level: 'minimal' });
  at += 2 * 60_000;
  assert.equal(book.current, null, 'Google forgot it');
  book.began('c2', 'low');
  for (let i = 0; i < 24; i++) { at += HOUR; book.seen(); if (!book.current) break; }
  assert.equal(book.current, null, 'a day old');
  book.began('c3', 'low');
  book.lost('another key');
  book.began('c4', 'low');
  book = open();
  assert.equal(book.current, null, 'nobody can tell after a restart what it had read');
  book.began('c5', 'low');
  assert.deepEqual(lines.map(([what, d]) => [what, d.reason]), ['first', 'an hour apart', 'a day old', 'another key', 'a restart'].map((r) => ['live_new_conversation', r]));
  assert.deepEqual(lines.map(([, d]) => d.today), [1, 2, 1, 2, 3], 'counted from midnight in California');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).filter((k) => !['day', 'count', 'fullUntil'].includes(k)), [], 'no words and no conversation');
});
test('a file that is broken is as if there were none', () => {
  for (const text of ['', '{', '[]', '"x"', 'null']) { fs.writeFileSync(file, text); assert.equal(createLiveBook({ store: bookFile(file) }).current, null, text); }
});
test('midnight in California, in winter and on the days the clocks change', () => {
  for (const [from, to] of [['2026-12-23T12:00Z', '2026-12-24T08:00Z'], ['2026-07-01T12:00Z', '2026-07-02T07:00Z'], ['2026-03-08T09:00Z', '2026-03-09T07:00Z'], ['2026-11-01T08:00Z', '2026-11-02T08:00Z']]) assert.equal(new Date(nextGoogleDay(Date.parse(from))).toISOString(), new Date(to).toISOString(), from);
});

const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const part = (from, to) => { const i = side.indexOf(from), j = side.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return side.slice(i, j); };
/** The app's own handling of the limit and the key (sidekick.mjs), with a stand-in for Google, the Keychain and the menu. */
function app(book, { key = 'one', timers = [] } = {}) {
  const env = { liveBook: book, voiceLimits: createLimits(), LIVE_SECRET: 's', secrets: {}, keyDoor: { opened() {} }, saveOver: async () => {}, config: {}, saveConfig() {}, deleteAll: async () => {}, testGeminiKey: async () => 'works', liveSound() {}, menu() {}, macMoved() {}, lookWhoAnswers: async () => {}, voiceBrain: { ready() { env.readied = true; } },
    forgot: [], geminiLive: { forget: (why) => { env.forgot.push(why); book.lost(why); } }, setTimeout: (run, ms) => { timers.push([run, ms]); return { unref() {} }; }, clearTimeout() {} };
  const made = new Function('env', `with (env) { let liveKey = ${JSON.stringify(key)}, liveState = 'works'; ${part('function liveNow(', 'async function removeLiveKey')} ${part('async function removeLiveKey', 'if (MAC) keyDoor.load(LIVE_SECRET')} return { liveFailed, liveRests, saveLiveKey, removeLiveKey, get state() { return liveState; } }; }`)(env);
  return { ...env, env, timers, made };
}
test('at the limit Google rests until the time it named, and is back by itself after it', () => {
  const book = createLiveBook(), a = app(book), until = Date.now() + 5 * HOUR;
  book.full(until);
  a.made.liveFailed({ code: 'gemini_quota' });
  assert.deepEqual([a.made.state, a.voiceLimits.until('gemini-live')], ['limit', until]);
  const [run, ms] = a.timers.at(-1);
  assert.ok(ms >= 5 * HOUR - 100 && ms <= 5 * HOUR + 2000);
  run();
  assert.deepEqual([a.made.state, a.env.readied], ['works', true]);
});
test('the same key again keeps the conversation and the limit; another key or none starts clean', async () => {
  const book = createLiveBook();
  book.began('c1', 'minimal');
  book.full(Date.now() + HOUR);
  const a = app(book, { key: 'same-key-1' });
  await a.made.saveLiveKey('same-key-1');
  assert.deepEqual([a.forgot, book.current?.id, a.made.state], [[], 'c1', 'limit']);
  await a.made.saveLiveKey('other-key-2');
  assert.deepEqual([a.forgot, book.current, book.fullUntil, a.voiceLimits.isLimited('gemini-live'), a.made.state], [['another key'], null, null, false, 'works']);
  await a.made.removeLiveKey();
  assert.deepEqual([a.forgot.at(-1), a.made.state], ['the key was removed', 'missing']);
});
test('the app keeps the book in its own folder, takes the limit up again at its start, and drops the conversation with the pairing', () => {
  assert.match(side, /createLiveBook\(\{ store: bookFile\(path\.join\(DATA_DIR, 'live-conversation\.json'\)\), log: logLine \}\)/);
  assert.match(side, /liveKey = key; if \(liveBook\.fullUntil\) liveRests\(liveBook\.fullUntil\); else liveNow\(config\.liveKeyUntested \? 'untested' : 'works'\);/);
  assert.match(side, /if \(hydraKey\) geminiLive\.forget\('another Hydra'\);/);
});
