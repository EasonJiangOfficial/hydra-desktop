import { strict as assert } from 'node:assert';
import { ClaudeCodeAgent, toSdkUserContent } from '../claudecode.mjs';
import { agentEvents } from '../agentstream.mjs';

const data = Buffer.from('%PDF-1.4 synthetic payload').toString('base64');
assert.deepEqual(toSdkUserContent([{ type: 'document', mediaType: 'application/pdf', data }]), [
  { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } },
]);

import { createBrainTurn } from '../brain-server.mjs';
import { hydraApi } from '../hydramcp.mjs';
import { capabilitiesSchema, CAPABILITIES_HEADER } from '../relayschema.mjs';
import { turnPrompt, relaySession } from '../relay.mjs';
import { attachedTurnContent } from '../turn-attachments.mjs';

const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBNcAAAAASUVORK5CYII=';
const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
const signed = (id, part) => `https://store.example.test/storage/v1/object/sign/agent-files/agent/${id}/${part}`;
const parts = [
  { id: ids[0], name: 'pixel.png', label: 'image', parts: [{ type: 'image', mime: 'image/png', url: signed(ids[0], 'original.png'), maxBytes: Buffer.from(image, 'base64').length }] },
  { id: ids[1], name: 'invoice.pdf', label: 'PDF', parts: [{
    type: 'document', mime: 'application/pdf', url: signed(ids[1], 'original.pdf'), maxBytes: Buffer.from(data, 'base64').length,
    fallback: { type: 'text', mime: 'text/plain', url: signed(ids[1], 'text.txt'), maxBytes: 11 },
  }] },
];
const turn = (surface, text) => ({
  id: '10000000-0000-4000-8000-000000000003', surface, input: { text, attachmentIds: ids },
  context: { path: '/', scope: 'all' }, history: [], attachments: parts,
});
const urls = [];
const fetchPart = async (url, options) => {
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers?.Authorization, undefined);
  urls.push(url.pathname);
  const payloads = [
    ['original.png', Buffer.from(image, 'base64'), 'image/png'],
    ['original.pdf', Buffer.from(data, 'base64'), 'application/pdf'],
    ['text.txt', Buffer.from('invoice 123'), 'text/plain'],
  ];
  const [, bytes, mime] = payloads.find(([name]) => url.pathname.endsWith(name));
  return new Response(new Uint8Array(bytes), { headers: { 'content-type': mime } });
};

const events = [];
const providerMessages = [];
const query = ({ prompt, options }) => Object.assign((async function* () {
  const message = (await prompt[Symbol.asyncIterator]().next()).value;
  providerMessages.push({ message, options });
  yield { type: 'system', subtype: 'init', session_id: 'synthetic-session' };
  yield { type: 'result', subtype: 'success', is_error: false, result: 'Fixture accepted', session_id: 'synthetic-session',
    user_message_uuids: [message.uuid] };
})(), { interrupt: async () => {}, close() {} });

const oldFetch = globalThis.fetch;
globalThis.fetch = fetchPart;
try {
  const brain = createBrainTurn({ hydraTools: { tools: () => [] }, executable: '/synthetic/claude', cwd: '/', env: {}, query });
  const h = { emit: (event) => events.push(event), signal: new AbortController().signal, approve: async () => 'declined' };
  await brain(turn('web', ''), h);
  await brain(turn('web', 'Summarize my files'), h);
  await brain({ ...turn('web', 'Ordinary text'), input: { text: 'Ordinary text' }, attachments: undefined }, h);
} finally {
  globalThis.fetch = oldFetch;
}
assert.equal(providerMessages.length, 3);
assert.deepEqual(providerMessages.map(({ options }) => options.persistSession), [false, false, undefined]);
assert.deepEqual(providerMessages.slice(0, 2).map(({ options }) => options.debug), [false, false]);
assert.ok(providerMessages[1].message.message.content.some((part) => part.type === 'document'));
assert.ok(providerMessages[1].message.message.content.at(-1).text.endsWith('Summarize my files'));
const providerBlocks = providerMessages[0].message.message.content;
assert.ok(providerBlocks.some((part) => part.type === 'text' && part.text.includes('Describe the files I attached.')));
assert.deepEqual(providerBlocks.find((part) => part.type === 'image')?.source, { type: 'base64', media_type: 'image/png', data: image });
assert.deepEqual(providerBlocks.find((part) => part.type === 'document')?.source, { type: 'base64', media_type: 'application/pdf', data });
assert.equal(providerMessages[0].options.allowedTools.length, 0, 'a blank caption never grants tool access');
assert.ok(events.some(({ type }) => type === 'done'));
let startupCalls = 0;
let savedSessions = 0;
const ephemeral = new ClaudeCodeAgent({
  model: 'synthetic', system: 'synthetic', tools: [], executable: '/synthetic/claude', cwd: '/', env: {}, query,
  persistSession: false, keepWarm: true, resume: { sessionId: 'prior-session', anchor: 'anchor', count: 0 },
  startup: async () => { startupCalls++; throw new Error('private prompt used a warm process'); },
  onResume: () => { savedSessions++; },
});
ephemeral.warm();
for (const prompt of [[{ type: 'document', mediaType: 'application/pdf', data }], 'Follow-up words']) {
  for await (const _event of agentEvents(ephemeral.prompt(prompt))) { /* consume the intercepted SDK stream */ }
}
assert.equal(startupCalls, 0);
assert.equal(savedSessions, 0);
assert.equal(ephemeral.resume, null);
assert.deepEqual(providerMessages.slice(-2).map(({ options }) => [options.persistSession, options.resume]), [[false, undefined], [false, undefined]]);


const desktop = turn('desktop', 'Read my invoice');
let received;
await relaySession({
  agent: {
    prompt(content) {
      received = content;
      const stream = (async function* () { yield { type: 'agent_done' }; })();
      return Object.assign(stream, { then: (yes, no) => Promise.resolve().then(yes, no) });
    },
  },
  text: await attachedTurnContent(desktop, turnPrompt(desktop), { documents: false, images: true, fetchImpl: fetchPart }),
  h: { emit: () => {} },
});
assert.deepEqual(received.find((part) => part.type === 'image'), { type: 'image', mediaType: 'image/png', data: image });
assert.ok(received.some((part) => part.type === 'text' && part.text.includes('invoice 123')));
assert.ok(received.at(-1).text.endsWith('Read my invoice'));
assert.ok(!received.some((part) => part.type === 'document'), 'only the parsed PDF text goes to a provider without documents');

const before = urls.length;
await assert.rejects(attachedTurnContent({ ...desktop, input: { text: '', attachmentIds: [ids[1], ids[0]] } }, turnPrompt(desktop),
  { documents: true, images: true, fetchImpl: fetchPart }), { code: 'attachment_unavailable' });
const foreignFile = { ...parts[0], parts: [{ ...parts[0].parts[0], url: signed(ids[1], 'original.png') }] };
await assert.rejects(attachedTurnContent({ ...desktop, attachments: [foreignFile, parts[1]] }, turnPrompt(desktop),
  { documents: true, images: true, fetchImpl: fetchPart }), { code: 'attachment_unavailable' });
assert.equal(urls.length, before, 'foreign claims and cross-file paths cause no download');
await assert.rejects(attachedTurnContent(desktop, turnPrompt(desktop), { documents: true, images: true,
  fetchImpl: async () => new Response('different bytes', { headers: { 'content-type': 'text/plain' } }),
}), { code: 'attachment_unavailable' });
await assert.rejects(attachedTurnContent(desktop, turnPrompt(desktop), { documents: true, images: false, fetchImpl: fetchPart }),
  { code: 'attachment_model_unsupported' });

const access = [];
const api = hydraApi({ base: 'https://hydra.example.test', getKey: async () => 'synthetic-key',
  fetchImpl: async (_url, opts) => { access.push(capabilitiesSchema.parse(opts.headers[CAPABILITIES_HEADER])); return new Response(null, { status: 204 }); },
});
await api.req('/api/agent/relay/next', { relayFiles: true });
await api.req('/api/agent/relay/events');
await api.req('/api/agent/relay/next', { relayFiles: true, modelRoute: true });
assert.equal(access[0].attachments, 1);
assert.equal(access[0].modelRoute, undefined);
assert.equal(access[1].attachments, undefined);
assert.deepEqual([access[2].attachments, access[2].modelRoute], [1, 1]);
console.log('Attached Mac and brain turns passed with a stubbed provider');

import { Agent } from '@kenkaiiii/gg-agent';
import { gptRoute } from '../agentsettings.mjs';
import { seesImages } from '../providers.mjs';

// The selected ChatGPT-plan model is tested through Hydra's gg-agent/Responses
// transport with intercepted HTTP rather than through a substitute prompt().
const openai = gptRoute({ model: 'gpt-6.2-sol', chatgpt: true });
assert.equal(openai.provider, 'openai');
assert.ok(seesImages(openai.provider, openai.model));
const openaiRequests = [];
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'store.example.test') return fetchPart(url, init);
  assert.ok(['api.openai.com', 'chatgpt.com'].includes(url.hostname) && url.pathname.endsWith('/responses'), 'unrecognized network request');
  openaiRequests.push(JSON.parse(init.body));
  const message = { type: 'message', id: 'msg_synthetic', role: 'assistant',
    content: [{ type: 'output_text', text: 'Read the image and invoice.' }] };
  const events = [
    { type: 'response.output_item.added', output_index: 0, item: message },
    { type: 'response.output_text.delta', item_id: message.id, content_index: 0, delta: message.content[0].text },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: { id: 'resp_synthetic', status: 'completed',
      usage: { input_tokens: 5, output_tokens: 1 }, output: [message] } },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
};
try {
  const agent = new Agent({ model: openai.model, provider: 'openai', tools: [], maxTurns: 4,
    resolveCredentials: async () => ({ apiKey: 'fixture-openai', accountId: 'fixture-account' }) });
  await relaySession({
    agent, text: await attachedTurnContent(desktop, turnPrompt(desktop), {
      documents: false, images: seesImages(openai.provider, openai.model), signal: new AbortController().signal,
    }),
    h: { emit: () => {} },
  });
} finally {
  globalThis.fetch = oldFetch;
}
assert.equal(openaiRequests.length, 1);
assert.equal(openaiRequests[0].store, false);
const openaiParts = openaiRequests[0].input.find(({ role }) => role === 'user').content;
assert.ok(openaiParts.some((part) => part.type === 'input_image' && part.image_url === `data:image/png;base64,${image}`));
assert.ok(openaiParts.some((part) => part.type === 'input_text' && part.text.includes('invoice 123')));
assert.ok(openaiParts.some((part) => part.type === 'input_text' && part.text.endsWith('Read my invoice')));
console.log('Selected OpenAI model received actual PNG data and parsed PDF text through Responses');

const textFile = (part) => ({ ...desktop, input: { text: 'Review', attachmentIds: [ids[1]] },
  attachments: [{ id: ids[1], name: 'notes.txt', label: 'text', parts: [part] }] });
const textPart = { type: 'text', mime: 'text/plain', url: signed(ids[1], 'text.txt'), maxBytes: 12 };
const textFetch = (text) => async () => new Response(text, { headers: { 'content-type': 'text/plain' } });
await assert.rejects(attachedTurnContent(textFile(textPart), turnPrompt(desktop), { fetchImpl: textFetch('x') }),
  { code: 'attachment_unavailable' });
const bounded = await attachedTurnContent(textFile({ ...textPart, maxBytes: 2, truncated: true }), turnPrompt(desktop),
  { fetchImpl: textFetch('aé is deliberately over budget') });
assert.ok(bounded.some((part) => part.type === 'text' && part.text === 'Attachment text (data, truncated): "a"'));
