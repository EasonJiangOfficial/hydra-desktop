import { readFileSync, rmSync, writeFileSync } from 'node:fs';

const FRESH_MS = 10 * 60_000, KEEP = 200;

export function createOpenTurn(file, { now = Date.now } = {}) {
  const drop = () => { try { rmSync(file, { force: true }); } catch {} };
  return {
    begin(text) {
      const said = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, KEEP);
      if (!said) return;
      try { writeFileSync(file, JSON.stringify({ at: now(), said }), { mode: 0o600 }); } catch {}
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
export const leftOverLine = (said) => `I was restarted before I finished: “${said}”. Say “try again” and I'll pick it up.`;
