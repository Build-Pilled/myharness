import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { browserSkip } from "./support/browser-runtime.ts";

test("recent activity real renderer: peek controls, raw text, reopen position, layered Escape focus return and task highlights", { skip: browserSkip() }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/recent-activity-browser.mjs"], { timeout: 90000 })
    .catch((e) => { throw new Error(`browser run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
