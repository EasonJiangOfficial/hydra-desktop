import test from 'node:test';
import assert from 'node:assert/strict';
import { launchTargets, launchEvents, resolveLaunch, prepareLaunch, voiceAction, actionEvents } from '../voice-launch.mjs';

test('only complete launch requests take the direct route', () => {
  assert.deepEqual(launchTargets('Please open my Finder and my browser.'), ['Finder', 'browser']);
  assert.deepEqual(launchTargets('Can you launch Safari?'), ['Safari']);
  assert.deepEqual(launchTargets('Open the browser and then open Finder'), ['browser', 'Finder']);
  for (const text of ['Open Finder and delete it', 'Open', 'Open Finder or Safari', 'Do not open Finder',
    'Open Finder instead of Safari', 'Open Finder\nopen Safari', 'Open Terminal', 'Open Finder.app', 'Open Finder, no, Safari',
    'Open secrets in Finder', 'Open Finder and Finder', 'Open my browser and go to YouTube or Maps']) {
    assert.equal(launchTargets(text), null, text);
  }
});

test('ordered execution stops at cancellation, rejection, and unexpected results', async () => {
  for (const outcome of ['ok', 'denied', 'failed', 'cancel']) {
    const ctl = new AbortController();
    const calls = [];
    const open = async ({target}, {signal}) => {
      assert.equal(signal, ctl.signal);
      calls.push(target);
      if (outcome === 'cancel') ctl.abort();
      if (outcome === 'denied') throw new Error('Declined');
      return outcome === 'failed' ? 'Unknown.' : 'Opened ' + target + '.';
    };
    const events = [];
    try {
      for await (const e of launchEvents(['Finder','Safari'], open, ctl.signal)) events.push(e);
    } catch (e) { assert.equal(outcome, 'cancel'); assert.equal(e.name, 'AbortError'); }
    assert.deepEqual(calls, outcome === 'ok' ? ['Finder','Safari'] : ['Finder']);
    if (outcome === 'cancel') assert.equal(events.some(e => e.type === 'text_delta'), false);
    else {
      const result = events.find(e => e.type === 'text_delta').text;
      assert.equal(result.includes('Opened Finder and Safari'), outcome === 'ok');
      assert.equal(events.filter(e => e.type === 'tool_call_end' && e.isError).length, outcome === 'ok' ? 0 : 1);
    }
  }
});

test('the default browser comes from the Mac and failures return to normal routing', async () => {
  assert.deepEqual(await resolveLaunch(['Finder', 'browser'], async name => {
    assert.equal(name, 'default-browser');
    return { ok: true, app: 'Aside' };
  }), ['Finder', 'Aside']);
  for (const app of ['Terminal', '/tmp/Safari', null, '']) {
    assert.equal(await resolveLaunch(['browser'], async () => ({ ok: true, app })), null);
  }
  assert.equal(await resolveLaunch(['browser'], async () => { throw new Error('Offline'); }), null);
});

test('partial words only prepare a lookup and revised words cannot launch the old target', async () => {
  const { createEarlyFront } = await import('../voiceturn.mjs');
  const calls = [];
  const make = () => createEarlyFront({ read: async () => '', signals: [],
    prepare: words => resolveLaunch(launchTargets(words), async tool => {
      calls.push(tool);
      return { ok: true, app: 'Safari' };
    }) });
  const early = make();
  early.feed('Open browser');
  assert.deepEqual(calls, ['default-browser']);
  assert.equal(early.take('Open Finder'), null);
  const next = make();
  next.feed('Open browser');
  assert.deepEqual(await next.take('Open browser').prepared, ['Safari']);
  const last = make();
  last.feed('Open browser');
  last.cancel();
  assert.equal(last.take('Open browser'), null);
});

test('spoken destinations use fixed homepages and one confirmed launch', async () => {
  const youtube = 'https://www.youtube.com/';
  for (const words of ['Navigate to YouTube.', 'Open my browser and go to YouTube', 'Hey Hydra, can you please open YouTube for me?',
    'Go to you tube', 'Take me to youtube.com', 'Hydra open up YouTube', 'Pull up YouTube, please.', 'Go to www.youtube.com', 'Open YouTube in my browser']) {
    assert.deepEqual(launchTargets(words), [youtube], words);
  }
  assert.deepEqual(launchTargets('Open Finder and navigate to YouTube'), ['Finder', youtube]);
  assert.deepEqual(launchTargets('Go to Wikipedia'), ['https://www.wikipedia.org/']);
  assert.deepEqual(launchTargets('Hydra, open my Finder and browser please.'), ['Finder','browser']);
  for (const words of ['YouTube', 'Go to YouTube and', 'Open YouTube and post', 'Go to youtube.com.evil.org',
    'Open youtube.com/redirect', 'Please do not open YouTube', 'Go to YouTube instead of Google', 'Go to YouTube\n',
    'Go to Terminal', 'go to my browser and buy', 'Open youtube.com@evil.org', 'Go to YouTube Music', 'open my browser and go to unknown']) {
    assert.equal(launchTargets(words), null, words);
  }
  for (const ok of [true, false]) {
    const events = [];
    for await (const e of launchEvents([youtube], async ({ target }) => ok ? 'Opened ' + target + '.' : 'Denied', new AbortController().signal)) events.push(e);
    assert.equal(events.at(-1).text, ok ? 'Opened YouTube.' : 'I couldn’t confirm that YouTube opened.');
  }
});

test('one local browser can warm up during an active take, never a URL or a late lookup', async () => {
  for (const reason of ['live','taken over','stopped','unknown']) {
    const calls = [], result = Promise.withResolvers(), ctl = new AbortController();
    let current = true;
    const prepare = prepareLaunch({ hands: () => result.promise, current: () => current, home: '/fixture', warm: name => calls.push(name) });
    const both = [prepare('Go to YouTube', ctl.signal), prepare('Open Google', ctl.signal)];
    current = reason !== 'taken over';
    if (reason === 'stopped') ctl.abort();
    result.resolve({ ok: true, app: reason === 'unknown' ? '/tmp/Browser' : 'Safari' });
    await Promise.all(both);
    assert.deepEqual(calls, reason === 'live' ? ['Safari'] : []);
  }
});

test('Mac, browser and Hydra commands select one scoped tool and only speak its receipt', async () => {
  const hands = async () => ({ window: { id: 48, app: 'Safari' } });
  for (const [words, expected, args, result] of [
    ['Open Money', 'hydra_show', {kind:'navigate', href:'/money'}, 'Shown.'],
    ['Show me my transactions in Hydra', 'hydra_show', {kind:'navigate', href:'/money/transactions'}, 'Shown.'],
    ['Switch to Finder', 'manage_app', {do:'switch', app:'Finder'}, 'Done: Finder.'],
    ['Move Safari to the left', 'manage_app', {do:'arrange', layout:'left', app:'Safari'}, 'Done: moved.'],
    ['Minimize this window', 'manage_app', {do:'minimize', window:48}, 'Done: minimized.'],
    ['Next tab', 'act_in_app', {target:'window:48', steps:[{do:'key',key:'ctrl+tab'}]}, 'In Safari: key.'],
    ['Scroll down', 'act_in_app', {target:'window:48',steps:[{do:'scroll',direction:'down',to_end:false}]}, 'In Safari: scroll.'],
  ]) {
    const action = await voiceAction(words, hands, true);
    assert.equal(action?.name, expected, words);
    assert.deepEqual(action.args, args);
    for (const ok of [true,false]) {
      const events = [];
      for await (const e of actionEvents(action, async () => ok ? result : 'No.', new AbortController().signal)) events.push(e);
      assert.equal(events[1].isError,!ok);
      assert.equal(events.at(-1).text === action.reply,ok);
    }
    const ctl = new AbortController();
    const stream = actionEvents(action, async () => assert.fail('aborted'), ctl.signal);
    await stream.next();
    ctl.abort();
    await assert.rejects(stream.next(), { name: 'AbortError' });
  }
  for (const words of ['Click delete', 'quit Finder', 'hide all windows', 'do not scroll down','new tab and type','open settings and log out','go to Money']) {
    assert.equal(await voiceAction(words,hands,false),null);
  }
  assert.equal(await voiceAction('New tab', async () => ({ window: { id: 48, app: 'Terminal' } }), true),null);
  assert.equal(await voiceAction('Scroll up', async () => null,true),null);
});
