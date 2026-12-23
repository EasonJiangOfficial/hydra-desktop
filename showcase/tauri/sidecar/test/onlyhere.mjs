// Preloaded into a sidecar under test (node --import): every connection it opens, by any library, goes to the stand-in Ollama or nowhere.
// A stand-in for fetch alone is not enough: the model client brings its own and reaches the real Ollama past it.
import net from 'node:net';
const port = Number(process.env.TEST_OLLAMA_PORT), connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [to, done] = Array.isArray(args[0]) ? args[0] : args, spec = typeof to === 'object' && to ? to : { port: to };
  if (spec.path) return connect.apply(this, args);
  if (Number(spec.port) === 11434 && port) return connect.call(this, { ...spec, host: '127.0.0.1', port }, typeof done === 'function' ? done : undefined);
  if (Number(spec.port) === port) return connect.apply(this, args);
  process.nextTick(() => this.destroy(Object.assign(new Error('no network in this test'), { code: 'ECONNREFUSED' })));
  return this;
};
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const u = new URL(typeof input === 'string' ? input : input.url ?? input);
  if (u.pathname === '/api/agent/state') return Response.json({ ok: true, settings: { model: 'claude-opus-5-5', effortLive: 'low' } }, { headers: { 'x-hydra-settings-only': '1' } });
  return real(input, init);
};
