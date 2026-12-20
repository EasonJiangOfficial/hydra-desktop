import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeHands } from './fakehands.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'drafts-'));
const fake = fakeHands(dir);
const { createTools } = await import('../tools.mjs');
test.after(() => rmSync(dir, {recursive:true, force:true}));

const field = { id:1, label:'Message Studio', role:'text area', bounds:[20,30,410,70], draftGuard:'native-fingerprint' };
const fill = { do:'fill', field:field.label, text:'Please find the café files.' };
function fixture({controls = [field], owner = true, remote = false, revoke = false, response, title = 'Studio'} = {}) {
  const window = { id:83, pid:45, app:'Editor', title, controls };
  fake.clear();
  fake.set({wins:[window], frontPid:45, act:response ?? {ok:true, window, done:['drafted']}});
  const prompts = [];
  const local = createTools({localOwner:()=>owner, allowActions:()=>true, localCommand:()=> 'Draft a request for the files',
    remote:()=>remote, userName:'Owner', ui:e=>{ if (e.on && revoke) owner=false; },
    ask:async q=>{ prompts.push(q); return null; }});
  local.nextTurn();
  const run = (name,args) => local.tools.find(t=>t.name===name).execute(args,{signal:new AbortController().signal});
  return {prompts, read:()=>run('read_window',{target:'front'}),
    act:(...steps)=>run('act_in_app',{target:'front',steps}),
    plans:()=>fake.calls().filter(([cmd])=>cmd==='act').map(([,plan])=>JSON.parse(plan))};
}

test('paired owner drafts by field name or observed control id without approving an overwrite', async () => {
  for (const useId of [false,true]) {
    const f = fixture();
    if (useId) await f.read();
    assert.match(await f.act(useId ? {do:'fill',id:1,text:fill.text} : fill), /drafted/);
    assert.deepEqual(f.prompts,[]);
    assert.deepEqual(f.plans(),[{emptyDraft:true,draftGuard:field.draftGuard,window:83,planApp:'Editor',
      steps:[{do:'fill',id:1,label:field.label,text:fill.text}]}]);
  }
});

test('existing drafts, legacy helpers, ambiguous fields, relays and submit steps retain their protections', async () => {
  for (const [opts,steps] of [
    [{controls:[{...field,value:'unfinished'}]},[fill]], [{controls:[{...field,draftGuard:null}]},[fill]],
    [{controls:[field,{...field,id:2}]},[fill]], [{remote:true},[fill]], [{owner:false},[fill]],
    [{},[fill,{do:'key',key:'return'}]], [{},[{...fill,near:'Other workspace'}]],
    [{},[{...fill,text:''}]], [{},[{...fill,text:'hello\n'}]], [{},[{...fill,text:'hi\u2028send'}]],
    [{},[{...fill,draftGuard:'forged',field:'Unknown'}]],
  ]) {
    const f = fixture(opts);
    await assert.rejects(f.act(...steps));
    assert.equal(f.prompts.length,1);
    assert.deepEqual(f.plans(),[]);
  }
});

test('draft occupancy at dispatch asks once, decline does not run another action', async () => {
  const f = fixture({response:{ok:false,draftNeedsApproval:true,done:[]}});
  await assert.rejects(f.act(fill));
  assert.equal(f.prompts.length,1);
  assert.equal(f.plans().length,1);
  assert.equal(f.plans()[0].emptyDraft,true);
});

test('a changed target, lost owner or uncertain write never retries against another window', async () => {
  for (const opts of [{revoke:true},{response:{ok:false,error:'No matching window'}},
    {response:{ok:false,draftNeedsApproval:true,done:['typed']}}]) {
    const f = fixture(opts);
    await assert.rejects(f.act(fill));
    assert.equal(f.prompts.length,0);
    assert.equal(f.plans().length,opts.revoke ? 0 : 1);
  }
});

test('a later request sees the existing draft and cannot reuse the previous guard to replace it', async () => {
  const f = fixture();
  await f.act(fill);
  const state = fake.get();
  state.wins[0].controls[0].value = fill.text;
  fake.set(state);
  await assert.rejects(f.act({...fill,text:'Another draft'}));
  assert.equal(f.plans().length,1);
  assert.equal(f.prompts.length,1);
});

test('sensitive fields, control characters and money screens never get a blank-draft exception', async () => {
  for (const [label,text] of [['Password','sample'],['Message Studio','one\u007f'],['Message Studio','one\uf728']]) {
    const f = fixture({controls:[{...field,label}]});
    await assert.rejects(f.act({...fill,field:label,text}));
    assert.deepEqual(f.plans(),[]);
  }
  const f = fixture();
  const state = fake.get();
  state.wins[0].app='PayPal';
  fake.set(state);
  await assert.rejects(f.act(fill));
  assert.deepEqual(f.plans(),[]);
});
