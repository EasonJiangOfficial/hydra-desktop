// A voice that isn't ready says so where it is picked, with who answers instead.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { standIn, voiceChoices, voiceLabel, voiceNeeds } from '../voicepick.mjs';

const LIST = [{ id: 'google', name: 'Google Gemini' }, { id: 'mac', name: 'This Mac', note: 'free' }];
const ready = { google: 'works', mac: { state: 'ready' } };
assert.deepEqual(voiceChoices(LIST, ready).map(voiceLabel), ['Google Gemini', 'This Mac (free)']);
assert.equal(voiceNeeds('google', { ...ready, google: 'testing' }), null);
for (const state of ['missing', 'untested', 'unreadable', 'refused', 'billing', 'no_model', 'limit', 'offline']) {
  const google = voiceChoices(LIST, { ...ready, google: state })[0];
  assert.match(voiceLabel(google), /^Google Gemini \(.+\)$/, state);
  assert.ok(google.needs.line.length > 10, state);
  assert.equal(google.needs.fix, { missing: 'key', refused: 'key', billing: 'key', no_model: 'key', unreadable: 'allow' }[state], state);
}
assert.equal(voiceNeeds('mac', { google: 'works', mac: { state: 'off', offText: 'Ollama is closed.' } }).line, 'Ollama is closed.');
assert.equal(voiceNeeds('mac', { google: 'works', mac: { state: 'waking' } }).short, 'waking up');
assert.equal(voiceNeeds('mac', { google: 'works', mac: { state: null } }).short, 'waking up');
assert.ok(voiceNeeds('sophon', ready), 'a later voice is not ready until its own check says so');

const live = { provider: 'gemini-live', live: {} };
assert.equal(standIn([live, { provider: 'openai' }]), 'ChatGPT');
assert.equal(standIn([{ provider: 'local' }]), 'This Mac');
assert.equal(standIn([{ provider: 'x' }], { x: 'Other' }), 'Other');
assert.equal(standIn([live]), null);

// The real page: the choice, the reason, who answers and the button, together.
const panel = fs.readFileSync(new URL('../../../panel/panel.js', import.meta.url), 'utf8');
const code = panel.slice(panel.indexOf('  const LIVE_SAYS = {'), panel.indexOf('  // Which mic I listen on'));
const el = (tag, props = {}, ...kids) => ({ tag, ...props, kids: kids.flat().filter(Boolean) });
const words = (n) => (typeof n === 'string' ? n : [n.textContent ?? '', ...n.kids.map(words)].join(' '));
const page = (google, voice, answers, key = null) => {
  const did = [], ctx = {
    ui: { key }, el, act: (x) => did.push(x), toggleKey: (x) => did.push(`form:${x}`), send() {}, armed: () => null,
    link: (text, press, { k }) => el('button', { textContent: text, press, k }), group: (title, a, b, ...kids) => el('section', { textContent: title }, ...kids),
    picks: (label, list) => el('div', { textContent: list.map(([, text]) => text).join(' | ') }), keyForm: (id) => el('form', { id }),
  };
  vm.runInNewContext(`${code}; globalThis.out = liveVoice`, ctx);
  const tree = ctx.out({ state: google, thinking: 'minimal', voice, answers, voices: voiceChoices(LIST, { google, mac: { state: 'ready' } }).map((v) => ({ ...v, label: voiceLabel(v) })) });
  const buttons = []; (function walk(n) { if (n.tag === 'button') buttons.push(n); n.kids?.forEach(walk); })(tree);
  return { text: words(tree), buttons, did };
};
const bare = page('missing', 'google', 'ChatGPT');
assert.match(bare.text, /Google Gemini \(needs a key\) \| This Mac \(free\)/);
assert.match(bare.text, /Google Gemini has no key yet\. ChatGPT answers instead\./);
bare.buttons.find((b) => b.textContent === 'Add key').press();
assert.deepEqual(bare.did, ['form:live'], 'the key is added right there');
const shut = page('unreadable', 'google', 'This Mac');
shut.buttons.find((b) => b.textContent === 'Allow').press();
assert.deepEqual(shut.did, ['keys_allow']);
assert.doesNotMatch(page('works', 'google', null).text, /instead/);
assert.doesNotMatch(page('missing', 'mac', null).text, /instead|Add key/, 'nothing about Google under another choice');

const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
assert.match(side, /function liveNow\(state\) \{ liveState = state; liveSound\(\); menu\(\); macMoved\(\); void lookWhoAnswers\(\); \}/);
console.log('voicepick ok');
