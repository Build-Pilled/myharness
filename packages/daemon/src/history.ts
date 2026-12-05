import { scopedIO } from "../../shared/src/scoped-io.ts";
import { join } from "node:path";
import { changedPaths, commitPaths, type Author } from "../../shared/src/git.ts";
import { TreeWatcher } from "./watch-tree.ts";

const IGNORED = [/^\.git(\/|$)/, /^bots\/[^/]+\/sessions\//, /^bridges\/[^/]+\/log\.jsonl$/, /^log\//, /^trash\//, /\.tmp$/];

const UNWATCHED = [/^\.git$/, /^bots\/[^/]+\/sessions$/, /^log$/, /^trash$/, /^secrets$/, /^companion$/, /^bin$/, /^browser-profiles$/, /(^|\/)node_modules$/];

const SAFETY_SWEEP_MS = 60_000;

export class History {
  private home: string;
  private watcher?: TreeWatcher;
  private timer?: NodeJS.Timeout;
  private safety?: NodeJS.Timeout;
  private pending = new Set<string>();
  private held: () => Iterable<string>;
  onChange: (paths: string[]) => void = () => {};
  onError: (what: string, err: unknown) => void = (what, err) => console.error(`[history] ${what}: ${err instanceof Error ? err.message : err}`);
  onWatchLimit: (why: string) => void = () => {};

  constructor(home: string, held: () => Iterable<string> = () => []) {
    this.home = home;
    this.held = held;
  }

  start(): void {
    this.sweep();
    this.watcher = new TreeWatcher(this.home, {
      skip: (rel) => UNWATCHED.some((re) => re.test(rel)),
      onEvent: (rel) => {
        if (IGNORED.some((re) => re.test(rel))) return;
        scopedIO({ bot: /^bots\/([^/]+)/.exec(rel)?.[1], path: join(this.home, rel), operation: "history watch event" }, () => this.onChange([rel]));
        this.pending.add(rel);
        this.schedule();
      },
      onLimit: (why) => this.onWatchLimit(why),
    });
    this.watcher.start();
    this.safety = setInterval(() => {
      const paths = this.sweep();
      if (paths.length) scopedIO({ path: this.home, operation: "history sweep callback" }, () => this.onChange(paths));
    }, SAFETY_SWEEP_MS);
    this.safety.unref();
  }

  get watched(): number { return this.watcher?.count ?? 0; }

  stop(): void {
    this.watcher?.stop();
    if (this.timer) clearTimeout(this.timer);
    if (this.safety) clearInterval(this.safety);
  }

  schedule(delay = 1500): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const paths = [...new Set([...this.pending, ...this.sweep()])];
      this.pending.clear();
      if (paths.length) scopedIO({ path: this.home, operation: "history sweep callback" }, () => this.onChange(paths));
    }, delay);
    this.timer.unref();
  }

  sweep(): string[] {
    try {
      const held = new Set(this.held());
      const paths = changedPaths(this.home).filter((p) => !IGNORED.some((re) => re.test(p)) && !held.has(p));
      if (!paths.length) return [];
      return commitPaths(this.home, paths, { kind: "external" }, `external: ${summary(paths)}`) ? paths : [];
    } catch (e) { this.onError("external changes were not committed", e); return []; }
  }

  commit(paths: string[], author: Author, message: string): string | null {
    const clean = paths.filter((p) => !IGNORED.some((re) => re.test(p)));
    try {
      return commitPaths(this.home, clean, author, message);
    } catch (e) {
      this.onError(message, e);
      throw e;
    }
  }

  commitQuietly(paths: string[], author: Author, message: string): string | null {
    try {
      return this.commit(paths, author, message);
    } catch {
      return null;
    }
  }
}

export function summary(paths: string[]): string {
  return paths.length <= 3 ? paths.join(", ") : `${paths.slice(0, 3).join(", ")} and ${paths.length - 3} more`;
}

export function touchedPathOf(toolName: unknown, args: any): string | undefined {
  const rawPath = (p: unknown) => (typeof p === "string" && p ? p : undefined);
  if (toolName === "write" || toolName === "edit") return rawPath(args?.path);
  if (toolName === "Write" || toolName === "Edit" || toolName === "MultiEdit" || toolName === "NotebookEdit") {
    return rawPath(args?.file_path) ?? rawPath(args?.notebook_path);
  }
  return undefined;
}
