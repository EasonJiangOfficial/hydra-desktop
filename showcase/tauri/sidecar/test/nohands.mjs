/** For tests on the real Mac tools: no hands helper, no `open` and no script runner can start, whatever a test forgot. Import it before anything that loads tools.mjs. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const none = fs.mkdtempSync(path.join(os.tmpdir(), 'no-hands-'));
for (const name of ['open', 'osascript']) fs.writeFileSync(path.join(none, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
process.on('exit', () => fs.rmSync(none, { recursive: true, force: true }));
process.env.PATH = `${none}:${process.env.PATH}`;
process.env.ROAMIES_HANDS = '/nowhere/hands';
