import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Mode = "mac" | "xvfb";
type Runtime = { mode: Mode; binary: string } | { reason: string };
let cached: Promise<Runtime> | undefined;
const common = ["--use-mock-keychain", "--password-store=basic"];

function launch(runtime: { mode: Mode; binary: string }, args: string[], scratch: string) {
  const flags = runtime.mode === "mac" ? common : [...common, "--disable-gpu", "--ozone-platform=x11"];
  const electronArgs = [...flags, ...args];
  const spec = runtime.mode === "xvfb"
    ? { command: "xvfb-run", args: ["-a", "-s", "-screen 0 1400x1100x24 -nolisten tcp", runtime.binary, ...electronArgs] }
    : { command: runtime.binary, args: electronArgs };
  return { ...spec, ...(runtime.mode === "xvfb" ? { cwd: resolve(scratch), env: { TMPDIR: "." } } : {}) };
}

async function detectRuntime(): Promise<Runtime> {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return { reason: "Real Electron needs a supported window server or Linux Xvfb" };
  }
  let binary: string;
  try { binary = createRequire(import.meta.url)("electron") as string; }
  catch (e) {
    if (process.platform === "darwin") throw e;
    return { reason: `Electron binary unavailable: ${(e as Error).message}` };
  }
  if (process.platform === "darwin") return { mode: "mac", binary };

  const root = mkdtempSync(join(tmpdir(), "myharness-electron-capability-"));
  const home = join(root, "home");
  mkdirSync(home);
  const main = join(root, "probe.cjs");
  writeFileSync(main, `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(root, "profile"))});
app.whenReady().then(async()=>{
  const w=new BrowserWindow({show:false,webPreferences:{sandbox:true}});
  await w.loadURL('data:text/html,<p>capability</p>');
  if(await w.webContents.executeJavaScript('document.querySelector("p").textContent')!=='capability')throw Error('renderer unavailable');
  console.log('MYHARNESS_ELECTRON_CAPABLE');app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
`);
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"), XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state") };
  try {
    const candidate = { mode: "xvfb" as const, binary };
    const spec = launch(candidate, [main], root);
    const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: { ...env, ...spec.env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {   } };
    const watchdog = child.pid ? spawn('/bin/sh', ['-c', 'read -r _; kill -KILL -"$1" 2>/dev/null', 'electron-capability-watchdog', String(child.pid)], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] }) : undefined;
    watchdog?.once('error', () => {}); watchdog?.unref(); (watchdog?.stdin as Socket | undefined)?.unref();
    process.once('exit', kill);
    const interrupted = () => { kill(); process.exit(1); };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, interrupted);
    let stdout = '', stderr = '', error = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const timer = setTimeout(kill, 15000);
    const status = await new Promise<number | null>(resolve => {
      child.once('error', e => { error = e.message; resolve(null); });
      child.once('exit', resolve);
    });
    clearTimeout(timer);
    watchdog?.kill('SIGKILL'); watchdog?.stdin?.destroy();
    kill();
    process.off('exit', kill);
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(sig, interrupted);
    if (status === 0 && stdout.includes('MYHARNESS_ELECTRON_CAPABLE')) {
      process.stderr.write("Real Electron capability: private Xvfb\n");
      return candidate;
    }
    const detail = error || stderr.trim().split('\n').slice(-3).join(' | ');
    return { reason: `Real Electron unavailable: install Linux runtime libraries and xvfb/xauth for a private display (exit ${status}, signal ${child.signalCode}${detail ? `; ${detail}` : ""})` };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function runtime() { return cached ??= detectRuntime(); }

export async function electronSkip(): Promise<string | false> {
  const r = await runtime();
  return "reason" in r ? r.reason : false;
}

export async function electronLaunch(args: string[], scratch: string) {
  const r = await runtime();
  if ("reason" in r) throw new Error(r.reason);
  return launch(r, args, scratch);
}
