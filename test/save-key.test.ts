import { execFile } from "node:child_process";
import { browserSkip } from "./support/browser-runtime.ts";
import { promisify } from "node:util";
import { test } from "node:test";

test("real renderer: Cmd/Ctrl+S uses each pending file surface's Save button path", { skip: browserSkip() }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/save-key-browser.mjs"], { timeout: 60000 })
    .catch((e) => { throw new Error(`browser run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  if (!/^PASS: /m.test(run.stdout)) throw new Error(run.stdout);
});
