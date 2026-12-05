import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";

const electronSuite = await electronSkip();
test("real Electron: myharness starts no daemon, reads nothing of the Mac's myharness home, opens web links and asks the VM to open validated home paths, copying only on explicit request, and answers only its own window", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/host-electron.mjs"], { timeout: 280000 })
    .catch((e) => { throw new Error(`Electron run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: .*HOME empty/m);
  assert.match(run.stdout, /^PASS: .*Mac myharness home/m);
});
