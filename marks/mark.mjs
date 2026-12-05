function cyrb128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}
function sfc32(a, b, c, d) {
  return () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9); b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11); d = (d + 1) | 0;
    t = (t + d) | 0; c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}
function rng(seed) {
  const r = sfc32(...cyrb128("myharness-mark:" + seed));
  for (let i = 0; i < 8; i++) r();
  return { int: (n) => Math.floor(r() * n), pick: (a) => a[Math.floor(r() * a.length)] };
}

export const PALETTES = [
  ["#ef8a7e", "#4a9bc2", "#f1bd59"],
  ["#6cc3a0", "#a88bd8", "#f2a96b"],
  ["#e46f8a", "#58b7c9", "#e8d36a"],
  ["#7fa7e8", "#f08f5f", "#9ccf7a"],
  ["#d98ad6", "#62c4b1", "#f3c669"],
  ["#f28b82", "#8ab4f8", "#81c995"],
  ["#c9a0dc", "#f6ae6b", "#5fb4d6"],
  ["#e8a0bf", "#6fa8a3", "#e6c35c"],
];
export const TILES = {
  dark:  { bg: "#161b27", line: "#232a38", tick: "#39414f" },
  light: { bg: "#f3eee4", line: "#e3dccf", tick: "#cfc6b6" },
};

const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const G = 4;

function grow(r, sizes) {
  const g = Array.from({ length: G }, () => Array(G).fill(-1));
  const inside = (x, y) => x >= 0 && y >= 0 && x < G && y < G;
  sizes.forEach((size, p) => {
    const seeds = [];
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      if (g[y][x] !== -1) continue;
      if (p === 0 || N4.some(([dx, dy]) => inside(x + dx, y + dy) && g[y + dy][x + dx] !== -1)) seeds.push([x, y]);
    }
    if (!seeds.length) return;
    const cells = [r.pick(seeds)];
    g[cells[0][1]][cells[0][0]] = p;
    while (cells.length < size) {
      const frontier = [];
      for (const [x, y] of cells) for (const [dx, dy] of N4) {
        const nx = x + dx, ny = y + dy;
        if (inside(nx, ny) && g[ny][nx] === -1) frontier.push([nx, ny]);
      }
      if (!frontier.length) break;
      const [nx, ny] = r.pick(frontier);
      g[ny][nx] = p; cells.push([nx, ny]);
    }
  });
  return g;
}

function acceptable(g) {
  let x0 = G, y0 = G, x1 = -1, y1 = -1, filled = 0;
  g.forEach((row, y) => row.forEach((v, x) => {
    if (v === -1) return;
    filled++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }));
  return x1 - x0 >= 2 && y1 - y0 >= 2 && filled >= 8 && filled <= 10;
}

export function markParams(seed) {
  const r = rng(seed);
  let g;
  for (let attempt = 0; attempt < 64; attempt++) {
    g = grow(r, [r.pick([3, 4, 4]), r.pick([3, 4]), r.pick([2, 2, 3])]);
    if (acceptable(g)) break;
  }
  const order = [0, 1, 2];
  for (let i = 2; i > 0; i--) { const j = r.int(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  const palette = r.int(PALETTES.length);
  const cells = [];
  g.forEach((row, y) => row.forEach((p, x) => { if (p !== -1) cells.push({ x, y, colour: order[p] }); }));
  return { cells, palette };
}

function deepen(hex, amount = 0.2) {
  const n = parseInt(hex.slice(1), 16), ink = [0x1c, 0x1b, 0x19];
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v, i) => Math.round(v + (ink[i] - v) * amount));
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}

export function markSvg(seed, { size = 128, theme = "dark" } = {}) {
  const { cells, palette } = markParams(seed);
  const t = TILES[theme];
  const colours = theme === "light" ? PALETTES[palette].map((c) => deepen(c)) : PALETTES[palette];
  const B = 6, u = 100 / B, off = u;
  const detail = size > 40;
  let lines = "", ticks = "";
  if (detail) for (let i = 1; i < B; i++) {
    const p = (i * u).toFixed(2);
    lines += `M${p} 0V100M0 ${p}H100`;
    for (let j = 1; j < B; j++) {
      const x = i * u, y = j * u;
      ticks += `M${(x - 1.3).toFixed(2)} ${y.toFixed(2)}h2.6M${x.toFixed(2)} ${(y - 1.3).toFixed(2)}v2.6`;
    }
  }
  const blocks = cells.map(({ x, y, colour }) =>
    `<rect x="${(off + x * u).toFixed(2)}" y="${(off + y * u).toFixed(2)}" width="${(u + 0.05).toFixed(2)}" height="${(u + 0.05).toFixed(2)}" fill="${colours[colour]}"/>`).join("");
  const clip = "vm-" + cyrb128(seed + theme + size)[0].toString(36);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">` +
    `<defs><clipPath id="${clip}"><rect width="100" height="100" rx="16"/></clipPath></defs>` +
    `<g clip-path="url(#${clip})"><rect width="100" height="100" fill="${t.bg}"/>` +
    (detail ? `<path d="${lines}" stroke="${t.line}" stroke-width="0.5" fill="none"/><path d="${ticks}" stroke="${t.tick}" stroke-width="0.6" fill="none"/>` : "") +
    blocks + `</g></svg>\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const seed = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "firstmate";
  const si = process.argv.indexOf("--size");
  process.stdout.write(markSvg(seed, {
    size: si > 0 ? Number(process.argv[si + 1]) : 128,
    theme: process.argv.includes("--light") ? "light" : "dark",
  }));
}
