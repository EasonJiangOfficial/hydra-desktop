/** The screen a window sits on, counted from the left, or 0 when it is on none of them. */
export function screenOf(window, displays) {
  const [x, y, width, height] = window?.bounds ?? [], cx = x + width / 2, cy = y + height / 2;
  return leftToRight(displays).findIndex(([dx, dy, dw, dh]) => cx >= dx && cx < dx + dw && cy >= dy && cy < dy + dh) + 1;
}
/** What a person calls each display: "left" and "right", or "upper" and "lower" when they stand on each other. Bounds in the order they are counted. */
export function displayWords(displays) {
  if (displays.length < 2 || displays.length > 3) return displays.map(() => '');
  const [a, b] = displays, stacked = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]) > Math.min(a[2], b[2]) / 2;
  if (displays.length === 2) return stacked ? (a[1] < b[1] ? ['upper', 'lower'] : ['lower', 'upper']) : ['left', 'right'];
  const middles = displays.map(([x, , w]) => x + w / 2);
  return displays.every((d, i) => !i || d[0] >= displays[i - 1][0] + displays[i - 1][2] / 2 && middles[i] > middles[i - 1]) ? ['left', 'middle', 'right'] : ['', '', ''];
}
const leftToRight = (displays) => [...displays ?? []].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
