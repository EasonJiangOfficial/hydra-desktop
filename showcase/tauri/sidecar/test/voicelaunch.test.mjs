import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../../src-tauri/', import.meta.url), helper = fileURLToPath(new URL('binaries/roamies-voice-aarch64-apple-darwin', root));
const guarded = () => fs.existsSync(helper) && fs.readFileSync(helper).includes('the app didn\'t start it');
// ROAMIES_VOICE_DRYRUN keeps the microphone shut even if the guard under test fails.
const start = (args, options) => spawnSync(helper, args, { encoding: 'utf8', timeout: 20_000, env: { ...process.env, ROAMIES_VOICE_DRYRUN: '1' }, input: '', ...options });

test('the voice helper refuses to run for anyone but the app', { skip: process.platform !== 'darwin' || !fs.existsSync(helper) }, () => {
  assert.ok(guarded(), 'the built helper is older than its guard');
  assert.equal(start(['--test-launch']).status, 0);
  for (const args of [['--help'], [], ['--version'], ['--chord', 'ctrl,alt'], ['--chord', 'ctrl,alt', '--sounds', '/tmp']]) {
    const { status, stdout, stderr } = start(args);
    assert.deepEqual([status, stdout], [64, ''], args.join(' '));
    assert.match(stderr, /not started/);
  }
});

test('the guard comes before anything that listens, and knows every argument the app gives', () => {
  const main = fs.readFileSync(new URL('voice/main.swift', root), 'utf8'), launch = fs.readFileSync(new URL('voice/launch.swift', root), 'utf8'), rust = fs.readFileSync(new URL('src/voice.rs', root), 'utf8');
  assert.ok(main.indexOf('Launch.refusal()') < main.indexOf('\nlet voice = Voice()'));
  const known = launch.match(/options: Set<String> = \[([^\]]+)\]/)[1], started = rust.slice(rust.indexOf('fn start_voice'), rust.indexOf('voice helper failed to start'));
  for (const [, option] of started.matchAll(/arg\("(--[a-z-]+)"\)/g)) if (option !== '--ort') assert.ok(known.includes(`"${option}"`), option);
});

test('the microphone hands over sound only from awake to asleep, and never while a password field has the keyboard', { skip: process.platform !== 'darwin' || !fs.existsSync(helper) }, () => {
  const { status, stdout } = start(['--test-live-sound']);
  assert.equal(status, 0, stdout);
  assert.ok(stdout.split('\n').filter((line) => line.startsWith('ok live sound')).length >= 7, stdout);
});
