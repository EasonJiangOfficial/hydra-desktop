import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const at = (p) => new URL(p, import.meta.url);
const scratch = mkdtempSync(path.join(os.tmpdir(), 'hydra-notification-sound-'));
try {
  // Render from the live recipe and compare each shipped cue. The web notification bell has the same byte pin.
  const sounds = at('../../../roamies/sounds/');
  const script = path.join(scratch, 'tools', 'sfx', 'render.mjs');
  mkdirSync(path.dirname(script), { recursive: true });
  cpSync(at('../../../../tools/sfx/render.mjs'), script);
  const render = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(render.status, 0, render.stderr);
  for (const name of readdirSync(sounds).filter((name) => name.endsWith('.wav'))) {
    assert.deepEqual(readFileSync(path.join(scratch, 'showcase', 'roamies', 'sounds', name)), readFileSync(new URL(name, sounds)), name);
  }
  assert.equal(createHash('sha256').update(readFileSync(new URL('notify.wav', sounds))).digest('hex'),
    '1f71e5b4c138bf7ab7db14622c10f309abe62dc37204fba25ed6f5b324897aa4');

  if (process.platform === 'darwin') {
    const data = path.join(scratch, 'HydraAgent', 'Data');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ sound: false, volume: 65, voice: false }));
    // Keep the real stdin handler and configuration. Stall auth and prevent outbound requests.
    const hooks = `export async function load(url, ctx, next) {
      const result = await next(url, ctx);
      if (!url.endsWith('/sidekick.mjs')) return result;
      const src = String(result.source), start = 'async function refreshAuthNow() {';
      if (!src.includes(start)) throw new Error('refreshAuthNow not found');
      return { ...result, source: src.replace(start, start + ' await new Promise(() => {});') };
    }`;
    const preload = `import { register } from 'node:module';
      globalThis.fetch = async () => { throw new Error('Network disabled in notification sound test'); };
      register(${JSON.stringify('data:text/javascript,' + encodeURIComponent(hooks))});`;
    const side = fileURLToPath(at('../sidekick.mjs'));
    const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), side], {
      cwd: path.dirname(side),
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: '/usr/bin:/bin', HOME: scratch, USERPROFILE: scratch, TMPDIR: scratch, ROAMIES_DATA_DIR: scratch, ROAMIES_HANDS: '', ROAMIES_REMOTE: '' },
    });
    const exited = new Promise((resolve) => child.once('close', resolve));
    const expected = [
      { type: 'notification_sound_volume', id: 7, volume: 0 },
      { type: 'notification_sound_volume', id: 8, volume: 65 },
      { type: 'notification_sound_volume', id: 9, volume: 0 },
      { type: 'notification_sound_volume', id: 10, volume: 37 },
      { type: 'notification_sound_volume', id: 11, volume: 37 },
    ];
    let errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    const ready = Promise.withResolvers(), reply = Promise.withResolvers();
    const seen = [], speechVolumes = [], helperVolumes = [], appSounds = [];
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch (error) { reply.reject(error); return; }
      if (message.type === 'ui' && message.msg.kind === 'volume') speechVolumes.push(message.msg);
      if (message.type === 'voice_play' && message.msg.cueVolume !== undefined) helperVolumes.push(message.msg);
      if (message.type === 'app_sound') appSounds.push(message);
      if (message.type !== 'notification_sound_volume') return;
      if (message.id === 6) { ready.resolve(); return; }
      seen.push(message);
      if (message.id === 11) reply.resolve();
    });
    const reject = (error) => { ready.reject(error); reply.reject(error); };
    child.on('error', reject);
    exited.then(() => reject(new Error(errors || 'Sidecar exited before answering the notification test')));
    // A fault while awaiting the readiness handshake is reported via ready.
    reply.promise.catch(() => {});

    const write = (message) => child.stdin.write(JSON.stringify(message) + '\n');
    const testSound = (id) => write({ type: 'bridge_req', id, cmd: 'testNotificationSound', volume: 100, file: '/bad.wav' });
    const timeout = setTimeout(() => reject(new Error(errors || 'Sidecar did not answer the notification test')), 4000);
    try {
      testSound(6);
      await ready.promise;
      const appSound = (kind) => write({ type: 'app_sound_request', kind, deadline: Date.now() + 1200 });
      appSound('reopen');
      testSound(7);
      write({ type: 'menu', id: 'sound' });
      appSound('reopen');
      testSound(8);
      write({ type: 'menu', id: 'volume:0' });
      appSound('task');
      testSound(9);
      write({ type: 'menu', id: 'volume:37' });
      appSound('task');
      write({ type: 'bridge_voice', muted: true });
      testSound(10);
      write({ type: 'bridge_voice', muted: false });
      testSound(11);
      await reply.promise;
      assert.deepEqual(seen, expected);
      assert.deepEqual(appSounds.map(({ kind, volume }) => ({ kind, volume })), [
        { kind: 'reopen', volume: 65 },
        { kind: 'task', volume: 37 },
      ]);
      assert.ok(speechVolumes.some((m) => m.v === 0.37 && m.speechV === 0), 'Mute affects only overlay speech');
      assert.ok(helperVolumes.some((m) => m.volume === 0 && m.cueVolume === 0.37), 'Mute affects only native speech');
    } finally {
      clearTimeout(timeout);
      lines.close();
      child.kill('SIGKILL');
      await exited;
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log('notificationtestsound: ok');
