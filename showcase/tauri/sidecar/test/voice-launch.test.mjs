import test from 'node:test';
import assert from 'node:assert/strict';
import { launchTargets, launchEvents, resolveLaunch } from '../voice-launch.mjs';

test('only complete launch requests take the direct route', () => {
  assert.deepEqual(launchTargets('Please open my Finder and my browser.'), ['Finder', 'browser']);
  assert.deepEqual(launchTargets('Can you launch Safari?'), ['Safari']);
  assert.deepEqual(launchTargets('Open the browser and then open Finder'), ['browser', 'Finder']);
  for (const text of ['Open Finder and delete it', 'Open', 'Open Finder or Safari', 'Do not open Finder',
    'Open Finder instead of Safari', 'Open Finder\nopen Safari', 'Open Terminal', 'Open Finder.app', 'Open Finder, no, Safari',
    'Open secrets in Finder', 'Open Finder and Finder', 'Open my browser and go to YouTube']) {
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
