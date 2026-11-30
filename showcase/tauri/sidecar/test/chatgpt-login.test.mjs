import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { loginChatGPTWithLocalCallback } from '../chatgpt-login.mjs';
import { explain } from '../errors.mjs';

const listenerChannel = channel('tracing:net.server.listen:asyncStart');
const unavailable = { code: 'chatgpt_callback_unavailable' };

function listen(server, port, ip) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, ip, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

function authorization(port, ip = '127.0.0.1', callbackPath = '/auth/callback') {
  const url = new URL('https://auth.example.test/authorize');
  url.searchParams.set('redirect_uri', `http://${ip}:${port}${callbackPath}`);
  url.searchParams.set('state', 'synthetic-state');
  return url.href;
}

function fixture(login, signal = new AbortController().signal) {
  const opened = [];
  const run = loginChatGPTWithLocalCallback(login, { onOpenUrl: (url) => opened.push(url) }, { signal });
  return { opened, run };
}

test('opens only for its own ready listener and passes the SDK URL through byte for byte', async () => {
  const server = createServer();
  let expected;
  try {
    const { opened, run } = fixture(async ({ onOpenUrl }) => {
      expected = authorization(await listen(server, 0, '127.0.0.1'));
      onOpenUrl(expected);
      return 'synthetic SDK result';
    });
    assert.equal(await run, 'synthetic SDK result');
    assert.deepEqual(opened, [expected]);
  } finally {
    server.close();
  }
  assert.equal(listenerChannel.hasSubscribers, false);
});

test('a refused bind does not hand the URL to the browser even if another HTTP server owns that port', async () => {
  const other = createServer(), callback = createServer();
  try {
    const port = await listen(other, 0, '127.0.0.1');
    const { opened, run } = fixture(async ({ onOpenUrl }) => {
      await assert.rejects(listen(callback, port, '127.0.0.1'), { code: 'EADDRINUSE' });
      onOpenUrl(authorization(port));
    });
    await assert.rejects(run, (error) => {
      assert.equal(error.code, unavailable.code);
      const result = explain('sign-in', error, { who: 'ChatGPT' });
      assert.equal(result.code, 'E1B');
      assert.equal(result.text, 'Local ChatGPT sign-in listener failed. Try again.');
      return true;
    });
    assert.deepEqual(opened, []);
  } finally {
    callback.close();
    other.close();
  }
  assert.equal(listenerChannel.hasSubscribers, false);
});

test('an SDK retry can open the exact ephemeral IPv4 listener after a legacy port collision', async () => {
  const other = createServer(), callback = createServer();
  let retry;
  try {
    const port = await listen(other, 0, '127.0.0.1');
    const { opened, run } = fixture(async ({ onOpenUrl }) => {
      await assert.rejects(listen(callback, port, '127.0.0.1'), { code: 'EADDRINUSE' });
      retry = await listen(callback, 0, '127.0.0.1');
      onOpenUrl(authorization(retry));
    });
    await run;
    assert.notEqual(port, retry);
    assert.deepEqual(opened, [authorization(retry)]);
  } finally {
    callback.close();
    other.close();
  }
});

test('an IPv6-only localhost listener cannot satisfy a callback to IPv4', async () => {
  const callback = createServer();
  try {
    const { opened, run } = fixture(async ({ onOpenUrl }) => {
      onOpenUrl(authorization(await listen(callback, 0, '::1')));
    });
    await assert.rejects(run, unavailable);
    assert.deepEqual(opened, []);
  } finally {
    callback.close();
  }
});

test('rejects a closed listener, an unexpected callback path, a different port, and a non-loopback redirect', async () => {
  for (const variation of ['closed', 'path', 'port', 'host']) {
    const callback = createServer();
    try {
      const { opened, run } = fixture(async ({ onOpenUrl }) => {
        const port = await listen(callback, 0, '127.0.0.1');
        if (variation === 'closed') await new Promise((resolve) => callback.close(resolve));
        onOpenUrl(authorization(variation === 'port' ? (port === 65535 ? port - 1 : port + 1) : port,
          variation === 'host' ? '192.0.2.1' : '127.0.0.1', variation === 'path' ? '/other' : '/auth/callback'));
      });
      await assert.rejects(run, unavailable);
      assert.deepEqual(opened, []);
    } finally {
      callback.close();
    }
  }
});

test('an aborted attempt cannot open a browser while another attempt has a ready listener', async () => {
  const callback = createServer();
  const ready = Promise.withResolvers(), settle = Promise.withResolvers();
  try {
    const fresh = fixture(async ({ onOpenUrl }) => {
      const port = await listen(callback, 0, '127.0.0.1');
      ready.resolve(port);
      await settle.promise;
      onOpenUrl(authorization(port));
    });
    const port = await ready.promise;
    const unrelated = fixture(async ({ onOpenUrl }) => onOpenUrl(authorization(port)));
    await assert.rejects(unrelated.run, unavailable);
    assert.deepEqual(unrelated.opened, []);
    const expired = fixture(async ({ onOpenUrl }) => {
      await delay(25);
      onOpenUrl(authorization(port));
    }, AbortSignal.timeout(5));
    await assert.rejects(expired.run, { name: 'TimeoutError' });
    assert.deepEqual(expired.opened, []);
    settle.resolve();
    await fresh.run;
    assert.deepEqual(fresh.opened, [authorization(port)]);
  } finally {
    settle.resolve();
    callback.close();
  }
  assert.equal(listenerChannel.hasSubscribers, false);
});
