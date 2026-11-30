import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../src-tauri/src/hydra.rs', import.meta.url), 'utf8');
const bridge = source.match(/const BRIDGE_JS: &str = r#"([\s\S]*?)"#;/)?.[1];
assert.ok(bridge, 'extract the shipped macOS bridge');

function open({ theme, mainFrame = true, macOS = true, origin = 'https://hydra-olive-one.vercel.app' }) {
  const window = { addEventListener() {} };
  window.top = mainFrame ? window : {};
  const location = { origin, pathname: '/settings', href: '' };
  const context = {
    window, location, document: { addEventListener() {} },
    localStorage: {}, setTimeout: () => 1, clearTimeout() {},
  };
  vm.runInNewContext(bridge
    .replace('__HYDRA_TOKEN__', 'fixture-token')
    .replace('__HYDRA_APPEARANCE__', theme)
    .replace('__HYDRA_NOTIFICATION_WINDOW_MS__', '5000')
    .replace('__HYDRA_DESKTOP_SETTINGS__', String(macOS)), context);
  return { location, window };
}

test('the hosted page reads the macOS startup value and sends a strict, ordered appearance selection', () => {
  const { location, window } = open({ theme: 'dark' });
  assert.equal(window.hydraDesktop.appearance, 'dark');
  window.hydraDesktop.setAppearance('system');
  assert.equal(location.href, '');
  window.hydraDesktop.setAppearance('light');
  const first = new URL(location.href);
  assert.equal(first.protocol, 'hydra-desktop:');
  assert.equal(first.hostname, 'appearance');
  assert.equal(first.searchParams.get('mode'), 'light');
  assert.equal(first.searchParams.get('t'), 'fixture-token');
  window.hydraDesktop.setAppearance('dark');
  assert.equal(location.href, first.href, 'an in-flight navigation is acknowledged before dispatching the next');
  window.__hydraDesktopPush({ ack: Number(first.searchParams.get('id')) });
  assert.equal(new URL(location.href).searchParams.get('mode'), 'dark');
  assert.equal(window.hydraDesktop.appearance, 'dark');
});

test('appearance is unavailable in foreign origins, subframes and non-macOS clients', () => {
  const outside = open({ theme: 'dark', origin: 'https://hydra-olive-one.vercel.app.example' });
  assert.equal(outside.window.hydraDesktop, undefined);
  const frame = open({ theme: 'dark', mainFrame: false });
  assert.equal(frame.window.hydraDesktop, undefined);
  const otherPlatform = open({ theme: 'light', macOS: false });
  assert.equal(otherPlatform.window.hydraDesktop.appearance, undefined);
  assert.equal(otherPlatform.window.hydraDesktop.setAppearance, undefined);
  assert.equal(typeof otherPlatform.window.hydraDesktop.refreshSettings, 'function');
});
