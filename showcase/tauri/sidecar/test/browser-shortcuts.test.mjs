import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { voiceAction, actionEvents } from '../voice-launch.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-shortcuts-'));
const fixture = path.join(dir, 'window.json');
const actions = path.join(dir, 'actions.jsonl');
process.env.ROAMIES_HANDS = path.join(dir, 'hands.mjs');
fs.writeFileSync(process.env.ROAMIES_HANDS, `
import fs from 'node:fs';
const [cmd, arg] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(fixture)}));
const { window, browserGuard } = state;
let result = { ok: true, window, browserGuard };
if (cmd === 'replace-site' && process.env.ROAMIES_REPLACE_SITE !== '1') throw new Error('unguarded');
if (cmd === 'act' || cmd === 'replace-site') {
  const plan = JSON.parse(arg);
  if (plan.browserGuard && (plan.browserGuard !== browserGuard || state.switched)) {
    result = { ok: false, error: 'The active tab changed.' };
  } else {
    fs.appendFileSync(${JSON.stringify(actions)}, JSON.stringify(plan) + '\\n');
    result = {ok: true, done: ['pressed key']};
  }
}
console.log(JSON.stringify(result));
`);
const { createTools } = await import('../tools.mjs');
test.after(() => fs.rmSync(dir, {recursive:true, force:true}));

const standard = { id: 48, app: 'Aside', url: 'https://www.youtube.com/watch?v=example', title: 'Video' };
function setup(words, changes = {}, { owner = true, remote = false, switched = false, revokeAtDispatch = false } = {}) {
  const state = { window: { ...standard, ...changes }, browserGuard: 'tab-A', switched };
  const set = () => fs.writeFileSync(fixture, JSON.stringify(state));
  set();
  fs.writeFileSync(actions, '');
  const plans = () => fs.readFileSync(actions, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const asks = [];
  const { tools, hands, nextTurn } = createTools({
    localOwner: () => owner, localCommand: () => words, remote: () => remote, allowActions: () => true,
    ui: event => { if (event.on && revokeAtDispatch) owner = false; }, ask: async o => { asks.push(o); return null; }, userName: 'Fixture',
  });
  nextTurn();
  const execute = tools.find(t => t.name === 'act_in_app').execute;
  const run = (key, target = 'front', signal = new AbortController().signal) => execute({target, steps:[{do:'key',key}]}, {signal});
  const action = () => voiceAction(words, hands, true);
  const speak = async (a, signal = new AbortController().signal) => {
    const events = [];
    for await (const e of actionEvents(a, execute, signal)) events.push(e);
    return events.at(-1).text;
  };
  const manage = tools.find(t => t.name === 'manage_app')?.execute;
  return { action, speak, run, hands, manage, execute, asks, state, set, plans, nextTurn };
}

test('voice closes just the requested active site in either browser without a launch or an approval', async () => {
  for (const [words, app, url] of [
    ['Close Google Docs', 'Aside', 'https://docs.google.com/document/d/example/edit'],
    ['Close the video', 'Aside', standard.url],
    ['Close YouTube.', 'Aside', standard.url],
    ['Close out of YouTube', 'Aside', standard.url],
    ['Hey Hydra, could you just close out of the YouTube tab for me, please?', 'Aside', standard.url],
    ['Close the current You Tube tab', 'Safari', standard.url],
    ['Please close the Wikipedia tab', 'Safari', 'https://www.wikipedia.org/'],
    ['Close this tab', 'Safari', 'https://example.org/'],
    ['Close the Aside tab', 'Aside', 'https://example.org/'],
    ['Close example.org', 'Aside', 'https://example.org/path'],
  ]) {
    const f = setup(words, { app, url });
    const a = await f.action();
    assert.equal(a?.name, 'act_in_app');
    assert.equal(await f.speak(a), a.reply);
    assert.deepEqual(f.asks, []);
    assert.equal(f.plans().length, 1);
    assert.equal(f.plans()[0].browserGuard, 'tab-A');
    assert.equal(f.plans()[0].window, 48);
    assert.equal(f.plans()[0].steps[0].key, 'cmd+w');
    assert.equal(JSON.stringify(f.plans()).includes(url), false);
  }
});

test('model shortcuts require a matching local request and are consumed only once', async () => {
  for (const [words, key, target] of [
    ['Close out of YouTube', 'W+Command', 'Aside'], ['Close YouTube', 'cmd+w', 'Aside'],
    ['Go to the next browser tab', 'ctrl+tab', 'front'], ['Open new tab', 'cmd+t','front'], ['Open a new tab', 'cmd+t', 'browser'],
    ['Next tab', 'ctrl+tab', 'front'], ['Previous tab', 'ctrl+shift+tab', 'window:48'],
    ['Go back', 'cmd+[', 'front'], ['Go forward', 'cmd+]', 'front'],
    ['Zoom in', 'cmd+=', 'front'], ['Select the address bar', 'cmd+l', 'front'],
  ]) {
    const f = setup(words);
    assert.match(await f.run(key, target), /^In Aside/);
    assert.deepEqual(f.asks, []);
    assert.equal(f.plans().length, 1);
    await assert.rejects(f.run(key, target));
    assert.equal(f.plans().length, 1);
  }
});

test('an impostor title, unrelated site, unverified window or native app cannot stand in for a site', async () => {
  for (const changes of [
    {url:'https://youtube.com.evil.org/'}, {url:'https://evil.org/youtube.com',title:'YouTube'},
    {url:'https://youtube.com@evil.org/'}, {url:''}, {app:'Finder'}, {app:'Safari Notes'}, {id:0},
  ]) {
    const f = setup('Close out of YouTube', changes);
    assert.match(await f.speak(await f.action()), /active tab|in front/i);
    assert.deepEqual(f.plans(), []);
    await assert.rejects(f.run('cmd+w'));
    assert.deepEqual(f.plans(), []);
  }
});

test('the current-tab command never extends to window shortcuts, extra steps, other apps or other owners', async () => {
  for (const [words, key, opts, win] of [
    ['Close this window', 'cmd+w'], ['Close this tab', 'cmd+shift+w'], ['Next tab', 'cmd+w'],
    ['Close this tab', 'cmd+delete'], ['Close this tab', 'cmd+q'], ['Do not close this tab', 'cmd+w'],
    ['Close this tab', 'cmd+w', {remote:true}], ['Close this tab', 'cmd+w', {owner:false}],
    ['Close this tab', 'cmd+w', {}, {url:'https://example.org/pay'}],
    ['Close this tab', 'cmd+w', {}, {url:'https://example.org/login',title:'Sign in'}],
    ['Close this tab', 'cmd+w', {}, {url:'https://passwords.google.com/'}],
    ['Close this tab', 'cmd+w', {}, {document:'/tmp/fixture'}],
  ]) {
    const f = setup(words, win, opts);
    await assert.rejects(f.run(key));
    assert.deepEqual(f.plans(), []);
  }
  const f = setup('Close this tab');
  await assert.rejects(f.execute({target:'front',steps:[{do:'key',key:'cmd+w'},{do:'key',key:'return'}]}, {}));
  await assert.rejects(f.run('cmd+w', 'Safari'));
  await assert.rejects(f.run('cmd+w', 'window:47'));
  assert.deepEqual(f.plans(), []);
});

test('changed or cancelled tab requests never run against a fresh target', async () => {
  for (const mode of ['changed', 'during dispatch', 'cancelled']) {
    const f = setup('Close out of YouTube', {}, {switched:mode === 'during dispatch'});
    const a = await f.action();
    const ctl = new AbortController();
    if (mode === 'changed') { f.state.browserGuard = 'tab-B'; f.set(); }
    if (mode === 'cancelled') { ctl.abort(); await assert.rejects(f.speak(a, ctl.signal), {name:'AbortError'}); }
    else assert.notEqual(await f.speak(a), a.reply);
    assert.deepEqual(f.plans(), []);
  }
});

test('a stale or cold tab never launches a browser or closes its window', async () => {
  const f = setup('Close YouTube');
  delete f.state.browserGuard;
  f.set();
  assert.match(await f.speak(await f.action()), /active tab/);
  await assert.rejects(f.run('cmd+w', 'Aside'));
  assert.deepEqual(f.plans(), []);
  assert.deepEqual(f.asks, []);
  f.nextTurn();
  f.state.browserGuard = 'tab-A';
  f.set();
  const results = await Promise.allSettled([f.run('cmd+w'), f.run('cmd+w')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.plans().length, 1);
});

test('the native window tool cannot upgrade a tab request to a whole-window close', {skip:process.platform !== 'darwin'}, async () => {
  const f = setup('Close YouTube');
  await assert.rejects(f.manage({do:'force_quit',app:'Aside'}, {}));
  await assert.rejects(f.manage({do:'quit',app:'Aside'}, {}));
  await assert.rejects(f.manage({do:'close',app:'Safari'}, {}));
  assert.deepEqual(f.plans(), []);
  assert.match(await f.manage({do:'close',app:'Aside'}, {}), /^In Aside/);
  assert.equal(f.plans()[0].steps[0].key, 'cmd+w');
  assert.deepEqual(f.asks, []);
});

test('spoken scroll and switching use the same pinned active browser guard', async () => {
  for (const words of ['Next tab', 'Switch to the previous tab', 'Scroll down', 'Scroll to the top']) {
    const f = setup(words);
    const action = await f.action();
    assert.equal(action.browserGuard, 'tab-A');
    assert.equal(await f.speak(action), action.reply);
    assert.equal(f.plans()[0].browserGuard, 'tab-A');
    f.state.browserGuard = 'tab-B';
    f.set();
    f.nextTurn();
    assert.notEqual(await f.speak(action), action.reply);
    assert.equal(f.plans().length, 1);
  }
});

test('correcting an early open verifies owner, original site, destination, abort, identity and single use', async () => {
  const spec = { window:48, app:'Aside', previous:'https://www.youtube.com/', next:'https://www.wikipedia.org/', browserGuard:'tab-A' };
  const words = 'Open Wikipedia';
  const live = new AbortController().signal;
  const call = (f, patch = {}, signal = live) => f.hands('replace-site', JSON.stringify({...spec,...patch}), signal);
  const f = setup(words, {url:spec.previous});
  assert.equal((await call(f)).ok, true);
  await assert.rejects(call(f));
  assert.equal(f.plans().length,1);
  for (const [patch, opts, signal] of [
    [{next:'https://www.wikipedia.org/?test'}], [{next:'https://www.google.com/'}], [{previous:'http://www.youtube.com/'}],
    [{window:45}], [{app:'Safari'}], [{browserGuard:'other'}], [{}, {owner:false}], [{}, {remote:true}],
    [{}, {switched:true}], [{}, {}, AbortSignal.abort()],
  ]) {
    const g = setup(words, {url:spec.previous}, opts);
    await assert.rejects(call(g, patch, signal));
    assert.deepEqual(g.plans(), []);
  }
  const g = setup(words,{url:spec.previous});
  await assert.rejects(g.hands('replace-site', JSON.stringify(spec)));
  assert.deepEqual(g.plans(), []);
});

test('revoking owner status during cursor preparation stops dispatch', async () => {
  const f = setup('Close this tab', {}, {revokeAtDispatch:true});
  await assert.rejects(f.run('cmd+w'));
  assert.deepEqual(f.plans(), []);
  assert.deepEqual(f.asks, []);
});

test('a spoken close reaches the guarded native path once across a partial and final', async () => {
  const { createLiveActions } = await import('../freefall.mjs');
  const f = setup('Close out of YouTube');
  const live = createLiveActions({
    recognize: async () => null, current: () => true, signal: new AbortController().signal,
    home: dir, hands: f.hands,
    execute: (action, words, signal) => f.execute(action.args, {signal, browserGuard:action.browserGuard}),
  });
  await live.feed('Close out of');
  assert.deepEqual(f.plans(), []);
  await live.feed('Close out of YouTube');
  assert.equal(f.plans().length, 1);
  const result = await live.finish('Close out of the YouTube tab.');
  assert.equal(result?.failed, false);
  assert.equal(f.plans().length, 1);
  assert.deepEqual(f.asks, []);
});

test('a named workspace or video never closes an unrelated page on the same host', async () => {
  for (const [words,url] of [
    ['Close Google Docs','https://docs.google.com/spreadsheets/d/example'],
    ['Close Google Docs','https://docs.google.com.evil.test/document/d/example'],
    ['Close Google Docs','https://docs.google.com/documentation'],
    ['Close the video','https://www.youtube.com/feed/subscriptions'],
  ]) {
    const f = setup(words,{url});
    assert.match((await f.action()).error,/match the active tab/);
    assert.deepEqual(f.plans(),[]);
  }
});
