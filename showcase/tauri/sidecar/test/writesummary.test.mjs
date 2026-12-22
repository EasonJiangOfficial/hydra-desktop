import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHydraTools } from '../hydramcp.mjs';

for (const [kind, res, kept] of [
  ['done', { content: [{ type: 'text', text: '{"status":"sent"}' }] }, true],
  ['done, with no words', { content: [] }, true],
  ['waiting', { content: [{ type: 'text', text: '{"status":"pending_approval"}' }] }, false],
  ['waiting, told beside the words', { content: [{ type: 'text', text: 'Okay.' }], structuredContent: { status: 'pending_approval' } }, false],
  ['declined', { content: [{ type: 'text', text: '{"status":"declined"}' }] }, false],
  ['failed', { content: [{ type: 'text', text: '{"success":false}' }] }, false],
  ['unknown', { content: [{ type: 'text', text: '{"status":"queued"}' }] }, false],
]) test(`the server's receipt for a send that is ${kind} is ${kept ? 'kept' : 'not repeated as done'}`, async () => {
  const api = { req: async (_url, { body }) => Response.json({ jsonrpc: '2.0', id: body.id, result: body.method === 'tools/list'
    ? { tools: [{ name: 'send_email', inputSchema: { type: 'object', properties: {} } }] } : { ...res, _meta: { writeSummary: 'Sent the mail to Ana', actionId: 'a' } } }) };
  const tools = createHydraTools({ api });
  await tools.refresh();
  const out = await tools.tools({})[0].execute({}, {});
  assert.equal(JSON.stringify(out).includes('Sent the mail to Ana'), kept);
});
