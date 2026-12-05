import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { electronLaunch } from './electron-runtime.ts';
import { linuxDesktopEnv } from './linux-desktop-env.ts';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { registerHooks } from 'node:module';
// The editor boundary is deterministic: no real editor, IPC socket or OS launch.
const editorModule = new URL('../../packages/daemon/src/vscode-open.ts', import.meta.url).href;
const editorHook = registerHooks({ load(url, context, nextLoad) {
  if (url === editorModule) return { format: 'module', shortCircuit: true, source: 'export const requests = []; export async function openVmPath(path, waitForWindow = false) { requests.push({ path, waitForWindow }); return { status: "no-window", path }; }' };
  return nextLoad(url, context);
} });
const { Daemon } = await import('../../packages/daemon/src/daemon.ts');
const { requests: editorRequests } = await import(editorModule);
editorHook.deregister();
import { ensureRepo } from '../../packages/shared/src/git.ts';
import { ownerTokenPath } from '../../packages/shared/src/owner-token.ts';
import { buildHostShell } from '../../packages/app/host-build.ts';
import { HOST } from '../../packages/app/variants.ts';
import { VM_USER_HOME } from '../../packages/shared/src/constants.ts';
import { HOST_SHUTDOWN_SCRIPT } from '../../packages/app/electron/host-shutdown.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-host-electron-'));
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const freePort = async () => { const s = createServer(); const p = await listen(s); await new Promise((r) => s.close(r)); return p; };

const out = join(root, 'packages', 'app', 'dist-electron');
mkdirSync(out, { recursive: true });
const spare = await freePort();
const vmHome = join(root, 'vm-home');
await buildHostShell(out, { daemonUrl: `http://127.0.0.1:${spare}`, vmHome: HOST.vmHome });
await buildHostShell(join(root, 'as-shipped'));
const scan = (name, src, { allowed = [], maskScript = false } = {}) => {
  let masked = src.split(HOST.vmTokenPath).join('<vm token path>');
  if (maskScript) masked = masked.split(HOST_SHUTDOWN_SCRIPT).join('<shutdown script>');
  const forbidden = ['daemon.json', 'MYHARNESS_HOME', 'homedir', 'secrets', '/Users/', 'child_process', 'execFile', 'execSync', 'spawnSync', 'fork', '/usr/bin/xattr', 'app-outbox', 'clientFiles', 'ClientFiles', 'pickDirectory', 'showItemInFolder', 'openPath', 'myharness:openInEditor', 'vscode-remote', 'reveal', 'owner-token.ts'].filter((s) => !allowed.includes(s));
  const found = forbidden.filter((s) => masked.includes(s));
  if (found.length) { console.error(`the ${name} bundle mentions: ` + found.join(', ')); process.exit(1); }
};
scan('host-preload', readFileSync(join(root, 'as-shipped', 'host-preload.cjs'), 'utf8'));
scan('host-main', readFileSync(join(root, 'as-shipped', 'host-main.cjs'), 'utf8'), { allowed: ['child_process', 'vscode-remote'], maskScript: true });
for (const must of [HOST.daemonUrl, HOST.vmHome, HOST.sshAlias, 'clean-stop.cjs']) if (!readFileSync(join(root, 'as-shipped', 'host-main.cjs'), 'utf8').includes(must)) { console.error('the Host bundle lacks its constant ' + must); process.exit(1); }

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
mkdirSync(join(root, 'pi-agent'), { recursive: true });
process.env.PI_CODING_AGENT_DIR = join(root, 'pi-agent'); process.env.PI_OFFLINE = '1'; process.env.HOME = join(root, 'driver-home'); mkdirSync(process.env.HOME);
let daemon;
const startDaemon = async () => { daemon = new Daemon({ home: vmHome, noScheduler: true, quiet: true }); return daemon.start(); };

const userHome = join(root, 'empty-home');
mkdirSync(userHome);
const decoyHits = [];
const decoy = createServer((req, res) => { decoyHits.push(`${req.method} ${req.url}`); res.statusCode = 200; res.end('{"ok":true}'); });
const decoyUrl = `http://127.0.0.1:${await listen(decoy)}`;
const decoyHome = join(root, 'decoy-myharness-home');
mkdirSync(join(decoyHome, 'log'), { recursive: true }); mkdirSync(join(decoyHome, 'secrets'), { recursive: true });
writeFileSync(join(decoyHome, 'log', 'daemon.json'), JSON.stringify({ url: decoyUrl, pid: 1 }));
writeFileSync(join(decoyHome, 'secrets', 'owner-token'), 'D'.repeat(43) + '\n', { mode: 0o600 });

mkdirSync(join(root, 'bin'));
writeFileSync(join(root, 'bin', 'ssh'), `#!/bin/sh
for last; do :; done
[ "$last" = "${HOST.vmTokenPath}" ] && echo " $* " | grep -q " ${HOST.sshAlias} " && exec cat "$VM_TOKEN_FILE"
echo "unexpected ssh call: $*" >&2; exit 255
`);
chmodSync(join(root, 'bin', 'ssh'), 0o755);
const appData = join(userHome, 'Library', 'Application Support');
const tokenFile = join(appData, "myharness", HOST.tokenFile);
const sh = (cmd, vmToken = ownerTokenPath(vmHome)) => execFileSync('/bin/sh', ['-c', cmd], { env: { ...process.env, HOME: userHome, PATH: `${join(root, 'bin')}:${process.env.PATH}`, VM_TOKEN_FILE: vmToken }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

const hits = [];
const other = createServer((req, res) => { hits.push(req.url); res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>other</title>'); });
const otherUrl = `http://127.0.0.1:${await listen(other)}`;

const steps = {
  'start-daemon': async () => { await startDaemon(); return 'started'; },
  'port-open': async () => { try { await fetch(`http://127.0.0.1:${spare}/health`); return 'open'; } catch { return 'closed'; } },
  'sh': async (cmd) => { sh(cmd); return 'ran'; },
  'sh-failing': async (cmd) => {
    const before = readFileSync(tokenFile, 'utf8');
    let status = 0;
    try { sh(cmd, join(root, 'no-such-token')); } catch (e) { status = e.status; }
    const after = readFileSync(tokenFile, 'utf8');
    return JSON.stringify({ kept: before === after && before.length > 40, leftovers: readdirSync(join(appData, "myharness")).filter((n) => n.endsWith('.new')), status });
  },
  'wrong-token': async () => { mkdirSync(join(appData, "myharness"), { recursive: true }); writeFileSync(tokenFile, 'W'.repeat(43) + '\n', { mode: 0o600 }); return 'ok'; },
  'loose-token': async () => { chmodSync(tokenFile, 0o644); return 'ok'; },
  'no-token': async () => { rmSync(tokenFile, { force: true }); return 'ok'; },
  'decoy-hits': async () => JSON.stringify(decoyHits),
  'other-hits': async () => String(hits.length),
  'editor-requests': async () => JSON.stringify(editorRequests),
  'outbox': async () => JSON.stringify(readdirSync(join(vmHome, 'log', 'app-outbox')).filter((n) => n.endsWith('.json'))),
};
const control = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), step = steps[url.pathname.slice(1)];
  try { res.end(step ? await step(url.searchParams.get('cmd')) : 'unknown step'); } catch (err) { res.statusCode = 500; res.end(String(err && err.message || err)); }
});
const controlUrl = `http://127.0.0.1:${await listen(control)}`;

symlinkSync(join(repo, 'packages', 'app', 'icon'), join(root, 'packages', 'app', 'icon'));

const run = async (label, env) => {
  const launch = await electronLaunch([`--user-data-dir=${join(appData, "myharness")}`  , fileURLToPath(new URL('./host-electron-main.cjs', import.meta.url))], root);
  const child = spawn(launch.command, launch.args, {
    cwd: launch.cwd,
    detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'MYHARNESS_HOME')), ...launch.env, ...linuxDesktopEnv(join(appData, "myharness", 'linux-runtime')), HOME: userHome, SHELL: '/bin/sh', ELECTRON_ENABLE_LOGGING: '', ...env,
      HOST_APPDATA: appData, HOST_MAIN: join(out, 'host-main.cjs'), HOST_PRELOAD: join(out, 'host-preload.cjs'),
      HOST_DAEMON: `http://127.0.0.1:${spare}`, HOST_OTHER: otherUrl, HOST_CONTROL: controlUrl, HOST_VM_HOME: HOST.vmHome, HOST_VM_USER_HOME: VM_USER_HOME, HOST_DECOY: decoyUrl,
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
  const timer = setTimeout(() => killGroup('SIGKILL'), 140000);
  const code = await new Promise((r) => child.once('exit', r));
  clearTimeout(timer);
  killGroup('SIGKILL');
  watchdog.kill('SIGKILL'); watchdog.stdin.destroy();
  const line = stdout.split('\n').find((l) => l.startsWith('PASS: '));
  if (code !== 0 || !line) { console.error(`electron (${label}) exited ${code}\n${stdout}\n${stderr.split('\n').slice(-30).join('\n')}`); await finish(1); }
  return line;
};
const finish = async (code) => {
  try { await daemon?.stop(); } catch {}
  for (const s of [other, control, decoy]) s.close();
  rmSync(root, { recursive: true, force: true });
  process.exit(code);
};

const first = await run('HOME empty', { HOST_RUN: 'states' });
const left = (function walk(dir) { return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? [relative(userHome, join(dir, e.name)), ...walk(join(dir, e.name))] : [relative(userHome, join(dir, e.name))]); })(userHome);
const outside = left.filter((p) => p !== 'Library' && p !== join('Library', 'Application Support') && !p.startsWith(join('Library', 'Application Support', 'myharness')));
if (outside.length) { console.error('the app wrote outside its own folder under HOME: ' + outside.join(', ')); await finish(1); }
await steps['no-token']();
const second = await run('decoy within reach', { MYHARNESS_HOME: decoyHome, HOST_RUN: 'decoy' });
if (decoyHits.length) { console.error('the decoy Mac daemon was asked: ' + JSON.stringify(decoyHits)); await finish(1); }
console.log(`${first}\n${second}`);
await finish(0);
