import { build } from "esbuild";
import { copyFileSync, cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildHostShell } from "./host-build.ts";
import { HOST } from "./variants.ts";

const here = dirname(fileURLToPath(import.meta.url));
const prod = process.argv.includes("--prod");
mkdirSync(join(here, "dist"), { recursive: true });

await build({
  entryPoints: [join(here, "src", "main.tsx")],
  outfile: join(here, "dist", "app.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "preact",
  loader: { ".mp3": "base64" },
  minify: prod,
  sourcemap: !prod,
  logLevel: "warning",
});
writeFileSync(join(here,"dist","index.html"),readFileSync(join(here,"src","index.html"),"utf8").replace(/<title>.*?<\/title>/,`<title>${HOST.name.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}</title>`));
copyFileSync(join(here, "src", "styles.css"), join(here, "dist", "styles.css"));
cpSync(join(here, "assets", "fonts"), join(here, "dist", "fonts"), { recursive: true });
copyFileSync(join(here, "icon", "favicon.svg"), join(here, "dist", "favicon.svg"));

rmSync(join(here,"dist-electron","preload.cjs"),{force:true});
await buildHostShell(join(here, "dist-electron"));
copyFileSync(join(here,"dist-electron","host-main.cjs"),join(here,"dist-electron","main.cjs"));
copyFileSync(join(here,"electron","clean-stop.cjs"),join(here,"dist-electron","clean-stop.cjs"));
console.log("built packages/app/dist and packages/app/dist-electron");
