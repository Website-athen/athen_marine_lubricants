// Draws a picture code as an SVG made only of jittered line strokes (no <text>), so a bot reading the page
// source cannot just copy the letters out; it has to read the picture like a person does.
// Files starting with "_" in /api are not exposed as endpoints by Vercel.
const crypto = require('crypto');

// Glyphs on a 4 x 6 grid; each is a list of strokes (polylines). Look-alikes (0/O, 1/I, 2/Z, 5/S, 8/B, G/6) are left out.
const GLYPHS = {
  A: [[[0, 6], [0, 2], [2, 0], [4, 2], [4, 6]], [[0, 3.5], [4, 3.5]]],
  C: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5]]],
  D: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 1], [3, 0], [0, 0]]],
  E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
  F: [[[4, 0], [0, 0], [0, 6]], [[0, 3], [3, 3]]],
  H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
  J: [[[4, 0], [4, 5], [3, 6], [1, 6], [0, 5]]],
  K: [[[0, 0], [0, 6]], [[4, 0], [0, 3.5], [4, 6]]],
  L: [[[0, 0], [0, 6], [4, 6]]],
  M: [[[0, 6], [0, 0], [2, 3], [4, 0], [4, 6]]],
  N: [[[0, 6], [0, 0], [4, 6], [4, 0]]],
  P: [[[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]]],
  R: [[[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]], [[2, 3], [4, 6]]],
  T: [[[0, 0], [4, 0]], [[2, 0], [2, 6]]],
  U: [[[0, 0], [0, 5], [1, 6], [3, 6], [4, 5], [4, 0]]],
  V: [[[0, 0], [2, 6], [4, 0]]],
  W: [[[0, 0], [1, 6], [2, 3], [3, 6], [4, 0]]],
  X: [[[0, 0], [4, 6]], [[4, 0], [0, 6]]],
  Y: [[[0, 0], [2, 3], [4, 0]], [[2, 3], [2, 6]]],
  3: [[[0, 0], [4, 0], [2, 2.5], [3, 2.5], [4, 3.5], [4, 5], [3, 6], [0, 6]]],
  4: [[[3, 6], [3, 0], [0, 4], [4, 4]]],
  7: [[[0, 0], [4, 0], [1, 6]]]
};
const CHARS = Object.keys(GLYPHS);
const LENGTH = 5;

const rnd = (a, b) => a + (crypto.randomInt(0, 1e6) / 1e6) * (b - a);
const f = (n) => n.toFixed(1);

function randomCode() {
  let s = '';
  for (let i = 0; i < LENGTH; i++) s += CHARS[crypto.randomInt(0, CHARS.length)];
  return s;
}

function drawSvg(code) {
  const W = 180, H = 56;
  const parts = [];
  // Background noise: faint curves and dots.
  for (let i = 0; i < 5; i++) {
    parts.push(`<path d="M${f(rnd(0, 20))} ${f(rnd(5, H - 5))} Q${f(rnd(40, 140))} ${f(rnd(-20, H + 20))} ${f(rnd(160, W))} ${f(rnd(5, H - 5))}" stroke="hsl(${Math.round(rnd(140, 220))},25%,${Math.round(rnd(55, 75))}%)" stroke-width="${f(rnd(1, 2))}" fill="none"/>`);
  }
  for (let i = 0; i < 40; i++) {
    parts.push(`<circle cx="${f(rnd(0, W))}" cy="${f(rnd(0, H))}" r="${f(rnd(0.6, 1.6))}" fill="hsl(${Math.round(rnd(0, 360))},20%,60%)"/>`);
  }
  // Letters: each stroke point jittered, each letter scaled, rotated and skewed differently.
  [...code].forEach((ch, i) => {
    const s = rnd(5.2, 6.6);
    const x = 14 + i * 32 + rnd(-3, 3);
    const y = 10 + rnd(-3, 4);
    const rot = f(rnd(-22, 22));
    const skew = f(rnd(-14, 14));
    const color = `hsl(${Math.round(rnd(140, 230))},45%,${Math.round(rnd(18, 32))}%)`;
    const d = GLYPHS[ch].map((stroke) => 'M' + stroke.map(([px, py]) => `${f(px * s + rnd(-1.6, 1.6))} ${f(py * s + rnd(-1.6, 1.6))}`).join(' L')).join(' ');
    parts.push(`<path transform="translate(${f(x)} ${f(y)}) rotate(${rot} ${f(2 * s)} ${f(3 * s)}) skewX(${skew})" d="${d}" stroke="${color}" stroke-width="${f(rnd(2.4, 3.2))}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
  });
  // A couple of strike-through lines over the letters.
  for (let i = 0; i < 2; i++) {
    parts.push(`<path d="M0 ${f(rnd(15, H - 15))} C${f(rnd(40, 80))} ${f(rnd(0, H))} ${f(rnd(100, 140))} ${f(rnd(0, H))} ${W} ${f(rnd(15, H - 15))}" stroke="hsl(${Math.round(rnd(140, 220))},35%,30%)" stroke-width="1.4" fill="none"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#f4f7f5"/>${parts.join('')}</svg>`;
}

module.exports = { randomCode, drawSvg, LENGTH };
