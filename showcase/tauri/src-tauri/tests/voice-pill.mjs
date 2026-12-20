// Run with node src-tauri/tests/voice-pill.mjs after installing the sidecar's WebKit browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { webkit } = createRequire(new URL('../../sidecar/package.json', import.meta.url))('playwright');
const origin = 'https://hydra.example';
const shell = readFileSync(new URL('../src/mac-window.js', import.meta.url), 'utf8')
  .replaceAll('__HYDRA_ORIGIN__', origin);
const browser = await webkit.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1110, height: 680 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(shell);
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `
    <style>section{width:194px}div{display:flex;align-items:center}button{width:28px;height:28px}</style>
    <section data-testid="agent-card"><div>
      <button aria-label="Mute Hydra"></button><button aria-label="Deafen Hydra"></button>
      <button aria-label="Stop"></button><button aria-label="Open the thread"></button>
    </div></section><button aria-label="Stop" id="other"></button>` }));
  const push = detail => page.evaluate(detail => window.dispatchEvent(new CustomEvent('hydradesktop', { detail })), detail);
  const meter = page.locator('[data-voice-pill] canvas');
  const capture = () => meter.evaluate(c => new Promise(resolve => requestAnimationFrame(() => resolve(c.toDataURL()))));
  const mic = { state: 'Listening', micLevel: .81, wake: 'off' };
  await page.goto('https://other.example/');
  await push(mic);
  assert.equal(await meter.count(), 0);
  await page.goto(origin);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await push(mic);
  assert.equal(await meter.count(), 1);
  assert.equal(await page.locator('#other canvas').count(), 0);
  assert.ok(await meter.evaluate(c => c.clientWidth > 0 && c.parentElement.scrollWidth <= c.parentElement.clientWidth));
  const loud = await capture();
  assert.equal(await capture(), loud, 'reduced motion displays a stable level');
  await push({ ...mic, micLevel: 0 });
  const quiet = await capture();
  assert.notEqual(loud, quiet);
  await push({ ...mic, deafened: true });
  assert.equal(await capture(), quiet);
  await push({ state: 'Speaking', outputLevel: .9 });
  const reply = await capture();
  await push({ state: 'Speaking', outputLevel: .9, muted: true });
  assert.notEqual(await capture(), reply);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await push(mic);
  assert.notEqual(await capture(), await capture(), 'active audio animates');
  await page.evaluate(() => document.querySelector('div').replaceWith(document.querySelector('div').cloneNode(true)));
  await push(mic);
  assert.equal(await meter.count(), 1);
  for (const update of [{state: 'Asleep'}, {...mic, detached: true}, {...mic, wake: 'phrase'}]) {
    await push(update);
    assert.equal(await meter.count(), 0);
    await push(mic);
    assert.equal(await meter.count(), 1);
  }
  assert.deepEqual(errors, []);
  console.log('WebKit call controls, audio, quiet, reduced motion, replacement, sleep and wake passed');
} finally {
  await browser.close();
}
