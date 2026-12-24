// Each agent's face: three linked rings on an 18 point square, as [x, y, half width, half height, tilt]. The menu bar and
// Hydra's chat both draw from this list.
const round = (x, y, r) => [x, y, r, r, 0];
const FACES = {
  hydra: [round(9, 6, 4.5), round(5.9, 11.4, 4.5), round(12.1, 11.4, 4.5)],
  scout: [round(6.8, 6.8, 5.7), round(12.3, 12.3, 2.7), round(15.3, 15.3, 1.7)],
  builder: [round(7.6, 12.6, 4.4), round(7.6, 6.8, 3.2), round(7.6, 2.9, 1.9)],
  writer: [[4.6, 9, 6.4, 2.6, -1.15], [9, 9, 6.4, 2.6, -1.15], [13.4, 9, 6.4, 2.6, -1.15]],
  reviewer: [round(4.8, 10.2, 3.9), round(13.2, 10.2, 3.9), round(9, 7.6, 2)],
  tidier: [round(9, 9, 7.8), round(9, 11.4, 5), round(9, 13.9, 2.2)],
};

export function face(id) {
  if (Object.hasOwn(FACES, id)) return FACES[id];
  const seed = [...String(id)].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)) >>> 0, 7), turn = (seed % 12) * Math.PI / 6;
  return [4.6, 3.6, 2.8].map((r, i) => { const at = turn + i * Math.PI * 2 / 3; return round(+(9 + 3.6 * Math.cos(at)).toFixed(2), +(9 + 3.6 * Math.sin(at)).toFixed(2), r); });
}
