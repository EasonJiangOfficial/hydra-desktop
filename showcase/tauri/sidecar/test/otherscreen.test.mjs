// Hydra knows every display: what is on top of each, which one the window in front is on, and a picture of any of them.
import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { displayWords, screenOf } from '../otherscreen.mjs';
import { screenText } from '../voice-context.mjs';
import { fakeHands } from './fakehands.mjs';

const HOME = fs.realpathSync.native(os.homedir());

const displays = [[0, 0, 1512, 982], [-1920, -100, 1920, 1080]];
const LEFT = { bounds: [-1920, -100, 1920, 1080], builtIn: false }, LAPTOP = { bounds: [0, 0, 1512, 982], builtIn: true }, RIGHT = { bounds: [1512, 0, 2560, 1440], builtIn: false };

test('screens are counted from the left, and a window on none of them is on screen 0', () => {
  assert.deepEqual([screenOf({ bounds: [-1500, 50, 900, 700] }, displays), screenOf({ bounds: [100, 100, 600, 500] }, displays), screenOf({}, displays)], [1, 2, 0]);
});

test('each display is called what a person calls it', () => {
  assert.deepEqual(displayWords([LEFT.bounds, LAPTOP.bounds]), ['left', 'right']);
  assert.deepEqual(displayWords([[0, -1080, 1920, 1080], LAPTOP.bounds]), ['upper', 'lower']);
  assert.deepEqual(displayWords([[-200, 0, 1512, 982], [0, -1080, 1920, 1080]]), ['lower', 'upper']);
  assert.deepEqual(displayWords([LEFT.bounds, LAPTOP.bounds, RIGHT.bounds]), ['left', 'middle', 'right']);
  assert.deepEqual(displayWords([LEFT.bounds, LAPTOP.bounds, [100, -1440, 2560, 1440]]), ['', '', ''], 'one above the others has no such word');
  assert.deepEqual([displayWords([LAPTOP.bounds]), displayWords([])], [[''], []]);
});

const safari = { id: 7, app: 'Safari', title: 'Inbox', screen: 2 }, notes = { id: 9, app: 'Notes', title: 'List', screen: 1 }, mail = { id: 4, app: 'Mail', title: 'Drafts', screen: 1 };
const front = { app: 'Safari', window: 7, title: 'Inbox', screen: 2 };
const line = (screen) => screenText(screen).split('\n').find((l) => l.startsWith('Displays: '));
test('the voice reads which display is in front and what is on top of the others', () => {
  const two = { displays: 2, screens: [LEFT, LAPTOP], front, windows: [safari, notes, mail] };
  assert.match(screenText(two), /In front: Safari, window 7 "Inbox", display 2\n/);
  assert.equal(line(two), 'Displays: 1 left, on top there: 9 Notes; 2 right built-in, on top there: 7 Safari');
  assert.equal(line({ ...two, displays: 3, screens: [LEFT, LAPTOP, RIGHT] }), 'Displays: 1 left, on top there: 9 Notes; 2 middle built-in, on top there: 7 Safari; 3 right, nothing open there');
  assert.equal(line({ ...two, front: { ...front, fullscreen: true }, windows: [notes] }), 'Displays: 1 left, on top there: 9 Notes; 2 right built-in, on top there: 7 Safari', 'full screen on one says nothing about the other');
});
test('with one display the lines are what they were', () => {
  const text = screenText({ displays: 1, screens: [LAPTOP], front: { ...front, screen: 1 }, windows: [{ ...safari, screen: 1 }, notes] });
  assert.equal(text, 'In front: Safari, window 7 "Inbox"\nBehind it, nearest first: 9 Notes "List"');
});
test('what a bank or a vault shows on the other display is not told', () => {
  const text = screenText({ displays: 2, screens: [LEFT, LAPTOP], front, windows: [safari, { id: 3, app: '1Password', title: 'Chase login', screen: 1 }] });
  assert.doesNotMatch(text, /Chase/);
  assert.match(text, /on top there: 3 1Password/);
});

test('a picture of the other display, unless something open there may not be looked at', { skip: process.platform !== 'darwin' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otherscreen-')), fake = fakeHands(dir), bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  for (const c of ['open', 'osascript', 'screencapture', 'sips']) fs.writeFileSync(path.join(bin, c), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const key = path.join(HOME, '.ssh', 'id_rsa');
  fs.mkdirSync(path.dirname(key), { recursive: true }); fs.writeFileSync(key, 'x');
  const { createTools } = await import('../tools.mjs');
  const asked = [];
  const t = createTools({ allowActions: () => true, ui() {}, ask: async (o) => { asked.push(o.placeholder); return 'Allow'; }, openTarget: async () => {} });
  const look = (target) => t.tools.find((x) => x.name === 'take_screenshot').execute({ target }, {}).then((r) => r.content[0].text, (e) => `no: ${e.message}`);
  const here = { id: 1, app: 'Figma', title: 'n', bounds: [100, 100, 600, 500] }, secret = { id: 2, app: 'TextEdit', title: 'id_rsa', doc: key, bounds: [-1500, 50, 900, 700] };
  fake.set({ wins: [here, secret], displays });
  assert.match(await look('screen 2'), /^Screenshot of display 2, counted from the left/);
  assert.deepEqual(fake.calls().filter((c) => c[0] === 'capture').map((c) => c[2]), ['screen:2']);
  assert.match(await look('screen:1'), /^no: Blocked for safety/, 'a key file is open there, and a yes changes nothing');
  assert.equal(asked.length, 1, 'only what is open on the display asked for');
  assert.match(await look('display 3'), /^no: There is no display 3/);
  await look('screen 2');
  fake.set({ wins: [here], displays: [displays[1]] });
  fake.clear();
  assert.match(await t.tools.find((x) => x.name === 'act_in_app').execute({ target: 'Figma', steps: [{ do: 'click_at', x: 40, y: 40 }] }, {}).then(String, (e) => e.message), /That display is gone/);
  assert.equal(fake.calls().some((c) => c[0] === 'act'), false, 'nothing is pressed where the display was');
});
