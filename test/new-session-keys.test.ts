import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";
import { appShortcut, keysInPane, paneHasKeys } from "../packages/app/src/keyboard.ts";
import { folderOf, rowOf, rowTarget } from "../packages/app/src/new-session-key.ts";

const row = (dataset: Record<string, string>) => ({ dataset });

test("a bot row, or a bot hit in the search, makes a session of that bot with no folder", () => {
  assert.deepEqual(rowTarget(row({ nav: "bot", navId: "bot:alpha", navBot: "alpha" })), { bot: "alpha", folder: null });
});

test("a folder row makes a session in that folder, the folder's name kept whole (spaces, slashes)", () => {
  assert.deepEqual(rowTarget(row({ nav: "folder", navBot: "alpha", navFolder: "Work" })), { bot: "alpha", folder: "Work" });
  assert.deepEqual(rowTarget(row({ nav: "folder", navBot: "alpha", navFolder: "a/b c" })), { bot: "alpha", folder: "a/b c" });
  assert.equal(rowTarget(row({ nav: "folder", navBot: "alpha" })), undefined, "a folder row with no name has no target");
});

test("a session row in the tree: its folder, or none when unfiled; a search hit asks the session list", () => {
  assert.deepEqual(rowTarget(row({ nav: "thread", navBot: "alpha", navSession: "w1", navFolder: "Work" })), { bot: "alpha", folder: "Work" });
  assert.deepEqual(rowTarget(row({ nav: "thread", navBot: "alpha", navSession: "u1", navFolder: "" })), { bot: "alpha", folder: null });
  assert.deepEqual(rowTarget(row({ nav: "thread", navBot: "alpha", navSession: "w1" })), { bot: "alpha", like: "w1" });
});

test("\"Show all N sessions\" sits among the bot's unfiled sessions: a session of that bot with no folder", () => {
  assert.deepEqual(rowTarget(row({ nav: "more", navId: "more:alpha", navParent: "bot:alpha", navBot: "alpha" })), { bot: "alpha", folder: null });
});

test("bot threads (bridges), the search's \"Show more threads\", and anything that is no row do nothing", () => {
  assert.equal(rowTarget(row({ nav: "bridge", navId: "bridge:alpha--beta" })), undefined);
  assert.equal(rowTarget(row({ nav: "more", navId: "more:search", navParent: "" })), undefined, "a list of search results is no container");
  assert.equal(rowTarget(undefined), undefined);
  assert.equal(rowOf(null), undefined);
  assert.equal(rowOf({ closest: () => null } as unknown as EventTarget), undefined, "a target outside every row");
  const found = { dataset: {} };
  assert.equal(rowOf({ closest: (sel: string) => (sel === "[data-nav]" ? found : null) } as unknown as EventTarget), found, "a control inside a row is that row");
});

test("a session open in the conversation: the folder the tree shows it under", () => {
  const listing = { index: { folders: ["Work", "Empty"] }, sessions: [
    { id: "w1", folder: "Work" }, { id: "u1", folder: null }, { id: "stale", folder: "Gone" },
  ] };
  assert.equal(folderOf(listing, "w1"), "Work");
  assert.equal(folderOf(listing, "u1"), null);
  assert.equal(folderOf(listing, "stale"), null, "a folder the bot no longer lists shows unfiled, so it is unfiled");
  assert.equal(folderOf(listing, "deleted"), undefined, "a session the bot no longer has: nothing to copy");
});

const key = (k: string, extra: Partial<KeyboardEvent> = {}) => ({ key: k, shiftKey: false, metaKey: true, ctrlKey: false, altKey: false, isComposing: false, keyCode: 0, defaultPrevented: false, ...extra }) as KeyboardEvent;

test("⌘N and Ctrl+N only: no other modifier, no IME, nothing handled, no dialog, lightbox or menu on top", () => {
  const g = globalThis as any;
  const saved = g.document;
  try {
    let overlay = false;
    g.document = { querySelector: () => (overlay ? {} : null) };
    assert.equal(appShortcut(key("n"), "n"), true);
    assert.equal(appShortcut(key("n", { metaKey: false, ctrlKey: true }), "n"), true);
    assert.equal(appShortcut(key("N"), "n"), true, "Caps Lock");
    assert.equal(appShortcut(key("n", { metaKey: false }), "n"), false, "a plain n types");
    for (const extra of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }])
      assert.equal(appShortcut(key("n", extra), "n"), false, JSON.stringify(extra));
    overlay = true;
    assert.equal(appShortcut(key("n"), "n"), false, "a dialog, lightbox or menu keeps the keys");
  } finally { g.document = saved; }
});

test("the conversation has the keys for ⌘N after a click or ⌘2, even with text selected in it", () => {
  const inside = { isConnected: true } as Element, outside = { isConnected: true } as Element;
  const pane = { contains: (n: unknown) => n === inside } as unknown as Element;
  const body = {} as any; body.ownerDocument = { body };
  const range = { type: "Range" } as Selection;
  assert.equal(keysInPane(pane, body, inside, null), true, "nothing focused, last press in the pane");
  assert.equal(keysInPane(pane, body, inside, range), false, "Shift+↑/↓ leave a selected range alone...");
  assert.equal(keysInPane(pane, body, outside, null), false, "the last press was elsewhere");
  assert.equal(keysInPane(pane, {} as Element, inside, null), false, "a focused control has its own keys");
  const g = globalThis as any, saved = g.document;
  g.document = { activeElement: body };
  try { assert.equal(paneHasKeys(pane), false, "no real press in the pane yet"); } finally { g.document = saved; }
});

test("one creation path: the app creates a session only in newSession, and main.ts sets no application menu", () => {
  const src = (f: string) => readFileSync(new URL(`../packages/app/${f}`, import.meta.url), "utf8");
  const files = ["chat.tsx", "sessions.tsx", "sidebar.tsx", "sidebar-search.tsx", "new-session-at.ts", "new-session-key.ts", "keyboard.ts"].map((f) => `src/${f}`);
  const posts = files.flatMap((f) => (src(f).match(/api[^(]*\(\s*"POST",\s*`\/bots\/\$\{[^}]+\}\/sessions`/g) ?? []).map(() => f));
  assert.deepEqual(posts, ["src/sessions.tsx"], "only sessions.tsx posts a new session");
  assert.equal((src("src/sessions.tsx").match(/"POST", `\/bots\/\$\{bot\}\/sessions`/g) ?? []).length, 1, "and only in newSession");
  assert.doesNotMatch(src("electron/host-main.ts"), /setApplicationMenu/, "Electron's default menu (no ⌘N item) stays: the tray menu is the only custom one");
});

const electronSuite = await electronSkip();
test("real app in Electron: ⌘N from every sidebar row, the message box and the conversation, as the + buttons; nothing elsewhere", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/new-session-electron.mjs"], { timeout: 180000 })
    .catch((e) => { throw new Error(`Electron suite failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
