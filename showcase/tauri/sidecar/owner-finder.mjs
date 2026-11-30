import { z } from 'zod';

/** A broker claim contains only the owner-selected session. The destination is fixed here. */
export async function openOwnerFinder(context, { open, alive, safeSession, signal, emit, done }) {
  const session = z.uuid().parse(context?.ownerFinderSession);
  async function beforeOpen() {
    signal.throwIfAborted();
    if (!await alive() || !safeSession(session)) throw new Error('The selected Mac session is no longer available.');
    signal.throwIfAborted();
  }
  await beforeOpen();
  emit({ type: 'tool', name: 'open', status: 'start', summary: 'Open Finder' });
  const result = await open({ target: 'Finder' }, { signal, beforeOwnerFinderOpen: beforeOpen });
  signal.throwIfAborted();
  if (typeof result !== 'string' || result.split('\n').at(-1) !== 'Opened Finder.') {
    throw new Error('Hydra could not confirm that Finder opened.');
  }
  emit({ type: 'tool', name: 'open', status: 'done', summary: 'Opened Finder.' });
  emit({ type: 'text', delta: 'Opened Finder.' });
  if ((await done()).length) emit({ type: 'error', code: 'computer_command_finished', message: 'Send another Computer task to continue.' });
}
