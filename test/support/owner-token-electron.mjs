import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-owner-token-electron-'));
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

const home = join(root, 'home');
mkdirSync(join(home, 'bots', 'solo'), { recursive: true });
writeFileSync(join(home, 'bots', 'solo', 'bot.toml'), 'name = "Solo"\ndescription = "Test bot."\nmodel = "mock/mock-1"\n');
const probe = createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r));
writeFileSync(join(home, 'myharness.toml'), `listen = "127.0.0.1:${port}"\ntz = "UTC"\n`);
ensureRepo(home);
const sessionCount = () => (existsSync(join(home, 'bots', 'solo', 'sessions')) ? readdirSync(join(home, 'bots', 'solo', 'sessions')).filter((f) => f.endsWith('.json')).length : 0);
let daemon;
const startDaemon = async () => { daemon = new Daemon({ home, noScheduler: true, quiet: true }); return daemon.start(); };
const daemonUrl = await startDaemon();

const seen = [];
const other = createServer((req, res) => {
  if (req.url.startsWith('/record')) { seen.push(req.headers.authorization ?? null); res.setHeader('access-control-allow-origin', '*'); return res.end('ok'); }
  res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>other</title>');
});
const otherUrl = `http://127.0.0.1:${await listen(other)}`;

const control = createServer(async (req, res) => {
  if (req.url === '/restart-with-new-token') { await daemon.stop(); rmSync(ownerTokenPath(home)); await startDaemon(); }
  if (req.url === '/session-count') { res.end(String(sessionCount())); return; }
  res.end('ok');
});
const controlUrl = `http://127.0.0.1:${await listen(control)}`;

await build({ entryPoints: [repo + 'packages/app/electron/owner-auth.ts'], outfile: join(root, 'owner-auth.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'error' });
const launch = await electronLaunch([fileURLToPath(new URL('./owner-token-electron-main.cjs', import.meta.url))], root);
const child = spawn(launch.command, launch.args, {
  cwd: launch.cwd,
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ...launch.env, ...linuxDesktopEnv(join(root, 'linux-runtime')), TOKEN_PROFILE: join(root, 'profile'), TOKEN_OWNER_AUTH: join(root, 'owner-auth.cjs'), TOKEN_HOME: home, TOKEN_DAEMON: daemonUrl, TOKEN_OTHER: otherUrl, TOKEN_CONTROL: controlUrl, ELECTRON_ENABLE_LOGGING: '' },
});
const killGroup = (sig) => { try { process.kill(-child.pid, sig); } catch {} };
const watchdog = spawn('/bin/sh', ['-c', 'read -r _; kill -KILL -"$1" 2>/dev/null', 'electron-watchdog', String(child.pid)], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
watchdog.once('error', () => {}); watchdog.unref(); watchdog.stdin.unref();
process.once('exit', () => killGroup('SIGKILL'));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { killGroup('SIGKILL'); process.exit(1); });
let stdout = '', stderr = '';
child.stdout.on('data', (d) => { stdout += d; });
child.stderr.on('data', (d) => { stderr += d; });
const timer = setTimeout(() => killGroup('SIGKILL'), 100000);
const code = await new Promise((r) => child.once('exit', r));
clearTimeout(timer);
killGroup('SIGKILL');
watchdog.kill('SIGKILL'); watchdog.stdin.destroy();
const recorded = [...seen];
await daemon.stop();
for (const s of [other, control]) s.close();
rmSync(root, { recursive: true, force: true });
const line = stdout.split('\n').find((l) => l.startsWith('PASS: '));
if (code !== 0 || !line) { console.error(`electron exited ${code}\n${stdout}\n${stderr.split('\n').slice(-30).join('\n')}`); process.exit(1); }
if (recorded.some((h) => h !== null)) { console.error('the foreign origin was sent an Authorization header: ' + JSON.stringify(recorded)); process.exit(1); }
console.log(line);
process.exit(0);
