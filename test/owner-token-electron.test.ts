import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";

const electronSuite = await electronSkip();
test("real Electron: the owner token is added by the main process for the daemon's origin only", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/owner-token-electron.mjs"], { timeout: 150000 })
    .catch((e) => { throw new Error(`Electron run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
