import assert from 'node:assert/strict';
import test from 'node:test';
import { agentTalk, readWith } from '../agenttalk.mjs';

const job = (over) => ({ id: 'a1', sub: 'scout', title: 'Prices', state: 'done', started: 1, told: false, dir: '/Users/me/x', brief: 'private brief', ...over });
test('an agent’s conversation is what it was asked and what it said, oldest first', () => {
  const talk = agentTalk('scout', [job({ id: 'a2', started: 9, state: 'working', step: 'Reading', request: 'find the price' }), job({ result: { outcome: 'It is 9.', report: 'Long', files: [{ name: 'a.md', rel: 'files/a.md' }] } }), job({ id: 'b', sub: 'writer' })]);
  assert.deepEqual(talk.jobs, [
    { id: 'a1', state: 'done', at: 1, unread: true, asked: 'Prices', step: null, question: null, said: 'It is 9.', report: 'Long', needs: null, files: ['a.md'] },
    { id: 'a2', state: 'working', at: 9, unread: true, asked: 'find the price', step: 'Reading', question: null, said: null, report: null, needs: null, files: [] },
  ]);
  assert.ok(!JSON.stringify(talk).includes('/Users/') && !JSON.stringify(talk).includes('brief'));
});
test('work with no specialist is Hydra’s; an unknown agent has no conversation; a stopped one says why', () => {
  assert.equal(agentTalk('hydra', [job({ sub: undefined })]).jobs.length, 1);
  assert.equal(agentTalk('nobody', [job()]), null);
  assert.equal(agentTalk('scout', [job({ state: 'stopped', reason: 'You stopped it' })]).jobs[0].said, 'You stopped it');
});
test('opening it reads what is finished, and a question stays', () => {
  assert.deepEqual(readWith('scout', [job(), job({ id: 'w', state: 'waiting', ask: { question: 'May I?' } }), job({ id: 't', told: true }), job({ id: 'o', sub: 'writer' })]), ['a1']);
});
