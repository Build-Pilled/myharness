import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";

test("Folder Delete uses a named in-app confirmation, preserves Cancel and guards pending failure/retry", async () => {
  const result = await promisify(execFile)(process.execPath, ["test/support/folder-delete-browser.mjs"], { timeout: 60000 });
  assert.match(result.stdout, /^PASS:/m);
});
