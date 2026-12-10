import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { electronLaunch } from './electron-runtime.ts';
import { linuxDesktopEnv } from './linux-desktop-env.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Daemon } from '../../packages/daemon/src/daemon.ts';
import { ensureRepo } from '../../packages/shared/src/git.ts';
import { ownerTokenPath } from '../../packages/shared/src/owner-token.ts';
import { hostRuntime } from '../../packages/app/variants.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-vm-shutdown-host-'));
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

const stubDir = join(root, 'stub');
mkdirSync(stubDir, { recursive: true });
const stub = join(stubDir, 'shutdown.cjs');
const argsLog = join(stubDir, 'args.log');
writeFileSync(stub, `const {appendFileSync}=require('node:fs');
const arg=process.argv[2]||'plain',log=${JSON.stringify(argsLog)};
appendFileSync(log, "run:"+arg+'\\n');
(async()=>{console.log('host is Running.');await new Promise(r=>setTimeout(r,600));console.log('daemon: up, no turn is running.');
if(arg==='--force'){console.log('stopping host (limactl stop, no -f) ...');await new Promise(r=>setTimeout(r,3000));console.log('host is Stopped (the stop took 3 s).');}
else{console.error('busy: first-bot/sess-one');process.exitCode=3;}
appendFileSync(log,"end:"+arg+"\\n");
})();`);
chmodSync(stub, 0o755);

const spare = await (async () => { const s = createServer(); const p = await listen(s); await new Promise((r) => s.close(r)); return p; })();
const runtime = { ...hostRuntime(), daemonUrl: `http://127.0.0.1:${spare}` };
const out = join(root, 'packages', 'app', 'dist-electron');
mkdirSync(out, { recursive: true });
const shim = join(root, 'host-shutdown-stub.mjs');
writeFileSync(shim, `import * as real from ${JSON.stringify(join(repo, 'packages/app/electron/host-shutdown.ts'))};
const STUB = ${JSON.stringify(stub)};
export const HOST_SHUTDOWN_SCRIPT = STUB;
export const checkShutdownScript = (script = STUB) => real.checkShutdownScript(script);
export const runShutdownScript = (opts) => real.runShutdownScript({ ...opts, script: opts.script ?? STUB });
`);
const stubShutdown = { name: 'host-shutdown-stub', setup(b) { b.onResolve({ filter: /^\.\/host-shutdown\.ts$/ }, () => ({ path: shim })); } };
await build({ entryPoints: [join(repo, 'packages/app/electron/host-main.ts')], outfile: join(out, 'host-main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], define: { __HOST__: JSON.stringify(runtime) }, plugins: [stubShutdown], logLevel: 'warning' });
await build({ entryPoints: [join(repo, 'packages/app/electron/host-preload.ts')], outfile: join(out, 'host-preload.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], define: { __HOST__: JSON.stringify(runtime) }, logLevel: 'warning' });
const mainBundle = readFileSync(join(out, 'host-main.cjs'), 'utf8');
if (!mainBundle.includes(stub)) { console.error('the Host main under test does not point at the test stub'); process.exit(1); }

const vmHome = join(root, 'vm-home');
mkdirSync(join(vmHome, 'bots', 'solo'), { recursive: true });
mkdirSync(join(vmHome, 'skills'), { recursive: true });
writeFileSync(join(vmHome, 'bots', 'solo', 'bot.toml'), 'name = "Solo"\ndescription = "Test bot."\nmodel = "mock/mock-1"\n');
writeFileSync(join(vmHome, 'myharness.toml'), `listen = "127.0.0.1:${spare}"\ntz = "UTC"\n`);
ensureRepo(vmHome);
const dist = join(repo, 'packages', 'app', 'dist'), aside = dist + '.myharness-test-aside';
if (existsSync(aside)) { rmSync(dist, { recursive: true, force: true }); renameSync(aside, dist); }
const hadDist = existsSync(dist);
if (hadDist) renameSync(dist, aside);
let restored = false;
const restoreDist = () => {
  if (restored) return; restored = true;
  rmSync(dist, { recursive: true, force: true });
  if (hadDist) renameSync(aside, dist);
};
process.once('exit', restoreDist);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { restoreDist(); process.exit(1); });
mkdirSync(dist, { recursive: true });
await build({ entryPoints: [join(repo, 'packages/app/src/main.tsx')], outfile: join(dist, 'app.js'), bundle: true, format: 'esm', target: 'es2022', jsx: 'automatic', jsxImportSource: 'preact', loader: { '.mp3': 'base64' }, sourcemap: true, logLevel: 'error' });
for (const [from, to] of [['src/index.html', 'index.html'], ['src/styles.css', 'styles.css'], ['icon/favicon.svg', 'favicon.svg']]) copyFileSync(join(repo, 'packages/app', from), join(dist, to));
symlinkSync(join(repo, 'packages', 'app', 'icon'), join(root, 'packages', 'app', 'icon'));

mkdirSync(join(root, 'pi-agent'), { recursive: true });
process.env.PI_CODING_AGENT_DIR = join(root, 'pi-agent'); process.env.PI_OFFLINE = '1'; process.env.HOME = join(root, 'driver-home'); mkdirSync(process.env.HOME);
const daemon = new Daemon({ home: vmHome, noScheduler: true, quiet: true });
await daemon.start();

const userHome = join(root, 'user-home');
const appData = join(userHome, 'Library', 'Application Support');
mkdirSync(join(appData, "myharness"), { recursive: true });
writeFileSync(join(appData, "myharness", runtime.tokenFile), readFileSync(ownerTokenPath(vmHome), 'utf8'), { mode: 0o600 });

const other = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>other</title>'); });
const otherUrl = `http://127.0.0.1:${await listen(other)}`;

const launch = await electronLaunch([`--user-data-dir=${join(appData, "myharness")}`, fileURLToPath(new URL('./vm-shutdown-host-electron-main.cjs', import.meta.url))], root);
const child = spawn(launch.command, launch.args, {
  cwd: launch.cwd,
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'MYHARNESS_HOME')), ...launch.env, ...linuxDesktopEnv(join(appData, "myharness", 'linux-runtime')), HOME: userHome, SHELL: '/bin/sh', ELECTRON_ENABLE_LOGGING: '',
    HOST_APPDATA: appData, HOST_MAIN: join(out, 'host-main.cjs'), HOST_PRELOAD: join(out, 'host-preload.cjs'),
    HOST_DAEMON: runtime.daemonUrl, HOST_OTHER: otherUrl, STUB_SCRIPT: stub, STUB_ARGS: argsLog,
  },
});
const killGroup = (sig) => { try { process.kill(-child.pid, sig); } catch {} };
const watchdog = spawn('/bin/sh', ['-c', 'read -r _; kill -KILL -"$1" 2>/dev/null', 'electron-watchdog', String(child.pid)], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
watchdog.once('error', () => {}); watchdog.unref(); watchdog.stdin.unref();
process.once('exit', () => killGroup('SIGKILL'));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { killGroup('SIGKILL'); process.exit(1); });
let stdout = '', stderr = '';
child.stdout.on('data', (d) => { stdout += d; });
child.stderr.on('data', (d) => { stderr += d; if (process.env.HOST_TRACE) process.stderr.write(d); });
const timer = setTimeout(() => killGroup('SIGKILL'), 150000);
const code = await new Promise((r) => child.once('exit', r));
clearTimeout(timer);
killGroup('SIGKILL');
watchdog.kill('SIGKILL'); watchdog.stdin.destroy();
try { await daemon.stop(); } catch {}
other.close();
if (!process.env.DEBUG_KEEP) rmSync(root, { recursive: true, force: true });
else console.error('KEPT ' + root);
const line = stdout.split('\n').find((l) => l.startsWith('PASS: '));
if (code !== 0 || !line) { console.error(`electron exited ${code}\n${stdout}\n${stderr.split('\n').slice(-30).join('\n')}`); process.exit(1); }
console.log(line);
