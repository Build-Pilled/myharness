import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";
import { isToolPage, isTyping, menuStep, plainEscape, returnRoute, trackReturn } from "../packages/app/src/tools-keys.ts";
import type { Route } from "../packages/app/src/route.ts";

test("the tool pages: Team map, Routines, a bot pair's view, Skills & MCP, Changes", () => {
  const tools: Route[] = [{ v: "teams" }, { v: "teams", team: "core" }, { v: "routines" }, { v: "bridges", pair: "a--b" }, { v: "library" }, { v: "library", path: "skills/x" }, { v: "changes" }, { v: "changes", sha: "abc" }];
  for (const r of tools) assert.equal(isToolPage(r), true, JSON.stringify(r));
  for (const r of [{ v: "home" }, { v: "settings" }, { v: "bot", bot: "a", tab: "chat" }, { v: "bot", bot: "a", tab: "config", session: "s" }] as Route[])
    assert.equal(isToolPage(r), false, JSON.stringify(r));
});

test("the return target: the last bot thread open; tool to tool keeps it; none before a thread opens", () => {
  let t = trackReturn(undefined, { v: "teams" });
  assert.equal(t, undefined, "the app started on a tool page");
  t = trackReturn(t, { v: "bot", bot: "alpha", tab: "chat", session: "s1" });
  assert.deepEqual(t, { bot: "alpha", session: "s1" });
  for (const r of [{ v: "teams" }, { v: "routines" }, { v: "bridges", pair: "a--b" }, { v: "library" }, { v: "changes" }] as Route[]) t = trackReturn(t, r);
  assert.deepEqual(t, { bot: "alpha", session: "s1" }, "tool to tool keeps it");
  t = trackReturn(t, { v: "bot", bot: "beta", tab: "chat", session: "b1" });
  assert.deepEqual(t, { bot: "beta", session: "b1" }, "a newer thread replaces it");
});

test("Escape's route: the remembered thread as it was, no existence check (captain 2026-10-05); nothing without a target", () => {
  assert.deepEqual(returnRoute({ bot: "alpha", session: "s1" }), { v: "bot", bot: "alpha", tab: "chat", session: "s1" });
  assert.deepEqual(returnRoute({ bot: "alpha" }), { v: "bot", bot: "alpha", tab: "chat", session: undefined }, "a bot with no thread open: its chat");
  assert.equal(returnRoute(undefined), undefined, "no target (T4)");
});

test("menu keys: ↑/↓ without wrap, Enter and → open, ← nothing, Escape the menu's only before a choice", () => {
  assert.deepEqual(menuStep(0, 5, "up", true), { do: "focus", index: 0 }, "↑ on the first stays");
  assert.deepEqual(menuStep(0, 5, "down", true), { do: "focus", index: 1 });
  assert.deepEqual(menuStep(4, 5, "down", true), { do: "focus", index: 4 }, "↓ on the last stays");
  assert.deepEqual(menuStep(3, 5, "up", false), { do: "focus", index: 2 });
  assert.deepEqual(menuStep(2, 5, "enter", true), { do: "open", index: 2 });
  assert.deepEqual(menuStep(2, 5, "right", false), { do: "open", index: 2 });
  assert.deepEqual(menuStep(2, 5, "left", true), { do: "none" });
  assert.deepEqual(menuStep(2, 5, "escape", true), { do: "close" }, "T3");
  assert.deepEqual(menuStep(2, 5, "escape", false), { do: "none" }, "after a choice, Escape is the tool page's");
});

test("plain Escape only: no modifier, no IME, no repeat, not already handled", () => {
  const key = (extra: Partial<KeyboardEvent> = {}) => ({ key: "Escape", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 27, repeat: false, defaultPrevented: false, ...extra }) as KeyboardEvent;
  assert.equal(plainEscape(key()), true);
  for (const extra of [{ key: "Esc" }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }])
    assert.equal(plainEscape(key(extra)), false, JSON.stringify(extra));
});

test("typing: text fields, textareas, selects, editors; not buttons, checkboxes or plain elements", () => {
  const el = (tagName: string, extra: Record<string, unknown> = {}, inside = false) =>
    ({ tagName, isContentEditable: false, closest: () => (inside || ["TEXTAREA", "SELECT"].includes(tagName) ? {} : null), ...extra }) as unknown as Element;
  assert.equal(isTyping(el("INPUT", { type: "text" })), true);
  assert.equal(isTyping(el("INPUT", { type: "search" })), true);
  assert.equal(isTyping(el("INPUT", { type: "" })), true, "no type: text");
  assert.equal(isTyping(el("TEXTAREA")), true);
  assert.equal(isTyping(el("SELECT")), true);
  assert.equal(isTyping(el("DIV", { isContentEditable: true })), true, "CodeMirror's content");
  assert.equal(isTyping(el("SPAN", {}, true)), true, "inside an editor");
  for (const type of ["checkbox", "radio", "button", "submit", "range"]) assert.equal(isTyping(el("INPUT", { type })), false, type);
  assert.equal(isTyping(el("BUTTON")), false);
  assert.equal(isTyping(el("BODY")), false);
  assert.equal(isTyping(null), false);
});

const electronSuite = await electronSkip();
test("real app in Electron: ⌘. Tools menu, its keys, T3, Escape on every tool page back to the thread, T4-T7", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/tools-menu-electron.mjs"], { timeout: 180000 })
    .catch((e) => { throw new Error(`Electron suite failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
