import fs from 'node:fs';
import { quantile, summarize } from '../sidecar/turntrace.mjs';

const usage = 'node bench/voice-turns.mjs --logs <file.log>... | --ends <bench-end.jsonl>...\nPrints times only, never words. --ends reads what roamies-voice --bench-end wrote.';
const [mode, ...files] = process.argv.slice(2);
if (!files.length || !['--logs', '--ends'].includes(mode)) { console.error(usage); process.exit(2); }
const lines = files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n'));
const row = (name, values) => {
  const seen = values.filter(Number.isFinite);
  if (seen.length) console.log(`| ${name} | ${seen.length} | ${[0.5, 0.75, 0.95].map((q) => Math.round(quantile(seen, q))).join(' | ')} |`);
};
console.log('| Step (ms) | n | p50 | p75 | p95 |\n|---|---|---|---|---|');

if (mode === '--ends') {
  const clips = lines.filter(Boolean).map((line) => JSON.parse(line));
  for (const kind of ['old', 'new']) {
    const waits = clips.map((clip) => (clip[kind] - clip.speechEnd) * 1000);
    row(`speech end to turn end, ${kind}`, waits.filter((ms) => ms >= -50));
    console.log(`| cut off early, ${kind} | ${clips.filter((clip) => clip[kind] >= 0 && clip[kind] < clip.speechEnd - 0.05).length} of ${clips.length} | | | |`);
  }
  process.exit();
}

const events = lines.flatMap((line) => {
  const [, at, name, raw] = /^(\S+Z) (\S+) (.*)/.exec(line) ?? [];
  try { return at ? [{ at: Date.parse(at), name, data: JSON.parse(raw) }] : []; } catch { return []; }
});
const spoken = [];
let last = null;
for (const { at, name } of events) {
  if (name === 'voice_final') last = at;
  if (name === 'speech_first_audio' && last !== null) { if (at - last < 120_000) spoken.push(at - last); last = null; }
}
row('final words to first sound', spoken);
for (const [title, name] of [['finishing the words', 'voice_final'], ['voice service to first sound', 'speech_first_audio'], ['whole request', 'request_done'], ['one tool', 'tool_done']]) {
  row(title, events.filter((e) => e.name === name).map((e) => e.data?.ms));
}
const turns = events.filter((e) => e.name === 'turn_trace').map((e) => e.data);
for (const how of new Set(turns.map((t) => t.how))) {
  for (const [step, s] of Object.entries(summarize(turns.filter((t) => t.how === how)))) console.log(`| ${how || 'no route'}: speech end to ${step} | ${s.n} | ${s.p50} | ${s.p75} | ${s.p95} |`);
}
