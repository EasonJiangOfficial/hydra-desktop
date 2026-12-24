// A quit sent to Hydra by its id (an installer, log out) can reach a helper instead, which macOS knows by the same id. Seen Dec 24 2026: the voice
// helper quit, the app started it again and never quit itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const native = fileURLToPath(new URL('../../src-tauri/', import.meta.url)), here = (name) => fileURLToPath(new URL(name, import.meta.url));
const wait = async (ok, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (ok()) return true; await new Promise((r) => setTimeout(r, 25)); } return ok(); };

test('every helper that runs as an app passes a quit on', () => {
  let apps = 0;
  for (const folder of ['voice', 'hands', 'remote']) for (const file of readdirSync(path.join(native, folder)).filter((f) => f.endsWith('.swift'))) {
    const text = readFileSync(path.join(native, folder, file), 'utf8');
    for (const run of text.matchAll(/^\s*(?:NSApplication\.shared|nsApp|app|NSApp)\.run\(\)/gm)) {
      apps++;
      const before = text.slice(0, run.index);
      assert.ok(before.lastIndexOf('PassQuitOn.install()') > before.lastIndexOf('setActivationPolicy('), `${folder}/${file}`);
    }
  }
  assert.equal(apps, 3);
});

test('no voice helper starts once quitting began', () => {
  const start = readFileSync(path.join(native, 'src/voice.rs'), 'utf8').split('fn start_voice(app: &AppHandle) {')[1];
  assert.match(start.slice(0, 120), /^\s*if sidecar::QUITTING\.load\(Ordering::SeqCst\) \{\s*return;/);
});

test('a quit sent by id ends the app and its helper, and starts no helper again', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'hydra-quit-test-'))), id = `test.hydra.quit.p${process.pid}`, bin = path.join(dir, 'Quit.app/Contents/MacOS');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(dir, 'Quit.app/Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>app</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
  let app;
  try {
    mkdirSync(path.join(dir, 'app'));
    writeFileSync(path.join(dir, 'main.swift'), readFileSync(here('./quit-helper.swift')));
    writeFileSync(path.join(dir, 'app/main.swift'), readFileSync(here('./quit-app.swift')));
    execFileSync('swiftc', [path.join(dir, 'main.swift'), path.join(native, 'shared/quit.swift'), '-o', path.join(bin, 'helper')], { stdio: 'inherit' });
    execFileSync('swiftc', [path.join(dir, 'app/main.swift'), '-o', path.join(bin, 'app')], { stdio: 'inherit' });
    let said = '', over = null;
    app = spawn(path.join(bin, 'app'), { stdio: ['ignore', 'pipe', 'ignore'] });
    app.stdout.on('data', (b) => { said += b; });
    app.on('exit', (code) => { over = code ?? 'signal'; });
    const running = () => { try { return execFileSync('/usr/bin/pgrep', ['-f', path.basename(dir)]).toString().trim().split('\n').length; } catch { return 0; } };
    assert.ok(await wait(() => /helper is up/.test(said), 20_000), 'both run');
    assert.equal(running(), 2);
    await new Promise((r) => setTimeout(r, 500)); // macOS has them both in its list
    execFileSync('/usr/bin/osascript', ['-e', `tell application id "${id}" to quit`], { stdio: 'ignore', timeout: 15_000 });
    assert.ok(await wait(() => over !== null && running() === 0, 3000), `gone within 3 seconds: ${said}`);
    assert.match(said, /app quits/);
    assert.doesNotMatch(said, /started again/);
  } finally {
    if (app?.exitCode === null) app.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});
