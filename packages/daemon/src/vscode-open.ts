import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const exec = promisify(execFile);
type OpenResult = { status: "opened" | "no-window" | "error"; path: string; error?: string };

async function liveSocket(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const finish = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(200, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function newestLiveSocket(): Promise<string | undefined> {
  const uid = process.getuid?.();
  if (uid === undefined || process.platform !== "linux") return undefined;
  const dir = `/run/user/${uid}`;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const candidates = await Promise.all(entries.filter((e) => e.isSocket() && /^vscode-ipc-.*\.sock$/.test(e.name)).map(async (e) => {
    const path = join(dir, e.name);
    const info = await stat(path).catch(() => undefined);
    return info?.uid === uid && await liveSocket(path) ? { path, mtime: info.mtimeMs } : undefined;
  }));
  return candidates.filter((e) => e !== undefined).sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))[0]?.path;
}

async function remoteCli(): Promise<string | undefined> {
  const dir = join(homedir(), ".vscode-server", "cli", "servers");
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const candidates = await Promise.all(entries.filter((e) => e.isDirectory() && e.name.startsWith("Stable-")).map(async (e) => {
    const path = join(dir, e.name, "server", "bin", "remote-cli", "code");
    try {
      const info = await stat(path);
      await access(path, constants.X_OK);
      return info.isFile() ? { path, mtime: info.mtimeMs } : undefined;
    } catch { return undefined; }
  }));
  return candidates.filter((e) => e !== undefined).sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))[0]?.path;
}

export async function openVmPath(path: string, waitForWindow = false): Promise<OpenResult> {
  try {
    const deadline = performance.now() + (waitForWindow ? 60_000 : 0);
    let socket = await newestLiveSocket();
    while (!socket && performance.now() < deadline) {
      await delay(Math.min(500, Math.max(0, deadline - performance.now())));
      socket = await newestLiveSocket();
    }
    if (!socket) return { status: "no-window", path };
    const cli = await remoteCli();
    if (!cli) return { status: "error", path, error: "VS Code remote CLI not found" };
    await exec(cli, ["-r", path], { env: { ...process.env, VSCODE_IPC_HOOK_CLI: socket }, timeout: 3000, maxBuffer: 64 * 1024 });
    return { status: "opened", path };
  } catch {
    return { status: "error", path, error: "VS Code open failed" };
  }
}
