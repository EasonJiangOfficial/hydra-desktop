import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPhoneViewConsent } from '../phoneview-consent.mjs';
import { writeJson } from '../store.mjs';

// The preference and its APFS directory durability checks run only on macOS.
if (process.platform !== 'darwin') process.exit(0);

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hydra-phone-consent-'));
const data = path.join(root, 'Data');
const file = path.join(data, 'settings.json');
const revocation = path.join(root, 'phone-view-off');
const disk = async () => JSON.parse(await fs.readFile(file, 'utf8')).phoneView;
let writes = 0, incomplete = false;
const requested = [];
const make = () => createPhoneViewConsent({
  revocation,
  clearPreference() {},
  onChange() {},
  async write(on) {
    writes++;
    requested.push(on);
    await writeJson(file, { phoneView: on }, { backup: true, verify: true });
    if (incomplete && on) throw new Error('interrupted after replacing the file');
    assert.equal(await disk(), on);
  },
});

try {
  await fs.mkdir(data);
  await fs.writeFile(file, JSON.stringify({ phoneView: true }));
  await fs.writeFile(`${file}.bak`, JSON.stringify({ phoneView: true }));
  let consent = make();
  await consent.restore(await disk());
  assert.equal(consent.state().on, true, 'the existing opt-in is retained on a healthy restart');

  await fs.chmod(data, 0o500);
  const off = consent.set(false);
  assert.equal(consent.state().on, false, 'stopping does not wait for storage');
  await Promise.all([off, consent.set(false)]);
  assert.equal(consent.state().issue, 'Phone View is off. Hydra could not update the settings file.');
  assert.equal(await disk(), true, 'the read-only settings file still has the old opt-in');
  await fs.access(revocation);
  await fs.chmod(data, 0o700);
  consent = make();
  await consent.restore(await disk());
  assert.equal(consent.state().on, false, 'repair and relaunch still honor the off marker');

  incomplete = true;
  await consent.set(true);
  assert.equal(consent.state().on, false, 'a partially persisted enable cannot start polling');
  assert.equal(await disk(), false);
  await fs.access(revocation);
  incomplete = false;
  writes = 0;
  await Promise.all([consent.set(true), consent.set(true)]);
  assert.equal(writes, 1, 'concurrent explicit on is idempotent');
  assert.equal(consent.state().on, true);
  assert.equal(await disk(), true);
  await assert.rejects(fs.access(revocation), { code: 'ENOENT' });

  await fs.chmod(data, 0o500);
  await fs.chmod(root, 0o500);
  await consent.set(false);
  assert.equal(consent.state().on, false);
  assert.equal(consent.state().issue, 'Phone View is off for this session. Hydra could not save the opt-out.');
  assert.equal(consent.state().unsavedOptOut, true);
  const failedReload = make();
  await failedReload.restore(await disk());
  assert.equal(failedReload.state().on, false, 'with both locations still unwritable, restart fails closed');
  assert.equal(failedReload.state().issue, 'Phone View is off. Hydra could not verify its saved setting.');

  const warning = consent.state().issue;
  const failedRetry = consent.set(false);
  assert.equal(consent.state().issue, warning, 'the warning stays during retry');
  await failedRetry;
  assert.equal(consent.state().unsavedOptOut, true, 'retry is still offered when both writes fail again');
  assert.equal(consent.state().issue, warning);

  await fs.chmod(root, 0o700);
  await fs.chmod(data, 0o700);
  requested.length = 0;
  const repairedRetry = consent.set(false);
  assert.equal(consent.state().issue, warning, 'the warning stays until the repaired write completes');
  assert.equal(consent.state().on, false);
  await repairedRetry;
  assert.deepEqual(requested, [false], 'retry only writes Off');
  assert.deepEqual(consent.state(), { on: false, saving: false, issue: null, unsavedOptOut: false });
  assert.equal(await disk(), false);
  const reload = make();
  await reload.restore(await disk());
  assert.equal(reload.state().on, false, 'the previously unsaved opt-out now survives relaunch');
} finally {
  await fs.chmod(root, 0o700);
  await fs.chmod(data, 0o700).catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}
console.log('phoneview consent: passed');
