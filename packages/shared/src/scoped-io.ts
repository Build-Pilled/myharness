import { mkdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

export type IOScope = { bot?: string; session?: string; path: string; operation: string };

export function isFileIOError(error: unknown): error is NodeJS.ErrnoException {
  const e = error as NodeJS.ErrnoException;
  return !!e && typeof e.code === "string" && typeof e.syscall === "string"
    && /^(open|read|write|close|stat|lstat|fstat|statfs|access|scandir|mkdir|rmdir|rm|unlink|rename|chmod|fchmod|chown|fchown|lchown|readlink|symlink|link|copyfile|utime|utimes|futime|futimes|fsync|fdatasync|truncate|ftruncate|watch)$/.test(e.syscall);
}

export function reportIOError(scope: IOScope, error: unknown): void {
  if (!isFileIOError(error)) throw error;
  const e = error;
  const path = typeof e.path === "string" ? e.path : scope.path;
  const match = [...path.matchAll(/(?:^|\/)bots\/([^/]+)(?:\/sessions\/([^/.]+))?/g)].at(-1);
  const bot = scope.bot ?? match?.[1] ?? "-";
  const session = (match?.[1] === bot ? match?.[2] : undefined) ?? scope.session ?? "-";
  console.error(`[scoped-io] bot=${bot} session=${session} operation=${scope.operation} path=${JSON.stringify(path)}: ${e.message}`);
}

export function scopedIO<T>(scope: IOScope, run: () => T): T | undefined {
  try { return run(); } catch (error) { reportIOError(scope, error); }
}

export async function scopedIOAsync<T>(scope: IOScope, run: () => Promise<T>): Promise<T | undefined> {
  try { return await run(); } catch (error) { reportIOError(scope, error); }
}

export function mkdirBelow(anchor: string, dir: string): void {
  const rel = relative(anchor, dir);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("directory is outside its anchor");
  statSync(anchor);
  let current = anchor;
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part);
    try { mkdirSync(current); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !statSync(current).isDirectory()) throw error;
    }
  }
}

export function mkdirBotCwd(anchor: string, cwd: string): void {
  const rel = relative(anchor, cwd);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) mkdirBelow(anchor, cwd);
  else mkdirSync(cwd, { recursive: true });
}
