import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const native = fileURLToPath(new URL('../../src-tauri/', import.meta.url));
const source = (file) => readFileSync(path.join(native, file), 'utf8');
const hands = source('hands/main.swift');
const click = hands.slice(hands.lastIndexOf('case "click_at":'), hands.lastIndexOf('case "hover":'));
assert.ok(click.indexOf('emitTarget(') > click.indexOf('click('), 'click_at must report a target only after dispatch');
assert.ok(source('voice/main.swift').includes('case "ring_cursor":'), 'voice receives the cursor command');
const cursor = source('voice/ringcursor.swift');
assert.match(cursor, /ignoresMouseEvents = true/);
assert.match(cursor, /\.nonactivatingPanel/);
assert.doesNotMatch(cursor, /CGEvent|CGWarpMouseCursorPosition|mouseLocation|makeKey/);

if (process.platform === 'darwin') {
  const dir = mkdtempSync(path.join(tmpdir(), 'hydra-ring-test-'));
  const exe = path.join(dir, 'test');
  try {
    execFileSync('swiftc', ['-swift-version', '5', 'voice/ringcursor.swift', 'shared/ringtarget.swift',
      fileURLToPath(new URL('./ringcursor-test.swift', import.meta.url)), '-o', exe], { cwd: native, stdio: 'inherit' });
    execFileSync(exe, [], { stdio: 'inherit' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
