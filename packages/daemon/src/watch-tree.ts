import { scopedIO } from "../../shared/src/scoped-io.ts";
import { lstatSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";

export type TreeWatcherOptions = {
  skip: (rel: string) => boolean;
  onEvent: (rel: string) => void;
  onLimit?: (why: string) => void;
};

const MAX_WATCHES = 4096;

export class TreeWatcher {
  private readonly root: string;
  private readonly opts: TreeWatcherOptions;
  private readonly watchers = new Map<string, FSWatcher>();
  private limited = false;
  private closed = false;

  constructor(root: string, opts: TreeWatcherOptions) {
    this.root = root;
    this.opts = opts;
  }

  get count(): number { return this.watchers.size; }

  start(): void {
    this.addTree("");
  }

  stop(): void {
    this.closed = true;
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
  }

  private addTree(rel: string): void {
    if (this.closed || !this.addOne(rel)) return;
    let entries;
    try { entries = readdirSync(join(this.root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (!this.opts.skip(child)) this.addTree(child);
    }
  }

  private addOne(rel: string): boolean {
    if (this.watchers.has(rel)) return false;
    if (this.watchers.size >= MAX_WATCHES) { this.limit(`the cap of ${MAX_WATCHES} watched directories was reached`); return false; }
    let w: FSWatcher;
    try {
      w = watch(join(this.root, rel), (event, name) => {
        const path = join(this.root, rel, name == null ? "" : String(name));
        scopedIO({ bot: /^bots\/([^/]+)/.exec(`${rel}/${name ?? ""}`)?.[1], path, operation: "filesystem watch callback" }, () => this.handle(rel, event, name));
      });
    } catch (e: any) {
      if (e?.code === "ENOSPC" || e?.code === "EMFILE") this.limit(`the system refused a watch (${e.code})`);
      return false;
    }
    w.on("error", () => this.drop(rel));
    this.watchers.set(rel, w);
    return true;
  }

  private handle(dir: string, event: string, name: string | Buffer | null): void {
    if (this.closed) return;
    const base = name == null ? "" : String(name);
    if (!base) { this.opts.onEvent(dir); return; }
    const rel = dir ? `${dir}/${base}` : base;
    if (event === "rename") {
      let isDir = false;
      try { isDir = lstatSync(join(this.root, rel)).isDirectory(); } catch {   }
      this.dropTree(rel);
      if (isDir && !this.opts.skip(rel)) this.addTree(rel);
    }
    if (!this.opts.skip(rel)) this.opts.onEvent(rel);
  }

  private drop(rel: string): void {
    this.watchers.get(rel)?.close();
    this.watchers.delete(rel);
  }

  private dropTree(rel: string): void {
    const prefix = `${rel}/`;
    for (const key of [...this.watchers.keys()]) if (key === rel || key.startsWith(prefix)) this.drop(key);
  }

  private limit(why: string): void {
    if (this.limited) return;
    this.limited = true;
    this.opts.onLimit?.(why);
  }
}
