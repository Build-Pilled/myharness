import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";

for (const mode of ["finder", "delete"]) {
  test(mode === "finder" ? "All sessions exposes its exact controls, UUID scopes and archive menu without writes" : "Session Delete uses a named in-app warning with branch names, Cancel and guarded failure/retry", async () => {
    const result = await promisify(execFile)(process.execPath, ["test/support/session-controls-browser.mjs", mode], { timeout: 60000 });
    assert.match(result.stdout, /^PASS:/m);
  });
}
