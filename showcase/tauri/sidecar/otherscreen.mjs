import { isPasswordApp } from './safety.mjs';

const asked = /\b(?:my |the )?(other|second|left|right|left[- ]hand|right[- ]hand|external) (?:screen|monitor|display)\b(?! (?:side|edge|corner|half))/i;

/** The screen a window sits on, counted from the left, or 0 when it is on none of them. */
export function screenOf(window, displays) {
  const [x, y, width, height] = window?.bounds ?? [], cx = x + width / 2, cy = y + height / 2;
  return leftToRight(displays).findIndex(([dx, dy, dw, dh]) => cx >= dx && cx < dx + dw && cy >= dy && cy < dy + dh) + 1;
}
const leftToRight = (displays) => [...displays ?? []].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

/** The top window of the screen the words name. Null: they name none, only one is connected, or it is that screen already. */
export async function otherScreenWindow(words, hands) {
  const which = asked.exec(words)?.[1]?.toLowerCase();
  if (!which) return null;
  const [list, front] = await Promise.all([hands('windows', 'all'), hands('locate', 'front').catch(() => null)]);
  const count = list?.displays?.length ?? 0;
  if (count < 2) return null;
  const at = (window) => screenOf(window, list.displays), here = at(front?.window);
  const on = which.startsWith('left') ? (screen) => screen === 1 : which.startsWith('right') ? (screen) => screen === count : (screen) => screen > 0 && screen !== here;
  if (here && on(here)) return null;
  const window = list.windows.find((w) => on(at(w)) && !isPasswordApp(w.app));
  return window ? { id: window.id, app: window.app } : { none: true };
}
