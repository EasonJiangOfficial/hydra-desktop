import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveActions } from '../freefall.mjs';
import { createVoiceFloor } from '../voiceturn.mjs';
import { MAC_SCREEN_TOOLS } from '../relayschema.mjs';

const video = {id:28,app:'QuickTime Player',title:'Example.mov',bundle:'com.apple.QuickTimePlayerX',bounds:[-1280,22,920,550]};
function fixture(windows,selected) {
  const calls = [], steps = [];
  const live = createLiveActions({current:()=>true,signal:new AbortController().signal,home:'/fixture',
    recognize:async()=>null, hands:async(kind,arg)=>{
      calls.push(kind);
      if(kind==='windows') return {ok:true,all:true,windows};
      if(kind==='select-tab') return selected;
      return {ok:true,window:{id:29,app:'Finder'}};
    },
    execute:async action=>{
      steps.push(action);
      return action.name==='manage_app'?'Done: closed.':'In Aside: closed tab.';
    }});
  return {live,steps,calls};
}
test('an inactive named app on a second display is targeted by window, never by blind shortcut', async()=>{
  for(const [name,app] of [['quicktime','QuickTime Player'],['quick time player','QuickTime Player'],['Preview','Preview']]){
    const win = {...video,app};
    const f=fixture([win]);
    const words='Close the '+name+' tab';
    await f.live.feed(words);
    const result = await f.live.finish(words+'.');
    assert.equal(result.failed,false);
    assert.deepEqual(f.steps.map(s=>s.args),[{do:'close',window:28}]);
    assert.deepEqual(f.steps[0].voiceWindow,win);
    assert.match(result.reply,/Closed/);
  }
});
test('two matching QuickTime windows or a lookalike cannot stand in for one requested window',async()=>{
  for(const windows of [[video,{...video,id:30}],[{...video,app:'QuickTimer'}],[]]){
    const f=fixture(windows);
    const result=await f.live.finish('Close QuickTime tab');
    assert.equal(result.failed,true);
    assert.equal(f.steps.length,0);
  }
});
test('background browser tabs are selected, checked again and pinned before closing',async()=>{
  for (const [url,expected] of [['https://docs.google.com/document/d/test',1],['https://docs.google.com/spreadsheets/d/test',0]]) {
    const f=fixture([],{ok:true,window:{id:7,app:'Aside',url},browserGuard:'fresh'});
    const result=await f.live.finish('Close Google Docs');
    assert.equal(f.steps.length,expected);
    assert.equal(result.failed,!expected);
    if(expected) {
      assert.equal(f.steps[0].browserGuard,'fresh');
      assert.equal(f.steps[0].args.target,'window:7');
      assert.equal(result.reply,'Closed the tab.');
    }
  }
});
test('the voice fallback has no legacy desktop tools, and typed sessions retain them',()=>{
  const floor = createVoiceFloor();
  const tools = [...MAC_SCREEN_TOOLS,'send_agent','mcp_call','hydra_show','hydra_list_tasks'].map(name=>({name}));
  assert.deepEqual(floor.tools(tools,true),[{name:'hydra_list_tasks'}]);
  assert.deepEqual(floor.tools(tools),tools);
});

test('joined speech follows the last app and still needs exactly one matching window', async()=>{
  const win = {...video,app:'Finder',bundle:'com.apple.finder'};
  for (const [app,words,windows,count] of [
    ['Finder','Closefinder.',[win],1],['QuickTime Player','Closequicktime Player.',[video],1],
    ['Finder','Closefinder.',[win,{...win,id:30}],0],['Finder','Closefinder.',[video],0],
    ['Finder','Closefinder later',[win],0],['Finder','Closefinder\n',[win],0],
    ['Preview','Closefinder.',[win],0],[undefined,'Closefinder.',[win],0],
    ['Safari','Closesafari.',[{...win,app:'Safari'}],0],
  ]) {
    const executed=[];
    const live = createLiveActions({current:()=>true,signal:new AbortController().signal,home:'/fixture',
      dialogue:{app:()=>app},recognize:async()=>null,hands:async()=>({all:true,windows}),
      execute:async (action,command)=>{executed.push([action.args,command]);return 'Done: closed.';}});
    await live.feed(words);
    const result = await live.finish(words);
    assert.equal(executed.length,count,words);
    if (count) {
      assert.deepEqual(executed,[[{do:'close',window:28},'close '+app]]);
      assert.equal(result.failed,false);
    }
  }
});
