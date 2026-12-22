import test from 'node:test';
import assert from 'node:assert/strict';
import { createFreefallPlanner } from '../freefall-plan.mjs';
import { maySaySecret, secretSaid } from '../leaves-mac.mjs';

const unfinished = ['my card number is 4242 4242', 'is my card 4242 4242 4242', 'can you type 4242 4242 4242', 'put in 4242 4242 4242 42',
  'the code they sent is 482', 'my verification code is 48 21 93', 'my password is hunter', 'log me in with hunter', 'my social is 123 45',
  'type four two four two four two', 'the number is forty two forty', 'my pin is 48', 'my pin is four', 'it is double seven', 'mi contraseña es gato',
  'mein Passwort ist Katze', 'la tarjeta es cuatro dos', '我的密码是', '我的验证码是四八二', 'رقم البطاقة ٤٢٤٢'];
const ordinary = ['how are you doing today', 'tell me something about whales', 'give me one tip for sleeping', 'what is the capital of france',
  'how do i write better code', 'tell me about pinterest', 'you did a good job', 'cómo estás hoy'];

function heard(text, { finished = false } = {}) {
  const sent = [], stop = new AbortController(), done = Promise.withResolvers();
  const plan = createFreefallPlanner({
    worker: { decide: async () => ({ addressed: true, risky: false, stop: false }), python: '/x' }, home: '/x', settleMs: 5,
    route: async () => ({ provider: 'openai', model: 'fixture', chatgptPlan: true, credsFor: async () => null }),
    local: { hands: async () => null, tools: [] }, allowImages: () => false, dialogue: { read: () => '', app() {} },
    launch: () => { sent.push(`screen: ${text}`); throw new Error('no screen here'); },
    stream: async function* (request) { sent.push(JSON.parse(request.text).text); done.resolve(finished); yield 'reply Fine.\n'; },
  });
  setTimeout(done.resolve, finished ? 40 : 800, finished);
  return plan({ text, signal: stop.signal, current: () => !stop.signal.aborted, committed: () => false, final: done.promise, previous: [], execute() {} })
    .catch(() => {}).then(() => { stop.abort(); return sent; });
}

test('an unfinished sentence that may hold a card number, a code or a password never leaves the Mac', async () => {
  const sent = await Promise.all(unfinished.map((text) => heard(text)));
  assert.deepEqual(sent.flat(), []);
});

test('ordinary unfinished sentences still start early, and a harmless number goes once the sentence is finished', async () => {
  const sent = await Promise.all(ordinary.map((text) => heard(text)));
  assert.deepEqual(sent.flat(), ordinary);
  assert.deepEqual(await heard('how much is 48 times 12', { finished: true }), ['how much is 48 times 12']);
});

test('a finished sentence with a whole card number, key or code is kept, however it is said', async () => {
  const cards = ['my card is 4242 4242 4242 4242', 'my card is 42 42 42 42 42 42 42 42', `it is ${'four two '.repeat(8)}`, `it is ${'forty two '.repeat(8)}`,
    `es ${'cuatro dos '.repeat(8)}`, '卡号四二四二四二四二四二四二四二四二', 'my verification code is four eight two nine one three', 'type my key sk-ant-REDACTED'];
  for (const text of cards) {
    assert.ok(secretSaid(text), text);
    assert.deepEqual(await heard(text, { finished: true }), [], text);
  }
  for (const text of ['call 555 123 4567', 'add two eggs and six apples', 'what is my bank balance']) assert.ok(!secretSaid(text), text);
  assert.ok(!secretSaid('Summarise https://notion.so/0123456789abcdef0123456789abcdef', { typed: true }), 'a typed page id is not a key');
  assert.ok(secretSaid('4242 4242 4242 4242', { typed: true }));
  assert.ok(!maySaySecret('give me one tip'));
});
