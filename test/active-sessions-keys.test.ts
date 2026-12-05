import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { browserSkip } from "./support/browser-runtime.ts";

test("real renderer: Active sessions keyboard, live list, focus return and Enter into the real Composer", { skip: browserSkip() }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/active-sessions-browser.mjs"], { timeout: 90000 })
    .catch((e) => { throw new Error(`browser run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
