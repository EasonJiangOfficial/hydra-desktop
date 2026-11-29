import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const WEB_SCHEMA = 'src/lib/agent/relay-schema.ts';

assert.equal(process.argv.length, 4, 'Usage: node test/relay-schema-parity.mjs /absolute/path/to/Hydra <full Web commit SHA>');
const [, , webCheckout, webCommit] = process.argv;
assert.match(webCommit, /^[0-9a-f]{40}$/, 'Pass the exact approved Web commit SHA.');
const web = execFileSync('git', ['-C', webCheckout, 'cat-file', 'blob', `${webCommit}:${WEB_SCHEMA}`], {
  env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
});
const desktop = readFileSync(new URL('../relayschema.mjs', import.meta.url));
assert.ok(desktop.equals(web), 'Desktop relayschema.mjs differs from the pinned Hydra web relay-schema.ts');
console.log(`Relay schema matches Hydra web commit ${webCommit} byte for byte.`);
