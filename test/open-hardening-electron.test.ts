import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";

const electronSuite = await electronSkip();
test("real Electron: links open in the Mac's handlers (not javascript:), no local filesystem API or outside-home file handoff, only for the app window, which cannot leave the daemon's origin", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/open-hardening-electron.mjs"], { timeout: 150000 })
    .catch((e) => { throw new Error(`Electron run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
