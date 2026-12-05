import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";
import { rowStep, searchStep } from "../packages/app/src/settings-keys.ts";

test("rows: ↑/↓ step without wrapping, ↑ at the top goes to the search box", () => {
  assert.deepEqual(rowStep(2, 4, "up"), { do: "row", index: 1 });
  assert.deepEqual(rowStep(0, 4, "up"), { do: "search" });
  assert.deepEqual(rowStep(1, 4, "down"), { do: "row", index: 2 });
  assert.deepEqual(rowStep(3, 4, "down"), { do: "none" }, "the last row stays");
  assert.deepEqual(rowStep(0, 1, "down"), { do: "none" }, "a filter leaving one row: it is the last too");
  assert.deepEqual(rowStep(7, 4, "down"), { do: "none" }, "not a row");
});

test("rows: → and Enter go into the body, ← does nothing", () => {
  assert.deepEqual(rowStep(1, 4, "right"), { do: "body", index: 1 });
  assert.deepEqual(rowStep(1, 4, "enter"), { do: "body", index: 1 }, "Enter does what → does (captain, after PR #77)");
  assert.deepEqual(rowStep(1, 4, "left"), { do: "none" });
});

test("search box: ↓ goes to the first shown row; with none shown, and for every other key, it edits", () => {
  assert.deepEqual(searchStep(3, "down"), { do: "row", index: 0 });
  assert.deepEqual(searchStep(0, "down"), { do: "none" });
  for (const key of ["up", "left", "right", "enter"] as const)
  assert.deepEqual(searchStep(3, key), { do: "none" }, key);
});

const electronSuite = await electronSkip();
test("real app in Electron: ⌘, Settings, rows, search, into each section, the editor's Escape, mouse opening and clicks", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/settings-keys-electron.mjs"], { timeout: 180000 })
    .catch((e) => { throw new Error(`Electron suite failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
