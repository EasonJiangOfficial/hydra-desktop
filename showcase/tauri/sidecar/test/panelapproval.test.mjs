import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { trackAsk } from '../voiceturn.mjs';

const side = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const part = (from, to) => side.slice(side.indexOf(from), side.indexOf(to, side.indexOf(from)));
function fixture(detached = false) {
  const events = [];
  let expire;
  const env = {
    send: (m) => events.push(m), ui: () => {}, pushWeb: (m) => events.push(m), stripEmotes: (s) => s,
    clearTimeout, setTimeout, TRAY: 'menu bar', MAC: true, orbDetached: () => detached, onboarding: false,
    pending: new Map(), yesNoOpen: new Map(), busy: true, voiceMuted: false, turnVoice: { progress: () => 'mark' },
    askTake: null, askTakeEnd() {}, power: { busy() {} }, syncVoiceApproval() {}, pendingNow() {}, logLine() {},
    keyDoor: { retry: async () => {} }, refreshPanelSettings() {}, ASK_DEADLINE_MS: 60000, trackAsk: (o) => trackAsk({ ...o, setTimer: (fn) => { expire = fn; } }),
  };
  const app = runInNewContext(`
    let askSeq = 0;
    ${part('let replySeq =', '// Hydra\'s voice on the Mac')}
    ${part('const panelAsk =', '// The yes/no asks')}
    ${part('function showAsk(', '// ---------- logins')}
    function ready(m) { if (false) {} ${part("else if (m.type === 'panel_open')", "else if (m.type === 'diagnostics')")} }
    ({ showAsk, ready, trackReply, replyPush })
  `, env);
  const agent = (type, text) => app.trackReply({ kind: 'agent', e: { type, text } });
  agent('start');
  agent('tool');
  const ctl = new AbortController();
  const answer = app.showAsk({ placeholder: 'Open the example report?', choices: ['Allow', "Don't allow"], always: true, pay: true }, ctl.signal);
  const asks = () => events.filter(e => e.type === 'panel' && e.msg.kind === 'ask');
  const caption = () => events.filter(e => e.reply).at(-1).reply;
  return { ...app, env, ctl, answer, agent, asks, caption, expire };
}

for (const how of ['yes', 'no', 'abort', 'timeout', 'voice']) {
  const f = fixture();
  const first = f.asks()[0].msg;
  assert.match(f.caption().text, /Waiting for approval.*menu bar/);
  assert.equal(f.caption().final, false);
  f.ready({ type: 'panel_open' });
  assert.equal(f.asks().length, 1);
  f.ready({ type: 'panel_open', ready: true });
  assert.deepEqual({ ...f.asks()[1].msg }, { ...first, replay: true });
  f.replyPush(false);
  assert.match(f.caption().text, /Waiting for approval/);
  if (how === 'abort') f.ctl.abort();
  else if (how === 'timeout') f.expire();
  else if (how === 'voice') f.env.yesNoOpen.get(first.id).a.answer('yes', 'voice');
  else f.env.pending.get(first.id)(how === 'yes' ? 'yes' : null);
  assert.equal(await f.answer, ['yes', 'voice'].includes(how) ? 'yes' : null);
  assert.equal(f.caption().text, '');
  f.ready({ type: 'panel_open', ready: true });
  assert.equal(f.asks().length, 2);
  f.agent('text', 'Next reply');
  f.agent('done');
  assert.equal(f.caption().text, 'Next reply');
  assert.equal(f.caption().final, true);
}
const overlay = fixture(true);
assert.equal(overlay.caption().text, '');
overlay.ctl.abort();
assert.equal(await overlay.answer, null);

const panel = readFileSync(new URL('../../../panel/panel.js', import.meta.url), 'utf8');
const start = panel.indexOf('window.__panel =');
const handler = panel.slice(start, panel.indexOf('\n  };', start) + 5);
const state = panel.slice(panel.indexOf('let askNow ='), panel.indexOf('function askSheet('));
const ready = panel.slice(panel.indexOf('} else send({ type: \'panel_open\''), panel.indexOf('// The first show:'));
assert.match(ready, /ready: true/);
for (const first of ['ask', 'cancel_ask', null]) {
  const shown = [];
  const ctx = { window: {}, DESKTOP_SETTINGS: false, askSheet: m => shown.push(m.id), closeAsk() {} };
  runInNewContext(state + handler, ctx);
  const deliver = ctx.window.__panel;
  if (first) deliver({ kind: first, id: 'a1' });
  deliver({ kind: 'ask', id: 'a1', replay: true });
  assert.deepEqual(shown, first === 'cancel_ask' ? [] : ['a1'], 'ready replay cannot restore a cancellation or steal focus');
  deliver({ kind: 'ask', id: 'a2' });
  assert.equal(shown.at(-1), 'a2');
}
