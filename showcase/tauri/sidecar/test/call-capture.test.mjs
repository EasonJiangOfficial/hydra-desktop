import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {freefallWorker} from '../freefall.mjs';
import {startCallCapture} from '../freefall-plan.mjs';

test('call capture warms before speech, follows window changes, discards invalid samples and stops', {
  skip: !process.env.FREEFALL_TEST_HOME, timeout: 10000,
}, async t => {
  const life=new AbortController();
  t.after(()=>life.abort());
  let count=0, enabled=true, clock=0;
  const resume=Promise.withResolvers(), received=Promise.withResolvers(), changed=Promise.withResolvers(), lost=Promise.withResolvers();
  const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const feed=startCallCapture({worker:freefallWorker(process.env.FREEFALL_TEST_HOME),signal:life.signal,
    current:()=>enabled, now:()=>clock, observe:()=>({observe:async()=>{
      count++;
      if (count===2) { received.resolve(); await resume.promise; }
      if (count===3) changed.resolve();
      if (count===4) lost.resolve();
      if (count===3) return null;
      return {key:count===1?'first':'second',images:[{data:image}],at:clock};
    }})});
  await received.promise;
  assert.equal(feed('first')?.images[0].data,image);
  assert.equal(feed('second'),undefined);
  clock=251;
  assert.equal(feed('first'),undefined);
  resume.resolve();
  await changed.promise;
  assert.equal(feed('first'),undefined);
  assert.ok(feed('second'));
  await lost.promise;
  assert.equal(feed('second'),undefined);
  enabled=false;
  life.abort();
  assert.equal(feed('second'),undefined);
});
