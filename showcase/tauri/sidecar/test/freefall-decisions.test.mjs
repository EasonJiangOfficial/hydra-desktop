import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveActions, freefallWorker } from '../freefall.mjs';
import { createFreefallPlanner } from '../freefall-plan.mjs';

const installed = {skip: !process.env.FREEFALL_TEST_HOME, timeout: 40_000};
const snapshot = (stamp, label) => ({stamp,app:'Preview',changed:true,target:'window:42',
  text:label,images:[],elementIds:[2],controls:[{id:2,label,role:'AXLink'}]});

function session(t, {pointed=false,addressed=true,risky=false,malformed=false,stale=false,stop=false,provider='openai'}={}) {
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME);
  const ctl = new AbortController();
  t.after(()=>{ctl.abort();worker.close();});
  const events=[], actions=[], checks=[];
  const nextPlan = Promise.withResolvers();
  const progress=[];
  let screen=snapshot('a','Next'), publish, plans=0;
  if (pointed) {
    screen.elementIds.push(3);
    screen.controls.push({id:3,role:'AXButton',label:'Options'});
    screen.pointer={at:[-410,102],bounds:[-1100,20,950,700],ids:[2,3]};
  }
  const observe=()=>({
    observe:async()=>screen, matches:async stamp=>stamp===screen.stamp,
    begin:fn=>{publish=fn;return ()=>{publish=null;};},
  });
  async function* stream({system,text,signal,model}) {
    if (system.includes('Evaluate each question')) {
      const {questions}=JSON.parse(text);
      checks.push({model,names:questions.map(q=>q.name),text});
      const answers=questions.map(q=>q.type==='choice'?{name:q.name,choice:q.options[0]}:q.type==='score'?{name:q.name,score:risky?4:0}:
        {name:q.name,probability:q.name==='addressed_to_agent'?Number(addressed):1});
      if (questions.some(q=>q.name==='step_done')) {
        events.push('checking');

        await nextPlan.promise;
        if (stop) ctl.abort();
      }
      yield malformed?'{"answers":[]}':JSON.stringify({answers});
      return;
    }
    if(pointed && !plans) events.push(text);
    plans++;
    events.push('planner');
    if (stale && plans===1) {
      screen=snapshot('b','Changed');
      publish(screen);
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return;
    }
    if (actions.length) {
      nextPlan.resolve();
      yield 'press #2\n';
      return;
    }
    yield 'say "Opening the next page."\npress #2\n';
  }
  const plan=createFreefallPlanner({worker,progress:line=>progress.push(line),local:{},home:'/fixture',allowImages:()=>false,observe,stream,
    route:async()=>provider==='openai'?{provider,chatgptPlan:true,model:'gpt-6.2-astra'}:{provider,cc:{},model:'claude-opus-5-5'}});
  const live=createLiveActions({plan,recognize:worker.recognize,signal:ctl.signal,home:'/fixture',
    current:()=>!ctl.signal.aborted,hands:async()=>null,execute:async a=>{
      actions.push([screen.stamp,a.args.target]); screen=snapshot('c','Finished');return 'In Preview: clicked.';
    }});
  return {live,events,actions,checks,progress,ctl};
}
test('Freefall checks completion concurrently and vetoes the speculative second click',installed,async t=>{
  for(const provider of ['openai','anthropic']){
    const f=session(t,{provider});
    const result=await f.live.finish('Click the Next link.');
    assert.equal(result.failed,false);
    assert.deepEqual(f.progress,['Opening the next page.']);
    assert.deepEqual(f.actions,[['a','window:42']]);
    assert.equal(f.events.filter(e=>e==='planner').length,2);
    assert.ok(f.checks.some(c=>c.names.includes('addressed_to_agent')&&c.names.includes('risk')));
    assert.ok(f.checks.some(c=>c.names.includes('step_done')&&c.text.includes('Finished')));
    assert.ok(f.checks.every(c=>c.model===(provider==='openai'?'gpt-6-luna':'claude-haiku-5-5')));
    assert.doesNotMatch(result.reply,/step_done|p=|planner/);
  }
});
test('unaddressed, risky or malformed decisions never authorize execution',installed,async t=>{
  for (const opts of [{addressed:false},{risky:true},{malformed:true}]) {
    const f=session(t,opts);
    const result=await f.live.finish('Click the Next link.');
    assert.equal(result?.failed ?? null,opts.malformed ? null : true);
    assert.deepEqual(f.progress,[]);
    assert.equal(f.actions.length,0);
  }
});
test('Freefall abandons a stale stream and replans from the changed screen',installed,async t=>{
  const f=session(t,{stale:true});
  const result=await f.live.finish('Click the Next link.');
  assert.ok(f.checks.some(c=>c.names.includes('needs_replan')&&c.text.includes('Changed')));
  assert.deepEqual(f.actions,[['b','window:42']]);
  assert.equal(result.failed,false);
});
test('Stop during overlapping verification prevents any later dispatch or reply',installed,async t=>{
  const f=session(t,{stop:true});
  const result=await f.live.finish('Click the Next link.');
  assert.ok(result.cancelled);
  assert.equal(f.actions.length,1);
});

test('a spoken correction supersedes a pending plan and confirms the new target',async()=>{
  const ctl=new AbortController(), began=Promise.withResolvers(), actions=[];
  const live=createLiveActions({
    home:'/fixture', current:()=>true,signal:ctl.signal,recognize:async()=>null,
    plan:async({signal})=>{began.resolve();await new Promise(r=>signal.addEventListener('abort',r,{once:true}));},
    hands:async()=>null,execute:async({args})=>{actions.push(args.target);return 'Opened '+args.target+'.';},
  });
  await live.feed('Click the link');
  await began.promise;
  const result=await live.finish('Actually open Finder instead.');
  assert.deepEqual(actions,['Finder']);
  assert.equal(result.reply,'Switched to Finder instead.');
});

test('Freefall grounds a reference against the pointed window controls on a second display',installed,async t=>{
  const f=session(t,{pointed:true});
  const result=await f.live.finish('Click this link.');
  assert.ok(f.checks.some(c=>c.names.includes('target')&&c.text.includes('Options')));
  assert.match(f.events[0],/User most likely means: .*Next/);
  assert.equal(result.failed,false);
  assert.deepEqual(f.actions,[['a','window:42']]);
});

test('a pending direct action announces itself alongside execution, even when started from a partial',async()=>{
  for(const partial of [false,true]){
    const ctl=new AbortController(), began=Promise.withResolvers(), done=Promise.withResolvers(), events=[];
    const live=createLiveActions({
      home:'/fixture',current:()=>true,signal:ctl.signal,recognize:async()=>null,
      hands:async()=>null,execute:async()=>{events.push('dispatch');began.resolve();await done.promise;return 'Opened Finder.';},
      onPending:name=>events.push(name),
    });
    if(partial){void live.feed('Open Finder');await began.promise;assert.deepEqual(events,['dispatch']);}
    const result=live.finish('Open Finder.');
    await began.promise;
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(events,['dispatch','open']);
    done.resolve();
    assert.equal((await result).reply,'Opened Finder.');
  }
});
