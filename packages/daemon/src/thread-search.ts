import { Worker } from "node:worker_threads";
import type { BotConfig } from "../../shared/src/config.ts";
import type { ThreadSearchPage } from "../../shared/src/thread-search.ts";

export class ThreadSearch {
  private worker?: Worker;
  private nextId = 0;
  private pending = new Map<number, { resolve: (page: ThreadSearchPage) => void; reject: (err: Error) => void }>();
  private home: string;
  constructor(home: string) { this.home = home; }

  search(bots: BotConfig[], query: string, offset: number): Promise<ThreadSearchPage> {
    if (!this.worker) {
      const w = new Worker(new URL("./thread-search-worker.ts", import.meta.url), { workerData: { home: this.home } });
      this.worker = w;
      w.on("message", ({ id, page, error }) => {
        const request = this.pending.get(id);
        this.pending.delete(id);
        if (error) request?.reject(new Error(error)); else request?.resolve(page);
      });
      const fail = (err: Error) => {
        if (this.worker !== w) return;
        this.worker = undefined;
        for (const request of this.pending.values()) request.reject(err);
        this.pending.clear();
      };
      w.on("error", fail);
      w.on("exit", () => fail(new Error("Thread search worker stopped")));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, bots, query, offset });
    });
  }

  async stop(): Promise<void> {
    const w = this.worker;
    this.worker = undefined;
    for (const request of this.pending.values()) request.reject(new Error("Daemon stopping"));
    this.pending.clear();
    if (w) await w.terminate();
  }
}
