import fs from 'node:fs/promises';
import path from 'node:path';

const UNSAVED_OPT_OUT = 'Phone View is off for this session. Hydra could not save the opt-out.';

async function syncDirectory(dir) {
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

// The settings file is the only positive opt-in. This marker can only keep Phone View off.
export function createPhoneViewConsent({ revocation, write, clearPreference, onChange }) {
  let state = { on: false, saving: false, issue: null, unsavedOptOut: false };
  const update = (next) => {
    const wasOn = state.on;
    state = { ...state, ...next };
    onChange(wasOn !== state.on);
  };
  const markOff = async () => {
    await fs.mkdir(path.dirname(revocation), { recursive: true, mode: 0o700 });
    let handle;
    try { handle = await fs.open(revocation, 'wx', 0o600); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (handle) {
      try { await handle.sync(); } finally { await handle.close(); }
    }
    await syncDirectory(path.dirname(revocation));
  };
  const removeOff = async () => {
    await fs.unlink(revocation);
    await syncDirectory(path.dirname(revocation));
  };
  const isMarkedOff = async () => {
    try { await fs.lstat(revocation); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  };
  return {
    state: () => state,
    async restore(savedOn) {
      if (!savedOn) return;
      update({ saving: true });
      try {
        if (await isMarkedOff()) {
          clearPreference();
          update({ saving: false });
          return;
        }
        // Read-only settings cannot silently bring an old opt-in back to life.
        await write(true);
        update({ on: true, saving: false });
      } catch {
        clearPreference();
        update({ on: false, saving: false, issue: 'Phone View is off. Hydra could not verify its saved setting.' });
      }
    },
    async set(on) {
      if (state.saving || (state.on === on && !state.issue)) return;
      update({ on: on ? state.on : false, saving: true });
      if (on) {
        let attemptedOptIn = false;
        try {
          await markOff();
          attemptedOptIn = true;
          await write(true);
          await removeOff();
          update({ on: true, saving: false, issue: null, unsavedOptOut: false });
        } catch {
          clearPreference();
          // Even if removing the marker only partly succeeded, try to reassert both off records.
          const marked = await markOff().then(() => true, () => false);
          const saved = await write(false).then(() => true, () => false);
          const unsavedOptOut = (state.unsavedOptOut || attemptedOptIn) && !marked && !saved;
          const issue = unsavedOptOut ? UNSAVED_OPT_OUT : 'Phone View is off. Hydra could not save the opt-in.';
          update({ on: false, saving: false, issue, unsavedOptOut });
        }
        return;
      }
      clearPreference();
      const marked = await markOff().then(() => true, () => false);
      const saved = await write(false).then(() => true, () => false);
      const issue = saved ? null : marked ? 'Phone View is off. Hydra could not update the settings file.'
        : UNSAVED_OPT_OUT;
      update({ saving: false, issue, unsavedOptOut: !marked && !saved });
    },
  };
}
