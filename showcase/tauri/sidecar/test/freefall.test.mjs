import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createLiveActions, freefallWorker } from '../freefall.mjs';

function fixture({ recognize = async () => null, guard = true } = {}) {
  const sent = [];
  const ctl = new AbortController();
  let url = 'https://www.youtube.com/';
  const live = createLiveActions({
    recognize, home: '/fixture', signal: ctl.signal, current: () => !ctl.signal.aborted,
    hands: async (kind, json) => {
      if (kind === 'replace-site') {
        const { previous, next } = JSON.parse(json);
        assert.equal(previous, url);
        sent.push(['replace', next]);
        url = next;
        return { ok: true };
      }
      return { ok: true, window: { id: 9, app: 'Safari', url }, browserGuard: guard ? 'guard' : null };
    },
    execute: async ({ name, args }) => {
      sent.push([name, args]);
      if (name === 'open') return 'Opened ' + args.target + '.';
      if (name === 'hydra_show') return 'Shown.';
      return name === 'manage_app' ? 'Done: minimized' : 'In Safari: next';
    },
  });
  return { live, sent, ctl };
}

test('partial speech drives the Mac and Hydra once, before the final arrives', async () => {
  for (const text of ['Open YouTube', 'Open Finder', 'Show Money', 'Minimize this window', 'Next tab', 'Scroll down']) {
    const {live, sent} = fixture();
    await live.feed(text);
    assert.equal(sent.length, 1, text);
    await live.feed(text);
    assert.ok(await live.finish(text + '.'));
    assert.equal(sent.length, 1);
  }
});
test('a corrected destination replaces only the original tab', async () => {
  const { live, sent } = fixture();
  await live.feed('Open YouTube');
  await live.feed('Open YouTube, actually open GitHub instead');
  assert.ok(await live.finish('Open GitHub.'));
  assert.deepEqual(sent.map(a => a[0]), ['open','replace']);
});
test('revised speech, cancellation and unsafe input cannot dispatch stale or destructive work', async () => {
  const wait = Promise.withResolvers();
  const {live, sent, ctl} = fixture({ recognize: () => wait.promise });
  const first = live.feed('Open YouTube');
  ctl.abort();
  wait.resolve(null);
  await first;
  assert.deepEqual(sent, []);
  const other = fixture();
  for (const text of ['Delete that file','Click send','Press cmd+w','Yes','Open Terminal','Open file:///tmp/x','Stop','Open Finder\nOpen Safari']) await other.live.feed(text);
  assert.deepEqual(other.sent, []);
});

test('installed app and web addresses from Freefall go through the same safety checks', async () => {
  for (const [name, expect] of [['https://example.org', 'https://example.org/'], ['Terminal', null], ['https://127.0.0.1', null]]) {
    const {live, sent} = fixture({ recognize: () => ['open', name, [], 0, 0] });
    await live.feed('Open ' + name);
    assert.equal(sent[0]?.[1]?.target ?? null, expect);
  }
});

test('a missing or blocked local runtime never stalls the voice session', async () => {
  const worker = freefallWorker('/missing', () => { throw new Error('unavailable'); });
  assert.equal(await worker.recognize('next tab', new AbortController().signal), null);
  worker.close();
});

test('a named browser close is never repeated by the final or dispatched without a tab stamp', async () => {
  for (const guard of [true, false]) {
    const {live, sent} = fixture({ guard });
    await live.feed('Close YouTube');
    assert.equal(sent.length, Number(guard));
    await live.finish('Close YouTube.');
    assert.equal(sent.length, Number(guard));
  }
});

test('close the active tab uses a fresh tab stamp even without a site name', async () => {
  for (const guard of [true, false]) {
    const {live, sent} = fixture({ guard });
    await live.feed('Close this tab');
    assert.equal(sent.length, Number(guard));
    await live.finish('Close this tab.');
    assert.equal(sent.length, Number(guard));
  }
});

test('a corrected app takes focus during speech without quitting an existing process', async () => {
  const {live, sent} = fixture();
  await live.feed('Open Finder');
  await live.feed('Open Finder, actually Safari');
  assert.deepEqual(sent, [['open', {target: 'Finder'}], ['open', {target: 'Safari'}]]);
  await live.finish('Open Safari.');
  assert.equal(sent.length, 2);
});

test('a newly installed application is discoverable outside the built-in aliases', async () => {
  const sent = [];
  const live = createLiveActions({
    recognize: async () => null, current: () => true, signal: new AbortController().signal,
    home: '/fixture', findApp: name => name === 'Fixture Editor' ? name : null,
    execute: async ({args}) => { sent.push(args.target); return 'Opened ' + args.target + '.'; },
  });
  await live.feed('Switch to Fixture Editor');
  assert.deepEqual(sent, ['Fixture Editor']);
  await live.finish('Switch to Fixture Editor');
  assert.equal(sent.length, 1);
});

test('each file that runs the real Freefall has a home of its own, as Freefall lets one agent act per home', () => {
  const files = readdirSync(new URL('.', import.meta.url)).filter((file) => file.endsWith('.test.mjs'));
  const real = files.filter((file) => /process\.env\.FREEFALL_TEST_HOME/.test(readFileSync(new URL(file, import.meta.url), 'utf8')));
  assert.ok(real.length > 3);
  for (const file of real) assert.match(readFileSync(new URL(file, import.meta.url), 'utf8').match(/^import .*$/m)[0], /^import '\.\/ownhome\.mjs';$/, file);
});
