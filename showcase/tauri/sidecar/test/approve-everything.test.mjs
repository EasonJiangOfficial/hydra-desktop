// "Approve everything" (the owner's own switches on the web): only what loses nothing goes unasked. A send, a post, deleting, paying, a
// sign-in and a question without its marks still ask. The main path is sidekick's real ask(), the background path a real worker process.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'roamies-everything-')));
Object.assign(process.env, { HOME: tmp, USERPROFILE: tmp, ROAMIES_DATA_DIR: path.join(tmp, 'data'), FAKE_LOG3: path.join(tmp, 'marks.json'), STUB_LOG: path.join(tmp, 'did.log') });
const hands = path.join(tmp, 'hands');
fs.writeFileSync(hands, `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), out = (x) => { console.log(JSON.stringify(x)); process.exit(0); }, w = { id: 1, pid: 10, app: 'Mail', title: 'New Message', bounds: [0, 0, 800, 600] };
if (a[0] === 'locate') out({ ok: true, window: w });
if (a[0] === 'menu') { const p = JSON.parse(a[1]); if (!p.expect) out({ ok: true, needsConfirm: true, label: p.path.at(-1), app: 'Mail', target: { title: 'New Message', selected: [] } }); }
if (a[0] === 'act') { const p = JSON.parse(a[1]), i = p.steps.findIndex((s) => s.do === 'click_text' && !s.confirmed); if (i >= 0) out({ ok: false, needsConfirm: true, step: i, label: p.steps[i].text, why: 'Click "' + p.steps[i].text + '" in Mail?', done: [] }); }
if (['act', 'menu'].includes(a[0])) fs.appendFileSync(process.env.STUB_LOG, a[0] + '\\n');
out({ ok: true, done: a[0] === 'act' ? ['pressed'] : 'chose it', window: w, app: 'Mail', front: '' });
`, { mode: 0o755 });
process.env.ROAMIES_HANDS = hands;
const { approveAllSays, asksLess, checkMcpCall, checkOpen, checkRead, checkWrite, goesUnasked, isYes, maySend } = await import('../safety.mjs');
const { cleanSettings, createSettingsWatch } = await import('../agentsettings.mjs');
const { createTools } = await import('../tools.mjs');
const { createMcpTools } = await import('../mcp.mjs');
const { createVoiceTools } = await import('../voice-tools.mjs');
const { createVoiceFloor } = await import('../voiceturn.mjs');
const { agentsRoot, createAgents } = await import('../agents.mjs');

const source = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const part = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return source.slice(i, j); };
/** sidekick's own ask(), after this answer from the server. Everything it had to ask is said no to. */
function main(settings = { approveEverything: true }, more = {}) {
  const asked = [];
  const env = {
    MAC: true, hydraKey: 'k', hydraRevoked: false, approveAllSays, goesUnasked, isYes, randomUUID, changingPairing: false, pairingLife: new AbortController(), notePairing: () => 'pair', viewGate: { owner: () => null },
    relayAsk: { getStore: () => null }, localRequestPair: { getStore: () => null }, controller: null, localMcpTurn: null, voiceFloor: createVoiceFloor(), agentSettings: { current: cleanSettings({ settings }) },
    oneYesNoAtATime: (fn) => fn, showAsk: async (o) => { asked.push(o.placeholder.split('\n')[0]); return null; }, stepAsks() {}, logLine() {}, busy: false, ...more,
  };
  const { ask } = runInNewContext([part('const approveEverything =', 'const previewFile ='), part('let askSeq =', '// While the orb lives'), '({ ask })'].join('\n'), env);
  return { ask, asked, env };
}
const SAID = { said: 'Send it to Anna and post it.', read: [] }; // also when they named who gets it
const YESNO = { placeholder: 'Go?', choices: ['Allow', "Don't allow"], always: true };
/** A connected app's call, through the real tool: was it done, was it asked? */
async function call(m, tool, args = {}, annotations = {}) {
  let done = false;
  const mcp = { has: () => true, tool: async () => ({ annotations, execute: async () => { done = true; return 'ok'; } }), importable: () => ({}) };
  const use = createMcpTools({ mcp, ask: m.ask, isYes, userName: 'Test', checkCall: checkMcpCall }).find((t) => t.name === 'use_connection');
  await use.execute({ server: 'mail', tool, args: JSON.stringify(args) }, SAID).catch(() => {});
  return { done, asked: m.asked.length > 0 };
}
/** A press in an app, or a menu item, through the real tools and a pretend helper. */
async function act(m, how) {
  fs.writeFileSync(process.env.STUB_LOG, '');
  const { tools } = createTools({ allowActions: () => true, ui() {}, openUrl: async () => {}, onCommitments: async () => {}, showList: async () => {}, fmtWhen: String, commitmentsText: () => '', userName: 'Test', workdir: tmp, ask: m.ask });
  const tool = (name) => tools.find((t) => t.name === name), front = { window: 1, id: 1, app: 'Mail', title: 'New Message' }, screen = { front, windows: [front] };
  const voice = createVoiceTools({ tool, hands: async (kind, arg) => JSON.parse(String((await import('node:child_process')).execFileSync(hands, [kind, arg]))), look: async () => screen, latest: () => screen, show: () => ({}), allowed: () => true, hydra: { state: () => ({}), apply() {} },
    confirm: async (question, ctx, kind) => isYes(await m.ask({ placeholder: question, choices: ['Allow', "Don't allow"], always: true, ...kind }, ctx?.signal)) });
  const said = await how((name) => voice.find((t) => t.name === name) ?? tool(name)).then(String, (e) => e.message);
  return { done: fs.readFileSync(process.env.STUB_LOG, 'utf8') !== '', asked: m.asked.length > 0, said };
}
const press = (text) => (T) => T('act_in_app').execute({ target: 'Mail', steps: [{ do: 'click_text', text }] }, SAID), menu = (...at) => (T) => T('menu').execute({ path: at }, SAID);
const unasked = { done: true, asked: false }, waits = { done: false, asked: true }, brief = ({ done, asked }) => ({ done, asked });

test('the main path: a send and a post ask, also when they named who gets it', async () => {
  for (const name of ['send_message', 'reply_to_thread', 'publish_post', 'post_tweet', 'dispatch_note', 'create_comment']) for (const hints of [{}, { destructiveHint: false }, { readOnlyHint: true, destructiveHint: false }])
    if (name !== 'dispatch_note' || !hints.readOnlyHint) assert.deepEqual(await call(main(), name, {}, hints), waits, `${name} ${JSON.stringify(hints)}`);
  for (const how of [press('Send'), press('Post'), menu('Message', 'Send')]) { const r = await act(main(), how); assert.deepEqual(brief(r), waits, r.said); }
});
test('steps that may send what is there', () => {
  const type = (text) => ({ do: 'type', text }), key = (k) => ({ do: 'key', key: k });
  for (const steps of [[type('hello'), key('return')], [key('enter')], [key('shift+return')], [key('space')], [type('hello\n')], [{ do: 'click_at', x: 1, y: 1 }], [{ do: 'click', id: 4 }], [{ do: 'click_text', text: 'Senden' }], undefined]) assert.ok(maySend(steps), JSON.stringify(steps));
  for (const steps of [[type('hello')], [key('down')], [{ do: 'scroll', direction: 'down' }], [{ do: 'click_text', text: 'Weather' }]]) assert.ok(!maySend(steps), JSON.stringify(steps));
});
test('no answer of the server lets a send through', async () => {
  for (const settings of [{ approveEverything: true }, { approveEverything: true, sendUnasked: true, sends: true }]) for (const deletion of [true, false]) assert.equal(isYes(await main(settings).ask({ ...YESNO, deletion, sends: true })), false);
  const { askAsApproval } = await import('../relay.mjs'), sent = [];
  await askAsApproval(async (x) => { sent.push(x); return 'declined'; })({ ...YESNO, deletion: false, sends: true });
  assert.deepEqual([sent[0].deletion, sent[0].danger], [true, true], 'the server hears it as one that always asks');
});
test('the main path: a deletion asks', async () => {
  for (const name of ['delete_message', 'trash_thread', 'delete_post', 'send_and_delete', 'update_event', 'mystery']) assert.deepEqual(await call(main(), name), waits, name);
  assert.deepEqual(await call(main(), 'send_message', {}, { destructiveHint: true }), waits, 'the server says it destroys');
  for (const how of [press('Delete'), menu('Edit', 'Delete')]) { const r = await act(main(), how); assert.deepEqual(brief(r), waits, r.said); }
});
test('the main path: paying asks', async () => {
  for (const name of ['send_payment', 'pay_invoice', 'buy_item']) assert.deepEqual(await call(main(), name, { amount: 20 }), waits, name);
  assert.equal(isYes(await main().ask({ ...YESNO, deletion: false, sends: true, pay: true })), false);
});
test('the main path: a sign-in asks', async () => {
  for (const mark of [{ secret: true }, { hard: 'credential' }, { hard: true }]) assert.equal(isYes(await main().ask({ ...YESNO, deletion: false, sends: true, ...mark })), false);
});
test('the main path: a question without its marks asks, and one that says it loses nothing does not', async () => {
  assert.equal(isYes(await main().ask(YESNO)), false);
  assert.equal(isYes(await main().ask({ ...YESNO, deletion: false })), true);
});
test('the main path: no field, the old switch, no pairing or a removed one: everything asks', async () => {
  for (const m of [main({}), main({ approveAll: true, approve_all: true }), main({ approveEverything: 'true' }), main(undefined, { hydraKey: null }), main(undefined, { hydraRevoked: true })]) assert.deepEqual(await call(m, 'send_message'), waits);
  const m = main();
  assert.equal(isYes(await m.ask({ ...YESNO, deletion: false })), true);
  m.env.hydraRevoked = true;
  assert.equal(isYes(await m.ask({ ...YESNO, deletion: false })), false, 'taken away while it runs');
});

const KINDS = {
  nothing_lost: { deletion: false, sends: false, hard: false }, send: { deletion: true, sends: true, hard: false }, post: { deletion: true, sends: true, hard: false },
  delete: { deletion: true, sends: false, hard: false }, pay: { deletion: false, sends: true, hard: true }, secret: { deletion: false, sends: false, hard: true },
  unmarked: {}, 'no deletion mark': { hard: false }, 'no hard mark': { deletion: false },
};
/** The background path: which of these waited for the person, who says no. */
async function background(on) {
  process.env.FAKE_ASKS = JSON.stringify(KINDS);
  const waited = [], end = Promise.withResolvers();
  const agents = createAgents({
    fork, root: agentsRoot(), userName: 'Test', home: tmp, runner: fileURLToPath(new URL('./fakerunner-marks.mjs', import.meta.url)), safety: { checkRead, checkWrite, checkOpen }, log() {},
    config: { approveEverything: on, model: async () => ({ provider: 'anthropic', model: 'fake', route: 'api' }), creds: async () => ({}), allowActions: () => true, image: () => null, open: async () => {}, reveal: async () => {} },
    ui: ({ e }) => { if (e?.type === 'ask') { waited.push(e.agent.ask.question); setTimeout(() => agents.answer(e.agent.id, false), 5); } if (['done', 'fail', 'gone'].includes(e?.type)) end.resolve(e); },
  });
  await agents.start({ type: 'maker', title: 'Asks', brief: 'Ask.' });
  assert.equal((await end.promise).type, 'done');
  agents.stopAll();
  const got = JSON.parse(fs.readFileSync(process.env.FAKE_LOG3, 'utf8'));
  assert.deepEqual(Object.keys(got).filter((k) => got[k] !== true), waited, 'the no reached the worker');
  return waited;
}
test('the background path: only what loses nothing goes unasked; with it off, all wait', async () => {
  assert.deepEqual(await background(() => true), Object.keys(KINDS).filter((k) => k !== 'nothing_lost'));
  for (const off of [() => false, undefined]) assert.deepEqual(await background(off), Object.keys(KINDS));
});
test('the voice and an agent never press the switch itself', async () => {
  for (const label of ['Send without asking', 'Post without  asking', 'Approve everything (including deletions) — this session']) {
    assert.ok(asksLess(label));
    for (const how of [press(label), menu('Hydra', label), (T) => T('menu_bar').execute({ open: 'Hydra', press: [label] }, {})]) {
      const r = await act(main(), how);
      assert.ok(!r.done && /only the person/.test(r.said), `${label}: ${r.said}`);
    }
  }
  for (const label of ['Send', 'Approve', 'Ask me first']) assert.ok(!asksLess(label), label);
});
test('writing over a file goes unasked while the old one is kept, and asks when it can\'t be', async () => {
  const m = main(), { tools } = createTools({ allowActions: () => true, ui() {}, openUrl: async () => {}, onCommitments: async () => {}, showList: async () => {}, fmtWhen: String, commitmentsText: () => '', userName: 'Test', workdir: tmp, own: tmp, ask: m.ask });
  const write = tools.find((t) => t.name === 'write_file'), file = path.join(tmp, 'page.html'), big = path.join(tmp, 'big.txt');
  await write.execute({ path: file, content: 'one' }, {});
  await write.execute({ path: file, content: 'two' }, {});
  assert.deepEqual([fs.readFileSync(file, 'utf8'), m.asked], ['two', []]);
  const { listBin } = await import('../store.mjs');
  assert.ok(JSON.stringify(await listBin()).includes('page.html'), 'it can be put back');
  fs.writeFileSync(big, Buffer.alloc(26 << 20));
  await assert.rejects(write.execute({ path: big, content: 'x' }, {}), /said no/);
  assert.deepEqual([m.asked.length, fs.statSync(big).size], [1, 26 << 20]);
});
test('what can be money or a deletion asks', async () => {
  for (const name of ['rm_post', 'post_close_account', 'send_bitcoin', 'send_invoice', 'send_and_empty', 'unpublish_post']) assert.deepEqual(await call(main(), name, { sats: 50000 }), waits, name);
});
test('the website stops answering: everything asks again until it says yes again', async () => {
  const good = (on) => ({ ok: true, status: 200, headers: new Headers({ 'x-hydra-settings-only': '1' }), json: async () => ({ settings: { model: 'claude-opus-5-5', effortLive: 'low', effortRoutine: 'medium', approveEverything: on } }) });
  for (const [name, answer] of Object.entries({ 500: async () => ({ ok: false, status: 500, headers: new Headers() }), 401: async () => ({ ok: false, status: 401, headers: new Headers() }), offline: async () => { throw new Error('offline'); }, 'no JSON': async () => ({ ...good(true), json: async () => { throw new SyntaxError('x'); } }), null: async () => ({ ...good(true), json: async () => null }) })) {
    let next = async () => good(true);
    const watch = createSettingsWatch({ api: { req: () => next() }, setTimer: () => null, clearTimer() {} });
    await watch.refresh({ fresh: true });
    assert.equal(watch.current.approveEverything, true);
    next = answer;
    await watch.refresh({ fresh: true });
    assert.equal(watch.current.approveEverything, false, name);
    assert.equal(watch.current.model, 'claude-opus-5-5', 'the rest stays');
    next = async () => good(true);
    await watch.refresh({ fresh: true });
    assert.equal(watch.current.approveEverything, true, name);
  }
});
test('"Approve all" is a plain button in other apps', () => {
  for (const win of [{ app: 'Xcode', title: 'Review' }, { app: 'Safari', title: 'Pull request', url: 'https://github.com/a/b' }]) assert.ok(!asksLess('Approve all', win));
  for (const win of [undefined, { app: 'Hydra' }, { app: 'Safari', title: 'Settings - Hydra', url: 'https://hydra-olive-one.vercel.app/settings' }, { app: 'Safari', title: 'x' }]) assert.ok(asksLess('Approve all', win));
  assert.ok(asksLess('Send without asking', { app: 'Xcode' }));
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
