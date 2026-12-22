import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { safe } from './call-context.mjs';
import { maySaySecret } from './leaves-mac.mjs';

const FRESH_MS = 10 * 60_000, KEEP = 200;

export function createOpenTurn(file, { now = Date.now } = {}) {
  const drop = () => { try { rmSync(file, { force: true }); } catch {} };
  return {
    begin(text) {
      const words = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (!words) return;
      drop();
      try { writeFileSync(file, JSON.stringify({ at: now(), said: safe(words) && !maySaySecret(words) ? words.slice(0, KEEP) : '' }), { mode: 0o600, flag: 'wx' }); } catch {}
    },
    end: drop,
    takeLeftOver() {
      let left = null;
      try { left = JSON.parse(readFileSync(file, 'utf8')); } catch {}
      drop();
      return left && typeof left.said === 'string' && now() - left.at >= 0 && now() - left.at < FRESH_MS ? left.said : null;
    },
  };
}
export const leftOverLine = (said) => !said ? 'I was restarted before I finished your last request.' : `I was restarted before I finished: “${said}”. Say “try again” and I'll pick it up.`;
