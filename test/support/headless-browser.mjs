import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { browserPath } from './browser-runtime.ts';
import { linuxDesktopEnv } from './linux-desktop-env.ts';
export { browserPath };

export const browserArgs = (profile, extra = []) => ['--headless=new', '--use-mock-keychain', ...(process.platform === 'linux' ? ['--password-store=basic'] : []), '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', ...extra, 'about:blank'];

const signals = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };

export function launchBrowser(profile, extra = []) {
  profile = resolve(profile);
  const child = spawn(browserPath, browserArgs(profile, extra), {
    stdio: ['ignore', 'ignore', 'pipe'], detached: true,
    ...(process.platform === 'linux' ? { cwd: profile } : {}),
    env: { ...process.env, ...linuxDesktopEnv(profile), ...(process.platform === 'linux' ? { TMPDIR: '.' } : {}) },
  });
  let stderr = '', launchError;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
  const pid = child.pid;
  const signalGroup = sig => { if (pid) try { process.kill(-pid, sig); } catch {} };
  const exited = new Promise(r => {
    child.once('exit', r);
    child.once('error', error => { launchError = error; r(); });
  });

  const watchdog = pid ? spawn('/bin/sh', ['-c', 'read -r _; kill -TERM -"$1" 2>/dev/null; sleep 2; kill -KILL -"$1" 2>/dev/null', 'browser-watchdog', String(pid)], { stdio: ['pipe', 'ignore', 'ignore'], detached: true }) : undefined;
  watchdog?.once('error', () => {});
  watchdog?.unref();
  watchdog?.stdin.unref();

  let closed = false;
  const onExit = () => { if (!closed) signalGroup('SIGTERM'); };
  const onSignal = sig => { onExit(); process.exit(128 + signals[sig]); };
  process.once('exit', onExit);
  for (const sig of Object.keys(signals)) process.once(sig, onSignal);
  const unhook = () => { process.off('exit', onExit); for (const sig of Object.keys(signals)) process.off(sig, onSignal); };

  return {
    process: child,
    async debugPort(timeout = 12000) {
      const file = join(profile, 'DevToolsActivePort');
      const deadline = Date.now() + timeout;
      while (!existsSync(file) && !launchError && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 80));
      }
      if (!existsSync(file)) {
        throw new Error(`Browser launch failed: exit=${child.exitCode} signal=${child.signalCode}${launchError ? ` error=${launchError.message}` : ''}\nStderr tail (up to 8192 characters):\n${stderr || '(empty)'}`);
      }
      return readFileSync(file, 'utf8').split('\n')[0];
    },
    async close() {
      if (closed) return;
      closed = true;
      watchdog?.kill('SIGKILL');
      watchdog?.stdin.destroy();
      signalGroup('SIGTERM');
      let timer;
      await Promise.race([exited, new Promise(r => { timer = setTimeout(r, 5000); })]);
      clearTimeout(timer);
      signalGroup('SIGKILL');
      unhook();
    },
  };
}
