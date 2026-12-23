import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import * as gate from '../cloudgate.mjs';
import { KEPT_HERE, SIGN_IN_HERE, UNSURE_HERE, createSplitSecrets, withoutSecrets } from '../leaves-mac.mjs';

const SIDE = new URL('../', import.meta.url), files = fs.readdirSync(SIDE).filter((name) => name.endsWith('.mjs')), read = (name) => fs.readFileSync(new URL(name, SIDE), 'utf8');

test('only the gate opens a connection to Google or makes a model that thinks in the cloud', () => {
  for (const name of files.filter((file) => file !== 'cloudgate.mjs')) {
    const code = read(name);
    assert.doesNotMatch(code, /generativelanguage\.googleapis\.com[^\n]*\bnew \w*WebSocket|import \{[^}]*\b(?:Agent|ClaudeCodeAgent)\b[^}]*\} from '(?!\.\/cloudgate\.mjs')[^']+'/, name);
    assert.doesNotMatch(code, /input\.audio|audio_config|realtime_?input|inline_?data['"]?:\s*\{[^}]*audio/i, `${name} has no words for sending sound`);
  }
  assert.match(read('gemini-live.mjs'), /openLive\(/);
});

test('the microphone helper has no message that carries sound', () => {
  const root = new URL('../../src-tauri/', import.meta.url), swift = fs.readdirSync(new URL('voice/', root)).filter((name) => name.endsWith('.swift')).map((name) => fs.readFileSync(new URL(`voice/${name}`, root), 'utf8')).join('\n');
  const rust = fs.readdirSync(new URL('src/', root)).filter((name) => name.endsWith('.rs')).map((name) => fs.readFileSync(new URL(`src/${name}`, root), 'utf8')).join('\n');
  for (const [where, code] of [['voice/*.swift', swift], ['src/*.rs', rust], ['sidekick.mjs', read('sidekick.mjs')]]) assert.doesNotMatch(code, /live_?mic\b/i, where);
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
  assert.doesNotMatch(sent.join('\n'), /482913|hunter2222|4242/);
  assert.deepEqual(Object.keys(line).sort(), ['close', 'create', 'on', 'result', 'resume', 'screen', 'words'], 'no way to write anything else');
});

test('unfinished words leave only as the start of a plain request', () => {
  for (const text of ['open the news', 'close this window', 'show my tasks']) assert.equal(gate.mayLeaveUnfinished(text), true, text);
  for (const text of ['my password is', 'type hunter', 'use banana', 'open 4242', 'the code', 'say open', 'banana bread', 'log in with blue', 'four two four two', '']) assert.equal(gate.mayLeaveUnfinished(text), false, text);
});

test('each sentence is judged when it is said, also when its turn never comes', () => {
  const one = createSplitSecrets();
  assert.equal(one.hear('my password is').stays, SIGN_IN_HERE);
  assert.equal(one.hear('dosome tanepuz').stays, KEPT_HERE);
  const waiting = createSplitSecrets(), first = waiting.hear('it is dosome tanepuz');
  assert.equal(first.stays, null);
  assert.equal(waiting.hear('that was my password').stays, KEPT_HERE);
  assert.equal(first.stays, KEPT_HERE, 'it was still waiting for its turn');
  assert.equal(createSplitSecrets().hear('4242 4242').stays, UNSURE_HERE);
  assert.equal(createSplitSecrets().hear('4242 4242', { typed: true }).stays, null);
  assert.equal(createSplitSecrets().hear('open the news').stays, null);
});

test('text for a cloud model loses the line with the secret, and nothing else', () => {
  const clean = withoutSecrets('Lunch at noon\nPassword\nhunter2222\nRoom 12');
  assert.match(clean, /Lunch at noon[^]*Room 12/);
  assert.doesNotMatch(clean, /hunter2222/);
});

test("what a tool found, what is in the saved chat and Google's own words about it are read again before they go to a cloud model", async () => {
  const secret = 'Your verification code is 482913';
  const tool = { name: 'read_window', description: 'reads', parameters: { type: 'object', properties: {} }, execute: async () => secret };
  const options = { provider: 'openai', model: 'gpt-6-luna', system: 's', tools: [tool], priorMessages: [{ role: 'user', content: 'What does it say?' }, { role: 'assistant', content: [{ type: 'text', text: `It says: ${secret}` }] }, { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'a', content: secret }] }] };
  const inside = (agent) => JSON.stringify(agent.getMessages?.() ?? agent.messages);
  assert.doesNotMatch(inside(new gate.Agent(options)), /482913/);
  assert.match(inside(new gate.Agent({ ...options, provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1' })), /482913/, 'a model on this Mac reads it all');
  assert.match(inside(new gate.Agent({ ...options, baseUrl: 'http://127.0.0.1.example.com/v1' })), /What does it say/);
  assert.doesNotMatch(inside(new gate.Agent({ ...options, baseUrl: 'http://127.0.0.1.example.com/v1' })), /482913/, 'an address that only looks like this Mac');
});
