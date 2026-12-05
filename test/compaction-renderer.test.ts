import { browserSkip } from "./support/browser-runtime.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";

test("real Chat: compact blocks and non-ledger controls preserve refused/unknown drafts without ghosts", { skip: browserSkip() }, async () => {
  await promisify(execFile)(process.execPath, ["test/support/compact-browser.mjs"], { timeout: 60000 });
});
