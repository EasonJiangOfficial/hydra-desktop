import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { showTool } from '../hydramcp.mjs';
import { actionEvents, voiceAction, launchTargets, browserCommand } from '../voice-launch.mjs';

const noHands = () => assert.fail('Hydra navigation should not inspect the Mac');

const pages = [
  ['Dashboard', '/'], ['Planning', '/planning'], ['Money', '/money'], ['Transactions', '/money/transactions'],
  ['Budgets', '/money/budgets'], ['Accounts', '/money/accounts'], ['Taxes', '/money/taxes'],
  ['File return', '/money/taxes/file-return'], ['Content', '/content'], ['UGC', '/content'],
  ['Personal brand', '/content/brand'], ['Settings', '/settings'], ['Routines', '/routines'],
  ['Entertainment', '/entertainment'], ['Movies', '/entertainment/movies'], ['TV', '/entertainment/tv'],
  ['Anime', '/entertainment/anime'], ['My List', '/entertainment/list'], ['Discover', '/entertainment/discover'],
  ['Entertainment search', '/entertainment/search'], ['Fitness', '/fitness'], ['Eat', '/fitness/eat'],
  ['Progress', '/fitness/progress'], ['Exercises', '/fitness/progress/exercises'], ['Activity', '/activity'],
  ['Development', '/development/agents'], ['Agents', '/development/agents'], ['Bugs', '/development/bugs'],
  ['Decisions', '/development/decisions'], ['Config', '/development/config'], ['Notes', '/notes'],
];

test('paired voice navigation routes static pages through the actual Hydra window tool', async () => {
  const sent = [];
  const tool = showTool({ onUi: action => { sent.push(action); } });
  for (const [label, href] of pages) {
    const words = 'Navigate to the ' + label + ' section of Hydra';
    const action = await voiceAction(words, noHands, true);
    assert.equal(action?.name, 'hydra_show', words);
    const events = [];
    for await (const event of actionEvents(action, tool.execute, new AbortController().signal)) events.push(event);
    assert.equal(events.at(-1).text, action.reply);
    assert.deepEqual(sent.pop(), { kind:'navigate', href });
    assert.equal(await voiceAction(words, noHands, false), null, words);
  }
});

test('partial, final and spoken variations resolve to the same typed destination', async () => {
  for (const [href, ...variants] of [
    ['/entertainment', 'Navigate to the entertainment', 'Navigate to the Entertainment section',
      'Navigate to the Entertainment section of Hydra', 'Hey Hydra, can you just take me to Entertainment for me, please?',
      'Go ahead and open up the entertainment app inside Hydra.', 'Pull up Hydra’s entertainment page'],
    ['/entertainment/movies', 'Show me movies', 'Go to the movies tab in Entertainment', 'Switch to Entertainment Movies'],
    ['/money/transactions', 'Bring up my transactions in Hydra', 'Go to the transactions screen under Money'],
    ['/content/brand', 'I want you to go to my personal brand', 'Open the Brand tab in Content'],
  ]) {
    for (const words of variants) {
      const action = await voiceAction(words, noHands, true);
      assert.deepEqual([action?.name, action?.args], ['hydra_show',{kind:'navigate',href}], words);
    }
  }
  assert.equal(launchTargets('Switch to YouTube'), null);
  assert.deepEqual(launchTargets('Open Notes'), ['Notes']);
  for (const words of ['Bring up YouTube', 'Please navigate me to YouTube', 'Could you take me back to YouTube?']) {
    assert.deepEqual(launchTargets(words), ['https://www.youtube.com/'], words);
  }
  assert.equal(await voiceAction('Open Notes', noHands, true), null);
});

test('ambiguous, negative and injected speech never becomes a local page or tab action', async () => {
  for (const words of ['Do not navigate to Entertainment', 'Open Money and send', 'Show me the Computer page in Hydra',
    'Open /money?tab=test', 'Go to Movies in Money', 'Navigate to Entertainment\n', 'Close out', 'Close out of', 'Close out of You', 'Close all the tabs',
    'Do not close out of YouTube', 'Close out of YouTube and open Google', 'Close out of YouTube\u202e',
    'Close out of YouTube\n', 'Close out of YouTube or Netflix', 'Close out of YouTube, wait', 'Close out of the']) {
    assert.equal(browserCommand(words), null, words);
    assert.equal(await voiceAction(words, noHands, true), null, words);
  }
});

const checkout = process.env.HYDRA_WEB_CHECKOUT;
const revision = process.env.HYDRA_WEB_RELAY_COMMIT;
test('voice navigation matches the pinned Web app map', {skip:!checkout && !revision}, () => {
  assert.match(revision, /^[0-9a-f]{40}$/);
  const routes = execFileSync('git', ['-C', checkout, 'cat-file', 'blob', revision + ':src/lib/app-map/routes.ts'], {encoding:'utf8'});
  for (const [, href] of pages) assert.ok(routes.includes('route("' + href + '",'), href);
});

test('navigation starts on the partial and the longer final consumes the same window receipt', async () => {
  const { createLiveActions } = await import('../freefall.mjs');
  const shown = [];
  const tool = showTool({ onUi: action => { shown.push(action); } });
  const live = createLiveActions({
    recognize: async () => null, current: () => true, signal: new AbortController().signal,
    home: '/fixture', hands: noHands, execute: action => tool.execute(action.args),
  });
  await live.feed('Navigate to the entertainment');
  assert.deepEqual(shown, [{kind:'navigate',href:'/entertainment'}]);
  await live.feed('Navigate to the entertainment section');
  const result = await live.finish('Navigate to the entertainment section of Hydra.');
  assert.equal(result?.failed, false);
  assert.equal(shown.length, 1);
});
