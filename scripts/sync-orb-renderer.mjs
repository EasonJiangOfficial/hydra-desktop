#!/usr/bin/env node
// Orb-only staging sync. The source and output hashes can move into the shared
// manifest when W1/D1 land. This reads only committed files from the Web checkout.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const agent = 'src/components/agent';
const output = 'showcase/roamies/hydra-orb.js';
const manifestPath = 'showcase/orb-renderer.json';
const approved = '3899f8c1423fe23c16dc9f601de0372ba266534f';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(join(desktop, path), 'utf8'));

async function sync() {
  const check = process.argv.includes('--check');
  const [web, ...extra] = process.argv.slice(2).filter((arg) => arg !== '--check');
  if (!web || extra.length) throw new Error('Usage: node scripts/sync-orb-renderer.mjs [--check] <web-checkout>');
  const git = (...args) => execFileSync('git', ['-C', web, ...args], { maxBuffer: 8 * 1024 * 1024 });
  const commit = git('rev-parse', '--verify', `${approved}^{commit}`).toString().trim();
  let previous;
  try { previous = readJson(manifestPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous && previous.web !== commit) throw new Error(`The Orb manifest already points to ${previous.web}.`);

  const require = createRequire(join(desktop, 'showcase/tauri/sidecar/package.json'));
  const esbuild = require('esbuild');
  const locked = readJson('showcase/tauri/sidecar/package-lock.json').packages['node_modules/esbuild'].version;
  if (esbuild.version !== locked) throw new Error(`Install the sidecar lockfile: esbuild ${locked} is required.`);
  const source = mkdtempSync(join(tmpdir(), 'hydra-orb-source-'));
  try {
    execFileSync('tar', ['-xf', '-', '-C', source], { input: git('archive', commit, agent) });
    const entry = 'desktop-orb-entry.ts';
    writeFileSync(join(source, entry), `export { createOrb, frameDelay } from './${agent}/orb-canvas';\nexport { ORB_R } from './${agent}/orb-math';\n`);
    const bundle = await esbuild.build({
      absWorkingDir: source,
      entryPoints: [entry],
      bundle: true,
      format: 'iife',
      globalName: 'HydraOrb',
      target: 'safari16',
      outfile: output,
      write: false,
      metafile: true,
      banner: { js: `// Generated from Hydra Web ${commit} by scripts/sync-orb-renderer.mjs. Do not edit.` },
    });
    const bytes = bundle.outputFiles[0].contents;
    const paths = Object.keys(bundle.metafile.inputs).filter((path) => path !== entry).sort();
    const from = Object.fromEntries(paths.map((path) => [path, sha256(readFileSync(join(source, path)))]));
    const manifest = JSON.stringify({ web: commit, esbuild: locked, files: { [output]: { sha256: sha256(bytes), from } } }, null, 2) + '\n';
    const files = [[output, Buffer.from(bytes)], [manifestPath, Buffer.from(manifest)]];
    for (const [rel, data] of files) {
      const path = join(desktop, rel);
      let same = false;
      try { same = data.equals(readFileSync(path)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (same) continue;
      if (check) throw new Error(`${rel} differs from the generated Orb at ${commit}.`);
      const temporary = `${path}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, data, { flag: 'wx' });
        renameSync(temporary, path);
      } finally {
        rmSync(temporary, { force: true });
      }
    }
    console.log(`Orb renderer ${check ? 'verified' : 'synced'} from ${commit} (${paths.length} web files).`);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
}

sync().catch((error) => { console.error(error.message); process.exitCode = 1; });
