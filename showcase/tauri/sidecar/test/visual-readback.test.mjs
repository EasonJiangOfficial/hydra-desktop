import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-visual-readback-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
process.env.ROAMIES_HANDS = path.join(dir, 'hands.mjs');
const log = path.join(dir, 'calls');
fs.writeFileSync(process.env.ROAMIES_HANDS, `
import fs from 'node:fs';
const [cmd, file, target, cap] = process.argv.slice(2);
const mode = process.env.FIXTURE;
const marker = process.env.ROAMIES_READBACK;
const window = { id: 7, app: 'TextEdit', bundle: 'com.apple.TextEdit', title: 'Drawing', bounds: [20, -10, 800, 600] };
if (marker && mode !== 'old') window.pid = 6342;
const result = { ok: true, window };
if (cmd === 'act') {
  Object.assign(result, { done: ['clicked Next'], controls: [], readback: 'proof' });
  if (mode === 'owner') window.pid++;
  if (mode === 'moved') window.bounds[0]++;
  if (mode === 'credential') result.controls.push({ role: 'text field', label: 'Password' });
}
if (cmd === 'capture') {
  fs.writeFileSync(file, 'synthetic');
  Object.assign(result, { file, pixels: [800, 600], readback: marker });
  if (mode === 'failed') Object.assign(result, { ok: false, error: 'No matching window is open.' });
  if (mode === 'wrong') window.id++;
  if (mode === 'size') window.bounds[2]++;
  if (mode === 'bundle') window.bundle = 'test.other';
  if (mode === 'secret') window.title = '.env';
  if (mode === 'proof') result.readback = 'other';
  if (mode === 'large') result.pixels = [3200, 2400];
  if (mode === 'screen') result.shown = [window];
}
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(cmd === 'capture' ? [cmd, file, target, cap, marker] : [cmd]) + '\\n');
console.log(JSON.stringify(result));`);
const { createTools } = await import('../tools.mjs');
async function run(mode = 'ok', verifyImage = true) {
  process.env.FIXTURE = mode;
  fs.writeFileSync(log, '');
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const controller = new AbortController();
  const { signal } = controller;
  const api = createTools({
    allowActions: () => true, ask: async () => 'Allow', userName: 'Test',
    visualReadback: s => s === signal && mode !== 'disabled',
    remote: () => mode === 'phone' || (mode === 'takeover' && fs.readFileSync(log, 'utf8').includes('"capture"')),
    ui: event => {
      if (event.kind !== 'hands' || event.on) return;
      if (mode === 'stale') api.nextTurn();
      if (mode === 'stop') controller.abort();
    },
  });
  const act = api.tools.find(t => t.name === 'act_in_app');
  const action = act.execute({ target: 'TextEdit', steps: [{ do: 'click_text', text: 'Next' }], verifyImage }, { toolCallId: 'fixture', signal });
  if (mode === 'stop') {
    await assert.rejects(action, /Stopped/);
    assert.deepEqual(calls().filter(([cmd]) => ['act', 'capture'].includes(cmd)).map(([cmd]) => cmd), ['act']);
    return;
  }
  const result = await action;
  assert.equal(calls().filter(([cmd]) => cmd === 'act').length, 1);
  const captures = calls().filter(([cmd]) => cmd === 'capture');
  for (const [, file] of captures) assert.equal(fs.existsSync(file), false);
  return { result, captures, act };
}

const mac = { skip: process.platform !== 'darwin' };
test('one explicit visual action returns both receipt and checked window image', mac, async () => {
  const { result, captures, act } = await run();
  assert.equal(result.content?.[1].data, Buffer.from('synthetic').toString('base64'));
  assert.match(result.content[0].text, /clicked Next/);
  assert.doesNotMatch(result.content[0].text, /6342|proof/);
  assert.equal(act.parameters.shape.verifyImage.parse(true), true);
  assert.deepEqual(captures.map(c => c.slice(2)), [['window:7', '1568', 'proof']]);
});
test('Stop at action completion cancels before capture', mac, () => run('stop'));
const rejectedFrames = ['wrong', 'failed', 'large', 'screen', 'takeover', 'size', 'bundle', 'secret', 'proof'];
for (const mode of ['default', 'disabled', 'phone', 'old', 'stale', 'owner', 'moved', 'credential', ...rejectedFrames]) {
  test(mode + ' keeps the original receipt without retrying', mac, async () => {
    const { result, captures } = await run(mode, mode !== 'default');
    assert.match(result, /clicked Next/);
    assert.equal(captures.length, rejectedFrames.includes(mode) ? 1 : 0);
  });
}
