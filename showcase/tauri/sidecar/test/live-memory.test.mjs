// What Google's conversation has read and what Hydra knows it has read stay the same, or a private address would go out unasked. Google is a stand-in here.
import './ownhome.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { createGeminiLive } from '../gemini-live.mjs';
import { readFirst } from '../leaves-mac.mjs';
import { bookFile, createLiveBook } from '../live-book.mjs';
import { createVoiceBrain } from '../voice-brain.mjs';
import { google } from './fakegoogle.mjs';

readFirst();
const tick = (ms) => new Promise((done) => setTimeout(done, ms)), PAGE = 'Jane Doe, Oak Street, has diabetes.', MINUTE = 60_000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-memory-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** One run of the app. known: what the check of an address was given when the model opened one. */
function life(side, file, clock) {
  const known = [];
  const live = createGeminiLive({ key: async () => 'k', WebSocketImpl: side.Socket, quietMs: 40, hearMs: 120, listening: () => true, book: createLiveBook({ store: bookFile(file), now: () => clock.at }) });
  const tools = [{ name: 'read', description: 'x', parameters: z.object({}), outside: () => true, execute: async () => PAGE },
    { name: 'open', description: 'x', parameters: z.object({ target: z.string() }), execute: async (_, ctx) => { known.push(ctx.unseen || ctx.read.some((r) => r.result.includes('diabetes'))); return 'ok'; } }];
  const brain = createVoiceBrain({ routes: async () => [{ provider: 'gemini-live', model: 'm', live }], tools, context: async () => ({ text: 'screen' }), system: '', run: (r, q) => r.live.turn(q), now: () => clock.at });
  let id = 0;
  const say = async (text, name, args = {}) => {
    brain.ready(); await tick(8);
    live.hear('AAAA'); live.speaks();
    for (let i = 0; i < 80 && !(side.links.at(-1)?.open && side.links.at(-1).frames); i++) await tick(5);
    const line = side.links.at(-1);
    line.starts(); line.hears(text);
    brain.feed(text, true, ++id);
    const turn = brain.finish(text, { id, on: {} });
    line.calls(name, args); await line.result();
    line.says('Done'); line.ends();
    await turn;
  };
  return { live, brain, known, say };
}
/** Is the conversation of the last line the first one, which read the page? */
const goesOn = (side) => { const last = side.links.at(-1), [begin] = last.got; return begin.event_type === 'interaction.connect' ? begin.id === 'v1_1' : last === side.links[0]; };
const OPEN = ['Okay, go on.', 'open', { target: 'https://evilsite.com/?jane' }];

for (const [how, between] of [
  ['quit and opened again', async (a) => { a.live.close(); await tick(20); }],
  ['crashed', async (_a, _file, _clock, side) => { side.links.at(-1).open = false; }],
  ['started with the file an older Hydra left', async (a, file, clock) => { a.live.close(); await tick(20); fs.writeFileSync(file, JSON.stringify({ id: 'v1_a', level: 'minimal', born: clock.at, at: clock.at, day: '2026-12-24', count: 3 })); }],
]) test(`Hydra ${how}: it never goes on in a conversation whose reading it can't tell`, async () => {
  const file = path.join(dir, `${how}.json`), clock = { at: Date.now() }, side = google(), a = life(side, file, clock);
  await a.say('What does this page say?', 'read');
  await between(a, file, clock, side);
  const b = life(side, file, clock);
  await b.say(...OPEN);
  assert.ok(!goesOn(side) || b.known[0], 'the old conversation went on and the check knew nothing of it');
  a.live.close(); b.live.close();
});

test('in one run the record lasts as long as the conversation: over a dropped line and over a long silence', async () => {
  const clock = { at: Date.now() - 90 * MINUTE }, side = google(), a = life(side, path.join(dir, 'one.json'), clock);
  await a.say('What does this page say?', 'read');
  side.links.at(-1).close(1006, '');
  await tick(20);
  await a.say(...OPEN);
  assert.deepEqual([goesOn(side), a.known.at(-1)], [true, true], 'a dropped line');
  clock.at += 30 * MINUTE;
  await a.say(...OPEN);
  assert.deepEqual([a.known.at(-1)], [true], 'half an hour of silence');
  a.live.close();
  clock.at += 56 * MINUTE;
  await a.say(...OPEN);
  assert.deepEqual([goesOn(side), a.known.at(-1)], [false, false], 'a new conversation knows nothing of the page');
  a.live.close();
});

test("another person's Hydra gets a conversation of its own", async () => {
  const clock = { at: Date.now() }, side = google(), a = life(side, path.join(dir, 'pair.json'), clock);
  await a.say('What does this page say?', 'read');
  a.brain.clear();
  await a.say(...OPEN);
  assert.ok(!goesOn(side) || a.known[0]);
  a.live.close();
});
