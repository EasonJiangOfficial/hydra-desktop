// The user's own API keys (Fish Audio), kept the safest way each system offers:
// - macOS: the login keychain, through the signed roamies-hands helper (secret-get/-set/-delete). Encrypted,
//   locked with their Mac login, readable without a prompt only by that helper.
// - Windows: DPAPI (encrypted for this Windows user only), stored in ~/Roamies/Data/secrets.json.
// - Linux: the desktop's keyring (GNOME Keyring, KWallet or KeePassXC, through the Secret Service), with secret-tool.
// The secret travels on stdin/stdout, never in a command line. There's no plain-text fallback: if the safe
// store fails, the key isn't saved. ROAMIES_DATA_DIR test runs without the helper use a file in that folder.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HYDRA_KEY_SECRET } from './hydralink.mjs';

const NAME = /^[a-z0-9-]{1,40}$/;

// Run a command with `input` on stdin; resolves { code, stdout, stderr }, never rejects.
export const runInput = (cmd, args, input = '', timeout = 15000, started = () => {}) => new Promise((res) => {
  let p;
  try { p = spawn(cmd, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return res({ code: -1, stdout: '', stderr: String(e) }); }
  started(p);
  let stdout = '', stderr = '';
  const t = setTimeout(() => p.kill(), timeout);
  p.stdout.on('data', (d) => { stdout += d; });
  p.stderr.on('data', (d) => { stderr += d; });
  p.on('error', (e) => { clearTimeout(t); res({ code: -1, stdout, stderr: String(e) }); });
  p.on('close', (code) => { clearTimeout(t); res({ code, stdout, stderr }); });
  p.stdin.on('error', () => {});
  p.stdin.end(input);
});

// The helper that holds macOS's question about a saved key: one at a time, and it never outlives this process.
let question = null, questions = Promise.resolve(), leaving = false;
export function endQuestion() { leaving = true; question?.kill('SIGKILL'); question = null; }
/** Ends it on every way out of this process that can be caught. A signal still ends the process as that signal. */
export function endQuestionAtExit(proc = process) {
  proc.once('exit', endQuestion);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) proc.once(signal, () => { endQuestion(); proc.kill(proc.pid, signal); });
}
function askMac(exec, cmd, args, deadline) {
  const mine = questions.then(async () => {
    if (leaving) throw new Error('Hydra is closing.');
    let child = null;
    try { return await exec(cmd, args, '', deadline, (p) => { question = child = p; }); } finally { if (question === child) question = null; }
  });
  questions = mine.catch(() => {});
  return mine;
}

/** Runs load once and resolves when that first try is done. If it fails (the keychain is locked, or its prompt went
 *  unanswered) it tries again in the background after each delay, the last one repeating, until it works. */
/** macOS refuses this key for good (another signature saved it): asking again never helps, only saving it again does. */
export const keyRefused = (error) => /\(-25293\)/.test(String(error?.message ?? error));
/** An entry another build saved can be out of reach for good. The key then goes in a second one, and that is read first. */
const second = (name) => `${name}-2`;
export async function saveOver(store, name, value) {
  try { await store.set(name, value); } catch (error) { if (!keyRefused(error)) throw error; return store.set(second(name), value); }
  await store.delete(second(name)).catch(() => {}); // an older one must not win
}
export async function readNewest(store, name, how) {
  let refused = null;
  for (const one of [second(name), name]) {
    try { const value = await store.get(one, how); if (value) return value; } catch (error) { if (!keyRefused(error)) throw error; refused = error; }
  }
  if (refused) throw refused;
  return null;
}
export const deleteAll = (store, name) => Promise.all([name, second(name)].map((one) => store.delete(one)));
export function retryLoad(load, { delays = [30_000, 60_000, 120_000, 300_000, 600_000], schedule = setTimeout, onError = () => {}, final = () => false } = {}) {
  let n = 0, said = null;
  const attempt = () => Promise.resolve().then(() => load()).catch((e) => {
    if (said !== e?.message) onError(e);
    said = e?.message;
    if (final(e)) return;
    schedule(attempt, delays[Math.min(n++, delays.length - 1)])?.unref?.();
  });
  return attempt();
}

/** The saved keys macOS won't hand to this build. Each is told once and then left alone, until the person says allow():
 *  only that makes macOS ask. A load is given { ask } for the store and does nothing when its key is already in use. */
export function createKeyDoor({ log = () => {}, changed = () => {}, schedule } = {}) {
  const shut = new Map();
  let asking = null, retrying = null;
  const door = {
    get shut() { return [...shut.keys()]; },
    get asking() { return !!asking; },
    load(name, load, label = name) {
      return retryLoad(() => load({ ask: false }), { schedule, final: keyRefused, onError: (error) => {
        log(label, error.message);
        if (keyRefused(error)) { shut.set(name, { load, label }); changed(); }
      } });
    },
    opened(name) { if (shut.delete(name)) changed(); },
    /** The person may have let Hydra in since: looks again without a question. For moments that mean something, never a timer. */
    retry() {
      if (asking || !shut.size) return Promise.resolve();
      return retrying ??= (async () => {
        for (const [name, { load, label }] of [...shut]) {
          try { await load({ ask: false }); if (shut.delete(name)) changed(); } catch (error) { if (!keyRefused(error)) log(label, error.message); }
        }
      })().finally(() => { retrying = null; });
    },
    allow() {
      return asking ??= (async () => {
        changed();
        for (const [name, { load, label }] of [...shut].sort(([one], [two]) => (two === HYDRA_KEY_SECRET) - (one === HYDRA_KEY_SECRET))) {
          try { await load({ ask: true }); shut.delete(name); } catch (error) { log(label, error.message); }
        }
      })().finally(() => { asking = null; changed(); });
    },
  };
  return door;
}

const lastJson = (s) => { try { return JSON.parse(String(s).trim().split('\n').pop() || '{}'); } catch { return {}; } };

/** A secret store for this machine. `exec` is runInput (tests swap it). */
export function createSecrets({ platform = process.platform, hands = '', dataDir = '', exec = runInput } = {}) {
  const check = (name) => { if (!NAME.test(name)) throw new Error('bad secret name'); };

  if (platform === 'darwin' && hands) {
    const reads = new Map();
    // Only the pairing key can ask on startup, and any key once the person says so (ask). macOS's question stays open until
    // they answer it, the next morning too: nothing waits for it (the link to Hydra starts when the key comes).
    const permissionDeadline = 24 * 60 * 60_000;
    let canAskForDevice = process.env.HYDRA_SILENT_KEYCHAIN !== '1';
    async function read(name, ask) {
      const first = name === HYDRA_KEY_SECRET && canAskForDevice, interactive = ask || first;
      if (first) canAskForDevice = false;
      const args = interactive ? ['secret-get', name] : ['secret-get', name, '--no-ui'];
      const result = interactive ? await askMac(exec, hands, args, permissionDeadline) : await exec(hands, args, '');
      const r = lastJson(result.stdout);
      if (!r.ok) throw new Error(r.error || 'keychain unavailable');
      return r.found ? r.value : null;
    }
    return {
      kind: 'keychain',
      async get(name, { ask = false } = {}) {
        check(name);
        if (reads.has(name)) return reads.get(name);
        const pending = read(name, ask).finally(() => {
          if (reads.get(name) === pending) reads.delete(name);
        });
        reads.set(name, pending);
        return pending;
      },
      async set(name, value) {
        check(name);
        reads.delete(name);
        const r = lastJson((await exec(hands, ['secret-set', name], value)).stdout);
        if (!r.ok) throw new Error(r.error || 'keychain unavailable');
      },
      async delete(name) {
        check(name);
        reads.delete(name);
        const r = lastJson((await exec(hands, ['secret-delete', name])).stdout);
        if (!r.ok) throw new Error(r.error || 'keychain unavailable');
      },
    };
  }

  // Encrypted blobs (Windows) or, in test runs only, plain values: one JSON file, owner-only.
  const fileStore = (file, seal, unseal, kind) => {
    const read = async () => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return {}; } };
    const write = async (all) => {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
      await fs.rename(tmp, file);
    };
    return {
      kind,
      async get(name) { check(name); const v = (await read())[name]; return v == null ? null : unseal(v); },
      async set(name, value) { check(name); const all = await read(); all[name] = await seal(value); await write(all); },
      async delete(name) { check(name); const all = await read(); if (name in all) { delete all[name]; await write(all); } },
    };
  };

  if (platform === 'win32') {
    const ps = (script, input) => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], input);
    const PRE = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $i=[Console]::In.ReadToEnd().Trim();";
    const dpapi = async (script, input) => {
      const r = await ps(`${PRE} ${script}`, input);
      const out = r.stdout.trim();
      if (r.code !== 0 || !out) throw new Error('Windows could not protect the key');
      return out;
    };
    return fileStore(
      path.join(dataDir, 'secrets.json'),
      (v) => dpapi("[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($i),$null,'CurrentUser'))", v),
      (b) => dpapi("[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($i),$null,'CurrentUser'))", b),
      'dpapi',
    );
  }

  if (platform === 'linux') {
    const attrs = (name) => ['service', 'com.easonjiang.hydra', 'account', name];
    // secret-tool missing, or no keyring answering on the session bus: say which, so it can be fixed.
    const problem = (r) => {
      if (r.code === -1 && /ENOENT/.test(r.stderr)) return 'secret-tool isn\'t installed (it comes in libsecret-tools on Debian and Ubuntu, libsecret on Fedora and Arch)';
      const why = String(r.stderr || '').trim().split('\n').pop().slice(0, 160);
      return `the keyring didn't answer${why ? ` (${why})` : ''}; a keyring app such as GNOME Keyring or KWallet needs to be running`;
    };
    return {
      kind: 'keyring',
      async get(name) {
        check(name);
        const r = await exec('secret-tool', ['lookup', ...attrs(name)]);
        if (r.code === 0) return r.stdout || null;
        // Not found: exit 1 with nothing said. Anything said is a keyring that couldn't be reached.
        if (r.code === 1 && !String(r.stderr).trim()) return null;
        throw new Error(problem(r));
      },
      async set(name, value) {
        check(name);
        const r = await exec('secret-tool', ['store', '--label', `Hydra: ${name}`, ...attrs(name)], value);
        if (r.code !== 0) throw new Error(problem(r));
      },
      async delete(name) {
        check(name);
        const r = await exec('secret-tool', ['clear', ...attrs(name)]);
        if (r.code !== 0 && String(r.stderr).trim()) throw new Error(problem(r));
      },
    };
  }

  if (process.env.ROAMIES_DATA_DIR) return fileStore(path.join(dataDir, 'test-secrets.json'), (v) => v, (v) => v, 'test-file');
  return { kind: 'none', get: async () => null, set: async () => { throw new Error('no safe place to keep keys on this system'); }, delete: async () => {} };
}
