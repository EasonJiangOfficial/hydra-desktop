import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createLocalWarm, KEEP_WARM } from '../ollama-live.mjs';
import { MAC_QWEN_MODEL, QWEN_TAG } from '../vps-model.mjs';

async function ollama(t, { load = 0, missing = false } = {}) {
  const seen = [];
  const server = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ path: request.url, body });
    if (request.url === '/api/ps') return response.end('{"models":[]}');
    if (missing) { response.statusCode = 404; return response.end('{"error":"model not found"}'); }
    await new Promise((r) => setTimeout(r, load));
    response.end('{"done":true,"done_reason":"load"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { seen, base: `http://127.0.0.1:${server.address().port}` };
}
test('a chosen Mac model is loaded once and kept warm', async (t) => {
  const { seen, base } = await ollama(t, { load: 10 }), warm = createLocalWarm({ base });
  await Promise.all([warm.warm(MAC_QWEN_MODEL), warm.warm(MAC_QWEN_MODEL)]);
  assert.equal(warm.state, 'ready');
  assert.deepEqual(seen.filter((x) => x.body).map((x) => x.body), [{ model: QWEN_TAG, keep_alive: KEEP_WARM, stream: false }]);
});

test('Ollama closed or the model gone is told apart', async (t) => {
  const { base } = await ollama(t, { missing: true });
  assert.equal(await createLocalWarm({ base }).warm(MAC_QWEN_MODEL), 'missing');
  assert.equal(await createLocalWarm({ base: 'http://127.0.0.1:9' }).warm(MAC_QWEN_MODEL), 'down');
});
