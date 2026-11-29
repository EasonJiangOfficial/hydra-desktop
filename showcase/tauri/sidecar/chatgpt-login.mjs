import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import { Server } from 'node:http';

const currentAttempt = new AsyncLocalStorage();
const listenStart = channel('tracing:net.server.listen:asyncStart');

function matchesCallback(server, url) {
  const bound = server.address();
  const family = url.hostname === '127.0.0.1' ? 'IPv4' : url.hostname === '[::1]' ? 'IPv6' : null;
  return family !== null && server.listening && bound?.family === family
    && bound.address === (family === 'IPv6' ? '::1' : '127.0.0.1')
    && String(bound.port) === url.port;
}

// GG's browser callback can be called after a failed bind. Only open for an HTTP listener
// created by this attempt, once it is listening at the exact loopback address the SDK advertised.
export async function loginChatGPTWithLocalCallback(login, callbacks, options) {
  const servers = new Set();
  const collect = ({ server }) => {
    if (currentAttempt.getStore() === servers && server instanceof Server) servers.add(server);
  };
  listenStart.subscribe(collect);
  try {
    return await currentAttempt.run(servers, () => login({
      ...callbacks,
      onOpenUrl(url) {
        options.signal?.throwIfAborted();
        const redirect = URL.parse(URL.parse(url)?.searchParams.get('redirect_uri') ?? '');
        if (redirect?.protocol !== 'http:' || redirect.pathname !== '/auth/callback'
            || redirect.username || redirect.password || redirect.search || redirect.hash
            || ![...servers].some((server) => matchesCallback(server, redirect))) {
          throw Object.assign(new Error('Could not start the local ChatGPT sign-in listener.'), { code: 'chatgpt_callback_unavailable' });
        }
        callbacks.onOpenUrl(url);
      },
    }, options));
  } finally {
    listenStart.unsubscribe(collect);
  }
}
