// The "without asking" switches and their confirm button: every press, click and pressing key of the Mac helper goes through the look in
// hands/byhand.swift first. What that look decides is in the helper's own --self-test ("by hand: ..."); this keeps a new way in from going round it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const dir = new URL('../../src-tauri/hands/', import.meta.url), files = fs.readdirSync(dir).filter((f) => f.endsWith('.swift')), code = Object.fromEntries(files.map((f) => [f, fs.readFileSync(new URL(f, dir), 'utf8')]));
const body = (name) => { const s = code['main.swift'], i = s.indexOf(`func ${name}(`); assert.ok(i >= 0, name); return s.slice(i, s.indexOf('\n}', i)); };

test('a press by name goes through the look, wherever it is made', () => {
  for (const [file, s] of Object.entries(code)) assert.equal((s.match(/kAXPressAction as CFString\s*\)/g) ?? []).length, file === 'byhand.swift' ? 1 : 0, file);
  assert.match(code['byhand.swift'], /func axPress\([^]*?if byHand\(e, HAND\) \{ handStop\(BY_HAND\) \}\n\s+return AXUIElementPerformAction/);
});
test('a click at a spot, and Return, Space or an arrow, look before anything goes out', () => {
  const click = body('click'), key = body('pressKey'), type = body('typeText');
  assert.ok(click.indexOf('handAtSpot(') > 0 && click.indexOf('handAtSpot(') < click.search(/bgClick|CGEvent\(/));
  assert.ok(key.indexOf('handAtFocus(') > 0 && key.indexOf('handAtFocus(') < key.search(/CGEvent\(|\.post/));
  assert.ok(type.indexOf('handAtFocus(') > 0, 'a space or a line break in typed text presses too');
});
test('no other code sends a left click', () => {
  const all = Object.values(code).join('\n'), heard = 'let HEARD_CLICKS: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown]\n';
  // That list is used twice: to count the person's clicks and to listen for them.
  assert.equal(all.split(heard).length, 2);
  assert.equal(all.match(/HEARD_CLICKS/g).length, 3);
  assert.match(all, /count\(HEARD_CLICKS\)\)/); assert.match(all, /options: \.listenOnly, eventsOfInterest: HEARD_CLICKS\.reduce/);
  const clicks = all.replace(heard, '').match(/mouseType: \.leftMouseDown|\.leftMouseDown, /g) ?? [];
  assert.equal(clicks.length, 1);
});
