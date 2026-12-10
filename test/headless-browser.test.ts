import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const launcher = new URL("./support/headless-browser.mjs", import.meta.url).href;
const driver = `
import { existsSync } from 'node:fs';
import { launchBrowser } from ${JSON.stringify(launcher)};
const browser = launchBrowser(process.env.PROFILE, ['--window-size=1000,900']);
while (!existsSync(process.env.PID_FILE)) await new Promise(r => setTimeout(r, 20));
process.stdout.write('ready\\n');
await new Promise(r => setTimeout(r, 300)); // the test checks the browser is up first
if (process.env.MODE === 'throw') throw new Error('assertion failed mid-run');
if (process.env.MODE === 'close') { await browser.close(); process.stdout.write('closed\\n'); }
`;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean, ms: number) => { for (const end = Date.now() + ms; Date.now() < end && !ok();) await new Promise(r => setTimeout(r, 25)); return ok(); };

async function run(mode: "close" | "throw" | "SIGTERM" | "SIGINT" | "SIGKILL") {
  const root = mkdtempSync(join(tmpdir(), "myharness-headless-test-"));
  const profile = join(root, "profile");
  mkdirSync(profile);
  const fake = join(root, "fake-browser");
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGS_FILE"\necho $$ > "$PID_FILE"\nexec sleep 300\n');
  chmodSync(fake, 0o755);
  const env = { ...process.env, MYHARNESS_BROWSER: fake, MODE: mode, PROFILE: profile, PID_FILE: join(root, "pid"), ARGS_FILE: join(root, "args") };
  const child = spawn(process.execPath, ["--input-type=module", "-e", driver], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", d => { out += d; });
  const exited = new Promise<number | null>(r => child.once("exit", code => r(code)));
  try {
    assert.ok(await until(() => out.includes("ready"), 10000), "driver launched the stand-in browser");
    const pid = Number(readFileSync(env.PID_FILE, "utf8"));
    const args = readFileSync(env.ARGS_FILE, "utf8").trim().split("\n");
    assert.ok(alive(pid));
    if (mode.startsWith("SIG")) child.kill(mode as NodeJS.Signals);
    const code = await exited;
    assert.ok(await until(() => !alive(pid), mode === "SIGKILL" ? 6000 : 2000), `browser terminated after ${mode}`);
    return { args, code, out };
  } finally {
    child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
}

test("headless browser launches with a mock keychain and an isolated temp profile", async () => {
  const { args, code, out } = await run("close");
  assert.ok(args.includes("--use-mock-keychain"), "no macOS keychain lookup, so no Keychain Not Found dialog");
  assert.ok(args.includes("--headless=new"));
  assert.deepEqual(args.slice(-2), ["--window-size=1000,900", "about:blank"], "extra flags come before the start URL");
  assert.ok(args.some(a => a.startsWith("--user-data-dir=") && a.includes("myharness-headless-test-")));
  assert.equal(code, 0);
  assert.ok(out.includes("closed"));
});

test("headless browser dies with its script on an assertion failure, SIGTERM and SIGINT", async () => {
  assert.equal((await run("throw")).code, 1);
  await run("SIGTERM");
  await run("SIGINT");
});

test("headless browser dies when the script is SIGKILLed", async () => {
  await run("SIGKILL");
});
