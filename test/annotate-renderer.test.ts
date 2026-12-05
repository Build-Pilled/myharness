import { browserSkip } from "./support/browser-runtime.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
test("real renderer: Ctrl+C annotations, comment box keys, chip, re-anchoring, per-session state and send", { skip: browserSkip() }, async () => {
  await promisify(execFile)(process.execPath, ["test/support/annotate-browser.mjs"], { timeout: 60000 });
});
