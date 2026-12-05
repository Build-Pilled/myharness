import { closeSync, mkdirSync, openSync, renameSync } from "node:fs";
import { join } from "node:path";

export function openDaemonLog(home: string): number {
  const dir = join(home, "log");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "daemon.log");
  try { renameSync(file, `${file}.1`); } catch {   }
  return openSync(file, "w", 0o600);
}

export { closeSync as closeDaemonLog };
