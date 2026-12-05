import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";
import { headStep, keepsArrows, stopStep } from "../packages/app/src/panel-keys.ts";

test("headers: ↑/↓ step without wrapping, ↑ at the top goes to the search box", () => {
  const open = [false, true, false];
  assert.deepEqual(headStep(open, 1, "up"), { do: "head", index: 0 });
  assert.deepEqual(headStep(open, 0, "up"), { do: "search" });
  assert.deepEqual(headStep(open, 1, "down"), { do: "head", index: 2 });
  assert.deepEqual(headStep(open, 2, "down"), { do: "none" }, "the last header stays");
  assert.deepEqual(headStep(open, 5, "down"), { do: "none" }, "not a header");
});

test("headers: → opens and descends, → on an open one descends, ← closes an open one only, Enter is the button's", () => {
  const open = [false, true];
  assert.deepEqual(headStep(open, 0, "right"), { do: "expand", index: 0 });
  assert.deepEqual(headStep(open, 1, "right"), { do: "descend", index: 1 });
  assert.deepEqual(headStep(open, 1, "left"), { do: "collapse", index: 1 });
  assert.deepEqual(headStep(open, 0, "left"), { do: "none" });
  assert.deepEqual(headStep(open, 0, "enter"), { do: "none" }, "Enter clicks the header button natively");
});

test("inside a section: ↑/↓ step through the stops without wrapping, ← back to the header, → and Enter stay the control's", () => {
  assert.deepEqual(stopStep(0, 3, "up"), { do: "stop", index: 0 });
  assert.deepEqual(stopStep(0, 3, "down"), { do: "stop", index: 1 });
  assert.deepEqual(stopStep(2, 3, "down"), { do: "stop", index: 2 });
  assert.deepEqual(stopStep(1, 3, "left"), { do: "header" });
  assert.equal(stopStep(1, 3, "right"), undefined);
  assert.equal(stopStep(1, 3, "enter"), undefined);
});

test("text boxes, selects and editors keep their arrows; buttons and switches do not", () => {
  const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, isContentEditable: false, ...extra }) as unknown as Element;
  for (const type of ["text", "search", "number", "range", "radio", "email"]) assert.equal(keepsArrows(el("INPUT", { type })), true, type);
  for (const type of ["checkbox", "button", "submit", "file"]) assert.equal(keepsArrows(el("INPUT", { type })), false, type);
  assert.equal(keepsArrows(el("TEXTAREA")), true);
  assert.equal(keepsArrows(el("SELECT")), true);
  assert.equal(keepsArrows(el("DIV", { isContentEditable: true })), true, "a CodeMirror editor");
  assert.equal(keepsArrows(el("BUTTON")), false);
});

test("section order and defaults: bot.toml after System prompt, the gear opens nothing (no Overview)", () => {
  const src = readFileSync(new URL("../packages/app/src/panel.tsx", import.meta.url), "utf8");
  const ids = [...src.slice(src.indexOf("const SECTIONS"), src.indexOf("];", src.indexOf("const SECTIONS"))).matchAll(/\{ id: "(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["overview", "identity", "system", "toml", "skills", "routines", "tools", "model", "limits", "notes", "history"]);
  assert.match(src, /tab === "routines" \? \["routines"\] : tab === "files" \? \["skills", "notes"\] : \[\];/);
});

const electronSuite = await electronSkip();
test("real app in Electron: no Overview by itself, order, ⌘4 to bot.toml, header/section keys, Escape to the header, no-ops", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/panel-keys-electron.mjs"], { timeout: 180000 })
    .catch((e) => { throw new Error(`Electron run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
