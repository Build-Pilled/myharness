import { parentPort, workerData } from "node:worker_threads";
import { ThreadSearchIndex } from "./thread-search-index.ts";
import type { BotConfig } from "../../shared/src/config.ts";

const index = new ThreadSearchIndex(workerData.home);
parentPort!.on("message", ({ id, bots, query, offset }: { id: number; bots: BotConfig[]; query: string; offset: number }) => {
  try { parentPort!.postMessage({ id, page: index.search(bots, query, offset) }); }
  catch (err) { parentPort!.postMessage({ id, error: (err as Error).message }); }
});
