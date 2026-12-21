// "Listening but not responding" (owner): awake and idle, the Mac only listens for the key phrase, so the bridge
// snapshot says so (wake: 'phrase'); a real take, thinking, speaking or asleep is wake 'off' (docs/BRIDGE.md).
// The web card shows "Say \"Hey Hydra\"" from it. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const side = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const host = fs.readFileSync(new URL('../../../roamies/host.js', import.meta.url), 'utf8');
const rust = fs.readFileSync(new URL('../../src-tauri/src/hydra.rs', import.meta.url), 'utf8');

// The overlay's real orbNow, run against stubs.
const body = host.match(/\n  function orbNow\(\) \{[\s\S]*?\n  \}\n/)[0];
const run = ({ liveCall = false, asleep = false, phrase = false, hearing = false, responding = false, speaking = false }) => {
  const ctx = { liveCall, Roamie: { asleep, orbAttached: true, voiceOut: { playing: () => speaking, level: () => 0.5 } }, wakePhrase: phrase, hearing2: hearing, responding, micLevel: 0.3 };
  vm.runInNewContext(`${body}\nthis.o = orbNow();`, ctx);
  return ctx.o;
};
assert.deepEqual([run({ phrase: true }).state, run({ phrase: true }).wake], ['Listening', 'phrase'], 'idle: only the key phrase listens');
assert.equal(run({ phrase: true, hearing: true }).wake, 'off', 'a real take');
assert.equal(run({ phrase: true, hearing: true }).state, 'Listening');
assert.equal(run({ phrase: true, responding: true }).wake, 'off', 'thinking');
assert.equal(run({ phrase: true, speaking: true }).wake, 'off', 'speaking');
assert.equal(run({ phrase: true, asleep: true }).wake, 'off', 'asleep');
assert.equal(run({ phrase: false }).wake, 'off', 'phrase off');
assert.equal(run({ phrase: true, liveCall: true }).wake, 'off');
assert.equal(run({ phrase: true, liveCall: true, responding: true }).micLevel, 0.3);
assert.equal(run({ phrase: true, liveCall: true, asleep: true }).micLevel, 0);
assert.equal(run({ phrase: true, liveCall: true, speaking: true }).micLevel, 0);
// The key that throttles pushes changes with wake, so the switch reaches the page at once.
assert.match(host, /key = `\$\{o\.state\}\|\$\{o\.wake\}\|/);
// The overlay learns it from the sidecar, at every voice config change and when it (re)starts.
assert.match(host, /m\.kind === 'wake_phrase'\) \{ wakePhrase = !!m\.on; pushOrb\(true\);/);
assert.match(side, /const voiceConfig = \(\) => \{\n  ui\(\{ kind: 'wake_phrase', on: phraseListening\(\) \}\);/);
assert.match(side, /ui\(\{ kind: 'orb_mode', detached: orbDetached\(\) \}\); send\(\{ type: 'orb_mode', detached: orbDetached\(\) \}\);\n    ui\(\{ kind: 'wake_phrase', on: phraseListening\(\) \}\);/);
const inputGuard = side.match(/^const voiceInputEnabled = [^\n]+;$/m)?.[0];
const phraseGuard = side.match(/^const phraseListening = [^\n]+;$/m)?.[0];
assert.ok(inputGuard && phraseGuard);
const listening = ({ voiceOk = true, voice = true, ready = true, deafened = false, phrase = true, asleep = false } = {}) =>
  vm.runInNewContext(inputGuard + '\n' + phraseGuard + '\nphraseListening();', {
    VOICE_OK: voiceOk, config: { voice, voiceDeafened: deafened },
    voiceReady: () => ready, phraseOn: () => phrase, power: { asleep },
  });
assert.equal(listening(), true, 'an enabled, awake helper shows the listening phrase');
for (const guard of [{ voiceOk: false }, { voice: false }, { ready: false }, { deafened: true }, { phrase: false }, { asleep: true }]) {
  assert.equal(listening(guard), false, JSON.stringify(guard));
}
// The shell lets it through (hydra.rs tests the filter itself) and the page starts at 'off'.
assert.match(rust, /msg\.get\("wake"\)\.and_then\(Value::as_str\)\.filter\(\|w\| \["phrase", "off"\]\.contains\(w\)\)/);
assert.match(rust, /let snap = \{ state: 'Asleep', wake: 'off',/);

const overlay = { Roamie: { orbAttached: true }, hearing2: false, responding: false, micLevel: 0, wakePhrase: false, liveCall: false };
const snapshot = () => vm.runInNewContext(body + '\norbNow()', overlay);
assert.equal(snapshot().state, 'Asleep', 'a newly attached display must not announce a take before synchronization');
const ready = side.slice(side.indexOf("else if (m.type === 'ui_ready')"), side.indexOf("else if (m.type?.startsWith('ob_')"));
const syncPower = ready.match(/ui\(\{ kind: 'power', [^\n]+/u)?.[0];
assert.ok(syncPower && ready.indexOf(syncPower) < ready.indexOf("ui({ kind: 'orb_mode'"));
for (const asleep of [true, false, true]) {
  vm.runInNewContext(syncPower, { power: { asleep }, ui: (m) => { overlay.Roamie.asleep = m.asleep; } });
  assert.equal(snapshot().state, asleep ? 'Asleep' : 'Listening');
}
console.log('wake phrase tests: passed');
