/** The screen a window sits on, counted from the left, or 0 when it is on none of them. */
export function screenOf(window, displays) {
  const [x, y, width, height] = window?.bounds ?? [], cx = x + width / 2, cy = y + height / 2;
  return leftToRight(displays).findIndex(([dx, dy, dw, dh]) => cx >= dx && cx < dx + dw && cy >= dy && cy < dy + dh) + 1;
}
const leftToRight = (displays) => [...displays ?? []].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
