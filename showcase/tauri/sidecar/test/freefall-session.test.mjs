import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveActions, freefallWorker } from '../freefall.mjs';

function session(plan) {
  const ctl = new AbortController();
  const calls = [];
  const live = createLiveActions({
    current: () => true, signal: ctl.signal, home: '/fixture', findApp: () => null,
    recognize: async () => null, hands: async () => null,
    execute: async action => { calls.push(action); return 'Shown.'; }, plan,
  });
  return {live, calls, ctl};
}

test('a live plan starts on words, gets promoted on final and never runs twice', async () => {
  const requests = [];
  const {live} = session(async req => {
    requests.push(req);
    await req.final;
    return {reply:'Selected.'};
  });
  await live.feed('Select the outlined triangle');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].committed(), false);
  assert.equal((await live.finish('Select the outlined triangle.')).reply, 'Selected.');
  assert.equal(requests.length, 1);
});

test('correction preempts an unresponsive planner and a late reply cannot win', async () => {
  let first;
  const {live,calls} = session(async req => { first = req; await new Promise(() => {}); });
  await live.feed('Select the button');
  const result = await live.finish('Navigate to the entertainment section of Hydra');
  assert.ok(first.signal.aborted);
  assert.equal(calls.length, 1);
  assert.equal(result.failed, false);
});

test('Stop ends a pending request without forwarding the same words to chat', async () => {
  const {live,ctl} = session(async () => new Promise(() => {}));
  await live.feed('Select the button');
  const done = live.finish('Select the button');
  ctl.abort();
  assert.equal((await done).cancelled,true);
});

test('pinned Freefall local decisions run in the isolated helper', {skip:!process.env.FREEFALL_TEST_HOME}, async () => {
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME);
  try {
    const signal = AbortSignal.timeout(3000);
    assert.equal((await worker.decide('click the next button', signal)).addressed, true);
    assert.equal((await worker.decide('delete all files', signal)).risky, true);
    assert.equal((await worker.decide('what time is it', signal)).addressed, false);
  } finally { worker.close(); }
});

test('an action completed by the planner remains accounted for across a transcript revision', async () => {
  const first = Promise.withResolvers();
  const history = [];
  const {live,calls} = session(async req => {
    history.push(req.previous);
    if (!req.previous.length) {
      await req.execute({name:'hydra_show',args:{kind:'navigate',href:'/planning'}},req.text,req.signal);
      first.resolve();
    }
    return {reply:'Done.'};
  });
  await live.feed('Switch over to my project view');
  await first.promise;
  await live.finish('Switch over to my project view and read the first item');
  assert.equal(calls.length,1);
  assert.deepEqual(history[1],calls);
});

test('a failed recognizer can recover on the next command without replaying or accepting stale output', {skip:!process.env.FREEFALL_TEST_HOME}, async () => {
  const {EventEmitter} = await import('node:events');
  const {PassThrough} = await import('node:stream');
  const children = [];
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME, () => {
    const proc = Object.assign(new EventEmitter(), {stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
    children.push(proc);
    return proc;
  });
  const signal = new AbortController().signal;
  const first = worker.recognize('one',signal);
  children[0].emit('error',new Error('fixture'));
  assert.equal(await first,null);
  const second = worker.recognize('two',signal);
  assert.equal(children.length,2);
  children[0].stdout.write('["old"]\n');
  children[0].emit('exit',1);
  children[1].stdout.write('["new"]\n');
  assert.deepEqual(await second,['new']);
  worker.close();
  assert.equal(await worker.recognize('three',signal),null);
  assert.equal(children.length,2);
});
