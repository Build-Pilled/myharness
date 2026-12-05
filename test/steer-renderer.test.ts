import { browserSkip } from "./support/browser-runtime.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
test("real renderer and file IPC: ghost receipts, queue/edit keys, reload/session isolation and manual Retry", { skip: browserSkip() }, async () => {
  await promisify(execFile)(process.execPath, ["test/support/steer-browser.mjs"], { timeout: 30000 });
});
