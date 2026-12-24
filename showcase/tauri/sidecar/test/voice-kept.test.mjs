import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { AuthStorage, NotLoggedInError, getAuthStorageKeys } from '@kenkaiiii/gg-core';
import { z } from 'zod';
import { createLimits } from '../limits.mjs';
import { createVoiceBrain, brainSystem, keptLine, keptOffLine } from '../voice-brain.mjs';
import { TAKEN_OUT } from '../secret-blocks.mjs';
import { runTurn } from '../voice-models.mjs';
import { MAC_QWEN_MODEL } from '../vps-model.mjs';

const NOTE = JSON.stringify({ title: 'Router', text: 'Buy paint\npassword: hunter22\nThe box is under the desk' });
const mac = { provider: 'local', model: 'qwen' }, openai = { provider: 'openai', model: 'gpt-6-luna' }, claude = { provider: 'anthropic', model: 'claude-haiku-5-5' };

/** Each model plays its own script, and what every one of them was sent is kept. */
function rig({ scripts, note = NOTE, onMac = () => mac, routes = [openai, claude], screen = 'In front: Notes, window 7 "Home"' }) {
  const sent = [], said = [], turns = {};
  const tool = { name: 'read_note', description: 'read_note', parameters: z.any(), execute: async () => note };
  async function* run(route, request) {
    sent.push({ route: route.provider, all: JSON.stringify([request.messages, request.content, request.screen, request.earlier]) });
    const n = turns[route.provider] = (turns[route.provider] ?? -1) + 1;
    for (const part of [scripts[route.provider]?.[n]].flat()) {
      request.signal.throwIfAborted();
      if (part instanceof Error) throw part;
      if (typeof part === 'string') { yield { type: 'text_delta', text: part }; continue; }
      yield { type: 'message_start' };
      const got = await request.tools.find((t) => t.name === part.tool).execute({}, { signal: request.signal });
      request.signal.throwIfAborted();
      sent.push({ route: route.provider, all: JSON.stringify(got) });
    }
    yield { type: 'agent_done' };
  }
  const brain = createVoiceBrain({ routes: async () => routes, onMac, tools: [tool], context: async () => screen, system: brainSystem('Sam'), limits: createLimits(), run, warm: () => {}, settleMs: 5 });
  const ask = (words) => brain.finish(words, { on: { text: (piece, how) => said.push([piece.trim(), how]) } });
  const cloud = () => sent.filter((s) => s.route !== 'local').map((s) => s.all).join('\n');
  return { brain, ask, sent, said, cloud };
}
const read = { tool: 'read_note' }, words = (said) => said.map(([piece]) => piece).join(' ');

for (const first of [openai, claude]) test(`a note with a password in it is answered by this Mac's own model, and ${first.provider} never sees any of it`, async () => {
  const f = rig({ routes: [first], scripts: { [first.provider]: [[read, 'It has a password.'], ['Sure.']], local: [['It is hunter22.']] } });
  const result = await f.ask('What does the router note say?');
  assert.equal(words(f.said), `${keptLine('password')} It is hunter22.`);
  assert.equal(keptLine('password'), 'That one has a password in it, so I read it on this Mac.');
  assert.deepEqual([result.failed, f.sent.at(-1).route], [false, 'local']);
  assert.match(f.sent.at(-1).all, /hunter22[^]*under the desk/);
  await f.ask('Thanks, what else is there?');
  assert.equal(f.sent.at(-1).route, first.provider);
  assert.doesNotMatch(f.cloud(), /hunter22|under the desk|Buy paint/, 'the next question does not carry the answer out either');
  assert.ok(f.said.every(([, how]) => how.voiced === false));
  assert.deepEqual(f.said.map(([, how]) => how.here).slice(0, 2), [false, true], 'only the answer is private');
});

test('with the model on this Mac off, one plain line says so, and the rest of the talk goes on', async () => {
  const f = rig({ onMac: () => null, scripts: { openai: [[read], ['Okay.']] } });
  const result = await f.ask('What does the router note say?');
  assert.equal(result.reply, keptOffLine('password'));
  assert.match(result.reply, /^That one has a password in it, so it stays on this Mac, and the model on this Mac is off\./);
  assert.equal((await f.ask('Never mind')).reply, 'Okay.');
  assert.doesNotMatch(f.cloud(), /hunter22/);
  assert.ok(f.cloud().includes(TAKEN_OUT));
});

test('a model on this Mac that breaks off says that line too, and no other model gets a turn', async () => {
  const f = rig({ scripts: { openai: [[read]], anthropic: [['Let me see.']], local: [[new Error('model stopped')], [new Error('model stopped')]] } });
  const result = await f.ask('What does the router note say?');
  assert.deepEqual([result.failed, result.reply], [true, keptOffLine('password')]);
  assert.ok(f.sent.every((s) => s.route !== 'anthropic'));
  assert.doesNotMatch(f.cloud(), /hunter22/);
});

test("picked as the voice, the model on this Mac reads everything and is never filtered", async () => {
  const f = rig({ routes: [mac], screen: 'In front: Notes, window 7 "Password: hunter22"', scripts: { local: [[read, 'It is hunter22.']] } });
  assert.equal((await f.ask('What does the router note say?')).reply, 'It is hunter22.');
  assert.match(f.sent[0].all, /hunter22/);
  assert.match(f.sent[1].all, /hunter22/);
});

test('a window title with a secret in it does not reach ChatGPT or Claude', async () => {
  for (const route of [openai, claude]) {
    const f = rig({ routes: [route], screen: 'In front: Notes, window 7 "Password: hunter22"\nBehind it, nearest first: Safari, window 8 "Rome — Wikipedia"', scripts: { [route.provider]: [['Hello.']] } });
    await f.ask('Hello');
    assert.doesNotMatch(f.cloud(), /hunter22/, route.provider);
    assert.match(f.cloud(), /window 8 [^]*Rome — Wikipedia/);
  }
});

test('a key cut out of a text that names nothing can still be had: the model asks for this Mac, which reads the whole', async () => {
  const f = rig({ note: 'Uber k7f3q99ab2x1 and thanks', scripts: { openai: [[read, { tool: 'answer_on_this_mac' }]], local: [['k7f3q99ab2x1.']] } });
  await f.ask('What did Uber write?');
  assert.match(words(f.said), /k7f3q99ab2x1\.$/);
  assert.doesNotMatch(f.cloud(), /k7f3q99ab2x1/);
  assert.match(f.sent.at(-1).all, /Uber k7f3q99ab2x1 and thanks/);
});

test('an ordinary note goes to the picked model as it is', async () => {
  const f = rig({ note: 'Ana: (415) 555-0134, 12 Main Street, room 1408, order 88213', scripts: { openai: [[read, 'Her number is (415) 555-0134.']] } });
  assert.equal((await f.ask("What is Ana's number?")).reply, 'Her number is (415) 555-0134.');
  assert.match(f.cloud(), /555-0134, 12 Main Street, room 1408, order 88213/);
});

test("the model on this Mac answers also when Ollama has it and it was never picked", async (t) => {
  const asked = [], server = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }).on('end', () => {
      asked.push([req.url, body]);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of [{ delta: { role: 'assistant', content: 'It is hunter22.' } }, { delta: {}, finish_reason: 'stop' }]) res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((up) => server.listen(0, '127.0.0.1', up));
  t.after(() => server.close());
  const auth = new AuthStorage(path.join(fs.mkdtempSync(path.join(os.homedir(), 'mac-')), 'auth.json'));
  const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8'), at = side.indexOf('function macRoute() {');
  const macRoute = new Function('NotLoggedInError', 'OLLAMA', 'MAC_QWEN_MODEL', 'WORKDIR', 'CHAT_THINKING', 'credentialsForModel', `${side.slice(at, side.indexOf('\n}\n', at) + 2)}; return macRoute;`)(
    NotLoggedInError, { baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, MAC_QWEN_MODEL, os.homedir(), null, ({ provider, model }) => auth.resolveCredentials(provider, { storageKeys: getAuthStorageKeys(provider, model) }));
  let said = '';
  for await (const event of runTurn(macRoute(), { system: 'Answer.', tools: [], messages: [], content: 'What is the password? password: hunter22', signal: AbortSignal.timeout(10_000) })) if (event.type === 'text_delta') said += event.text;
  assert.equal(said, 'It is hunter22.');
  assert.match(asked[0][0], /chat\/completions/);
  assert.match(asked[0][1], /hunter22/);
});
