import { isPasswordApp } from './safety.mjs';

const asked = /\b(?:my |the )?(other|second|left|right|left[- ]hand|right[- ]hand|external) (?:screen|monitor|display)\b(?! (?:side|edge|corner|half))/i;

const correct = /\b(?:(?:is|isn't|was|are|aren't) (?:this|that|it|these)|(?:this|that|it)(?: is|'s| isn't| was| looks like| seems like)|(?:am|are) (?:i|we|you)(?: \w+){0,2}|(?:i'm|we're|you're)(?: \w+){0,2})(?: (?:really|even|not|actually|still))? (?:the )?right (?:screen|monitor|display)\b|\bright (?:screen|monitor|display) (?:to|for|where|if)\b|\b(?:to|find|open|show me|reach) (?:the |my )?right screen (?:in|of|inside|within)\b/i;
// "Go to the right screen" alone: the monitor on the right, or the correct page of the app. Nobody can tell, so it is asked.
const unclear = /\b(?:(?:go|get|navigate|jump|head|(?:take|bring|get) (?:me|us)) to|find|open) (?:the |my )?right screen(?:,? (?:please|now|hydra))*[.!?\s]*$/i;

/** The screen a window sits on, counted from the left, or 0 when it is on none of them. */
export function screenOf(window, displays) {
  const [x, y, width, height] = window?.bounds ?? [], cx = x + width / 2, cy = y + height / 2;
  return leftToRight(displays).findIndex(([dx, dy, dw, dh]) => cx >= dx && cx < dx + dw && cy >= dy && cy < dy + dh) + 1;
}
const leftToRight = (displays) => [...displays ?? []].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

/** The top window of the screen the words name. Null: they name none, only one is connected, or it is that screen already.
 *  unclear: the words may mean the correct page as well as the monitor on the right. */
export async function otherScreenWindow(words, hands) {
  const which = asked.exec(words.replace(/’/g, "'").replace(correct, ''))?.[1]?.toLowerCase();
  if (!which) return null;
  const [list, front] = await Promise.all([hands('windows', 'all'), hands('locate', 'front').catch(() => null)]);
  const count = list?.displays?.length ?? 0;
  if (count < 2) return null;
  const at = (window) => screenOf(window, list.displays), here = at(front?.window);
  const on = which.startsWith('left') ? (screen) => screen === 1 : which.startsWith('right') ? (screen) => screen === count : (screen) => screen > 0 && screen !== here;
  if (here && on(here)) return null;
  if (which === 'right' && unclear.test(words)) return { unclear: true };
  const window = list.windows.find((w) => on(at(w)) && !isPasswordApp(w.app));
  return window ? { id: window.id, app: window.app } : { none: true };
}
