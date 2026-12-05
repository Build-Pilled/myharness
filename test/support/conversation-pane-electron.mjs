import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { electronLaunch } from './electron-runtime.ts';
import { linuxDesktopEnv } from './linux-desktop-env.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { serveApp } from './conversation-pane-server.mjs';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-conversation-pane-electron-'));
for (const name of ['preload', 'press-pane'])
  await build({ entryPoints: [repo + `packages/app/electron/${name === "preload" ? "host-preload" : name}.ts`], outfile: join(root, name + '.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], define: {__HOST__:'{}'}, logLevel: 'error' });
const { port, server } = await serveApp(root);
const launch = await electronLaunch([fileURLToPath(new URL('./conversation-pane-electron-main.cjs', import.meta.url))], root);
const child = spawn(launch.command, launch.args, {
  cwd: launch.cwd,
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ...launch.env, ...linuxDesktopEnv(join(root, 'linux-runtime')), PANE_URL: `http://127.0.0.1:${port}/#/bot/alpha/chat/s1`, PANE_PROFILE: join(root, 'profile'), PANE_PRELOAD: join(root, 'preload.cjs'), PANE_PRESS: join(root, 'press-pane.cjs'), ELECTRON_ENABLE_LOGGING: '' },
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
