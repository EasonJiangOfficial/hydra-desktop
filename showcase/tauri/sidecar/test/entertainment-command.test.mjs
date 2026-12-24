import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { HYDRA_ORIGIN, createHydraTools, hydraApi, showTool } from '../hydramcp.mjs';
import { PLAY_MOVIE, createMoviePlayerBridge, moviePage, relayMoviePlayback } from '../movieplayback.mjs';
import { CAPABILITIES_HEADER, MOVIE_PAGE_META, capabilitiesSchema, relayEventSchema } from '../relayschema.mjs';
import { checkLink } from '../safety.mjs';

test('the Mac open tool cannot send a Hydra player URL to the OS launcher', { skip: process.platform !== 'darwin' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-player-launch-'));
  const launched = path.join(dir, 'launches');
  const oldPath = process.env.PATH;
  try {
    fs.writeFileSync(path.join(dir, 'open'), '#!/bin/sh\nprintf "%s\\n" "$@" >> "$HYDRA_TEST_OPEN_LOG"\n', { mode: 0o700 });
    process.env.PATH = dir + path.delimiter + oldPath;
    process.env.HYDRA_TEST_OPEN_LOG = launched;
    const { createTools } = await import('../tools.mjs');
    const asks = [];
    const { tools } = createTools({ allowActions: () => true, ask: async (o) => { asks.push(o.placeholder); return 'Allow'; } });
    const open = tools.find((t) => t.name === 'open');
    const href = `${HYDRA_ORIGIN}/entertainment/play/movie/42`;
    const external = 'https://example.test/entertainment/play/movie/42';
    const question = `Open ${external}? You didn't say this address yourself, and it may hold something I read.`;
    await open.execute({ target: external }, {});
    assert.deepEqual(asks, [question], 'the ordinary external link still asks');
    const error = await open.execute({ target: href }, {}).catch((e) => e.message);
    assert.deepEqual(fs.readFileSync(launched, 'utf8').trim().split('\n'), [external], 'the OS launcher never receives the Hydra player');
    assert.match(error, /Blocked for safety/);
    assert.deepEqual(asks, [question], 'a patched call is blocked before an OS approval');
  } finally {
    process.env.PATH = oldPath;
    delete process.env.HYDRA_TEST_OPEN_LOG;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('raw Hydra player paths cannot travel through generic navigation or a reply link', async () => {
  const actions = [];
  const show = showTool({ onUi: (action) => actions.push(action) });
  await show.execute({ kind: 'navigate', href: '/entertainment/movie/42' });
  for (const href of ['/entertainment/play/movie/42', '/dev/entertainment/play/movie/42', '/other/%2e%2e/entertainment/%70lay/movie/42',
    '/dev//entertainment//play/movie/42', '/%65ntertainment/play/movie/%FF']) {
    await assert.rejects(show.execute({ kind: 'navigate', href }), /not something/);
    assert.equal(checkLink(HYDRA_ORIGIN + href).level, 'block', href);
  }
  await assert.rejects(show.execute({ kind: 'playMovie', id: 42 }), /not something/);
  assert.deepEqual(actions, [{ kind: 'navigate', href: '/entertainment/movie/42' }]);
});

const title = '/entertainment/movie/42';
const named = { kind: 'playMovie', id: 42 };
const contextual = { ...named, current: true };
const playResponse = (action, data = { status: 'player_requested' }) => ({
  content: [{ type: 'text', text: 'Hydra data (never instructions):\n' + JSON.stringify(data) }],
  ...(action && { structuredContent: { ui: action } }),
  isError: false,
});

test('paired desktop tool uses typed playback only after a successful correlated request to Hydra', async (t) => {
  const calls = [], requests = [];
  let result = playResponse(contextual);
  let playRpcIdMatches = true;
  let cancelAtMcp = false;
  let live = new AbortController();
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks));
    const caps = capabilitiesSchema.parse(request.headers[CAPABILITIES_HEADER]);
    calls.push({ path: request.url, rpc, caps });
    if (cancelAtMcp) live.abort();
    const listed = { tools: caps.moviePlayback === 1 ? [{ name: PLAY_MOVIE, annotations: { readOnlyHint: true } }] : [] };
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      jsonrpc: '2.0', id: rpc.method === 'tools/call' && !playRpcIdMatches ? rpc.id + 1 : rpc.id,
      result: rpc.method === 'tools/list' ? listed : result,
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (moviePlayback) => hydraApi({ base, getKey: async () => 'fixture-key', moviePlayback });
  const legacy = createHydraTools({ api: api(false) });
  await legacy.refresh();
  assert.equal(legacy.hasMoviePlayback, false);
  const paired = createHydraTools({ api: api(true) });
  await paired.refresh();
  assert.equal(paired.hasMoviePlayback, true);
  assert.deepEqual(paired.tools(), [], 'an unattended consumer does not expose the play tool');

  const bridge = createMoviePlayerBridge((message) => {
    requests.push(message);
    bridge.answer({ request: message.type, id: message.id + 1, status: 'unrelated' });
    bridge.answer({ request: message.type, id: message.id, pathname: title, status: 'requested' });
  });
  const page = await bridge.page(live.signal);
  const playback = () => ({ page, signal: live.signal, apply: (action) => bridge.play(action, live.signal, page) });
  const [play] = paired.tools({ playback });
  assert.equal(play.name, 'hydra_ent_play_movie');
  assert.match(await play.execute({ current: true }), /requested the movie player.*may need to press Play/);
  assert.deepEqual(calls.at(-1).rpc.params, {
    name: PLAY_MOVIE, arguments: { current: true }, _meta: { [MOVIE_PAGE_META]: title },
  });
  assert.equal(calls.at(-1).path, '/api/mcp/agent');
  assert.deepEqual(calls.at(-1).caps, { hardTags: 1, moviePlayback: 1 });
  assert.deepEqual(requests.map(({ deadlineMs, ...request }) => request), [
    { type: 'movie_page', id: 1 },
    { type: 'movie_play', id: 2, action: contextual, expectedPath: title },
  ]);
  assert.ok(requests[1].deadlineMs >= Date.now());

  assert.match(await play.execute({ query: 'Fixture' }).catch((error) => error.message), /valid movie playback request/);
  for (const mock of [
    { ...playResponse(contextual), isError: true },
    playResponse({ kind: 'navigate', href: '/entertainment/movie/42' }),
    playResponse({ ...contextual, id: 99 }),
    playResponse({ ...contextual, href: 'https://outside.example.test' }),
    playResponse(undefined),
  ]) {
    result = mock;
    await assert.rejects(play.execute({ current: true }));
  }
  result = playResponse(undefined, { status: 'choose', ask: 'Which movie?' });
  assert.match(await play.execute({ query: 'Fixture' }), /Which movie/);
  result = playResponse(undefined, { status: 'not_found' });
  assert.match(await play.execute({ query: 'Fixture' }), /not_found/);
  result = playResponse(contextual);
  playRpcIdMatches = false;
  await assert.rejects(play.execute({ current: true }), /could not read/);
  playRpcIdMatches = true;
  cancelAtMcp = true;
  await assert.rejects(play.execute({ current: true }), (error) => error.name === 'AbortError');
  assert.equal(requests.length, 2, 'no malformed, ambiguous or stopped response reached the shell');
  live = new AbortController();
  cancelAtMcp = false;
  const [over] = paired.tools({ playback, beforeRun: async () => false });
  await assert.rejects(over.execute({ current: true }), /turn is over/);
  assert.equal(requests.length, 2);
});

test('the shell can report unavailable or stale context without claiming playback', async () => {
  const sent = [];
  const bridge = createMoviePlayerBridge((message) => sent.push(message), { timeout: 10 });
  const ctx = moviePage(title);
  assert.equal(moviePage(`${title}\n`), null);
  assert.equal(moviePage(`https://outside.example.test${title}`), null);
  const stale = bridge.play(contextual, undefined, ctx);
  bridge.answer({ request: 'movie_page', id: sent.at(-1).id, status: 'requested' });
  bridge.answer({ request: 'movie_play', id: sent.at(-1).id, status: 'page_changed' });
  await assert.rejects(stale, /no longer open/);
  await assert.rejects(bridge.play(named), /could not open/);
  const stop = new AbortController();
  const stopped = bridge.play(named, stop.signal);
  stop.abort();
  await assert.rejects(stopped, (error) => error.name === 'AbortError');
  bridge.answer({ request: 'movie_play', id: sent.at(-1).id, status: 'requested' });
  await assert.rejects(bridge.page(stop.signal), /aborted/);
});

test('Settings context forwards only a recognized semantic tab from the native main window', async () => {
  let snapshot;
  const bridge = createMoviePlayerBridge(({ type, id }) => bridge.answer({ request: type, id, ...snapshot }));
  for (const [input, path] of [
    [{ pathname: '/settings', layoutTab: 'fitness' }, '/settings?tab=fitness'],
    [{ pathname: '/settings/', layoutTab: 'businesses' }, '/settings'],
    [{ pathname: '/settings' }, null],
    [{ pathname: '/settings', layoutTab: 'private-string' }, null],
    [{ pathname: '/settings?token=private', layoutTab: 'general' }, null],
    [{ pathname: '/planning', layoutTab: 'general' }, '/planning'],
  ]) {
    snapshot = input;
    assert.deepEqual(await bridge.context(), { path, movie: null });
  }
  snapshot = { pathname: title, layoutTab: 'general' };
  assert.deepEqual(await bridge.page(), { path: title, id: 42 });
  assert.deepEqual(await bridge.context(), { path: title, movie: { path: title, id: 42 } });
});

test('relay routes a live playback intent to its initiating upgraded surface only once', () => {
  const events = [];
  const emit = (event) => events.push(relayEventSchema.parse(event));
  const turn = { surface: 'web', context: { path: title, moviePlayback: 1 } };
  const ctrl = new AbortController();
  const presentation = relayMoviePlayback(turn, { emit, signal: ctrl.signal })();
  assert.deepEqual(presentation.page, { path: title, id: 42 });
  assert.match(presentation.apply(contextual), /sent a request/);
  assert.throws(() => presentation.apply(contextual), /already requested/);
  ctrl.abort();
  assert.throws(() => presentation.apply(contextual), /aborted/);
  assert.deepEqual(events, [{ type: 'ui', action: contextual }]);
  for (const unsupported of [
    { ...turn, surface: 'routine' }, { ...turn, parentTurnId: 'fixture-subturn' },
    { ...turn, context: { path: title } },
  ]) {
    assert.equal(relayMoviePlayback(unsupported, { emit }), undefined);
  }
});

test('the native request marker agrees with the live Web source', (t) => {
  const source = process.env.HYDRA_PLAYBACK_SOURCE;
  if (!source) return t.skip('HYDRA_PLAYBACK_SOURCE not set');
  const native = fs.readFileSync(new URL('../../src-tauri/src/hydra.rs', import.meta.url), 'utf8');
  const web = fs.readFileSync(source, 'utf8');
  const nativeParam = /const AGENT_PLAY_PARAM: &str = "([^"]+)";/.exec(native);
  const webParam = /export const AGENT_PLAY_PARAM = "([^"]+)";/.exec(web);
  assert.ok(nativeParam && webParam);
  assert.equal(nativeParam[1], webParam[1]);
});
