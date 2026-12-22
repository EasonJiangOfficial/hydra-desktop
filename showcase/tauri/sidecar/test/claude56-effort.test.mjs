import assert from 'node:assert/strict';
import { stream } from '@kenkaiiii/gg-ai';

for (const model of ['claude-sonnet-5-6', 'claude-opus-5-6']) {
  for (const thinking of ['xhigh', undefined]) {
    const sent = [];
    const events = stream({
      provider: 'anthropic', model, thinking, apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
      messages: [{ role: 'user', content: 'hello' }],
      fetch: async (_, init) => {
        sent.push(JSON.parse(init.body).output_config?.effort);
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'fixture' } }, { status: 400 });
      },
    });
    await assert.rejects(events.response, /fixture/);
    assert.deepEqual(sent, [thinking ?? 'low'], model);
  }
}
