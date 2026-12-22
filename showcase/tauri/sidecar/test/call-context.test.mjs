import test from 'node:test';
import assert from 'node:assert/strict';
import { callContext } from '../call-context.mjs';
import { createFreefallPlanner } from '../freefall-plan.mjs';
import { createLiveActions } from '../freefall.mjs';

test('only the heard part of a cut answer follows the caller, never across providers or pairings', () => {
  const session = callContext();
  const ctl = new AbortController();
  const ctx = session.bind('one',ctl.signal,'openai','model');
  ctx.record('Question','Part one. Part two.',7);
  session.interrupt(6,'');
  assert.match(ctx.read(),/Part two/);
  session.interrupt(7,'Part one.');
  assert.deepEqual(JSON.parse(ctx.read()),[{question:'Question',reply:'Part one.',interrupted:true}]);
  ctx.record('Question two','Unheard.',8);
  session.interrupt(8,'');
  assert.doesNotMatch(ctx.read(),/Unheard/);
  const next = session.bind('one',ctl.signal,'anthropic','model');
  assert.equal(next.read(),'');
  ctx.record('late','late');
  assert.equal(ctx.read(),'');
  next.record('Short','Answer');
  ctl.abort();
  assert.equal(next.read(),'');
  assert.equal(session.bind('one',ctl.signal,'openai','model'),undefined);
});

function conversation(answer) {
  const ctl = new AbortController();
  const calls = [], logs = [];
  const began = Promise.withResolvers();
  const plan = createFreefallPlanner({
    worker:{decide:async()=>({addressed:false})},dialogue:{read:()=>''},
    route:async()=>({provider:'openai',model:'fixture',chatgptPlan:true,credsFor:async()=>null}),
    observe:()=>{throw new Error('unexpected window access');},
    stream:async function* (req) {
      calls.push(req);
      began.resolve();
      yield await answer(JSON.parse(req.text).text);
    },
    log:(...args)=>logs.push(args),
  });
  const live = createLiveActions({plan,recognize:async()=>null,signal:ctl.signal,home:'/fixture',
    current:()=>!ctl.signal.aborted,hands:async()=>null,execute:assert.fail});
  return {live,calls,ctl,began:began.promise,logs};
}

test('a question starts early, plays only after final and uses no screen or full agent',async()=>{
  const f = conversation(()=> 'reply Paris.\n');
  await f.live.feed('What is the capital of France');
  await f.began;
  assert.deepEqual(f.logs,[['conversation',true]]);
  assert.deepEqual(await f.live.finish('What is the capital of France?'),{reply:'Paris.',failed:false});
  assert.equal(f.calls.length,1);
});

test('a revised question cancels stale speech and makes at most one speculative request',async()=>{
  const f = conversation(text => text.endsWith('Italy') ? 'reply Rome.' : new Promise(()=>{}));
  await f.live.feed('What is the capital of France');
  await f.began;
  await f.live.feed('What is the capital of France or');
  await f.live.feed('What is the capital of France or maybe');
  assert.ok(f.calls[0].signal.aborted);
  assert.equal((await f.live.finish('What is the capital of Italy')).reply,'Rome.');
  assert.equal(f.calls.length,2);
});

test('stop cancels stalled voice, and a reply that cannot be used hands the words to the full agent',async()=>{
  const f = conversation(()=>new Promise(()=>{}));
  const pending=f.live.finish('What is the weather');
  await f.began;
  f.ctl.abort();
  assert.deepEqual(await pending,{cancelled:true});
  const failure=conversation(()=> 'invalid');
  assert.equal(await failure.live.finish('How do I bake bread'),null);
  assert.deepEqual(failure.logs.at(-1),['handoff',false,'format']);
  const help=conversation(()=> 'screen');
  assert.match((await help.live.finish('How do I open a folder')).reply,/explanation/);
  const tools=conversation(()=> 'tools');
  assert.equal(await tools.live.finish('What is the weather'),null);
  assert.deepEqual(tools.logs.at(-1),['tools',false]);
});

test('a spoken addition can include an unanswered question, a correction cannot resurrect it',()=>{
  const call = callContext();
  const signal = new AbortController().signal;
  const take = () => call.bind('one',signal,'openai','model');
  take().begin('What is the capital of Italy?');
  const next=take();
  assert.match(next.read('Also what about Spain?'), /Italy/);
  assert.equal(next.read('Actually just Spain'),'');
  next.begin('Also what about Spain?');
  next.record('Also what about Spain?', 'Madrid.');
  assert.doesNotMatch(take().read('And Paris?'),/Italy/);
  call.clear();
  assert.equal(next.read('Also Spain?'),'');
});

test('the call forgets the turn that held half a card, and an unfinished one', () => {
  const session = callContext(), ctx = session.bind('one', new AbortController().signal, 'openai', 'model');
  ctx.record('it starts with 4242 4242', 'Go on.');
  ctx.record('What time is it', 'Noon.');
  session.forget(['it starts with 4242 4242']);
  assert.deepEqual(JSON.parse(ctx.read()).map((turn) => turn.question), ['What time is it']);
  ctx.begin('then 4242');
  session.forget(['then 4242']);
  assert.doesNotMatch(session.bind('one', new AbortController().signal, 'openai', 'model')?.read('and more') ?? '', /4242/);
});
