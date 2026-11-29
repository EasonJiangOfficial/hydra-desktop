import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_VOICE } from '../fish.mjs';

// One character: Hydra, with the one Fish Audio voice the owner picked. No other look or picker is left; the orb's
// size is a setting (owner, 2026-11-22: "it's way too big"): Small 40, Medium 48 (default), Large 64.
const src = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const side = src('../sidekick.mjs');
const HYDRA_VOICE = '612b878b113047d9a770c069c8b4fdfe';
assert.match(side, /const LOOKS = \[\['hydra', 'Hydra', HYDRA_VOICE\]\];/);
assert.match(side, new RegExp(`const HYDRA_VOICE = '${HYDRA_VOICE}';`));
assert.equal(DEFAULT_VOICE, HYDRA_VOICE, 'Fish Audio speaks in Hydra\'s voice by default');
assert.match(side, /const SIZES = \[\['small', 'Small'\], \['default', 'Medium'\], \['large', 'Large'\]\];/);
const OLD = /\b(jarvis|glayos|ultren|anime girl|sarah|adrian|rita x)\b|'classic'|people\.js/i;
for (const f of ['../../../panel/panel.js', '../../../panel/index.html', '../../../onboarding/onboarding.js', '../../../onboarding/index.html', '../../../roamies/host.js', '../../../roamies/notch.js', '../../../desktop.html', '../gemini.mjs']) {
  assert.ok(!OLD.test(src(f)), `${f} names no removed character`);
}

// Regression: a selected stage canvas showed as a grey box around the orb (WebKit tints selected canvases).
assert.match(src('../../../desktop.html'), /canvas \{[^}]*-webkit-user-select: none; user-select: none;[^}]*\}/);

// Regression: after a drawing the agent stopped following the cursor and hopped away from it instead.
{
  const agent = src('../../../roamies/agent.js'), rel = agent.slice(agent.indexOf('async release()'), agent.indexOf('place: (x, y) =>'));
  assert.match(agent, /pen\.follow = !!station\.byCursor/, 'take() remembers whether it was following the cursor');
  assert.match(rel, /if \(pen\.follow && presence\.ptr\) station\.byCursor = presence\.ptr\.slice\(\)/, 'release() goes back to following');
}

// The bubbles, tags and step list draw with glass.js, so the overlay loads it before them; hydra.js before the kit.
{
  const page = src('../../../desktop.html'), at = (f) => page.indexOf(`roamies/${f}`);
  assert.ok(at('glass.js') > 0 && at('glass.js') < at('agent.js') && at('glass.js') < at('agent-cards.js'), 'desktop.html loads glass.js before agent.js and agent-cards.js');
  for (const route of ['desktop.html', 'panel/index.html', 'onboarding/index.html']) {
    const html = src(`../../../${route}`), index = (file) => html.indexOf(`roamies/${file}`);
    assert.ok(index('hydra-orb.js') > 0 && index('hydra-orb.js') < index('hydra.js') && index('hydra.js') < index('10-dither.js'),
      `${route} loads the shared orb before the adapter and the drawing kit`);
  }
}

console.log('looks tests: passed');
