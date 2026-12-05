import assert from "node:assert/strict";
import { test } from "node:test";
import { appShortcut, askComposerFocus, takeComposerFocus } from "../packages/app/src/keyboard.ts";
import { takeKeyboardOpen } from "../packages/app/src/menu-keys.ts";
import * as sidebarKeys from "../packages/app/src/sidebar-keys.ts";
import { recallIndex, treeStep, type TreeRow } from "../packages/app/src/sidebar-keys.ts";

const TREE: TreeRow[] = [
  { id: "bot:alpha", kind: "bot", parent: "", expanded: true },
  { id: "folder:alpha/F", kind: "folder", parent: "bot:alpha", expanded: true },
  { id: "thread:alpha/f1", kind: "thread", parent: "folder:alpha/F" },
  { id: "thread:alpha/f2", kind: "thread", parent: "folder:alpha/F" },
  { id: "folder:alpha/G", kind: "folder", parent: "bot:alpha", expanded: false },
  { id: "thread:alpha/l1", kind: "thread", parent: "bot:alpha" },
  { id: "thread:alpha/l2", kind: "thread", parent: "bot:alpha" },
  { id: "more:alpha", kind: "more", parent: "bot:alpha" },
  { id: "bot:beta", kind: "bot", parent: "", expanded: false },
  { id: "bot:gamma", kind: "bot", parent: "", expanded: true },
];
const at = (id: string) => TREE.findIndex((r) => r.id === id);
const step = (id: string, key: Parameters<typeof treeStep>[2]): { do: string; index?: number; composer?: boolean; id?: string } => {
  const a = treeStep(TREE, at(id), key);
  return "index" in a ? { ...a, id: TREE[a.index].id } : a;
};

test("↑/↓ move between siblings only, never wrap, and ↑ on the top bot goes to the search box", () => {
  assert.deepEqual(step("bot:alpha", "down"), { do: "focus", index: at("bot:beta"), id: "bot:beta" }, "an open bot's list is skipped");
  assert.equal(step("bot:beta", "down").id, "bot:gamma");
  assert.deepEqual(step("bot:gamma", "down"), { do: "none" }, "the last bot stays put");
  assert.equal(step("bot:gamma", "up").id, "bot:beta");
  assert.equal(step("bot:beta", "up").id, "bot:alpha", "↑ skips the threads of the open bot above");
  assert.deepEqual(step("bot:alpha", "up"), { do: "search" });
  assert.equal(step("folder:alpha/F", "down").id, "folder:alpha/G");
  assert.equal(step("folder:alpha/G", "down").id, "thread:alpha/l1");
  assert.equal(step("thread:alpha/l1", "up").id, "folder:alpha/G");
  assert.equal(step("thread:alpha/l2", "down").id, "more:alpha");
  assert.deepEqual(step("more:alpha", "down"), { do: "none" }, "the last child does not fall through to the next bot");
  assert.deepEqual(step("folder:alpha/F", "up"), { do: "none" }, "the first child does not climb to its bot");
  assert.equal(step("thread:alpha/f1", "down").id, "thread:alpha/f2");
  assert.deepEqual(step("thread:alpha/f2", "down"), { do: "none" });
  assert.deepEqual(step("thread:alpha/f1", "up"), { do: "none" });
});

test("→ opens a list and moves into it, or opens a thread; ← closes a bot or climbs to the parent", () => {
  assert.deepEqual(step("bot:beta", "right"), { do: "expand", index: at("bot:beta"), id: "bot:beta" });
  assert.equal(step("bot:alpha", "right").id, "folder:alpha/F", "an open bot: to its first child");
  assert.deepEqual(step("bot:gamma", "right"), { do: "none" }, "an open, empty bot stays");
  assert.deepEqual(step("folder:alpha/G", "right"), { do: "expand", index: at("folder:alpha/G"), id: "folder:alpha/G" });
  assert.equal(step("folder:alpha/F", "right").id, "thread:alpha/f1");
  assert.deepEqual(step("thread:alpha/f1", "right"), { do: "activate", index: at("thread:alpha/f1"), composer: false, id: "thread:alpha/f1" });
  assert.deepEqual(step("more:alpha", "right"), { do: "activate", index: at("more:alpha"), composer: false, id: "more:alpha" });

  assert.deepEqual(step("bot:alpha", "left"), { do: "collapse", index: 0, id: "bot:alpha" });
  assert.deepEqual(step("bot:beta", "left"), { do: "none" });
  assert.equal(step("folder:alpha/F", "left").id, "bot:alpha", "← on a folder moves up; the folder stays open");
  assert.equal(step("thread:alpha/f2", "left").id, "folder:alpha/F");
  assert.equal(step("thread:alpha/l1", "left").id, "bot:alpha");
  assert.equal(step("more:alpha", "left").id, "bot:alpha");
});

test("Enter clicks a bot, toggles a folder, opens a thread into the message box, activates Show all", () => {
  assert.deepEqual(step("bot:beta", "enter"), { do: "activate", index: at("bot:beta"), composer: false, id: "bot:beta" });
  assert.deepEqual(step("folder:alpha/F", "enter"), { do: "toggle", index: at("folder:alpha/F"), id: "folder:alpha/F" });
  assert.deepEqual(step("thread:alpha/l2", "enter"), { do: "activate", index: at("thread:alpha/l2"), composer: true, id: "thread:alpha/l2" });
  assert.deepEqual(step("more:alpha", "enter"), { do: "activate", index: at("more:alpha"), composer: false, id: "more:alpha" });
});

test("search results are one flat list: bot hits, thread hits, then Show more threads", () => {
  const rows: TreeRow[] = [
    { id: "bot:alpha", kind: "bot", parent: "" },
    { id: "thread:alpha/l1", kind: "thread", parent: "" },
    { id: "thread:beta/b1", kind: "thread", parent: "" },
    { id: "more:search", kind: "more", parent: "" },
  ];
  const s = (i: number, k: Parameters<typeof treeStep>[2]) => treeStep(rows, i, k, true);
  assert.deepEqual(s(0, "up"), { do: "search" });
  assert.deepEqual(s(1, "up"), { do: "focus", index: 0 }, "a thread hit steps back to a bot hit");
  assert.deepEqual(s(0, "down"), { do: "focus", index: 1 });
  assert.deepEqual(s(2, "down"), { do: "focus", index: 3 });
  assert.deepEqual(s(3, "down"), { do: "none" }, "no wrap");
  assert.deepEqual(s(0, "right"), { do: "none" }, "→ on a bot hit does nothing");
  assert.deepEqual(s(0, "enter"), { do: "activate", index: 0, composer: false });
  assert.deepEqual(s(1, "right"), { do: "activate", index: 1, composer: false });
  assert.deepEqual(s(1, "enter"), { do: "activate", index: 1, composer: true });
  assert.deepEqual(s(3, "right"), { do: "activate", index: 3, composer: false });
  assert.deepEqual(s(3, "enter"), { do: "activate", index: 3, composer: false });
  for (let i = 0; i < rows.length; i++) assert.deepEqual(s(i, "left"), { do: "none" }, "← does nothing");
  assert.deepEqual(treeStep(rows.slice(1), 0, "up", true), { do: "search" });
});

test("bot threads (bridges) are top-level stops beside bots, in section order", () => {
  const rows: TreeRow[] = [
    { id: "bridge:alpha--beta", kind: "bridge", parent: "" },
    { id: "bridge:beta--gamma", kind: "bridge", parent: "" },
    { id: "bot:alpha", kind: "bot", parent: "", expanded: true },
    { id: "thread:alpha/l1", kind: "thread", parent: "bot:alpha" },
    { id: "bot:beta", kind: "bot", parent: "", expanded: false },
  ];
  const s = (i: number, k: Parameters<typeof treeStep>[2]) => treeStep(rows, i, k);
  assert.deepEqual(s(0, "up"), { do: "search" }, "↑ on the first top-level row: the search box");
  assert.deepEqual(s(0, "down"), { do: "focus", index: 1 });
  assert.deepEqual(s(1, "down"), { do: "focus", index: 2 }, "from the last bridge to the first bot");
  assert.deepEqual(s(2, "up"), { do: "focus", index: 1 }, "and back");
  assert.deepEqual(s(2, "down"), { do: "focus", index: 4 }, "an open bot's list is skipped");
  assert.deepEqual(s(0, "right"), { do: "activate", index: 0, composer: false }, "→ opens the pair's view");
  assert.deepEqual(s(0, "enter"), { do: "activate", index: 0, composer: false }, "so does Enter, without the message box");
  assert.deepEqual(s(0, "left"), { do: "none" }, "← does nothing");
  const last = [rows[2], rows[4], rows[0], rows[1]];
  assert.deepEqual(treeStep(last, 1, "down"), { do: "focus", index: 2 });
  assert.deepEqual(treeStep(last, 3, "down"), { do: "none" });
  assert.deepEqual(treeStep(last, 2, "up"), { do: "focus", index: 1 });
  assert.equal(recallIndex(last, { id: "bridge:beta--gamma", above: [] }), 3);
  assert.equal(recallIndex(last.slice(0, 2), { id: "bridge:beta--gamma", above: ["bot:alpha", "bot:beta", "bridge:alpha--beta"] }), 1, "Bot threads closed: the nearest row above");
});

test("⌘3 lands on the remembered row, else the nearest row that was above it, else the top bot", () => {
  const rows = TREE;
  assert.equal(recallIndex(rows, undefined), 0, "nothing remembered: the top bot");
  assert.equal(recallIndex(rows, { id: "thread:alpha/l2", above: [] }), at("thread:alpha/l2"));
  const closed = rows.filter((r) => r.parent !== "folder:alpha/F");
  assert.equal(closed[recallIndex(closed, { id: "thread:alpha/f2", above: rows.slice(0, 3).map((r) => r.id) })].id, "folder:alpha/F");
  const deleted = rows.filter((r) => r.id !== "thread:alpha/l2");
  assert.equal(deleted[recallIndex(deleted, { id: "thread:alpha/l2", above: rows.slice(0, at("thread:alpha/l2")).map((r) => r.id) })].id, "thread:alpha/l1");
  const hits: TreeRow[] = [{ id: "thread:x/1", kind: "thread", parent: "" }, { id: "bot:z", kind: "bot", parent: "" }];
  assert.equal(recallIndex(hits, { id: "thread:alpha/l2", above: ["bot:alpha"] }), 1);
  assert.equal(recallIndex(hits.slice(0, 1), { id: "thread:alpha/l2", above: ["bot:alpha"] }), 0);
  assert.equal(recallIndex([], { id: "bot:alpha", above: [] }), -1);
});

const key = (k: string, extra: any = {}) => ({ key: k, keyCode: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra }) as any;

function withGlobals<T>(g: Record<string, any>, run: () => T): T {
  const saved = Object.fromEntries(Object.keys(g).map((k) => [k, (globalThis as any)[k]]));
  Object.assign(globalThis, g);
  try { return run(); } finally { Object.assign(globalThis, saved); }
}

test("⌘3/⌘P (Ctrl elsewhere) respect IME, handled events, other modifiers and open dialogs or menus", () => {
  let overlay = false;
  withGlobals({ document: { querySelector: () => (overlay ? {} : null) } }, () => {
    assert.equal(appShortcut(key("3", { metaKey: true }), "3"), true);
    assert.equal(appShortcut(key("3", { ctrlKey: true }), "3"), true);
    assert.equal(appShortcut(key("p", { metaKey: true }), "p"), true);
    assert.equal(appShortcut(key("P", { metaKey: true }), "p"), true, "Caps Lock");
    assert.equal(appShortcut(key("3"), "3"), false, "a plain 3 types");
    assert.equal(appShortcut(key("p"), "p"), false, "a plain p types");
    for (const extra of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }])
      assert.equal(appShortcut(key("3", { metaKey: true, ...extra }), "3"), false, JSON.stringify(extra));
    overlay = true;
    assert.equal(appShortcut(key("p", { metaKey: true }), "p"), false, "a dialog, lightbox or menu keeps the keys");
  });
});

test("the message-box request reaches only the asked session's composer, once, and expires", () => {
  withGlobals({ window: { dispatchEvent() {} } }, () => {
    askComposerFocus("alpha", "s1", 1000);
    assert.equal(takeComposerFocus("alpha", "s2", 1001), false, "another session's composer ignores it");
    assert.equal(takeComposerFocus("alpha", "s1", 1002), true);
    assert.equal(takeComposerFocus("alpha", "s1", 1003), false, "used up");
    askComposerFocus("alpha", "s1", 1000);
    assert.equal(takeComposerFocus("alpha", "s1", 1000 + 60_000), false, "a request no composer took in time is dropped");
  });
});

type Model = { bots: Array<{ id: string; open: boolean; folders: Array<{ name: string; open: boolean; threads: string[] }>; loose: string[]; more?: boolean; all?: boolean; hidden?: string[] }>; searching?: string[];
  bridges?: string[]; bridgesFirst?: boolean; blurOnMove?: boolean };

function fakeSidebar(model: Model, keys: typeof sidebarKeys = sidebarKeys, hotkeys: Record<string, string> = {}) {
  const clicks: string[] = [];
  const observers = new Set<() => void>();
  const doc: any = { activeElement: null, querySelector: () => null, hasFocus: () => true };
  const move = (to: any) => {
    const from = doc.activeElement;
    if (from && from !== to) keys.releaseRow({ target: from, relatedTarget: to } as any);
    doc.activeElement = to;
  };
  const cache = new Map<string, any>();
  const el = (id: string, kind: string, parent: string, extra: Record<string, string> = {}, onClick: () => void = () => {}) => {
    const e = cache.get(id) ?? { attrs: {} as Record<string, string>, toggle: undefined as any };
    Object.assign(e, {
      dataset: { navId: id, nav: kind, navParent: parent, ...extra },
      matches: (sel: string) => sel === "[data-nav]",
      closest: (sel: string) => (sel === "[data-nav]" ? e : null),
      getAttribute: (n: string) => e.attrs[n] ?? null,
      setAttribute: (n: string, v: string) => { e.attrs[n] = v; },
      focus: () => { if (rows.includes(e)) { move(e); keys.rememberRow(tree, e); } },
      isConnected: true,
      blur: () => { if (doc.activeElement === e) { keys.releaseRow({ target: e, relatedTarget: null } as any); doc.activeElement = null; } },
      scrollIntoView: () => { e.scrolled = (e.scrolled ?? 0) + 1; },
      click: () => { clicks.push(id); onClick(); rerender(); },
      querySelector: (sel: string) => (sel === "[data-nav-toggle]" ? e.toggle ?? null : sel === "[data-nav-menu]" ? e.menu ?? null : null),
      getBoundingClientRect: () => ({ left: 10, bottom: 80 }),
    });
    cache.set(id, e);
    return e;
  };
  let rows: any[] = [];
  const render = () => {
    rows = [];
    if (model.searching) {
      for (const id of model.searching) {
        const [kind, rest] = id.split(":");
        const [bot, session] = rest.split("/");
        rows.push(el(id, kind, "", kind === "thread" ? { navBot: bot, navSession: session } : {}));
      }
      return;
    }
    const bridges = () => { for (const pair of model.bridges ?? []) rows.push(el(`bridge:${pair}`, "bridge", "", {}, () => clicks.push(`route:${pair}`))); };
    if (model.bridgesFirst) bridges();
    for (const b of model.bots) {
      const bid = `bot:${b.id}`;
      const row = el(bid, "bot", "", {}, () => clicks.push(`route:${b.id}`));
      row.attrs["aria-expanded"] = String(b.open);
      row.toggle = { click: () => { clicks.push(`twisty:${b.id}`); b.open = !b.open; rerender(); } };
      rows.push(row);
      if (!b.open) continue;
      for (const f of b.folders) {
        const fid = `folder:${b.id}/${f.name}`;
        const frow = el(fid, "folder", bid, {}, () => { f.open = !f.open; });
        frow.attrs["aria-expanded"] = String(f.open);
        rows.push(frow);
        if (f.open) for (const t of f.threads) rows.push(el(`thread:${b.id}/${t}`, "thread", fid, { navBot: b.id, navSession: t }));
      }
      for (const t of [...b.loose, ...(b.all ? b.hidden ?? [] : [])]) rows.push(el(`thread:${b.id}/${t}`, "thread", bid, { navBot: b.id, navSession: t }));
      if (b.more) {
        const more = el(`more:${b.id}`, "more", bid, {}, () => { b.all = !b.all; });
        more.attrs["aria-expanded"] = String(!!b.all);
        rows.push(more);
      }
    }
    if (!model.bridgesFirst) bridges();
  };
  let pending = false;
  function rerender() {
    if (pending) return;
    pending = true;
    queueMicrotask(update);
  }
  function update() {
    pending = false;
    const active = doc.activeElement, before = rows.indexOf(active);
    render();
    for (const r of cache.values()) r.isConnected = rows.includes(r);
    if (active !== search && active && (!rows.includes(active) || (model.blurOnMove && rows.indexOf(active) !== before))) {
      keys.releaseRow({ target: active, relatedTarget: null } as any);
      doc.activeElement = null;
    }
    keys.afterRender(tree);
    for (const o of observers) o();
  }
  render();
  const tree: any = { querySelectorAll: () => rows, contains: (x: any) => rows.includes(x) };
  const search: any = { focus: () => move(search) };
  class MO { cb: () => void; constructor(cb: () => void) { this.cb = cb; } observe() { observers.add(this.cb); } disconnect() { observers.delete(this.cb); } }
  const asked: string[] = [];
  const winListeners = new Map<string, Set<(e?: any) => void>>();
  const win = {
    dispatchEvent() {},
    addEventListener: (type: string, fn: (e?: any) => void) => { if (!winListeners.has(type)) winListeners.set(type, new Set()); winListeners.get(type)!.add(fn); },
    removeEventListener: (type: string, fn: (e?: any) => void) => winListeners.get(type)?.delete(fn),
  };
  const fire = (type: string, ev?: any) => { for (const fn of [...(winListeners.get(type) ?? [])]) fn(ev); };
  const globals = { document: doc, MutationObserver: MO, window: win };
  Object.assign(globalThis, globals);
  const row = (id: string) => rows.find((r) => r.dataset.navId === id);
  const active = () => (doc.activeElement === search ? "search" : doc.activeElement?.dataset.navId ?? null);
  const flat = () => !!model.searching;
  const press = async (k: string, extra: any = {}) => {
    const e = key(k, extra);
    Object.assign(globalThis, globals);
    if (doc.activeElement === search) keys.searchKey(e, tree, flat());
    else keys.treeKey({ ...e, target: doc.activeElement, preventDefault() { e.defaultPrevented = true; } } as any, tree, search, flat(), undefined, hotkeys);
    await new Promise((r) => setTimeout(r, 0));
    return e;
  };
  const focus = (id: string) => row(id).focus();
  const recall = () => keys.focusRemembered(tree);
  const sync = () => keys.syncTabStops(tree);
  return { model, tree, search, rows: () => rows, row, active, press, focus, recall, sync, clicks, asked, globals, render, update, doc, fire };
}

const sample = (): Model => ({ bots: [
  { id: "alpha", open: true, folders: [{ name: "F", open: false, threads: ["f1", "f2"] }, { name: "E", open: true, threads: [] }], loose: ["l1", "l2"], more: true },
  { id: "beta", open: false, folders: [], loose: ["b1"] },
  { id: "gamma", open: false, folders: [], loose: [] },
] });

test("DOM: the search box, the bots and their lists by keyboard; moving the highlight never clicks", async () => {
  const s = fakeSidebar(sample());
  s.search.focus();
  await s.press("ArrowDown");
  assert.equal(s.active(), "bot:alpha", "↓ from the search box: the top bot");
  await s.press("ArrowDown"); assert.equal(s.active(), "bot:beta", "the open bot's list is skipped");
  await s.press("ArrowDown"); assert.equal(s.active(), "bot:gamma");
  const end = await s.press("ArrowDown"); assert.equal(s.active(), "bot:gamma"); assert.equal(end.defaultPrevented, true, "the panel does not scroll instead");
  await s.press("ArrowUp"); await s.press("ArrowUp"); assert.equal(s.active(), "bot:alpha");
  assert.deepEqual(s.clicks, [], "moving the highlight opens nothing");
  assert.ok(s.row("bot:gamma").scrolled > 0, "each highlighted row scrolls into view");
  await s.press("ArrowUp"); assert.equal(s.active(), "search", "↑ on the top bot: the search box");
  await s.press("ArrowUp"); assert.equal(s.active(), "search", "↑ in the box is not ours");

  s.focus("bot:beta");
  await s.press("ArrowRight");
  assert.deepEqual(s.clicks, ["twisty:beta"]);
  assert.equal(s.active(), "thread:beta/b1");
  await s.press("ArrowLeft"); assert.equal(s.active(), "bot:beta", "← climbs to the bot");
  await s.press("ArrowLeft"); assert.equal(s.model.bots[1].open, false, "← on an open bot closes its list");
  assert.equal(s.active(), "bot:beta", "and stays on it");
  s.focus("bot:gamma");
  await s.press("ArrowRight");
  assert.equal(s.model.bots[2].open, true);
  assert.equal(s.active(), "bot:gamma");
});

test("DOM: folders open and close, threads open with or without the message box, Show all is a stop", async () => {
  const s = fakeSidebar(sample());
  s.focus("bot:alpha");
  await s.press("ArrowRight"); assert.equal(s.active(), "folder:alpha/F", "an open bot: straight to its first child");
  await s.press("ArrowRight");
  assert.equal(s.model.bots[0].folders[0].open, true, "→ opens a closed folder");
  assert.equal(s.active(), "thread:alpha/f1", "and moves to its first thread");
  await s.press("ArrowDown"); assert.equal(s.active(), "thread:alpha/f2");
  await s.press("ArrowDown"); assert.equal(s.active(), "thread:alpha/f2", "↓ never leaves the folder");
  await s.press("ArrowLeft"); assert.equal(s.active(), "folder:alpha/F");
  await s.press("Enter"); assert.equal(s.model.bots[0].folders[0].open, false, "Enter toggles the folder");
  assert.equal(s.active(), "folder:alpha/F");
  await s.press("Enter"); assert.equal(s.model.bots[0].folders[0].open, true);
  await s.press("ArrowDown"); assert.equal(s.active(), "folder:alpha/E", "an open folder's threads are skipped");
  await s.press("ArrowRight"); assert.equal(s.active(), "folder:alpha/E", "an empty folder: stay");
  await s.press("ArrowDown"); await s.press("ArrowDown"); assert.equal(s.active(), "thread:alpha/l2");
  await s.press("ArrowDown"); assert.equal(s.active(), "more:alpha", "Show all is the last stop of the level");
  await s.press("ArrowDown"); assert.equal(s.active(), "more:alpha");
  s.clicks.length = 0;
  await s.press("Enter"); await s.press("ArrowRight");
  assert.deepEqual(s.clicks, ["more:alpha", "more:alpha"], "Enter and → click it");

  let asked: [string, string] | undefined;
  const real = takeComposerFocus;
  s.focus("thread:alpha/l1");
  s.clicks.length = 0;
  await s.press("ArrowRight");
  assert.deepEqual(s.clicks, ["thread:alpha/l1"]);
  assert.equal(s.active(), "thread:alpha/l1");
  assert.equal(real("alpha", "l1"), false, "→ does not ask for the message box");
  await s.press("Enter");
  assert.deepEqual(s.clicks, ["thread:alpha/l1", "thread:alpha/l1"]);
  asked = real("alpha", "l1") ? ["alpha", "l1"] : undefined;
  assert.deepEqual(asked, ["alpha", "l1"], "Enter asks that session's composer for the cursor");
});

test("DOM: letters, modified arrows and IME keys on a row do nothing; keys on inner buttons are not ours", async () => {
  const s = fakeSidebar(sample());
  s.focus("bot:alpha");
  for (const k of ["a", "w", "s", "d", " ", "Delete", "Backspace", "Escape", "Tab"]) {
    const e = await s.press(k);
    assert.equal(e.defaultPrevented, false, k);
  }
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    const e = await s.press("ArrowRight", extra);
    assert.equal(e.defaultPrevented, !!extra.defaultPrevented, JSON.stringify(extra));
  }
  await s.press("Enter", { isComposing: true });
  assert.deepEqual(s.clicks, []);
  assert.equal(s.model.bots[0].open, true);
  assert.equal(s.active(), "bot:alpha");
  const e = key("Enter");
  withGlobals(s.globals, () => sidebarKeys.treeKey({ ...e, target: { matches: () => false } } as any, s.tree, s.search, false));
  assert.equal(e.defaultPrevented, false);
});

test("DOM: ⌘3 returns to the last highlighted row, or the nearest visible row above it, and is the Tab stop", async () => {
  const fresh = await import(new URL("../packages/app/src/sidebar-keys.ts?fresh-run", import.meta.url).href);
  const s = fakeSidebar(sample(), fresh);
  assert.equal(s.recall(), true);
  assert.equal(s.active(), "bot:alpha", "nothing highlighted yet: the top bot");
  s.sync();
  assert.deepEqual(s.rows().map((r: any) => r.attrs.tabindex), ["0", ...s.rows().slice(1).map(() => "-1")], "one Tab stop");

  s.focus("thread:alpha/l2");
  s.search.focus();
  s.recall(); assert.equal(s.active(), "thread:alpha/l2");
  assert.equal(s.row("thread:alpha/l2").attrs.tabindex, "0");
  assert.equal(s.row("bot:alpha").attrs.tabindex, "-1");

  s.focus("bot:alpha"); await s.press("ArrowRight"); await s.press("ArrowRight");
  assert.equal(s.active(), "thread:alpha/f1");
  await s.press("ArrowDown"); assert.equal(s.active(), "thread:alpha/f2");
  s.model.bots[0].folders[0].open = false; s.render();
  s.search.focus(); s.recall(); assert.equal(s.active(), "folder:alpha/F");

  s.focus("thread:alpha/l2");
  s.model.bots[0].loose = ["l1"]; s.render();
  s.search.focus(); s.recall(); assert.equal(s.active(), "thread:alpha/l1");

  s.model.bots[0].open = false; s.render();
  s.search.focus(); s.recall(); assert.equal(s.active(), "bot:alpha");

  s.focus("bot:gamma");
  s.model.searching = ["thread:beta/b1", "bot:beta"]; s.render();
  s.search.focus(); s.recall(); assert.equal(s.active(), "bot:beta");
  s.model.searching = ["thread:beta/b1"]; s.render();
  s.search.focus(); s.recall(); assert.equal(s.active(), "thread:beta/b1", "no bot shows: the first row");
});

test("DOM: bridge rows by keyboard, in either section order; → and Enter open the pair, focus stays", async () => {
  const s = fakeSidebar({ ...sample(), bridges: ["alpha--beta", "beta--gamma"] });
  s.focus("bot:gamma");
  await s.press("ArrowDown"); assert.equal(s.active(), "bridge:alpha--beta", "from the last bot into Bot threads");
  await s.press("ArrowDown"); assert.equal(s.active(), "bridge:beta--gamma");
  await s.press("ArrowDown"); assert.equal(s.active(), "bridge:beta--gamma", "no wrap");
  await s.press("ArrowLeft"); assert.equal(s.active(), "bridge:beta--gamma", "← does nothing");
  assert.deepEqual(s.clicks, [], "moving the highlight opens nothing");
  await s.press("ArrowRight"); await s.press("Enter");
  assert.deepEqual(s.clicks, ["bridge:beta--gamma", "route:beta--gamma", "bridge:beta--gamma", "route:beta--gamma"]);
  assert.equal(s.active(), "bridge:beta--gamma", "focus stays in the panel");
  s.search.focus(); s.recall(); assert.equal(s.active(), "bridge:beta--gamma", "⌘3 remembers a bridge");

  const first = fakeSidebar({ ...sample(), bridges: ["alpha--beta"], bridgesFirst: true });
  first.search.focus();
  await first.press("ArrowDown"); assert.equal(first.active(), "bridge:alpha--beta", "↓ from the box: the first top-level row");
  await first.press("ArrowDown"); assert.equal(first.active(), "bot:alpha");
  await first.press("ArrowUp"); await first.press("ArrowUp"); assert.equal(first.active(), "search");
});

test("DOM: a live re-sort under the focused thread keeps focus on that thread, not on its old position", async () => {
  const s = fakeSidebar({ ...sample(), blurOnMove: true });
  s.focus("bot:alpha");
  await s.press("ArrowRight");
  for (let i = 0; i < 3; i++) await s.press("ArrowDown");
  assert.equal(s.active(), "thread:alpha/l2");
  s.model.bots[0].loose = ["new", "l1", "l2"]; s.update();
  assert.equal(s.active(), "thread:alpha/l2", "focus comes back to the same thread");
  await new Promise((r) => setTimeout(r, 1));
  s.model.bots[0].loose = ["l1", "new", "l2"]; s.update();
  assert.equal(s.active(), "thread:alpha/l2", "the blur on the way out did not let go of it");
  s.clicks.length = 0;
  await s.press("Enter");
  assert.deepEqual(s.clicks, ["thread:alpha/l2"], "Enter opens the thread that was chosen");
  s.search.focus(); s.recall(); assert.equal(s.active(), "thread:alpha/l2", "and ⌘3 agrees");

  const node = s.row("thread:alpha/l2");
  node.focus();
  node.dataset.navId = "thread:alpha/l1"; s.update();
  node.dataset.navId = "thread:alpha/l2";
  assert.equal(s.active(), "thread:alpha/l2");

  s.model.bots[0].loose = ["new", "l1"]; s.update();
  assert.equal(s.active(), null);
  s.model.bots[0].loose = ["l1", "new"]; s.update();
  assert.equal(s.active(), null, "a later re-sort does not pull focus into the panel");
  s.recall(); assert.equal(s.active(), "thread:alpha/new", "the row that was just above it (l1, new, l2 before the delete)");

  s.row("thread:alpha/l1").focus();
  sidebarKeys.releaseRow({ target: s.row("thread:alpha/l1"), relatedTarget: null } as any);
  s.doc.activeElement = null;
  await new Promise((r) => setTimeout(r, 1));
  s.model.bots[0].loose = ["new", "l1"]; s.update();
  assert.equal(s.active(), null, "focus the person moved away stays away");
});

test("DOM: a mouse click leaves no focus on a row, and ⌘3 remembers keyboard highlights only (A3)", async () => {
  const s = fakeSidebar(sample());
  s.focus("bot:alpha");
  await s.press("ArrowRight"); await s.press("ArrowDown"); await s.press("ArrowDown");
  assert.equal(s.active(), "thread:alpha/l1", "a keyboard highlight");
  sidebarKeys.pointerDown(s.tree);
  s.row("thread:alpha/l2").focus();
  assert.equal(s.active(), "thread:alpha/l2", "kept during the press, so a drag can start");
  s.fire("pointerup");
  assert.equal(s.active(), null, "no focus left on the clicked row");
  s.model.bots[0].loose = ["l2", "l1"]; s.update();
  assert.equal(s.active(), null, "a re-sort does not pull focus back into the panel");
  await new Promise((r) => setTimeout(r, 1));
  s.recall(); assert.equal(s.active(), "thread:alpha/l1", "⌘3: the last keyboard highlight, not the clicked row");
  sidebarKeys.pointerDown(s.tree);
  const twisty = { closest: () => s.row("bot:beta") } as any;
  sidebarKeys.rememberRow(s.tree, twisty);
  await new Promise((r) => setTimeout(r, 1));
  s.search.focus(); s.recall(); assert.equal(s.active(), "thread:alpha/l1");
  await new Promise((r) => setTimeout(r, 1));
  sidebarKeys.pointerDown(s.tree);
  s.row("thread:alpha/l2").focus();
  s.fire("dragend");
  assert.equal(s.active(), null);
  s.fire("pointerup");
  s.recall(); assert.equal(s.active(), "thread:alpha/l1");
  await new Promise((r) => setTimeout(r, 1));
  sidebarKeys.pointerDown(s.tree);
  assert.equal(s.active(), "thread:alpha/l1", "kept during the press");
  s.fire("pointerup");
  assert.equal(s.active(), null, "released when the click ends");
  s.model.bots[0].loose = ["l1", "l2"]; s.update();
  await new Promise((r) => setTimeout(r, 1));
  s.model.bots[0].loose = ["l2", "l1"]; s.update();
  assert.equal(s.active(), null, "and a re-sort does not pull focus back");
});

test("DOM: while searching, ↓ from the box reaches the first result and the list is flat", async () => {
  const s = fakeSidebar({ ...sample(), searching: ["thread:alpha/l1", "thread:beta/b1", "more:search"] });
  s.search.focus();
  await s.press("ArrowDown"); assert.equal(s.active(), "thread:alpha/l1", "the first result, a thread hit when no bot matched");
  await s.press("ArrowLeft"); assert.equal(s.active(), "thread:alpha/l1", "← does nothing");
  await s.press("ArrowDown"); await s.press("ArrowDown"); assert.equal(s.active(), "more:search");
  await s.press("ArrowDown"); assert.equal(s.active(), "more:search", "no wrap");
  await s.press("Enter"); assert.deepEqual(s.clicks, ["more:search"]);
  await s.press("ArrowUp"); await s.press("ArrowUp"); await s.press("ArrowUp");
  assert.equal(s.active(), "search", "↑ from the first result: back to the box");
  const empty = fakeSidebar({ ...sample(), searching: [] });
  empty.search.focus();
  const e = await empty.press("ArrowDown");
  assert.equal(empty.active(), "search");
  assert.equal(e.defaultPrevented, false, "no results: ↓ stays in the box");
});

test("the open session's row id comes from the route: a session only", () => {
  assert.equal(sidebarKeys.openRowId({ v: "bot", bot: "alpha", tab: "chat", session: "l1" }), "thread:alpha/l1");
  assert.equal(sidebarKeys.openRowId({ v: "bot", bot: "alpha", tab: "chat" }), undefined);
  assert.equal(sidebarKeys.openRowId({ v: "teams" }), undefined);
});

test("Escape is the sidebar's only when it is plain and no dialog, lightbox, menu or popover is open", () => {
  let overlay = false;
  withGlobals({ document: { querySelector: () => (overlay ? {} : null) } }, () => {
    assert.equal(sidebarKeys.searchEscape(key("Escape")), true);
    assert.equal(sidebarKeys.searchEscape(key("a")), false);
    for (const extra of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }])
      assert.equal(sidebarKeys.searchEscape(key("Escape", extra)), false, JSON.stringify(extra));
    overlay = true;
    assert.equal(sidebarKeys.searchEscape(key("Escape")), false, "an open menu or dialog keeps its Escape");
  });
});

test("DOM: Escape on a search result asks to leave the search; in the normal list, or with a menu open, it does not", () => {
  const s = fakeSidebar({ ...sample(), searching: ["thread:alpha/l1", "more:search"] });
  let left = 0;
  const press = (flat: boolean, extra: any = {}) => {
    const e = key("Escape", extra);
    withGlobals(s.globals, () => sidebarKeys.treeKey({ ...e, target: s.row("thread:alpha/l1"), preventDefault() { e.defaultPrevented = true; } } as any, s.tree, s.search, flat, () => { left++; }));
    return e;
  };
  const e = press(true);
  assert.equal(left, 1);
  assert.equal(e.defaultPrevented, true, "the key is taken, so the tool-page Escape does not also run");
  press(false); assert.equal(left, 1, "a row of the normal list: Escape is not ours");
  press(true, { shiftKey: true }); assert.equal(left, 1);
  s.doc.querySelector = () => ({});
  press(true); assert.equal(left, 1, "a popup takes the Escape first");
});

test("DOM: landing after Escape: the open session's row, else the first row", async () => {
  const open = fakeSidebar(sample());
  open.search.focus();
  withGlobals(open.globals, () => sidebarKeys.landOnList(open.tree, "thread:alpha/l2"));
  assert.equal(open.active(), "thread:alpha/l2", "the open session's row shows: it has the highlight");
  assert.deepEqual(open.clicks, [], "nothing opens");

  const hidden = fakeSidebar(sample());
  hidden.search.focus();
  withGlobals(hidden.globals, () => sidebarKeys.landOnList(hidden.tree, "thread:beta/b1"));
  assert.equal(hidden.active(), "bot:alpha", "its bot is shut: the first row");
  const none = fakeSidebar(sample());
  none.search.focus();
  withGlobals(none.globals, () => sidebarKeys.landOnList(none.tree, undefined));
  assert.equal(none.active(), "bot:alpha", "no open session: the first row");
  const bridge = fakeSidebar({ ...sample(), bridges: ["alpha--beta"], bridgesFirst: true });
  bridge.search.focus();
  withGlobals(bridge.globals, () => sidebarKeys.landOnList(bridge.tree, undefined));
  assert.equal(bridge.active(), "bridge:alpha--beta", "the first row is whatever the sidebar shows first");
  const empty = fakeSidebar({ bots: [] });
  empty.search.focus();
  withGlobals(empty.globals, () => sidebarKeys.landOnList(empty.tree, "thread:alpha/l1"));
  assert.equal(empty.active(), "search", "no rows yet: focus stays");
});

test("DOM: the open session's sessions load after the first row has the highlight: it moves there once, unless the person moved on", async () => {
  const late = fakeSidebar(sample());
  late.search.focus();
  withGlobals(late.globals, () => sidebarKeys.landOnList(late.tree, "thread:beta/b1"));
  assert.equal(late.active(), "bot:alpha");
  late.model.bots[1].open = true;
  late.update();
  assert.equal(late.active(), "thread:beta/b1", "the open row takes the highlight when it shows");
  late.model.bots[1].open = false; late.update();
  late.model.bots[1].open = true; late.update();
  assert.notEqual(late.active(), "thread:beta/b1", "once: a later re-render does not pull focus back");

  const moved = fakeSidebar(sample());
  moved.search.focus();
  withGlobals(moved.globals, () => sidebarKeys.landOnList(moved.tree, "thread:beta/b1"));
  await moved.press("ArrowDown");
  assert.equal(moved.active(), "bot:beta");
  moved.model.bots[1].open = true; moved.update();
  assert.equal(moved.active(), "bot:beta", "a key press ended the wait");
});

test('"/" is a plain character key: Shift allowed, ⌘/Ctrl/Alt, IME, repeats and handled events not', () => {
  assert.equal(sidebarKeys.slashKey(key("/")), true);
  assert.equal(sidebarKeys.slashKey(key("/", { shiftKey: true })), true, "Shift+7 on a German layout");
  assert.equal(sidebarKeys.slashKey(key("?")), false);
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }]) {
    assert.equal(sidebarKeys.slashKey(key("/", extra)), false, JSON.stringify(extra));
  }
});

test('DOM: "/" clicks the highlighted row\'s ⋯ button at the row and asks for the first item; rows without one do nothing', async () => {
  const clicks: any[] = [];
  class FakeMouseEvent { type: string; init: any; constructor(type: string, init: any) { this.type = type; this.init = init; } }
  Object.assign(globalThis, { MouseEvent: FakeMouseEvent });
  try {
    const s = fakeSidebar(sample());
    s.row("bot:alpha").menu = { dispatchEvent: (ev: any) => clicks.push(ev) };
    s.row("thread:alpha/l1").menu = { dispatchEvent: (ev: any) => clicks.push(ev) };
    s.focus("bot:alpha");
    const e = await s.press("/");
    assert.equal(clicks.length, 1);
    assert.deepEqual([clicks[0].type, clicks[0].init.bubbles, clicks[0].init.clientX, clicks[0].init.clientY], ["click", true, 38, 80], "a click at the row, as a mouse's would be");
    assert.equal(e.defaultPrevented, true);
    assert.equal(takeKeyboardOpen(), true, "the menu opens with its first item highlighted");
    s.focus("thread:alpha/l1");
    await s.press("/");
    assert.equal(clicks.length, 2, "a session row too");
    takeKeyboardOpen();
    s.focus("thread:alpha/l2");
    const none = await s.press("/");
    s.focus("more:alpha");
    await s.press("/");
    assert.equal(clicks.length, 2, "rows without a menu do nothing");
    assert.equal(none.defaultPrevented, false, "and leave the key alone");
    assert.equal(takeKeyboardOpen(), false);
    s.focus("bot:alpha");
    await s.press("/", { metaKey: true });
    await s.press("/", { repeat: true });
    assert.equal(clicks.length, 2, "⌘/ and a held / open nothing");
    s.doc.querySelector = () => ({});
    await s.press("/");
    assert.equal(clicks.length, 2, "nothing opens over an open dialog or menu");
    assert.equal(takeKeyboardOpen(), false);
  } finally { delete (globalThis as any).MouseEvent; }
});

test("DOM: after Enter on an item of a keyboard-opened menu the highlight follows the row; the row gone, the nearest above", async () => {
  const s = fakeSidebar(sample());
  s.focus("thread:alpha/l1");
  sidebarKeys.menuEnded("enter", s.row("thread:alpha/l1"), s.tree);
  s.model.bots[0].loose = ["l2"];
  s.update();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.active(), "folder:alpha/E", "the nearest row that was above it");
  s.focus("thread:alpha/l2");
  s.model.bots[0].loose = [];
  s.update();
  assert.equal(s.active(), null);
});

test("DOM: Escape, a mouse-run item or moving to another row end the follow", async () => {
  const gone = async (end: (s: ReturnType<typeof fakeSidebar>) => void) => {
    const s = fakeSidebar(sample());
    s.focus("thread:alpha/l1");
    end(s);
    s.model.bots[0].loose = ["l2"];
    s.update();
    await new Promise((r) => setTimeout(r, 0));
    return s.active();
  };
  assert.equal(await gone((s) => sidebarKeys.menuEnded("escape", s.row("thread:alpha/l1"), s.tree)), null, "Escape: no follow");
  assert.equal(await gone((s) => sidebarKeys.menuEnded("other", s.row("thread:alpha/l1"), s.tree)), null, "a click on an item: no follow");
  assert.equal(await gone((s) => sidebarKeys.menuEnded("enter", null, s.tree)), null, "a menu opened off no row: no follow");
  assert.equal(await gone((s) => { sidebarKeys.menuEnded("enter", s.row("thread:alpha/l1"), s.tree); s.focus("thread:alpha/l2"); s.focus("thread:alpha/l1"); }), null, "focus moved to another row meanwhile");
  assert.equal(await gone((s) => { sidebarKeys.menuEnded("enter", s.row("thread:alpha/l1"), s.tree); sidebarKeys.pointerDown(s.tree); }), null, "a click meanwhile");
});

test("DOM: while a dialog is open the follow waits; once it closes the highlight returns to the row", async () => {
  const s = fakeSidebar(sample());
  s.focus("thread:alpha/l1");
  sidebarKeys.menuEnded("enter", s.row("thread:alpha/l1"), s.tree);
  s.search.closest = () => ({});
  s.search.focus();
  s.update();
  assert.equal(s.active(), "search", "a dialog's own focus is left alone");
  s.doc.activeElement = null;
  s.update();
  assert.equal(s.active(), "thread:alpha/l1");
});

test("DOM: a click outside the tree, or a key in the message box, ends the follow; a dialog's own clicks and keys do not (review C2)", async () => {
  const outside = { closest: () => null, dataset: {} };
  const inDialog = { closest: () => ({}), dataset: {} };
  const after = async (act: (s: ReturnType<typeof fakeSidebar>) => void) => {
    const s = fakeSidebar(sample());
    s.focus("thread:alpha/l1");
    sidebarKeys.menuEnded("enter", s.row("thread:alpha/l1"), s.tree);
    act(s);
    s.doc.activeElement = null;
    s.model.bots[0].loose = ["l2"];
    s.update();
    await new Promise((r) => setTimeout(r, 0));
    return s.active();
  };
  assert.equal(await after((s) => s.fire("pointerdown", { target: outside })), null, "a click on the conversation");
  assert.equal(await after((s) => s.fire("keydown", { target: outside })), null, "a key elsewhere");
  assert.equal(await after((s) => s.fire("pointerdown", { target: inDialog })), "folder:alpha/E", "a click inside a dialog");
  assert.equal(await after((s) => { s.doc.querySelector = () => ({}); s.fire("keydown", { target: outside }); s.doc.querySelector = () => null; }), "folder:alpha/E", "a key while a dialog is open (it may hold no focus)");
  assert.equal(await after((s) => s.fire("keydown", { target: s.row("thread:alpha/l1") })), "folder:alpha/E", "a key on the row itself");
});

const R = (id: string, kind: TreeRow["kind"], parent = "", expanded?: boolean): TreeRow => ({ id, kind, parent, ...(expanded === undefined ? {} : { expanded }) });
const digit = (rows: TreeRow[], bot: string): { do: string; index?: number; done?: boolean; id?: string } => {
  const a = sidebarKeys.digitStep(rows, bot);
  return "index" in a ? { ...a, id: rows[a.index].id } : a;
};

test("digit target: the first session of the first folder; closed lists open first", () => {
  const open = [R("bot:a", "bot", "", true), R("folder:a/F", "folder", "bot:a", true), R("thread:a/f1", "thread", "folder:a/F"), R("thread:a/f2", "thread", "folder:a/F"),
    R("folder:a/G", "folder", "bot:a", true), R("thread:a/g1", "thread", "folder:a/G"), R("more:a", "more", "bot:a")];
  assert.deepEqual(digit(open, "a"), { do: "focus", index: 2, done: true, id: "thread:a/f1" });
  const closedBot = [R("bot:a", "bot", "", false), R("bot:b", "bot", "", true)];
  assert.deepEqual(digit(closedBot, "a"), { do: "expand", index: 0, id: "bot:a" });
  const closedFolder = [R("bot:a", "bot", "", true), R("folder:a/F", "folder", "bot:a", false), R("folder:a/G", "folder", "bot:a", true), R("thread:a/g1", "thread", "folder:a/G")];
  assert.deepEqual(digit(closedFolder, "a"), { do: "expand", index: 1, id: "folder:a/F" }, "the first folder, not the first open one");
});

test("digit target: no folders goes to the first unfiled session; a closed fold opens first, an open one does not", () => {
  const closed = [R("bot:a", "bot", "", true), R("more:a", "more", "bot:a", false)];
  assert.deepEqual(digit(closed, "a"), { do: "expand", index: 1, id: "more:a" }, "closed fold, nothing above it: open it");
  const aboveClosed = [R("bot:a", "bot", "", true), R("thread:a/open", "thread", "bot:a"), R("more:a", "more", "bot:a", false)];
  assert.deepEqual(digit(aboveClosed, "a"), { do: "expand", index: 2, id: "more:a" }, "the open session above a closed fold is not the first of the list");
  const open = [R("bot:a", "bot", "", true), R("thread:a/l1", "thread", "bot:a"), R("thread:a/l2", "thread", "bot:a"), R("more:a", "more", "bot:a", true)];
  assert.deepEqual(digit(open, "a"), { do: "focus", index: 1, done: true, id: "thread:a/l1" }, "open fold: the first session, never Show fewer");
  const noFold = [R("bot:a", "bot", "", true), R("thread:a/l1", "thread", "bot:a")];
  assert.equal(digit(noFold, "a").id, "thread:a/l1", "no fold row (the open session is the only unfiled one): that session");
  const onlyMore = [R("bot:a", "bot", "", true), R("more:a", "more", "bot:a", true)];
  assert.deepEqual(digit(onlyMore, "a"), { do: "focus", index: 0, done: false, id: "bot:a" }, "an open fold with no session showing yet: the bot holds the highlight");
  const folders = [R("bot:a", "bot", "", true), R("folder:a/F", "folder", "bot:a", true), R("thread:a/f1", "thread", "folder:a/F"), R("thread:a/l1", "thread", "bot:a"), R("more:a", "more", "bot:a", false)];
  assert.equal(digit(folders, "a").id, "thread:a/f1", "a bot with folders: unchanged, the first folder's first session");
});

test("digit target edge cases: empty first folder, nothing showing, unknown bot", () => {
  const emptyFolder = [R("bot:a", "bot", "", true), R("folder:a/F", "folder", "bot:a", true), R("folder:a/G", "folder", "bot:a", true), R("thread:a/g1", "thread", "folder:a/G")];
  assert.deepEqual(digit(emptyFolder, "a"), { do: "focus", index: 1, done: true, id: "folder:a/F" }, "(b) an empty first folder: stop on the folder");
  const loading = [R("bot:a", "bot", "", true), R("bot:b", "bot", "", true)];
  assert.deepEqual(digit(loading, "a"), { do: "focus", index: 0, done: false, id: "bot:a" }, "list not there yet (or no sessions at all): the bot row holds the highlight");
  assert.deepEqual(digit(loading, "zed"), { do: "none" }, "(d) the bot is not showing");
  assert.deepEqual(digit([], "a"), { do: "none" });
});

test("digit keys are plain keys 1-9: Shift allowed, ⌘/Ctrl/Alt, IME, repeats, handled events and other keys not", () => {
  for (const k of "123456789") assert.equal(sidebarKeys.digitKey(key(k)), k);
  assert.equal(sidebarKeys.digitKey(key("1", { shiftKey: true })), "1", "a layout that types digits with Shift");
  for (const k of ["0", "10", "a", "!", "/", "Enter"]) assert.equal(sidebarKeys.digitKey(key(k)), undefined, k);
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }]) {
    assert.equal(sidebarKeys.digitKey(key("3", extra)), undefined, JSON.stringify(extra));
  }
});

const HOT = { "1": "alpha", "2": "beta", "3": "delta", "4": "nobot", "5": "gamma" };
const digits = (): Model => ({ bots: [
  { id: "alpha", open: true, folders: [{ name: "F", open: true, threads: ["f1", "f2"] }, { name: "G", open: true, threads: ["g1"] }], loose: [], more: true },
  { id: "beta", open: false, folders: [{ name: "F", open: false, threads: ["b1"] }], loose: ["l1"], more: true },
  { id: "gamma", open: true, folders: [{ name: "E", open: true, threads: [] }, { name: "F", open: true, threads: ["x1"] }], loose: [], more: true },
  { id: "delta", open: false, folders: [], loose: [], hidden: ["d1", "d2"], more: true },
  { id: "omega", open: true, folders: [], loose: [], hidden: ["o1", "o2"], more: true, all: true },
] });

test("DOM: a digit on any row highlights the bot's first session and opens nothing but the lists on the way", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, HOT);
  s.focus("bot:delta");
  const e = await s.press("1");
  assert.equal(s.active(), "thread:alpha/f1", "an open bot, an open first folder: its first session");
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(s.clicks, [], "nothing opened: focus only");
  s.focus("thread:alpha/g1"); await s.press("1"); assert.equal(s.active(), "thread:alpha/f1");
  s.focus("folder:alpha/G"); await s.press("1"); assert.equal(s.active(), "thread:alpha/f1");
  s.focus("more:alpha"); await s.press("1"); assert.equal(s.active(), "thread:alpha/f1");
  await s.press("ArrowDown"); assert.equal(s.active(), "thread:alpha/f2");
  await s.press("ArrowLeft"); assert.equal(s.active(), "folder:alpha/F");
  s.focus("thread:alpha/f1"); await s.press("1");
  await s.press("Enter");
  assert.deepEqual(s.clicks, ["thread:alpha/f1"], "Enter opens it, as on any session row");
});

test("DOM: a closed bot and a closed first folder open the way → opens them, then the session has the highlight", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, HOT);
  s.focus("bot:alpha");
  await s.press("2");
  assert.deepEqual(s.clicks, ["twisty:beta", "folder:beta/F"], "the bot's twisty, then the first folder, nothing else");
  assert.equal(s.model.bots[1].open, true);
  assert.equal(s.model.bots[1].folders[0].open, true);
  assert.equal(s.active(), "thread:beta/b1");
});

test("DOM: no folders, fold closed: the bot and the fold open, then the first unfiled session has the highlight; Show all is never the landing", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, HOT);
  s.focus("bot:alpha");
  await s.press("3");
  assert.deepEqual(s.clicks, ["twisty:delta", "more:delta"], "the bot's twisty, then the fold, as a mouse would; no session opens");
  assert.equal(s.model.bots[3].all, true);
  assert.equal(s.active(), "thread:delta/d1", "the first session in display order");
  await s.press("ArrowDown"); assert.equal(s.active(), "thread:delta/d2");
  s.focus("bot:alpha");
  await s.press("3");
  assert.equal(s.active(), "thread:delta/d1", "again: the fold is open now, so straight to the session");
  assert.deepEqual(s.clicks, ["twisty:delta", "more:delta"], "nothing is clicked a second time");
});

test("DOM: no folders, fold open: straight to the first session, not Show fewer", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, { ...HOT, "6": "omega" });
  s.focus("bot:alpha");
  const e = await s.press("6");
  assert.equal(s.active(), "thread:omega/o1");
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(s.clicks, []);
  s.focus("more:omega"); await s.press("6"); assert.equal(s.active(), "thread:omega/o1", "from Show fewer too");
});

test("DOM: (b) an empty first folder: the highlight stops on the folder", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, HOT);
  s.focus("bot:alpha");
  await s.press("5");
  assert.equal(s.active(), "folder:gamma/E");
  assert.deepEqual(s.clicks, []);
});

test("DOM: (c) in the search results digits do nothing and the key is left alone", async () => {
  const m: Model = { ...digits(), searching: ["bot:alpha", "thread:alpha/f1", "more:search"] };
  const s = fakeSidebar(m, sidebarKeys, HOT);
  s.focus("thread:alpha/f1");
  const e = await s.press("2");
  assert.equal(s.active(), "thread:alpha/f1");
  assert.deepEqual(s.clicks, []);
  assert.equal(e.defaultPrevented, false);
});

test("DOM: (d) an unmapped digit, a mapped bot that does not exist or does not show: nothing happens", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, HOT);
  s.focus("thread:alpha/f2");
  for (const k of ["4", "6", "9"]) {
    const e = await s.press(k);
    assert.equal(s.active(), "thread:alpha/f2", `digit ${k}`);
    assert.equal(e.defaultPrevented, false);
  }
  assert.deepEqual(s.clicks, []);
  const none = fakeSidebar(digits(), sidebarKeys);
  none.focus("thread:alpha/f2");
  await none.press("1");
  assert.equal(none.active(), "thread:alpha/f2");
  const hidden = fakeSidebar(digits(), sidebarKeys, { "1": "alpha" });
  hidden.model.bots.shift(); hidden.update();
  hidden.focus("bot:beta");
  await hidden.press("1");
  assert.equal(hidden.active(), "bot:beta");
});

test("DOM: digits do nothing with ⌘/Ctrl/Alt, an IME, a held key or a handled event, over a dialog, or in the search box", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, HOT);
  s.focus("bot:delta");
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    await s.press("1", extra);
    assert.equal(s.active(), "bot:delta", JSON.stringify(extra));
  }
  s.doc.querySelector = () => ({});
  await s.press("1");
  assert.equal(s.active(), "bot:delta", "a dialog or menu is open");
  s.doc.querySelector = () => null;
  s.search.focus();
  await s.press("1");
  assert.equal(s.active(), "search", "the search box keeps its digits");
});

test("DOM: the person moving the highlight while the lists open ends the jump", async () => {
  const s = fakeSidebar(digits(), sidebarKeys, HOT);
  s.focus("bot:alpha");
  withGlobals(s.globals, () => sidebarKeys.treeKey({ ...key("2"), target: s.doc.activeElement } as any, s.tree, s.search, false, undefined, HOT));
  assert.equal(s.active(), "bot:beta", "the bot holds the highlight until its list shows");
  s.focus("bot:alpha");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.active(), "bot:alpha", "moved on: the jump does not pull the highlight back");
});

test("DOM: a bot whose sessions load after it opens: the highlight waits on the bot, then moves to the first session once", async () => {
  const m = digits();
  m.bots[0].open = true; m.bots[0].folders = []; m.bots[0].loose = []; m.bots[0].more = false;
  const s = fakeSidebar(m, sidebarKeys, HOT);
  s.focus("bot:delta");
  await s.press("1");
  assert.equal(s.active(), "bot:alpha", "the bot holds the highlight meanwhile");
  m.bots[0].folders = [{ name: "F", open: true, threads: ["f1"] }]; m.bots[0].more = true;
  s.update();
  assert.equal(s.active(), "thread:alpha/f1", "the list shows: the first session");
  assert.deepEqual(s.clicks, []);
  s.focus("bot:alpha");
  m.bots[0].folders = [{ name: "F", open: true, threads: ["f1", "f0"] }];
  s.update();
  assert.equal(s.active(), "bot:alpha", "done: a later refresh does not pull the highlight again");
});
