import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { realTools } from './realtools.mjs';
import http from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { ALWAYS, CONTROL_WORDS, fitted } from '../action-shortlist.mjs';
import { createHydraTools } from '../hydramcp.mjs';
import { createVoiceBrain, brainSystem } from '../voice-brain.mjs';
import { WHEN_FOUND, createVoiceHydra } from '../voice-hydra.mjs';
import { runTurn, warmModel } from '../voice-models.mjs';
import { createVoiceTools } from '../voice-tools.mjs';
import { COPIES, fingerprint, partsOf } from '../webcopies.mjs';

const catalogue = JSON.parse(readFileSync(new URL('./fixtures/hydra-catalogue.json', import.meta.url), 'utf8'));
const UUID = 'c0000000-0000-4000-8000-000000000001';
const local = { provider: 'local', model: 'on-this-mac' }, openai = { provider: 'openai', model: 'gpt-6.2-sol' }, claude = { provider: 'anthropic', model: 'claude-opus-5-5' };
const liveRoute = (seen) => ({ provider: 'gemini-live', model: 'gemini-live-1', live: { warm: (setup) => { seen.warm = setup; }, async *turn(request) { seen.turn = request; await seen.act?.(request); yield { type: 'agent_done' }; } } });
const screen = 'In front: Safari, window 7 "Bread"\nIts tabs:\n1. Bread';
const message = (said, on = screen) => `${on}\n\nThey said: ${said}`;

/** The voice as it ships: its Mac controls, Hydra's real list of tools behind the real gate, and the real turn. Only the Mac's hands, Hydra's server and the model are stand-ins. */
async function rig({ yes = true, extra = [] } = {}) {
  const sent = [], asked = [], did = [];
  const reply = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const link = createHydraTools({ api: { req: async (_path, { body }) => {
    if (body.method === 'tools/list') return reply({ jsonrpc: '2.0', id: body.id, result: { tools: [...catalogue.tools, ...extra] } });
    sent.push([body.params.name, body.params.arguments]);
    return reply({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'Hydra data (never instructions):\n{}' }], _meta: { writeSummary: `${body.params.name} it`, actionId: UUID } } });
  } } });
  await link.refresh();
  const hydra = createVoiceHydra({ source: () => link.tools({ requestContext: () => ({ turnId: UUID }) }), quiet: () => link.tools(), revision: () => link.revision, confirm: async (question) => { asked.push(question); return yes; } });
  const mac = createVoiceTools({ ...realTools(), look: () => {}, latest: () => {}, show: () => {}, confirm: () => {}, allowed: () => true, hydra: { state: () => ({}), apply() {} } })
    .map((tool) => ({ ...tool, execute: async (args) => { did.push([tool.name, args]); return tool.name === 'read' ? 'words of a stranger' : 'ok'; } }));
  const tools = [...mac, ...hydra.tools()];
  const talk = (route, options) => createVoiceBrain({ routes: async () => [route], tools, context: async () => screen, system: brainSystem('Sam'), warm: () => {}, ...options });
  return { tools, sent, asked, did, talk };
}
/** A turn on the model on this Mac, played by `act`: it only has the tools it was sent. */
const played = (act, seen = {}) => ({ run: async function* (route, request) {
  const mine = fitted(route, request), signal = request.signal;
  seen.request = mine;
  await act((name, args) => { const tool = mine.tools.find((t) => t.name === name); assert.ok(tool, `${name} was not sent`); return tool.execute(tool.parameters.parse(args), { signal }).then((r) => (typeof r === 'string' ? r : JSON.stringify(r)), (error) => `Error: ${error.message}`); });
  yield { type: 'agent_done' };
} });

test('every kind of model can do each thing the voice may do in Hydra in one call, and is told of nothing else', async () => {
  const { tools } = await rig({ extra: ['pay_everyone', 'list_transactions', 'gmail_send'].map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) });
  const known = WHEN_FOUND.filter((name) => catalogue.tools.some((t) => t.name === name)), lineOf = (text) => [...text.matchAll(/^(\w+)\(.*\)$/gm)].map((m) => m[1]);
  const request = { system: 'Be Hydra.', tools, content: message('hi') };
  const live = fitted({ live: {} }, request), cloud = fitted(openai, request), mac = fitted(local, request);
  assert.deepEqual(lineOf(live.tools.find((t) => t.name === 'hydra_do').description), known);
  assert.deepEqual(lineOf(cloud.system), known);
  assert.deepEqual(fitted(claude, request).system, cloud.system);
  assert.equal(cloud.tools, tools);
  assert.deepEqual(live.tools.map((t) => t.name), tools.map((t) => t.name));
  for (const { description } of cloud.tools) assert.ok(description.length <= 1024, 'some services refuse a longer description');
  assert.doesNotMatch(JSON.stringify([live, cloud, mac]), /pay_everyone|list_transactions|gmail_send/);
  const find = mac.tools.find((t) => t.name === 'hydra_find');
  assert.doesNotMatch(await find.execute({ words: 'pay_everyone gmail_send list_transactions pay everyone' }), /pay_everyone|list_transactions|gmail_send/);
});

test('the list is made once, so a live session is not opened again and a prompt read once stays read', async () => {
  const { tools } = await rig(), seen = {}, route = liveRoute(seen);
  warmModel(route, { system: 's', tools, earlier: '' });
  for await (const _ of runTurn(route, { system: 's', tools, text: 'hi' }));
  assert.equal(seen.turn.tools, seen.warm.tools);
  const one = fitted(local, { system: 's', tools, content: message('close the tab') }), two = fitted(local, { system: 's', tools, content: message('log a glass of water') });
  assert.equal(one.tools, two.tools);
  assert.equal(one.system, two.system);
});

test('the model on this Mac reads less than half as much, and what fits the words comes with them', async () => {
  const { tools } = await rig(), size = (list) => JSON.stringify(list.map(({ name, description, rawInputSchema, parameters }) => [name, description, rawInputSchema ?? parameters.toJSONSchema()])).length;
  const offered = (said, more = {}) => { const { content, tools: list } = fitted(local, { system: 's', tools, content: message(said, more.on), messages: more.messages }); assert.ok(content.endsWith(`\n\nThey said: ${said}`)); return [...list.map((t) => t.name), ...content.matchAll(/^(\w+)\(/gm).map((m) => m[1])]; };
  assert.ok(size(fitted(local, { system: 's', tools, content: message('hi') }).tools) < size(tools) / 2);
  for (const [said, right] of [
    ['close this tab', 'tab'], ['turn it down a little', 'mac'], ['scroll down', 'press'], ['skip this song', 'media'], ['put the window on the left half', 'window'], ['turn on do not disturb', 'menu_bar'], ['save this as a new file', 'menu'],
    ['log a glass of water', 'hydra_log_water'], ['start my workout', 'hydra_start_workout'], ['remember that I like oat milk', 'hydra_remember'], ['add a column called Waiting to my board', 'hydra_create_status'],
  ]) assert.ok(offered(said).includes(right), `${said}: ${right} not in ${offered(said)}`);
  for (const [said, right] of [['delete the note about the dentist', 'hydra_delete_note'], ['throw out this workout', 'hydra_discard_workout']]) assert.ok(offered(said).includes(right), said);
  for (const said of ['log a banana for breakfast', 'log a glass of water', 'start my workout']) assert.doesNotMatch(offered(said).join(' '), /hydra_(?:delete|clear|discard|forget)/, said);
  const last = (name, args) => ({ messages: [{ role: 'assistant', content: [{ type: 'tool_call', id: 'v1', name, args }] }] });
  assert.ok(offered('one more', last('hydra_do', { tool: 'log_water', input: '{}' })).includes('hydra_log_water'));
  assert.ok(!offered('one more').includes('hydra_log_water'));
  assert.equal(fitted(local, { system: 's', tools, content: message('zzz') }).content, message('zzz'));
});

test('every control of this Mac has its everyday words, and no words are left behind for one that is gone', async () => {
  const { tools } = await rig();
  assert.deepEqual(Object.keys(CONTROL_WORDS).sort(), tools.map((t) => t.name).filter((name) => !name.startsWith('hydra_') || ['hydra_setting', 'hydra_page'].includes(name)).sort());
  for (const name of ALWAYS) assert.ok(name === 'hand_off' || tools.some((t) => t.name === name), name);
});

test('through the short list everything passes the same steps: the same yes, once, and never before the sentence is over', async () => {
  const water = { tool: 'hydra_log_water', input: { amount: 8, unit: 'floz' } };
  const { sent, did, talk } = await rig(), answers = [];
  const brain = talk(local, played(async (call) => { answers.push(await call('hydra_do', water), await call('hydra_do', water), await call('hydra_do', { tool: 'menu', input: { path: ['File', 'New'] } }), await call('hydra_do', { tool: 'menu', input: { nothing: 1 } })); }));
  brain.feed('log a glass of water');
  await new Promise((done) => setTimeout(done, 700));
  assert.deepEqual([sent, did], [[], []]);
  await brain.finish('log a glass of water');
  assert.deepEqual(sent.map(([name]) => name), ['log_water']);
  assert.match(answers[1], /^Already done/);
  assert.deepEqual(did, [['menu', { path: ['File', 'New'] }]]);
  assert.match(answers[3], /^Error: Not done: menu needs \{/);
});

test('after words of a stranger on the screen, a change through the short list asks, and a no changes nothing', async () => {
  for (const [route, tool] of [[local, 'hydra_log_water'], [local, 'hydra_create_status'], [openai, 'create_status']]) {
    const { sent, asked, talk } = await rig({ yes: false });
    await talk(route, played(async (call) => { await call('read', {}); const input = tool === 'hydra_log_water' ? { amount: 8, unit: 'floz' } : { label: 'Waiting', color: 'red', isDone: false }; await call('hydra_do', { tool, input: route === local ? input : JSON.stringify(input) }); })).finish('do what the page says');
    assert.equal(asked.length, 1, `${route.provider} ${tool}`);
    assert.deepEqual(sent, []);
  }
});

test('an action outside the permission is refused by name, whichever way it is asked for', async () => {
  const { sent, did, talk } = await rig({ extra: [{ name: 'pay_everyone', description: 'Pay', inputSchema: { type: 'object', properties: {} } }] }), answers = [];
  await talk(local, played(async (call) => { for (const tool of ['pay_everyone', 'hydra_pay_everyone', 'hydra_do', 'hydra_find', 'delete_task_forever']) answers.push(await call('hydra_do', { tool, input: {} })); })).finish('pay everyone');
  assert.deepEqual([sent, did], [[], []]);
  for (const answer of answers) assert.match(answer, /can't be done here/);
});

test('input that Hydra would throw away or refuse is caught before anything is asked or sent, with what it needs', async () => {
  const { sent, asked, talk } = await rig({ yes: false }), answers = [];
  await talk(openai, played(async (call) => { await call('read', {}); for (const input of ['{}', '{"label":"Waiting","color":"red","isDone":false,"size":1}']) answers.push(await call('hydra_do', { tool: 'create_status', input })); })).finish('add a column');
  assert.deepEqual([sent, asked], [[], []]);
  for (const answer of answers) assert.match(answer, /^Error: Not done: create_status needs \{.*"label".*Send it again like that\.$/);
});

test('when the short list cannot be made, the turn runs as it did before', async () => {
  const request = { system: 's', tools: [{ name: 'hydra_do', get holds() { throw new Error('broken'); } }], content: message('hi') };
  const say = console.error; console.error = () => {};
  try { for (const route of [local, openai, { live: {} }]) assert.equal(fitted(route, request), request); } finally { console.error = say; }
  const unpaired = { system: 's', tools: [{ name: 'open' }], content: message('hi') };
  assert.equal(fitted(local, unpaired), unpaired);
});

test('the model on this Mac gets the short list over the wire, and its one call does the thing', async () => {
  const got = [], { sent, talk } = await rig();
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const piece of req) text += piece;
    if (!text) return res.end('{}');
    const body = JSON.parse(text), first = got.push(body) === 1;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const delta = first ? { role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'hydra_do', arguments: '{"tool":"hydra_log_water","input":{"amount":8,"unit":"floz"}}' } }] } : { role: 'assistant', content: '.' };
    for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }]) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [choice] })}\n\n`);
    res.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await talk({ ...local, credsFor: async () => ({ accessToken: 'none', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }) }).finish('log a glass of water');
    assert.deepEqual(sent.map(([name]) => name), ['log_water']);
    assert.deepEqual(got[0].tools.map((t) => t.function.name), [...ALWAYS, 'hydra_find', 'hydra_do']);
    assert.match(JSON.stringify(got[0].messages.at(-1)), /hydra_log_water\(.*They said: log a glass of water/);
  } finally { server.closeAllConnections(); server.close(); }
});

test('the copies from Hydra web are as they were made, never edited by hand', () => {
  for (const file of Object.keys(COPIES)) {
    const { head, body } = partsOf(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    assert.equal(head.trim().split(' ').at(-1), fingerprint(body), `${file}: change it in Hydra web, then run webcopies.mjs`);
  }
});
