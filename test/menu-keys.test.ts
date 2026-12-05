import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { browserSkip } from "./support/browser-runtime.ts";
import { promisify } from "node:util";
import { test } from "node:test";
import { menuKeyOf, menuStep, openByKeyboard, takeKeyboardOpen } from "../packages/app/src/menu-keys.ts";

const key = (k: string, extra: Record<string, unknown> = {}) => ({ key: k, keyCode: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false, defaultPrevented: false, ...extra }) as unknown as KeyboardEvent;

test("menu keys: ↑ ↓ Enter, plain Escape; letters, modified keys, IME and handled events are not ours", () => {
  assert.equal(menuKeyOf(key("ArrowDown")), "down");
  assert.equal(menuKeyOf(key("ArrowUp")), "up");
  assert.equal(menuKeyOf(key("Enter")), "enter");
  assert.equal(menuKeyOf(key("Escape")), "escape");
  assert.equal(menuKeyOf(key("Tab")), undefined, "Tab behaves as on main: the menu does not take it");
  assert.equal(menuKeyOf(key("Tab", { shiftKey: true })), undefined);
  for (const k of ["a", "/", "ArrowLeft", "ArrowRight", "Home"]) assert.equal(menuKeyOf(key(k)), undefined, k);
  assert.equal(menuKeyOf(key("ArrowDown", { metaKey: true })), undefined);
  assert.equal(menuKeyOf(key("ArrowDown", { shiftKey: true })), undefined);
  assert.equal(menuKeyOf(key("Escape", { ctrlKey: true })), undefined);
  assert.equal(menuKeyOf(key("Escape", { isComposing: true })), undefined, "Escape ends an IME composition first");
  assert.equal(menuKeyOf(key("Enter", { keyCode: 229 })), undefined, "an IME's committing Enter");
  assert.equal(menuKeyOf(key("ArrowUp", { defaultPrevented: true })), undefined);
  assert.equal(menuKeyOf(key("Escape", { defaultPrevented: true })), undefined);
});

test("menu step: no wrap, the first ↓ from no highlight lands on the first item, Escape closes, Enter is the button's click", () => {
  assert.deepEqual(menuStep(-1, 4, "down"), { do: "focus", index: 0 });
  assert.deepEqual(menuStep(-1, 4, "up"), { do: "focus", index: 0 });
  assert.deepEqual(menuStep(0, 4, "up"), { do: "focus", index: 0 }, "the first item stays");
  assert.deepEqual(menuStep(1, 4, "down"), { do: "focus", index: 2 });
  assert.deepEqual(menuStep(3, 4, "down"), { do: "focus", index: 3 }, "the last item stays");
  assert.deepEqual(menuStep(2, 4, "up"), { do: "focus", index: 1 });
  assert.deepEqual(menuStep(-1, 0, "down"), { do: "none" }, "an empty menu");
  assert.deepEqual(menuStep(1, 4, "escape"), { do: "close" });
  assert.deepEqual(menuStep(1, 4, "enter"), { do: "none" });
});

test("a keyboard open request reaches the next menu once, and expires", () => {
  assert.equal(takeKeyboardOpen(0), false, "no request");
  openByKeyboard(1000);
  assert.equal(takeKeyboardOpen(1500), true);
  assert.equal(takeKeyboardOpen(1500), false, "used up");
  openByKeyboard(1000);
  assert.equal(takeKeyboardOpen(2500), false, "a request no menu took does not reach a later, mouse-opened one");
});

test("real renderer: / opens a row's menu; ↑/↓/Enter/Escape in every Menu; the mouse path is as before", { skip: browserSkip() }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/row-menu-browser.mjs"], { timeout: 90000 })
    .catch((e) => { throw new Error(`browser run failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  if (!/^PASS: /m.test(run.stdout)) throw new Error(run.stdout);
});
