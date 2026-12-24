import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import * as gate from '../cloudgate.mjs';
import { KEPT_HERE, SIGN_IN_HERE, UNSURE_HERE, createSplitSecrets, ourId, withoutSecrets } from '../leaves-mac.mjs';

const SIDE = new URL('../', import.meta.url), files = fs.readdirSync(SIDE).filter((name) => name.endsWith('.mjs')), read = (name) => fs.readFileSync(new URL(name, SIDE), 'utf8');

test('only the gate opens a connection to Google or makes a model that thinks in the cloud', () => {
  for (const name of files.filter((file) => file !== 'cloudgate.mjs')) {
    const code = read(name);
    assert.doesNotMatch(code, /generativelanguage\.googleapis\.com[^\n]*\bnew \w*WebSocket|import \{[^}]*\b(?:Agent|ClaudeCodeAgent)\b[^}]*\} from '(?!\.\/cloudgate\.mjs')[^']+'/, name);
    assert.doesNotMatch(code, /input\.audio|audio_config|realtime_?input|inline_?data['"]?:\s*\{[^}]*audio/i, `${name} has no words for sending sound`);
    if (name !== 'gemini-live.mjs') assert.doesNotMatch(code, /\bopenLive\b|\.out\.sound\(/, `${name} goes through gemini-live.mjs`);
  }
  assert.match(read('gemini-live.mjs'), /openLive\(/);
});

test('the microphone helper hands over sound in one message, and only one place takes it', () => {
  const root = new URL('../../src-tauri/', import.meta.url), swift = fs.readdirSync(new URL('voice/', root)).filter((name) => name.endsWith('.swift')).map((name) => fs.readFileSync(new URL(`voice/${name}`, root), 'utf8')).join('\n');
  const rust = fs.readdirSync(new URL('src/', root)).filter((name) => name.endsWith('.rs')).map((name) => fs.readFileSync(new URL(`src/${name}`, root), 'utf8')).join('\n');
  for (const [where, code] of [['voice/*.swift', swift], ['src/*.rs', rust], ['sidekick.mjs', read('sidekick.mjs')]]) assert.doesNotMatch(code, /live_?mic\b/i, where);
  assert.equal(swift.match(/"live_sound"/g)?.length >= 1 && rust.match(/voice_sound"/g)?.length, 1);
  assert.equal(read('sidekick.mjs').match(/voice_sound'/g).length, 1);
  assert.match(read('sidekick.mjs'), /m\.type === 'voice_sound'\) \{ if \(typeof m\.pcm === 'string'\) geminiLive\.hear\(m\.pcm\); return; \}/);
  assert.doesNotMatch(read('sidekick.mjs'), /=== 'voice_mic'|case 'voice_mic'/, 'voice_mic only says which microphone to use');
});

test('a socket to Google is made only in the gate', () => {
  const makers = files.filter((name) => /new (?:WebSocketImpl|WebSocket|Socket)\(/.test(read(name)));
  assert.ok(makers.includes('cloudgate.mjs'));
  for (const name of makers.filter((file) => file !== 'cloudgate.mjs')) assert.doesNotMatch(read(name), /googleapis|x-goog-api-key/i, name);
});

test('whatever is written on the open connection, the secret in it stays', () => {
  const sent = [];
  class Socket extends EventEmitter { constructor() { super(); this.readyState = 1; } send(text) { sent.push(text); } close() {} addEventListener(name, fn) { this.on(name, fn); } removeEventListener() {} }
  const line = gate.openLive({ url: 'wss://example.invalid', headers: {}, WebSocketImpl: Socket });
  const secret = 'Your verification code is 482913\nmy password is hunter2222\ncard 4242 4242 4242 4242';
  line.create({ system: 'Hello', earlier: secret, tools: [] });
  line.screen('Hello', secret);
  line.words(secret);
  line.result({ call_id: 'c1', name: 'read', result: secret });
  assert.ok(sent.length === 4, 'all four were written');
  assert.doesNotMatch(sent.join('\n'), /hunter2222|4242/);
  assert.deepEqual(Object.keys(line).sort(), ['close', 'create', 'hush', 'leave', 'on', 'result', 'resume', 'screen', 'sound', 'tools', 'words'], 'no way to write anything else');
});

test('unfinished words leave only as the start of a plain request', () => {
  for (const text of ['open the news', 'close this window', 'show my tasks']) assert.equal(gate.mayLeaveUnfinished(text), true, text);
  for (const text of ['my password is', 'type hunter', 'use banana', 'open 4242', 'the code', 'say open', 'banana bread', 'log in with blue', 'four two four two', '']) assert.equal(gate.mayLeaveUnfinished(text), false, text);
});

test('at a short quiet a whole question leaves, and one that names a secret, passes something on or is left open waits for the end', () => {
  for (const text of ['Tell me about whales', 'What is the capital of Portugal?', 'How long do you boil an egg', 'Can you tell me what the weather is like tomorrow?', 'Show me my unread messages', 'Read my last email', 'What did Ana say yesterday', 'Open the news', 'Play some jazz', 'Add milk to my list', 'Remind me what I have tomorrow', 'Is there a new message from Ana?', 'Close this window and open Notes', 'What does the last text from mom mean']) assert.equal(gate.mayLeaveAtPause(text), true, text);
  for (const text of ['tell Ana', 'Tell Ana purple monkey', 'Can you tell Ana purple monkey?', 'I want to text mom purple monkey', 'open Mail and write Bob purple monkey', 'quickly text Bob purple monkey', 'what time is it and tell Ana purple monkey', 'Send it to Bob', 'message John hello', 'let mom know purple monkey', 'reply yes', 'type', 'Type purple monkey', 'paste purple monkey', 'enter purple monkey', 'rename it purple monkey', 'change it to purple monkey', 'Dile a Ana mono morado', 'Écris à Ana singe violet', 'Schreib Ana lila Affe',
    'my password is', 'My password is purple monkey', 'the wifi password', 'my pin', 'my passcode is', 'my seed phrase is apple', 'my api key', 'the card number', 'open 4242', 'open', 'What is my', 'Search for', 'What is the weather in', 'Remind me to', 'Open the file called', 'Well,', 'So the thing is...', '']) assert.equal(gate.mayLeaveAtPause(text), false, text);
});

test('each sentence is judged when it is said, also when its turn never comes', () => {
  const one = createSplitSecrets();
  assert.equal(one.hear('my password is').stays, SIGN_IN_HERE);
  assert.equal(one.hear('dosome tanepuz').stays, KEPT_HERE);
  const waiting = createSplitSecrets(), first = waiting.hear('it is dosome tanepuz');
  assert.equal(first.stays, null);
  assert.equal(waiting.hear('that was my password').stays, KEPT_HERE);
  assert.equal(first.stays, KEPT_HERE, 'it was still waiting for its turn');
  assert.equal(createSplitSecrets().hear('4242 4242 4242').stays, UNSURE_HERE);
  assert.equal(createSplitSecrets().hear('482913').stays, null, 'no longer than a code');
  assert.equal(createSplitSecrets().hear('4242 4242', { typed: true }).stays, null);
  assert.equal(createSplitSecrets().hear('open the news').stays, null);
});

test('text for a cloud model loses the line with the secret, and nothing else', () => {
  const clean = withoutSecrets('Lunch at noon\nPassword\nhunter2222\nRoom 12');
  assert.match(clean, /Lunch at noon[^]*Room 12/);
  assert.doesNotMatch(clean, /hunter2222/);
});

test("what a tool found, what is in the saved chat and Google's own words about it are read again before they go to a cloud model", async () => {
  const secret = 'My pin is 482913';
  const tool = { name: 'read_window', description: 'reads', parameters: { type: 'object', properties: {} }, execute: async () => secret };
  const options = { provider: 'openai', model: 'gpt-6-luna', system: 's', tools: [tool], priorMessages: [{ role: 'user', content: 'What does it say?' }, { role: 'assistant', content: [{ type: 'text', text: `It says: ${secret}` }] }, { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'a', content: secret }] }] };
  const inside = (agent) => JSON.stringify(agent.getMessages?.() ?? agent.messages);
  assert.doesNotMatch(inside(new gate.Agent(options)), /482913/);
  assert.match(inside(new gate.Agent({ ...options, provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1' })), /482913/, 'a model on this Mac reads it all');
  assert.match(inside(new gate.Agent({ ...options, baseUrl: 'http://127.0.0.1.example.com/v1' })), /What does it say/);
  assert.doesNotMatch(inside(new gate.Agent({ ...options, baseUrl: 'http://127.0.0.1.example.com/v1' })), /482913/, 'an address that only looks like this Mac');
});

test('what an earlier step was asked to do is read again before the saved chat goes to a cloud model', () => {
  const call = (name, args) => ({ role: 'assistant', content: [{ type: 'tool_call', id: 'a', name, args }] });
  const seen = (messages, extra = {}) => { const agent = new gate.Agent({ provider: 'openai', model: 'gpt-6-luna', system: 's', tools: [], priorMessages: messages, ...extra }); return JSON.stringify(agent.getMessages?.() ?? agent.messages); };
  const door = call('hand_off', { task: 'Give Sam my pin, it is 4829' }), deep = call('type', { fields: [{ label: 'Password', text: 'sunflower' }] });
  assert.doesNotMatch(seen([door]), /4829/);
  assert.match(seen([door]), /hand_off/, 'the step itself stays');
  assert.doesNotMatch(seen([deep]), /sunflower/, 'however deep it sits');
  assert.match(seen([door], { provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1' }), /4829/, 'a model on this Mac reads it all');
  assert.match(seen([call('open', { target: 'Notes', times: 2 })]), /"target":"Notes","times":2/, 'an ordinary step is left alone');
  assert.match(seen([call('edit_file', { path: 'a.js', text: 'const code = 4829' })]), /4829/, 'work on files is not rewritten');
});

const CODES = ['482913 is your Google verification code', 'Use 4821 to sign in to Uber', 'Ваш код: 4821', 'Twój kod to 4821', 'Doğrulama kodunuz 4821', 'Mã xác minh của bạn là 4821', '您的验证码是4821', 'คุณ 4821 abc', 'qwerty zxcv 48 21 93', '4-8-2-9', '٤٨٢٩١٣', '４８２９１３', '4\u200b8\u200b2\u200b9', '4\n8\n2\n9\n1\n3', '482\n913', 'Your code is 2019', '2019 is your Uber code', 'Kod: 1987', 'Enter the code\n2019', 'window 482913 is your code'];
/** Everything a page or a tool can hand to Google, written on a stand-in connection. */
function googleGets(text) {
  const sent = [];
  const line = gate.openLive({ url: 'wss://example.invalid', headers: {}, WebSocketImpl: class { send(raw) { sent.push(JSON.parse(raw)); } close() {} } });
  line.result({ call_id: 'c1', name: 'read', result: text });
  line.screen('', text);
  line.create({ system: '', earlier: text, tools: [] });
  const [{ result: { result } }, ...rest] = sent;
  assert.ok(rest.every((e) => e.system_instruction.endsWith(result)), 'the same words on every way out');
  return result;
}
const NEVER = [['4242 4242 4242 4242', '4242'], ['Password: sunflower', 'sunflower'], ['Wi-Fi password: bluewhale', 'bluewhale'], 
  ['Backup codes\n1234 5678\n8765 4321\nabcd-efgh\nblue-horse', /1234|8765|abcd|blue/], ['Recovery codes\nk3f9-x2m1\np8d2-q7w4', /k3f9|p8d2/], ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1r\nabc\n-----END OPENSSH PRIVATE KEY-----', /b3Bl|abc/], ['BEGIN PRIVATE KEY\nabcdef', 'abcdef'],
  
  ['Password\nShow\nblue whale', 'whale'], ['Username | Password\nsam | blue whale', 'whale'], ['14 textfield "Password" = "bluewhale"', 'bluewhale'], ['{"password":"bluewhale"}', 'bluewhale'], ['Contraseña: perro azul', 'perro'], ['Пароль: синий кит', 'кит'], ['Hasło: kot', 'kot'],
  ['Seed phrase\nwitch collapse practice feed', 'witch'], ['API key: abcdefgh', 'abcdefgh'], ['Key: abcdefgh', 'abcdefgh'], ['PIN: blue', 'blue'], ['Guest / bluewhale99', 'bluewhale99'], ['id c0000000-0000-4000-8000-0000000000ff', 'c0000000']];
test('a code on the screen reaches Google as it stands, in any language', () => {
  for (const text of CODES) assert.equal(googleGets(text), text.replaceAll('\u200b', ''));
});

test('a card number, a key or a password on the screen never reaches Google, in any language and wherever it stands in the line', () => {
  for (const [text, piece] of NEVER) { const got = googleGets(text); assert.ok(typeof piece === 'string' ? !got.includes(piece) : !piece.test(got), `${JSON.stringify(text)} -> ${JSON.stringify(got)}`); }
});

test('dates, times, years, prices and the numbers of our own windows and tasks still go', () => {
  const task = 'c0000000-0000-4000-8000-000000000010';
  ourId(48213); ourId(task);
  for (const text of ['Now: Tue, Dec 22, 2026, 11:30:05 PM America/Chicago. Today is Tuesday 2026-12-22, tomorrow is Wednesday 2026-12-23. Battery 81 percent.', 'In front: Safari, window 48213 "Bread recipes", at bread.example/loaf', 'Behind it, nearest first: 48213 Notes "Shopping list"',
    `{"id":"${task}","title":"Buy flour","dueDate":"2026-12-24","startsAt":"2026-12-23T18:00:00.000Z"}`, 'Total $1,234.56, was €4500 and 1200 USD', 'Copyright 2024 Example', 'iPhone15, gpt-6.2-sol and claude-opus-5-6', '12 button "Sign in"\n13 textfield "Email" = "sam"', 'Forgot password?\nLatest news\nWeather']) assert.equal(googleGets(text), text);
});

test('only a control and names that are known leave before the sentence is over, and a password word at its end keeps all of it', () => {
  for (const start of ['send Bob', 'tell Ana', 'text mom', 'message John', 'reply', 'search', 'write', 'paste', 'change it to', 'rename it', 'type', 'open', 'go to', 'read', 'what is', 'add']) assert.equal(gate.mayLeaveUnfinished(`${start} purple monkey`), false, start);
  for (const text of ['open notes', 'close this window', 'go to the weather tab', 'put this window on the left half', 'turn on dark mode', 'pause the music', 'scroll down', 'open YouTube', 'open Hydra planning', "what's on my calendar tomorrow"]) assert.equal(gate.mayLeaveUnfinished(text), true, text);
  assert.equal(gate.mayLeaveUnfinished('open purple monkey', ['Purple Monkey Shop']), true, 'a name on the screen');
  for (const text of ['send Bob purple monkey as the password', 'tell Ana purple monkey is the wifi password', 'search purple monkey as my password', 'rename it purple monkey for my password', 'my password starts with purple', 'log me in with purple monkey', 'mật khẩu của tôi là hoa hồng']) assert.equal(createSplitSecrets().hear(text).stays, KEPT_HERE, text);
  for (const text of ['I forgot my password', 'open my password manager', 'what is my password for Netflix', 'the wifi password is on the fridge', 'log me in with Google', 'remind me to change the bank password', 'mein Passwort ist falsch']) assert.equal(createSplitSecrets().hear(text).stays, null, text);
});

test('one frame of sound leaves only while listening() is true, and what is not exactly true is no', () => {
  const sent = [];
  let on = true;
  const line = gate.openLive({ url: 'wss://example.invalid', headers: {}, listening: () => on, WebSocketImpl: class { send(raw) { sent.push(JSON.parse(raw)); } close() {} } });
  assert.equal(line.sound('AAAA'), true);
  for (on of [false, null, undefined, 1, 'yes', Promise.resolve(true)]) assert.equal(line.sound('BBBB'), false, String(on));
  assert.deepEqual(sent, [{ event_type: 'input.audio.append', data: 'AAAA' }]);
  gate.openLive({ url: 'wss://example.invalid', headers: {}, WebSocketImpl: class { send() { assert.fail('nobody said it may listen'); } close() {} } }).sound('AAAA');
});
