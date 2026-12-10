import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostRuntime, type HostRuntime } from "./variants.ts";

const here = dirname(fileURLToPath(import.meta.url));

export async function buildHostShell(outdir: string, override: Partial<HostRuntime> = {}): Promise<void> {
  const runtime = { ...hostRuntime(), ...override };
  for (const [entry, out] of [["host-main", "host-main.cjs"], ["host-preload", "host-preload.cjs"]]) {
    await build({
      entryPoints: [join(here, "electron", `${entry}.ts`)],
      outfile: join(outdir, out),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node20",
      external: ["electron"],
      define: { __HOST__: JSON.stringify(runtime) },
      logLevel: "warning",
    });
  }
}
