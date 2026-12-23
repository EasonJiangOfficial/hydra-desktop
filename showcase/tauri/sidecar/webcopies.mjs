import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

/** How a sentence finds an action is written once, in Hydra web. These are made from it, never by hand: node webcopies.mjs <web checkout> <full commit> */
export const COPIES = { 'action-rank.mjs': 'src/lib/agent/find-actions.ts', 'action-words.mjs': 'src/lib/agent/action-words.ts' };
export const fingerprint = (body) => createHash('sha256').update(body).digest('hex');
export const bodyFrom = (source) => `${stripTypeScriptTypes(source).split('\n').map((line) => line.trimEnd()).filter(Boolean).join('\n')}\n`;
export const partsOf = (text) => { const at = text.indexOf('\n') + 1; return { head: text.slice(0, at), body: text.slice(at) }; };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , checkout, commit] = process.argv;
  if (!checkout || !/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('Usage: node webcopies.mjs /absolute/path/to/Hydra <full Web commit SHA>');
  for (const [file, source] of Object.entries(COPIES)) {
    const body = bodyFrom(execFileSync('git', ['-C', checkout, 'cat-file', 'blob', `${commit}:${source}`], { encoding: 'utf8', maxBuffer: 1 << 26 }));
    writeFileSync(new URL(file, import.meta.url), `// Made by webcopies.mjs from Hydra web ${commit.slice(0, 12)} ${source}. sha256 ${fingerprint(body)}\n${body}`);
  }
}
