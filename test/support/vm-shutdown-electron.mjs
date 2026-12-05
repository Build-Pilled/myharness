import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { electronLaunch } from './electron-runtime.ts';
import { linuxDesktopEnv } from './linux-desktop-env.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { serveApp } from './settings-keys-server.mjs';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-vm-shutdown-electron-'));

const stubDir = join(root, 'stub');
mkdirSync(stubDir, { recursive: true });
const stub = join(stubDir, 'shutdown.cjs');
const argsLog = join(stubDir, 'args.log');
writeFileSync(stub, `const {appendFileSync}=require('node:fs');
const arg=process.argv[2]||'plain',log=${JSON.stringify(argsLog)};
appendFileSync(log, process.argv.slice(2).join(' ')+'\\n');
(async()=>{console.log('host is Running.');await new Promise(r=>setTimeout(r,1100));console.log('daemon: up, no turn is running.');
if(arg==='--force'){console.log('stopping host (limactl stop, no -f) ...');await new Promise(r=>setTimeout(r,200));console.log('host is Stopped (the stop took 3 s).');}
else{console.error('busy: first-bot/sess-one');process.exitCode=3;}

})();`);
chmodSync(stub, 0o755);

await build({ entryPoints: [repo + `packages/app/electron/host-preload.ts`], outfile: join(root, 'preload.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], define: {__HOST__:'{}'}, logLevel: 'error' });
await build({ entryPoints: [repo + `packages/app/electron/host-shutdown.ts`], outfile: join(root, 'shutdown.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' });
const { port, server } = await serveApp(root);
const launch = await electronLaunch([fileURLToPath(new URL('./vm-shutdown-electron-main.cjs', import.meta.url))], root);
const child = spawn(launch.command, launch.args, {
  cwd: launch.cwd,
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ...launch.env, ...linuxDesktopEnv(join(root, 'linux-runtime')), SETTINGS_URL: `http://127.0.0.1:${port}/`, SETTINGS_PROFILE: join(root, 'profile'), SETTINGS_PRELOAD: join(root, 'preload.cjs'), SHUTDOWN_MODULE: join(root, 'shutdown.cjs'), STUB_SCRIPT: stub, STUB_ARGS: argsLog, ELECTRON_ENABLE_LOGGING: '' },
});
const killGroup = (sig) => { try { process.kill(-child.pid, sig); } catch {} };
const watchdog = spawn('/bin/sh', ['-c', 'read -r _; kill -KILL -"$1" 2>/dev/null', 'electron-watchdog', String(child.pid)], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
watchdog.once('error', () => {}); watchdog.unref(); watchdog.stdin.unref();
process.once('exit', () => killGroup('SIGKILL'));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { killGroup('SIGKILL'); process.exit(1); });
let stdout = '', stderr = '';
child.stdout.on('data', (d) => { stdout += d; });
child.stderr.on('data', (d) => { stderr += d; });
const timer = setTimeout(() => killGroup('SIGKILL'), 150000);
const code = await new Promise((r) => child.once('exit', r));
clearTimeout(timer);
killGroup('SIGKILL');
watchdog.kill('SIGKILL'); watchdog.stdin.destroy();
server.close();
rmSync(root, { recursive: true, force: true });
const line = stdout.split('\n').find((l) => l.startsWith('PASS: '));
if (code !== 0 || !line) { console.error(`electron exited ${code}\n${stdout}\n${stderr.split('\n').slice(-30).join('\n')}`); process.exit(1); }
console.log(line);
