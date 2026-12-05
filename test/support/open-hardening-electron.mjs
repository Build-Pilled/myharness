import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { electronLaunch } from './electron-runtime.ts';
import { linuxDesktopEnv } from './linux-desktop-env.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {hostRuntime} from '../../packages/app/variants.ts';
import {ownerTokenPath} from '../../packages/shared/src/owner-token.ts';
import { Daemon } from '../../packages/daemon/src/daemon.ts';
import { ensureRepo } from '../../packages/shared/src/git.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-open-hardening-'));
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

const home = join(root, 'home');
mkdirSync(join(home, 'bots', 'solo'), { recursive: true });
mkdirSync(join(home, 'skills'), { recursive: true });
writeFileSync(join(home, 'bots', 'solo', 'bot.toml'), 'name = "Solo"\ndescription = "Test bot."\nmodel = "mock/mock-1"\n');
const probe = createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r));
writeFileSync(join(home, 'myharness.toml'), `listen = "127.0.0.1:${port}"\ntz = "UTC"\n`);
ensureRepo(home);
const outside = join(root, 'outside');
mkdirSync(join(outside, 'Folder'), { recursive: true });
mkdirSync(join(outside, 'Fake.app', 'Contents', 'MacOS'), { recursive: true });
mkdirSync(join(outside, 'a.workflow'));
const write = (name, mode = 0o644) => { writeFileSync(join(outside, name), 'x\n'); chmodSync(join(outside, name), mode); };
write('notes.txt'); write('My Notes.md'); write('run', 0o755); write('looks-harmless.txt', 0o755); write('go.command'); write('x.terminal'); write('inst.pkg');
write('link.webloc'); write('link.fileloc'); write('tool.py'); write('plain.sh'); write('an-alias');
symlinkSync(join(outside, 'Fake.app'), join(outside, 'to-app')); symlinkSync(join(outside, 'Fake.app'), join(outside, 'note-link.txt')); symlinkSync(join(outside, 'notes.txt'), join(outside, 'shown'));
execFileSync('/usr/bin/mkfifo', [join(outside, 'a-pipe')]);
if (process.platform === 'darwin') execFileSync('/usr/bin/xattr', ['-wx', 'com.apple.FinderInfo', '61 6c 69 73 4d 41 43 53 80 00 ' + '00 '.repeat(22).trim(), join(outside, 'an-alias')]);
symlinkSync(outside, join(home, 'escape'));
symlinkSync(join(root, 'does-not-exist'), join(home, 'dangling'));
symlinkSync(join(home, 'skills'), join(home, 'inner'));
symlinkSync(join(outside, 'Fake.app'), join(home, 'to-fake-app'));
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
mkdirSync(join(root, 'pi-agent'), { recursive: true }); mkdirSync(join(root, 'user-home'), { recursive: true });
process.env.PI_CODING_AGENT_DIR = join(root, 'pi-agent'); process.env.PI_OFFLINE = '1'; process.env.HOME = join(root, 'user-home');
const daemon = new Daemon({ home, noScheduler: true, quiet: true });
const daemonUrl = await daemon.start();

const hits = [];
const other = createServer((req, res) => { hits.push(req.url); res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>other</title>'); });
const otherUrl = `http://127.0.0.1:${await listen(other)}`;

const app = join(root, 'packages', 'app');
mkdirSync(join(app, 'dist-electron'), { recursive: true });
symlinkSync(join(repo, 'packages', 'app', 'icon'), join(app, 'icon'));
const runtime={...hostRuntime(),daemonUrl,vmHome:home};
const profile=join(root,'profile');mkdirSync(join(profile,'myharness'),{recursive:true});
copyFileSync(ownerTokenPath(home),join(profile,'myharness','owner-token'));
for (const name of ['host-main', 'host-preload']) {
  await build({ entryPoints: [join(repo, 'packages/app/electron', name + '.ts')], outfile: join(app, 'dist-electron', name + '.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], define:{__HOST__:JSON.stringify(runtime)}, logLevel: 'error' });
}

const control = createServer((req, res) => res.end(String(hits.length)));
const controlUrl = `http://127.0.0.1:${await listen(control)}`;

const launch = await electronLaunch([fileURLToPath(new URL('./open-hardening-electron-main.cjs', import.meta.url))], root);
const child = spawn(launch.command, launch.args, {
  cwd: launch.cwd,
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env, ...launch.env, ...linuxDesktopEnv(join(root, 'linux-runtime')), SHELL: '/bin/sh', MYHARNESS_HOME: home, ELECTRON_ENABLE_LOGGING: '',
    OPEN_PROFILE: join(root, 'profile'), OPEN_MAIN: join(app, 'dist-electron', 'host-main.cjs'), OPEN_PRELOAD: join(app, 'dist-electron', 'host-preload.cjs'),
    OPEN_HOME: home, OPEN_OUTSIDE: outside, OPEN_DAEMON: daemonUrl, OPEN_OTHER: otherUrl, OPEN_CONTROL: controlUrl,
  },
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
await daemon.stop();
for (const s of [other, control]) s.close();
rmSync(root, { recursive: true, force: true });
const line = stdout.split('\n').find((l) => l.startsWith('PASS: '));
if (code !== 0 || !line) { console.error(`electron exited ${code}\n${stdout}\n${stderr.split('\n').slice(-30).join('\n')}`); process.exit(1); }
console.log(line);
process.exit(0);
