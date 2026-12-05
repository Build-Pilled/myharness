import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { GITIGNORE } from "./home.ts";

export type Author = { kind: "user" } | { kind: "bot"; bot: string } | { kind: "external" };

export function authorName(a: Author): string {
  return a.kind === "bot" ? `bot:${a.bot}` : a.kind;
}

function git(home: string, args: string[], author?: Author, input?: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1" };
  if (author) {
    const name = authorName(author);
    const email = `${name.replace(":", ".")}@myharness.local`;
    Object.assign(env, { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email });
  }
  if (args[0] === "check-ignore") delete env.GIT_LITERAL_PATHSPECS;
  const run = () => execFileSync("git", args, { cwd: home, env, encoding: "utf8", stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], input });
  try {
    return run();
  } catch (e) {
    let err = gitError(args, e);
    if (err.lock && removeStaleLock(home, err.lock)) {
      try { return run(); } catch (again) { err = gitError(args, again); }
    }
    throw err;
  }
}

export const STALE_LOCK_MS = 10_000;

function removeStaleLock(home: string, lock: string): boolean {
  try {
    const dotGit = realpathSync(resolve(home, ".git"));
    const path = join(realpathSync(dirname(resolve(home, lock))), basename(lock));
    if (relative(dotGit, path).startsWith("..") || !path.endsWith(".lock")) return false;
    if (Date.now() - lstatSync(path).mtimeMs < STALE_LOCK_MS) return false;
    rmSync(path, { force: true });
    console.error(`[git] removed a stale lock left by a git that was killed: ${path}`);
    return true;
  } catch { return false; }
}

export class GitError extends Error {
  status: number | null;
  lock?: string;
  constructor(args: string[], status: number | null, stderr: string) {
    super(`git ${args[0]} failed${status === null ? "" : ` (exit ${status})`}: ${stderr.trim() || "no output"}`);
    this.name = "GitError";
    this.status = status;
    this.lock = /Unable to create '([^']+\.lock)': File exists/.exec(stderr)?.[1];
  }
}

function gitError(args: string[], e: unknown): GitError {
  const x = e as { status?: number | null; stderr?: string | Buffer; message?: string };
  return new GitError(args, typeof x.status === "number" ? x.status : null, String(x.stderr ?? "") || String(x.message ?? e));
}

function ignoredPaths(home: string, paths: string[]): Set<string> {
  if (!paths.length) return new Set();
  try {
    return new Set(git(home, ["check-ignore", "-z", "--stdin"], undefined, paths.join("\0") + "\0").split("\0").filter(Boolean));
  } catch (e) {
    if (e instanceof GitError && e.status === 1) return new Set();
    throw e;
  }
}

export function ensureRepo(home: string): void {
  const ignore = join(home, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, GITIGNORE);
  else {
    const have = readFileSync(ignore, "utf8");
    const missing = GITIGNORE.split("\n").filter((l) => l && !have.split("\n").includes(l));
    if (missing.length) writeFileSync(ignore, have + (have.endsWith("\n") || !have ? "" : "\n") + missing.join("\n") + "\n");
  }
  if (existsSync(join(home, ".git"))) return;
  git(home, ["init", "-q", "-b", "main"]);
  commitAll(home, { kind: "user" }, "myharness init");
}

export function changedPaths(home: string): string[] {
  const out = git(home, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  const paths: string[] = [];
  const parts = out.split("\0").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    const status = entry.slice(0, 2);
    paths.push(entry.slice(3));
    if (status.startsWith("R") || status.startsWith("C")) i++;
  }
  return paths;
}

function unknownPaths(home: string, paths: string[]): Set<string> {
  const gone = paths.filter((p) => { try { lstatSync(join(home, p)); return false; } catch { return true; } });
  if (!gone.length) return new Set();
  const tracked = git(home, ["ls-files", "-z", "--", ...gone]).split("\0").filter(Boolean);
  return new Set(gone.filter((p) => !tracked.some((t) => t === p || t.startsWith(p.replace(/\/+$/, "") + "/"))));
}

export function commitPaths(home: string, given: string[], author: Author, message: string): string | null {
  const allPaths = given.filter((p) => p && !p.includes("\0"));
  const skip = new Set([...ignoredPaths(home, allPaths), ...unknownPaths(home, allPaths)]);
  const paths = allPaths.filter((p) => !skip.has(p));
  if (!paths.length) return null;
  git(home, ["add", "-A", "--", ...paths]);
  const staged = git(home, ["diff", "--cached", "--name-only", "--", ...paths]).trim();
  if (!staged) return null;
  git(home, ["commit", "-q", "-m", message, "--", ...paths], author);
  return git(home, ["rev-parse", "HEAD"]).trim();
}

export function commitAll(home: string, author: Author, message: string): string | null {
  git(home, ["add", "-A"]);
  const staged = git(home, ["diff", "--cached", "--name-only"]).trim();
  if (!staged) return null;
  git(home, ["commit", "-q", "-m", message], author);
  return git(home, ["rev-parse", "HEAD"]).trim();
}

export type Commit = { sha: string; author: string; date: string; message: string; files: string[] };

export function log(home: string, limit = 50): Commit[] {
  const out = git(home, ["log", `-n${limit}`, "--name-only", "--format=%x1e%H%x1f%an%x1f%aI%x1f%s"]);
  return out.split("\x1e").filter((s) => s.trim()).map((block) => {
    const [head, ...rest] = block.split("\n");
    const [sha, author, date, message] = head.split("\x1f");
    return { sha, author, date, message, files: rest.map((l) => l.trim()).filter(Boolean) };
  });
}

export function show(home: string, sha: string): string {
  return git(home, ["show", "--format=%H%n%an%n%aI%n%s%n", sha]);
}

const CHANGE_FILES = 100;
const DIFF_BYTES = 256 * 1024;
const DIFF_LINES = 2000;

function streamGit(home: string, args: string[], consume: (chunk: Buffer) => boolean, timeoutMs?: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: home, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    let stopped = false;
    let stderr = "";
    const stop = () => { stopped = true; child.kill("SIGKILL"); };
    const timer = timeoutMs ? setTimeout(stop, timeoutMs) : undefined;
    child.stdout.on("data", (chunk: Buffer) => { if (!stopped && !consume(chunk)) stop(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(0, 65536); });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (stopped || code === 0) resolve(stopped);
      else reject(new GitError(args, code, stderr));
    });
  });
}

export type ChangeCommit = Commit & { filesOmitted: number };

export async function changesLog(home: string, limit = 50): Promise<ChangeCommit[]> {
  const commits: ChangeCommit[] = [];
  let commit: ChangeCommit | undefined;
  let field = -1;
  let firstFile = false;
  let pending = Buffer.alloc(0);
  const token = (value: string) => {
    if (field === -1) {
      if (!value) {
        commit = { sha: "", author: "", date: "", message: "", files: [], filesOmitted: 0 };
        commits.push(commit);
        field = 0;
      } else if (commit) {
        const path = firstFile && value.startsWith("\n") ? value.slice(1) : value;
        firstFile = false;
        if (commit.files.length < CHANGE_FILES) commit.files.push(path);
        else commit.filesOmitted++;
      }
    } else {
      const key = (["sha", "author", "date", "message"] as const)[field];
      commit![key] = value;
      if (++field === 4) { field = -1; firstFile = true; }
    }
  };
  await streamGit(home, ["log", `-n${limit}`, "--no-renames", "--name-only", "-z", "--format=%x00%H%x00%an%x00%aI%x00%s"], (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      token(Buffer.concat([pending, chunk.subarray(start, end)]).toString("utf8"));
      pending = Buffer.alloc(0);
      start = end + 1;
    }
    pending = Buffer.concat([pending, chunk.subarray(start)]);
    return true;
  });
  return commits;
}

export async function changeFiles(home: string, sha: string, offset = 0): Promise<{files: string[]; next?: number}> {
  const files: string[] = [];
  let index = 0, pending = Buffer.alloc(0), more = false;
  await streamGit(home, ["show", "--format=", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", sha], chunk => {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      const path = Buffer.concat([pending, chunk.subarray(start,end)]).toString("utf8");
      pending = Buffer.alloc(0); start = end + 1;
      if (!path) continue;
      if (index++ < offset) continue;
      if (files.length === CHANGE_FILES) { more = true; return false; }
      files.push(path);
    }
    pending = Buffer.concat([pending,chunk.subarray(start)]);
    return true;
  });
  return {files, ...(more ? {next:offset+files.length} : {})};
}

export async function changesShow(home: string, sha: string): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let lines = 0;
  const truncated = await streamGit(home, ["show", "--no-ext-diff", "--no-textconv", "--no-renames", "--format=%H%n%an%n%aI%n%s%n", sha], (chunk) => {
    let end = Math.min(chunk.length, DIFF_BYTES - bytes);
    for (let i = 0; i < end; i++) {
      if (chunk[i] === 10 && ++lines === DIFF_LINES) { end = i; break; }
    }
    chunks.push(chunk.subarray(0, end));
    bytes += end;
    return bytes < DIFF_BYTES && lines < DIFF_LINES;
  }, 5000);
  return Buffer.concat(chunks).toString("utf8") + (truncated ? "\n[Diff truncated (256 KiB / 2,000 lines / 5s). Full: git show]\n" : "");
}

export function revert(home: string, sha: string): string {
  try { git(home, ["revert", "--no-edit", sha], { kind: "user" }); }
  catch (error) {
    let conflicts = "";
    try { conflicts = git(home, ["diff", "--name-only", "--diff-filter=U"]).trim(); } catch {}
    try { git(home, ["revert", "--abort"]); } catch {}
    throw new Error(`${(error as Error).message}${conflicts ? `; conflicting paths: ${conflicts}` : ""}`);
  }
  return git(home, ["rev-parse", "HEAD"]).trim();
}
