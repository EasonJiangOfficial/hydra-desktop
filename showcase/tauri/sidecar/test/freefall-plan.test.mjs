import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveActions, freefallWorker } from '../freefall.mjs';
import { createFreefallPlanner } from '../freefall-plan.mjs';

const installed = { skip: !process.env.FREEFALL_TEST_HOME, timeout: 7000 };
function fixture(t,{match=true, command='press #2', effect, signedIn=true}={}) {
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME);
  const ctl = new AbortController();
  t.after(() => {ctl.abort();worker.close();});
  const action = Promise.withResolvers();
  const planning = Promise.withResolvers();
  const logs = [], inputs = [], actions = [];
  const stream = async function* ({system,text,signal}) {
    inputs.push({system,text});
    planning.resolve();
    if (inputs.length > 1) {yield 'done "The next page is visible."'; return;}
    yield command.slice(0,2);
    yield command.slice(2) + '\n' + command + '\n';
    await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}));
  };
  let id=0;
  const observe = () => ({
    observe: async () => ({stamp:String(++id),app:'Preview',changed:true,target:'window:42',
      text:id === 1?'Next page':'Previous page',images:[],elementIds:[2],
      controls:[{id:2,label:id === 1?'Next':'Previous',role:'AXButton'}]}),
    matches: async stamp => match && stamp===String(id),
  });
  const plan = createFreefallPlanner({worker,local:{},route: async () => ({chatgptPlan:signedIn}),
    home:'/fixture', allowImages:()=>false, log:(...args)=>logs.push(args),stream,observe});
  const live = createLiveActions({plan,recognize:worker.recognize,signal:ctl.signal,home:'/fixture',
    current:()=>!ctl.signal.aborted, hands:async()=>null,
    execute:async a => {actions.push(a);action.resolve();return effect ?? 'In Preview: Clicked.';}});
  return {live,inputs,actions,ctl,logs,action:action.promise,planning:planning.promise};
}

test('real Brain starts before final, dispatches a complete line without provider EOF and verifies on a fresh frame',installed,async t=>{
  const f = fixture(t);
  await f.live.feed('Click the next button');
  await f.planning;
  assert.equal(f.actions.length,0);
  const result = await f.live.finish('Click the next button.');
  assert.deepEqual(f.logs,[['start',true],['dispatch',false]]);
  assert.equal(f.actions.length,1);
  assert.deepEqual(f.actions[0].args,{target:'window:42',steps:[{do:'click',id:2}]});
  assert.equal(f.inputs.length,2);
  assert.match(f.inputs[1].text,/Previous page/);
  assert.equal(result.reply,'The next page is visible.');
});

test('Freefall immediately focuses a visible control while speech is partial',installed,async t=>{
  const f = fixture(t,{command:'focus #2'});
  await f.live.feed('Click to focus the next control');
  await f.action;
  assert.deepEqual(f.logs.at(-1),['dispatch',true]);
  await f.live.finish('Click to focus the next control');
  assert.equal(f.actions.length,1);
});

test('stale targets, absent subscription, non-action chat and risk never become a speculative click',installed,async t=>{
  for (const [input,options] of [['Click the icon',{match:false}],['Click the icon',{signedIn:false}],
    ['What is the weather',{}],['Click delete all files',{}]]) {
    const f = fixture(t,options);
    await f.live.finish(input);
    assert.equal(f.actions.length,0);
    assert.equal(f.inputs.length,options.match===false?1:0);
  }
});

test('failure after dispatch is a receipt, never a chat replay',installed,async t=>{
  const f = fixture(t,{effect:'Denied.'});
  assert.equal((await f.live.finish('Click the next button')).failed,true);
  assert.equal(f.actions.length,1);
});

test('Stop while the planner is speaking to the adapter prevents dispatch and fallback',installed,async t=>{
  const f = fixture(t);
  await f.live.feed('Click the next button');
  await f.planning;
  f.ctl.abort();
  assert.equal((await f.live.finish('Click the next button')).cancelled,true);
  assert.equal(f.actions.length,0);
});
