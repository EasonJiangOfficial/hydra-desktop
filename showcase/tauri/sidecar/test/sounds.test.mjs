// Random sounds (owner): with the premium pack no sound plays without an event the owner sees. The pointer-idle
// 'wake' is silent; the host's chimes play once (only the overlay holding Hydra, not every overlay window); 'done'
// plays once per finished task, not per tool animation; sounds the model asks for (draw.mjs sfx) are silent.
// Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const sfxSrc = read('../../../roamies/sfx.js'), host = read('../../../roamies/host.js'), agent = read('../../../roamies/agent.js');
const ink = read('../../../roamies/ink.js'), dither = read('../../../roamies/10-dither.js'), side = read('../sidekick.mjs');

// sfx.js, run for real with a fake Web Audio: what each caller name plays.
const started = [];
class AudioContext {
  constructor() { this.state = 'running'; this.destination = {}; this.t = 0; }
  get currentTime() { return (this.t += 5); } // past every repeat gap
  resume() {}
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  createBufferSource() { const s = { connect() {}, start: () => started.push(s.buffer.name) }; return s; }
  decodeAudioData(b) { return Promise.resolve({ name: b.name }); }
}
const ctx = {
  Roamie: {}, ROAMIE_AUTOSOUND: true, AudioContext, URL, location: { href: 'file:///r/' }, document: {},
  localStorage: { getItem: () => null, setItem() {} }, addEventListener() {},
  fetch: async (u) => ({ arrayBuffer: async () => ({ name: String(u).split('/').pop().replace('.wav', '') }) }),
};
ctx.window = ctx;
vm.runInNewContext(sfxSrc, ctx);
await new Promise((r) => setTimeout(r, 10));
const play = (n) => { const k = started.length; ctx.Roamie.sfx.play(n); return started[k] ?? null; };
assert.equal(play('wake'), null, "the pointer-idle 'wake' (10-dither.js) is silent");
assert.match(dither, /S\(asleep \? 'yawn' : 'wake'\)/, 'that is the name it uses');
assert.equal(play('hydra_wake'), 'wake', 'waking Hydra chimes');
for (const n of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) assert.equal(play(n), null, `${n} is no sound (and no throw)`);
assert.equal(play('done'), 'done');

// Host chimes: every overlay window gets the sidecar's messages; only the one holding Hydra plays them.
assert.match(host, /m\.kind === 'power'\) \{ Roamie\.asleep = !!m\.asleep; if \(m\.asleep && m\.sound && getAgent\(\)\) Roamie\.sfx\?\.play\('sleep'\);/);
// Build 4 E4: the wake and listen chimes moved to the voice helper (cue.swift), which plays every cue; the overlay
// plays neither, and the wake greeting and its listen_after are gone (every wake listens at once).
assert.doesNotMatch(host, /listen_after|play\('hydra_wake'\)|play\('listen'\)/);
assert.match(host, /m\.kind === 'woke'\) \{ Roamie\.wokeAt = performance\.now\(\); return; \}/);
// Every other host play sits after the overlay's agent check (agentEvent and onVoice return without one).
const before = host.slice(0, host.indexOf('if (!getAgent()) return;\n    if (m.kind === \'agents\')'));
const loose = [...before.matchAll(/Roamie\.sfx\?\.play\('(\w+)'\)/g)].map((m) => m[1]);
assert.deepEqual(loose.sort(), ['done', 'sleep'], 'no other host sound outside a check');
assert.match(host, /function agentEvent\(e\) \{\n    const a = getAgent\(\);\n    if \(!a\) return;/, "done: Hydra's overlay only");
assert.match(host, /function onVoice\(m\) \{[\s\S]{0,300}const a = getAgent\(\);\n    if \(!a\) return;/, 'listen and heard: Hydra\'s overlay only');

// 'done': once per finished task. A tool animation ending is silent; the request's end chimes if a tool ran,
// unless that end wasn't a finished task (a retry follows, or it was stopped: that ends as an error line).
assert.doesNotMatch(agent, /k\.S\(final \? 'done' : 'error'\)/, 'no chime per tool');
assert.match(host, /case 'start':[\s\S]{0,600}toolsRan = false;/);
// A talk goes from the owner's last word to Hydra's voice with no sound between: not heard, not working, not done.
for (const n of ['heard', 'toolstart', 'working', 'pending']) assert.equal(play(n), null, `${n} is silent`);
{
  const startCase = host.match(/\n      case 'start':\n([\s\S]*?)\n        a\.working\?\.\(true\);/)[1].replace(/[\s\S]*responding = true;/, '');
  const chime = host.match(/if \(toolsRan[^\n]+play\('done'\);/)[0];
  const ends = (e) => { const c = { e, played: [], Roamie: { sfx: { play: (n) => c.played.push(n) } } }; vm.runInNewContext(`let toolsRan, talked; ${startCase}\n toolsRan = true; e = { type: 'done' }; ${chime}`, c); return c.played; };
  assert.deepEqual(ends({ type: 'start', said: true }), [], 'a spoken request ends in words alone');
  assert.deepEqual(ends({ type: 'start' }), ['done'], 'a typed one still chimes');
  const starts = side.match(/e: \{ type: 'start'[^\n]*/g);
  assert.equal(starts.length, 3); assert.ok(starts.every((x) => /said: true/.test(x)), 'every road says when it was spoken');
  assert.doesNotMatch(side, /send\(\{ type: 'pending'/, 'no loop in the voice helper');
}
// toolsRan only where a tool visual shows: a tool with no animation (listing commitments) or one run while the mic
// is open shows nothing, so it earns no 'done'. The real case 'tool' block, run against stubs.
const toolCase = host.match(/\n      case 'tool':\n([\s\S]*?)\n      case 'tool_end':/)[1];
for (const [e, listen, notch, want] of [
  [{ anim: null }, null, false, false], [{ anim: { tool: 'files' } }, { open: true }, false, false],
  [{ id: 1, anim: { tool: 'files' } }, null, false, true], [{ anim: { tool: 'web' } }, null, true, true],
]) {
  const c = { e, listen, toolsRan: false, research: false, fromWeb: false, jobs: [], notchOn: () => notch, N: () => ({ tool() {} }),
    endTalk() {}, playTools() {}, panel: () => null, webStatus: () => '', toolWords: () => '' };
  vm.runInNewContext(`switch ('tool') { case 'tool':\n${toolCase} }`, c);
  assert.equal(c.toolsRan, want, JSON.stringify({ e, listen, notch }));
}
// Build 4 E4: no 'working' chime per tool any more (16 tools made 16 chimes); the tag still draws on the desktop even
// with the orb attached (only bubbles and the orb itself hide then).
assert.doesNotMatch(agent, /k\.S\('toolstart'\)|k\.S\('listen'\)/);
const over = agent.match(/\n      over: \(ctx, env\) => \{([\s\S]*?)\n      \},/)[1];
assert.match(over, /\n        if \(tool\) drawTag\(ctx, tool\);/);
assert.doesNotMatch(over, /orbAttached/);
assert.match(host, /case 'done':\n        responding = false;\n        if \(toolsRan && !talked && !e\.stopped\) Roamie\.sfx\?\.play\('done'\);\n        toolsRan = false;/);
assert.match(side, /if \(retryNext \|\| goesOnAfter\(\)\) \{ if \(!controller\.signal\.aborted\) voice\?\.end\(\); ui\(\{ kind: 'agent', e: \{ type: 'done', stopped: true \} \}\); \}/);
// Build 4 E1: a quiet stop (sleep) now says why, as an error line, which never chimes 'done' either.
const failure = side.match(/const exhausted = retryEnd[^\n]*\n\s*const how = stalled[^\n]*;/)?.[0];
assert.ok(failure, 'the prompt determines how its failure ended');
for (const [stalled, aborted, quiet, retryEnd, viewStopped, want] of [
  [false, false, false, false, false, 'error'], [true, true, false, false, false, 'stall'],
  [false, true, true, false, false, 'sleep'], [false, true, false, false, false, 'stop'],
  [false, true, false, true, true, 'stop'], [false, true, false, true, false, 'retry'],
]) {
  const got = vm.runInNewContext(`${failure}\nhow`, { stalled, quiet, retryEnd, controller: { signal: { aborted } }, rvTurn: { signal: { aborted: viewStopped } } });
  assert.equal(got, want);
}
assert.match(side, /ui\(\{ kind: 'agent', e: \{ type: 'error', message: msg, speech: sid, \.\.\.\(listen && \{ listen \}\) \} \}\);/);
assert.doesNotMatch(host.match(/\n      case 'error':\n([\s\S]*?)\n        break;/)[1], /sfx\?\.play\('done'\)/, 'every error ending remains silent');
// The real case 'done' block, run against stubs: one chime with tools, none without, none when stopped.
const doneCase = host.match(/\n      case 'done':\n([\s\S]*?)\n        break;/)[1].split('\n').slice(0, 3).join('\n');
for (const [ran, e, want] of [[true, {}, ['done']], [false, {}, []], [true, { stopped: true }, []]]) {
  const got = [];
  vm.runInNewContext(doneCase, { e, toolsRan: ran, talked: false, responding: true, Roamie: { sfx: { play: (n) => got.push(n) } } });
  assert.deepEqual(got, want, JSON.stringify({ ran, e }));
}

// Model-requested sounds: draw.mjs lets the model name a sound; the overlay plays none of them, nor for a handoff.
assert.match(ink, /async sfx\(\) \{\},/);
assert.match(ink, /async handoff\(m\) \{ leaveAfter\(/);
console.log('sound tests: passed');
