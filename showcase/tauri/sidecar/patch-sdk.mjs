import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const version = '5.105.0';
for (const name of ['gg-agent', 'gg-ai']) {
  const pkg = JSON.parse(readFileSync(new URL(`node_modules/@kenkaiiii/${name}/package.json`, import.meta.url)));
  if (pkg.version !== version) throw new Error(`Review the Responses retry patch before building ${name}@${pkg.version}. The patch targets ${version}.`);
}

const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve('patch-package'), '--error-on-fail'], { stdio: 'inherit' });
