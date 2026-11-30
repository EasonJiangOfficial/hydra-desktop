import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { VPS_QWEN_EFFORT, VPS_QWEN_MODEL, VPS_QWEN_NAME, VPS_QWEN_PROVIDER } from '../vps-model.mjs';

const WEB_SCHEMA = 'src/lib/agent/relay-schema.ts';

assert.equal(process.argv.length, 4, 'Usage: node test/relay-schema-parity.mjs /absolute/path/to/Hydra <full Web commit SHA>');
const [, , webCheckout, webCommit] = process.argv;
assert.match(webCommit, /^[0-9a-f]{40}$/, 'Pass the exact approved Web commit SHA.');
const blob = (file) => execFileSync('git', ['-C', webCheckout, 'cat-file', 'blob', `${webCommit}:${file}`], {
  env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
});
const web = blob(WEB_SCHEMA);
const desktop = readFileSync(new URL('../relayschema.mjs', import.meta.url));
assert.ok(desktop.equals(web), 'Desktop relayschema.mjs differs from the pinned Hydra web relay-schema.ts');
const catalog = blob('src/lib/agent/models.ts').toString('utf8');
const id = /^export const VPS_QWEN_MODEL = "([^"]+)";$/m.exec(catalog)?.[1];
const model = /\[VPS_QWEN_MODEL\]: \{ provider: "([^"]+)", label: "([^"]+)", name: "([^"]+)", efforts: \["([^"]+)"\] \}/.exec(catalog);
assert.equal(id, VPS_QWEN_MODEL);
assert.deepEqual(model?.slice(1), [VPS_QWEN_PROVIDER, VPS_QWEN_NAME, VPS_QWEN_NAME, VPS_QWEN_EFFORT]);
console.log(`Relay schema matches Hydra web commit ${webCommit} byte for byte.`);
