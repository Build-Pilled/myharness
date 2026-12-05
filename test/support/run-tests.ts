import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const DROPPED = [
  "MYHARNESS_HOME", "MYHARNESS_BOT", "MYHARNESS_SESSION", "MYHARNESS_WORKSPACE", "MYHARNESS_API", "MYHARNESS_TOKEN",
  "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
];

function contents(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      out.push(relative(dir, p));
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

if (process.platform === "darwin" || process.platform === "linux") {
  try {
    createRequire(import.meta.url)("electron");
  } catch (e) {
    process.stderr.write(`warning: could not fetch Electron before the run (${(e as Error).message}); the real-Electron tests will fail\n`);
  }
}

const home = mkdtempSync(join(tmpdir(), "myharness-test-home-"));
const scratch = mkdtempSync(join(tmpdir(), "myharness-test-tmp-"));
const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TMPDIR: scratch };
for (const k of DROPPED) delete env[k];
const files = process.argv.slice(2);
const child = spawn(process.execPath, ["--test", "--test-reporter=spec", "--test-concurrency=1", ...(files.length ? files : ["test/*.test.ts"])], { env, stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));

child.on("exit", (code, signal) => {
  const written = contents(home);
  rmSync(home, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  if (written.length) {
    process.stderr.write(`\nFAIL: the tests wrote into HOME (a temporary stand-in for the real home directory):\n${written.slice(0, 50).map((p) => `  ~/${p}\n`).join("")}${written.length > 50 ? `  ... and ${written.length - 50} more\n` : ""}`);
    process.exit(1);
  }
  process.exit(code ?? (signal ? 1 : 0));
});
