import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRemoteView } from '../remoteview.mjs';
import { createViewGate } from '../viewgate.mjs';
import { fakeApi, fakeClock, fakeHelper, fakePeer, flush, SESSION } from './fakeremote.mjs';

async function open(t) {
  const clock = fakeClock(), api = fakeApi(), peer = fakePeer();
  const helper = fakeHelper({ auto: false });
  const view = createRemoteView({
    api, clock, gate: createViewGate({ clock }), home: '/Users/fixture', macName: 'Fixture', enabled: () => true,
    probe: async () => ({ screen: true, ax: true }), spawnHelper: () => helper,
    makePeer: async () => peer, peerOk: async () => true,
  });
  t.after(async () => { view.stop(); await flush(); });
  view.start();
  await flush();
  api.offer({ ...SESSION, iceServers: [] });
  await flush();
  peer.open();
  peer.phone({ t: 'hello', v: 1, w: 390, h: 844, dpr: 3 });
  await flush();
  return { clock, helper, peer };
}

const focus = (gen, fields = {}) => ({
  ev: 'captureFocus', gen, pid: 100, role: 'AXTextField', label: 'Password', secure: false, secureInput: false,
  rect: [120, 160, 320, 24], ...fields,
});

test('the current same-window focus stamp owns shield and input decisions', async (t) => {
  const { clock, helper, peer } = await open(t);
  const layout = helper.last('shields').gen;
  assert.equal(helper.last('shields').focusGen, undefined, 'a legacy helper still receives shields');

  helper.emit(focus(2, { secureInput: true }));
  const shown = helper.last('shields');
  assert.equal(shown.gen, layout);
  assert.equal(shown.focusGen, 2);
  assert.deepEqual(shown.rects, [[120, 160, 320, 24]], 'secure keystrokes do not hide displayed plaintext');

  const point = ([x, y]) => ({ x: x / 1000, y: y / 800 });
  peer.phone({ t: 'move', n: 1, ...point([160, 170]) });
  await flush();
  assert.deepEqual(peer.of('refused').at(-1), { t: 'refused', n: 1, why: 'secret' });

  helper.emit({ ev: 'focus', role: 'AXTextField', label: 'Subject', secure: false, secureInput: false });
  assert.deepEqual(helper.last('shields'), shown, 'the input/UX focus read does not replace capture focus');
  helper.emit(focus(1, { label: 'Older ordinary field' }));
  helper.emit(focus(3, { rect: [120, null, 320, 24] }));
  helper.emit(focus(3, { role: undefined }));
  assert.deepEqual(helper.last('shields'), shown, 'obsolete or malformed evidence cannot earn an acknowledgement');

  helper.emit(focus(4, { rect: undefined }));
  const unreadable = helper.last('shields');
  assert.equal(unreadable.focusGen, 4);
  assert.deepEqual(unreadable.rects[0], [0, 0, 1000, 800], 'plaintext without a usable geometry blacks the display');

  helper.emit(focus(5, { label: 'Subject', subrole: 'AXCustomSecureInput' }));
  assert.deepEqual(helper.last('shields').rects[0], [120, 160, 320, 24], 'an app-defined secure subrole remains redacted');
  helper.emit(focus(6, { label: 'Subject' }));
  await clock.advance(600);
  assert.deepEqual(helper.last('shields'), { cmd: 'shields', gen: layout, rects: [], exclude: [], focusRectIndependent: true, focusGen: 6 });
  peer.phone({ t: 'move', n: 2, ...point([160, 170]) });
  await flush();
  assert.equal(helper.last('input').focusGen, 6, 'each eventual input carries the authoritative decision stamp');
});

test('only a readable ordinary focus earns a rect-independent policy decision', async (t) => {
  const { helper } = await open(t);
  helper.emit(focus(1, { label: 'Subject' }));
  assert.equal(helper.last('shields').focusRectIndependent, true);
  helper.emit(focus(2, { label: 'Password' }));
  assert.equal(helper.last('shields').focusRectIndependent, undefined);
  assert.deepEqual(helper.last('shields').rects[0], [120, 160, 320, 24]);
  helper.emit(focus(3, { label: 'Subject', secureInput: true }));
  assert.equal(helper.last('shields').focusRectIndependent, undefined);
  helper.emit(focus(4, { label: 'Subject', rect: undefined }));
  assert.equal(helper.last('shields').focusRectIndependent, undefined);
  helper.emit(focus(5, { label: '' }));
  assert.equal(helper.last('shields').focusRectIndependent, undefined);
  helper.emit(focus(6, { label: 'Subject', subrole: 'AXCustomSecureInput' }));
  assert.equal(helper.last('shields').focusRectIndependent, undefined);
  helper.emit(focus(7, { label: 'Subject' }));
  helper.emit({ ev: 'windows', gen: 1, list: [
    { id: 8, pid: 100, app: '1Password', bundle: 'com.1password.1password', title: 'Vault', bounds: [10, 15, 100, 100], front: true },
  ] });
  assert.equal(helper.last('shields').focusRectIndependent, undefined, 'a protected owner cannot attest an ordinary relocation');
  helper.emit({ ev: 'windows', gen: 2, list: [] });
  assert.equal(helper.last('shields').focusRectIndependent, true);
});
