import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const GLYPH = [
  "..Y.",
  ".CY.",
  ".CB.",
  "CCBB",
];
const HOST_GLYPH = [
  ".YC.",
  "YYCC",
  "BBC.",
  ".B..",
];
const THEMES = {
  dark:  { C: "#ef8a7e", B: "#4a9bc2", Y: "#f1bd59", bg: "#161b27", line: "#232a38", tick: "#39414f", rim: "#ffffff" },
  light: { C: "#c5746a", B: "#4181a0", Y: "#c69d4c", bg: "#f3eee4", line: "#e3dccf", tick: "#cfc6b6", rim: "#000000" },
  host: { C: "#e46f8a", B: "#58b7c9", Y: "#e8d36a", bg: "#161b27", line: "#232a38", tick: "#39414f", rim: "#ffffff" },
};
const GLYPHS: Record<keyof typeof THEMES, string[]> = { dark: GLYPH, light: GLYPH, host: HOST_GLYPH };
type Theme = keyof typeof THEMES;

const f = (n: number) => +n.toFixed(2);

function tile(theme: Theme, detail: boolean, rx: number): string {
  const t = THEMES[theme], u = 100 / 6;
  let lines = "", ticks = "";
  if (detail) for (let i = 1; i < 6; i++) {
    lines += `M${f(i * u)} 0V100M0 ${f(i * u)}H100`;
    for (let j = 1; j < 6; j++) ticks += `M${f(i * u - 1.3)} ${f(j * u)}h2.6M${f(i * u)} ${f(j * u - 1.3)}v2.6`;
  }
  return `<clipPath id="tile"><rect width="100" height="100" rx="${rx}"/></clipPath>` +
    `<g clip-path="url(#tile)"><rect width="100" height="100" fill="${t.bg}"/>` +
    (detail ? `<path d="${lines}" stroke="${t.line}" stroke-width="0.5" fill="none"/><path d="${ticks}" stroke="${t.tick}" stroke-width="0.6" fill="none"/>` : "") +
    blocks(t, u, u, GLYPHS[theme]) + `</g>`;
}

function blocks(t: Record<string, string>, u: number, offset: number, glyph: string[] = GLYPH): string {
  return (["C", "B", "Y"] as const).map((c) => {
    let d = "";
    glyph.forEach((row, y) => [...row].forEach((ch, x) => { if (ch === c) d += `M${f(offset + x * u)} ${f(offset + y * u)}h${f(u)}v${f(u)}h${f(-u)}z`; }));
    return `<path d="${d}" fill="${t[c]}"/>`;
  }).join("");
}

const logo = (theme: Theme, detail: boolean, size: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">${tile(theme, detail, 16)}</svg>\n`;

const appIcon = (detail: boolean, size: number, theme: Theme = "dark") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">` +
  `<g transform="translate(100 100) scale(8.24)">${tile(theme, detail, 185 / 8.24)}` +
  `<rect x="0.18" y="0.18" width="99.64" height="99.64" rx="${f(185 / 8.24)}" fill="none" stroke="${THEMES[theme].rim}" stroke-opacity="0.08" stroke-width="0.36"/></g></svg>\n`;

function tray(size: number, host = false): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" shape-rendering="crispEdges">${host ? blocks(THEMES.host, 3, 2, HOST_GLYPH) : blocks(THEMES.dark, 3, 2)}</svg>\n`;
}

const out = (name: string, text: string) => writeFileSync(join(here, name), text);
out("myharness.svg", appIcon(true, 1024));
out("host.svg", appIcon(true, 1024, "host"));
out("logo.svg", logo("dark", true, 512));
out("logo-light.svg", logo("light", true, 512));
out("favicon.svg", logo("dark", false, 32));

const tmp = mkdtempSync(join(tmpdir(), "myharness-icon-"));
const jobs: { svg: string; dest: string }[] = [];
const png = (svg: string, dest: string) => {
  if (process.platform === "linux") { jobs.push({ svg, dest }); return; }
  const src = join(tmp, "in.svg");
  writeFileSync(src, svg);
  execFileSync("sips", ["-s", "format", "png", src, "--out", dest], { stdio: "ignore" });
};
try {
  png(appIcon(true, 1024), join(here, "myharness.png"));
  png(tray(16), join(here, "tray.png"));
  png(tray(32), join(here, "tray@2x.png"));
  png(appIcon(true, 1024, "host"), join(here, "host.png"));
  png(tray(16, true), join(here, "host-tray.png"));
  png(tray(32, true), join(here, "host-tray@2x.png"));
  for (const [name, theme] of [["myharness", "dark"], ["host", "host"]] as const) {
    const set = join(tmp, `${name}.iconset`);
    execFileSync("mkdir", [set]);
    for (const pt of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) {
      const px = pt * scale;
      png(appIcon(px > 40, px, theme), join(set, `icon_${pt}x${pt}${scale === 2 ? "@2x" : ""}.png`));
    }
    if (process.platform !== "linux") {
      execFileSync("iconutil", ["--convert", "icns", set, "--output", join(here, `${name}.icns`)]);
    }
  }
  if (process.platform === "linux") {
    const manifest = join(tmp, "jobs.json");
    writeFileSync(manifest, JSON.stringify(jobs));
    const electron = createRequire(import.meta.url)("electron") as string;
    const child = spawn("xvfb-run", ["-a", electron, join(here, "raster.cjs"), manifest], {
      stdio: "inherit", detached: true,
    });
    const stop = () => {
      if (child.pid) try { process.kill(-child.pid, "SIGKILL"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    };
    const interrupt = () => { stop(); process.exit(1); };
    process.once("exit", stop);
    process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
    const timer = setTimeout(stop, 60_000);
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => code === 0 ? resolve() : reject(new Error(`icon rasterizer failed: ${code ?? signal}`)));
      });
    } finally {
      clearTimeout(timer); stop();
      process.removeListener("exit", stop);
      process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);
    }
    // Modern ICNS stores PNGs at these sizes; Retina uses the same pixels.
    const entries: [string, number, number][] = [
      ["icp4", 16, 1], ["ic11", 16, 2], ["icp5", 32, 1], ["ic12", 32, 2],
      ["ic07", 128, 1], ["ic13", 128, 2], ["ic08", 256, 1], ["ic14", 256, 2],
      ["ic09", 512, 1], ["ic10", 512, 2],
    ];
    for (const name of ["myharness", "host"]) {
      const chunks = entries.map(([type, pt, scale]) => {
        const image = readFileSync(join(tmp, `${name}.iconset`, `icon_${pt}x${pt}${scale === 2 ? "@2x" : ""}.png`));
        const header = Buffer.alloc(8);
        header.write(type, 0, "ascii"); header.writeUInt32BE(image.length + 8, 4);
        return Buffer.concat([header, image]);
      });
      const header = Buffer.alloc(8);
      header.write("icns"); header.writeUInt32BE(8 + chunks.reduce((n, c) => n + c.length, 0), 4);
      writeFileSync(join(here, `${name}.icns`), Buffer.concat([header, ...chunks]));
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log("wrote packages/app/icon: myharness.svg myharness.png myharness.icns logo.svg logo-light.svg favicon.svg tray.png tray@2x.png; host.svg host.png host.icns host-tray.png host-tray@2x.png");
