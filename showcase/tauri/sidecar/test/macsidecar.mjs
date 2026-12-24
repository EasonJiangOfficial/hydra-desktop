// The real sidecar in an empty home, with no network but the fakes given here: ask() is one call over the bridge, as the Mac app sends it.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export function startSidecar(home, preload) {
  const waiting = new Map(), pushes = [], log = { text: '' };
  let next = 0;
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, fileURLToPath(new URL('../sidekick.mjs', import.meta.url))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', HOME: home, USERPROFILE: home, TMPDIR: home, ROAMIES_DATA_DIR: home, ROAMIES_HANDS: '', ROAMIES_REMOTE: '' },
  });
  child.stderr.on('data', (chunk) => { log.text += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    log.text += `${line}\n`;
    const m = JSON.parse(line);
    if (m.type !== 'hydra_push') return;
    pushes.push(m.msg);
    const res = m.msg.res;
    if (res) { waiting.get(res.id)?.(res.result); waiting.delete(res.id); }
  });
  const tell = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  const ask = (cmd, extra = {}) => new Promise((resolve, reject) => {
    const id = ++next, late = setTimeout(() => reject(new Error(`${cmd}: no answer`)), 20_000);
    waiting.set(id, (result) => { clearTimeout(late); resolve(result); });
    tell({ type: 'bridge_req', id, cmd, ...extra });
  });
  return {
    pushes, log, tell, ask,
    read: () => ask('macSettings'),
    change: (what, value, slot) => ask('setMacSettings', { change: { do: what, value, ...(slot ? { for: slot } : {}) } }),
    stop: async () => { const gone = new Promise((r) => child.once('close', r)); child.kill('SIGKILL'); await gone; },
  };
}
