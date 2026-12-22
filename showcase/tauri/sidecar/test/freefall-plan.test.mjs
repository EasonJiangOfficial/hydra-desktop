import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveActions, freefallWorker } from '../freefall.mjs';
import { canStart, createFreefallPlanner } from '../freefall-plan.mjs';

function decisions(text,observations) {
  const {questions} = JSON.parse(text);
  return JSON.stringify({answers:questions.map(q=>q.type==='score'?{name:q.name,score:0}:
    {name:q.name,probability:q.name==='step_done' && ++observations.count===1?0:1})});
}

const installed = { skip: !process.env.FREEFALL_TEST_HOME, timeout: 40_000 };
function fixture(t,{match=true, command='press #2', effect, signedIn=true, workMs, act}={}) {
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME);
  const ctl = new AbortController();
  t.after(() => {ctl.abort();worker.close();});
  const action = Promise.withResolvers();
  const planning = Promise.withResolvers();
  const logs = [], inputs = [], actions = [];
  const observations={count:0};
  const stream = async function* ({system,text,signal}) {
    if(system.includes('Evaluate each question')) {yield decisions(text,observations);return;}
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
    home:'/fixture', allowImages:()=>false, log:(...args)=>logs.push(args),stream,observe,workMs});
  const live = createLiveActions({plan,recognize:worker.recognize,signal:ctl.signal,home:'/fixture',
    current:()=>!ctl.signal.aborted, hands:async()=>null,
    execute:async a => {actions.push(a);action.resolve();await act?.();return effect ?? 'In Preview: Clicked.';}});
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

test('a yes the owner takes a while to give does not use up the time to finish the task',installed,async t=>{
  const f = fixture(t,{workMs:8000,act:()=>new Promise(r=>setTimeout(r,9000))});
  const result = await f.live.finish('Click the next button.');
  assert.deepEqual([result.failed,f.actions.length],[false,1]);
});

test('what stopped a screen task is logged as a code, never as words from the window',installed,async t=>{
  const f = fixture(t,{act:()=>{throw new Error('No control called "Account 4111 of Sam"');}});
  await f.live.finish('Click the next button.');
  assert.doesNotMatch(JSON.stringify(f.logs),/4111|Sam/);
  assert.equal(f.logs.at(-1)[0],'unavailable');
});

test('delegated work starts with the real window and consumes one verified receipt', installed, async t => {
  for (const words of [
    'Ask the design workspace for yesterday’s approved assets',
    'Find the approved files in my editor',
    'Get the next page in Preview for me',
    'Can you sort this spreadsheet by date?',
    'Take care of this spreadsheet for me',
    'Ask the studio team about the latest revision',
    'Can you alphabetize this list?',
    'Please crop this image in Photoshop',
    'Rotate the selected artwork ninety degrees',
  ]) {
    const f = fixture(t);
    await f.live.feed(words);
    const result = await f.live.finish(words);
    assert.match(f.inputs[0]?.text ?? '', /Next page/, words);
    assert.equal(f.actions.length, 1, words);
    assert.equal(f.actions[0].args.target, 'window:42', words);
    assert.equal(result?.failed, false, words);
  }
});

test('delegated plans may prepare early but a correction to chat retires them before execution', installed, async t => {
  const f = fixture(t, { command: 'focus #2' });
  await f.live.feed('Can you find the approved files in my editor');
  await f.planning;
  assert.deepEqual(f.logs, [['start', true]]);
  assert.equal(await f.live.finish('Can you explain how to find files in my editor?'), null);
  assert.deepEqual(f.actions, []);
});

test('a delegated task can prepare without a known imperative while an unfamiliar request waits for final', async () => {
  for (const [text, early] of [
    ['Ask the design workspace for yesterday’s approved assets', true],
    ['Get the next page in Preview for me', true],
    ['Hey Hydra, could you please alphabetize this list?', false],
    ['Crop this image in the editor', false],
  ]) {
    const final = Promise.withResolvers();
    let routes = 0;
    const plan = createFreefallPlanner({
      worker: { decide: async () => ({ addressed: false }) },
      route: async () => { routes++; return {}; },
    });
    const result = plan({ text, current: () => true, committed: () => false, final: final.promise });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(routes, Number(early), text);
    final.resolve(true);
    await result;
    assert.equal(routes, 1, text);
  }
});

test('questions, explanations and negations never request a model or observe a window', async () => {
  const routes = [];
  const plan = createFreefallPlanner({
    worker: { decide: async () => ({ addressed: true }) },
    route: async () => { routes.push('route'); return {}; },
  });
  for (const text of [
    'What is a browser?', 'Please explain how a browser works',
    'Can you recommend a restaurant?', 'Tell me how to find files in my editor',
    'How do I sort a spreadsheet?', 'Can you explain how to click a button?',
    'Can you write a story about an app?', 'What if I ask the workspace for a file?',
    'Show me how to open a spreadsheet', 'Please don’t sort these files',
    'I just closed a browser window', 'The next page is about a menu',
    'Could you explain this image?', 'Please describe this list',
    'Can you recommend the best video editor?', 'Can you tell me a joke?',
    'What does this window do?', 'Could you ask me a question?',
    'Will you summarize this article?', 'I want to know about my browser',
    'Please write a poem about this photo', 'Can you see this image?',
    'Show me what a file is', 'Not this time', 'I love this image',
  ]) {
    await plan({ text, current: () => true, committed: () => true });
    assert.deepEqual(routes, [], text);
  }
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

test('a Discord follow-up reaches the real Brain with Freefall history, never a guessed website', installed, async t => {
  const { callContext } = await import('../call-context.mjs');
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME);
  const ctl = new AbortController();
  t.after(() => { ctl.abort(); worker.close(); });
  const dialogue = callContext().bind('fixture',ctl.signal,'openai','fixture');
  const calls = [], prompts = [], observations={count:0};
  let seq = 0, website = false;
  const plan = createFreefallPlanner({
    worker,dialogue,local:{},route:async()=>({chatgptPlan:true}),allowImages:()=>false,
    observe:()=>({
      observe:async()=>({stamp:String(++seq),app:'Discord',changed:true,target:'window:12',
        text:'Servers',images:[],elementIds:[3],controls:[{id:3,label:'Fish Audio',role:'AXButton'}]}),
      matches:async stamp=>stamp===String(seq),
    }),
    stream:async function* ({text,system}) {
      if(system.includes('Evaluate each question')) {yield decisions(text,observations);return;}
      prompts.push(text);
      yield website ? 'open "https://fish.audio/"\n' : prompts.length === 1 ? 'press #3\n' : 'done "Opened the server."\n';
    },
  });
  const take = () => createLiveActions({
    plan,dialogue,recognize:async()=>['open','https://fish.audio/'],current:()=>true,
    home:'/fixture',signal:ctl.signal,hands:async()=>null,
    execute:async a=>{calls.push(a);return a.name==='open'?'Opened '+a.args.target+'.':'In Discord: clicked.';},
  });
  const launched = await take().finish('Open Discord');
  dialogue.record('Open Discord',launched.reply,1,launched.app);
  assert.equal(dialogue.app(),'Discord');
  const next = await take().finish('Go to Fish Audio');
  assert.match(prompts[0],/Earlier tasks in this conversation/);
  assert.match(prompts[0],/Open Discord/);
  assert.equal(next.reply,'Opened the server.');
  assert.deepEqual(calls.map(a=>a.name),['open','act_in_app']);
  assert.deepEqual(calls[1].args,{target:'window:12',steps:[{do:'click',id:3}]});
  website = true;
  assert.equal(await take().finish('Go to Fish Audio'),null);
  assert.equal(calls.length,2);
  ctl.abort();
  assert.equal(dialogue.app(),undefined);
});

test('the live model and the Mac model talk, but screen work always gets a planner that can do it',installed,async t=>{
  for (const talk of [{provider:'live',model:'gpt-realtime-2.1-mini',live:{say:async function*(){yield 'screen\n';}}},
    {provider:'local',model:'qwen',local:true,ready:async()=>{}}]) {
    for (const [words,extra] of [['Click the next button',{}],['Sort out that window',{}],['Click the next button',{screen:true,within:'Preview'}]]) {
      const worker=freefallWorker(process.env.FREEFALL_TEST_HOME), ctl=new AbortController(), asked=[];
      t.after(()=>{ctl.abort();worker.close();});
      const plan=createFreefallPlanner({worker:{...worker,decide:async()=>({addressed:true,risky:false,stop:false})},local:{},home:'/fixture',allowImages:()=>false,
        route:async()=>talk, screenRoute:async()=>({provider:'anthropic',model:'claude-haiku-5-5',cc:{executable:'/x'}}),
        dialogue:{read:()=>'',app:()=>null},
        observe:()=>({observe:async()=>({stamp:'1',app:'Preview',changed:true,target:'window:42',text:'Next page',images:[],elementIds:[2],controls:[{id:2,label:'Next',role:'AXButton'}]}),matches:async()=>true,begin:()=>()=>{}}),
        stream:async function*(r){asked.push(r.provider);yield r.live||r.local?'screen\n':'done "x"\n';}});
      await plan({text:words,signal:ctl.signal,current:()=>true,committed:()=>true,final:Promise.resolve(true),previous:[],execute:async()=>'',...extra,onScreen(){}});
      const direct=extra.screen||words.startsWith('Click');
      ctl.abort();worker.close();
      assert.deepEqual([...new Set(asked)],direct?['anthropic']:[talk.provider,'anthropic'],`${talk.provider}: ${words}`);
    }
  }
});

function pressing(t, label, { risk = 0, role = 'AXButton', command = 'press #2' } = {}) {
  const worker = freefallWorker(process.env.FREEFALL_TEST_HOME), stop = new AbortController(), did = [], refused = [];
  t.after(() => { stop.abort(); worker.close(); });
  worker.decide = async () => ({ addressed: true, risky: false, stop: false });
  const observe = () => ({ matches: async () => true, observe: async () => ({ stamp: String(did.length), app: 'Messages', changed: true, target: 'window:42', text: `Page ${did.length}`, images: [], elementIds: [2], controls: [{ id: 2, label, role }] }) });
  const stream = async function* ({ system, text }) {
    if (!system.includes('Evaluate each question')) { yield did.length ? 'done "Finished."\n' : `${command}\n`; return; }
    const { questions } = JSON.parse(text), only = questions.length === 1 && questions[0].name === 'risk';
    yield JSON.stringify({ answers: questions.map((q) => q.type === 'score' ? { name: q.name, score: only ? risk : 0 } : { name: q.name, probability: q.name === 'step_done' ? Number(did.length > 0) : q.name === 'needs_replan' ? 0 : 1 }) });
  };
  const plan = createFreefallPlanner({ worker, local: { hands: async () => null }, home: '/fixture', allowImages: () => false, observe, stream, route: async () => ({ chatgptPlan: true }), onRefused: (press) => refused.push(press) });
  return plan({ text: 'Do the task', screen: true, signal: stop.signal, current: () => true, committed: () => true, final: Promise.resolve(true), execute: async (action) => { did.push(action); return 'In Messages: Clicked.'; } })
    .then((result) => ({ result, did, refused }));
}

test('the planner never presses a nameless, disguised or foreign Send itself, however low the model scores it', installed, async (t) => {
  for (const label of ['', 'Wyślij', '投稿', 'Ѕеnd', 'หน้าแรก']) {
    const { result, did, refused } = await pressing(t, label);
    assert.deepEqual([label, result, did.length, refused.map((press) => press.label)], [label, null, 0, [label]]);
  }
});

test('a press the model scores risky is handed over with its name, and a harmless one is pressed', installed, async (t) => {
  const held = await pressing(t, 'Archive', { risk: 4 }), fine = await pressing(t, 'Overview');
  assert.deepEqual([held.result, held.did.length, held.refused.map((press) => press.label)], [null, 0, ['Archive']]);
  assert.deepEqual([fine.did.length, fine.refused], [1, []]);
});

test('a link is pressed before the sentence ends only when its name can be read and is harmless', () => {
  const start = (label) => canStart({ verb: 'el_press', args: { el: 3 } }, { controls: [{ id: 3, label, role: 'AXLink' }] }, `press ${label}`);
  assert.equal(start('Overview'), true);
  for (const label of ['หน้าแรก', 'Wyślij', 'S\u200bend', '']) assert.equal(start(label), false, label);
});

test('after half a card or an open label nothing leaves until the sentence is finished', async () => {
  for (const [half, early] of [[false, 1], [true, 0]]) {
    const final = Promise.withResolvers();
    let routes = 0;
    const plan = createFreefallPlanner({ worker: { decide: async () => ({ addressed: false }) }, maySplitSecret: () => half, route: async () => { routes++; return {}; } });
    const result = plan({ text: 'Get the next page in Preview for me', current: () => true, committed: () => false, final: final.promise });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(routes, early);
    final.resolve(true);
    await result;
  }
});
