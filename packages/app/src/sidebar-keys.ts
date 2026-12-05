import { revealListRow } from "./list-scroll.ts";
import { askComposerFocus, navKey, type NavKey } from "./keyboard.ts";
import { openByKeyboard, type MenuEnd } from "./menu-keys.ts";
import type { Route } from "./route.ts";
import { OVERLAY, plainEscape } from "./tools-keys.ts";

export type RowKind = "bot" | "bridge" | "folder" | "thread" | "more";
export type TreeRow = { id: string; kind: RowKind; parent: string; expanded?: boolean };

export type TreeAction =
  | { do: "none" }
  | { do: "focus"; index: number }
  | { do: "search" }
  | { do: "expand"; index: number }
  | { do: "collapse"; index: number }
  | { do: "toggle"; index: number }
  | { do: "activate"; index: number; composer: boolean };

const NONE: TreeAction = { do: "none" };

export function treeStep(rows: TreeRow[], index: number, key: NavKey, flat = false): TreeAction {
  const row = rows[index];
  if (!row) return NONE;
  if (key === "up" || key === "down") {
    const siblings = rows.flatMap((r, i) => (flat || r.parent === row.parent ? [i] : []));
    const at = siblings.indexOf(index);
    if (key === "up" && at === 0) return flat || !row.parent ? { do: "search" } : NONE;
    const next = siblings[at + (key === "up" ? -1 : 1)];
    return next === undefined ? NONE : { do: "focus", index: next };
  }
  if (key === "enter") {
    if (row.kind === "folder" && !flat) return { do: "toggle", index };
    return { do: "activate", index, composer: row.kind === "thread" };
  }
  if (key === "right") {
    if (row.kind === "thread" || row.kind === "more" || row.kind === "bridge") return { do: "activate", index, composer: false };
    if (flat) return NONE;
    if (!row.expanded) return { do: "expand", index };
    const child = rows[index + 1];
    return child?.parent === row.id ? { do: "focus", index: index + 1 } : NONE;
  }
  if (flat || row.kind === "bridge") return NONE;
  if (row.kind === "bot") return row.expanded ? { do: "collapse", index } : NONE;
  const parent = rows.findIndex((r) => r.id === row.parent);
  return parent < 0 ? NONE : { do: "focus", index: parent };
}

export type Remembered = { id: string; above: string[] };

export function recallIndex(rows: TreeRow[], last: Remembered | undefined): number {
  if (last) {
    const at = rows.findIndex((r) => r.id === last.id);
    if (at >= 0) return at;
    for (let i = last.above.length - 1; i >= 0; i--) {
      const above = rows.findIndex((r) => r.id === last.above[i]);
      if (above >= 0) return above;
    }
  }
  const bot = rows.findIndex((r) => r.kind === "bot");
  return bot >= 0 ? bot : rows.length ? 0 : -1;
}

export type DigitStep =
  | { do: "none" }
  | { do: "focus"; index: number; done: boolean }
  | { do: "expand"; index: number };

export function digitStep(rows: TreeRow[], botId: string): DigitStep {
  const bot = rows.findIndex((r) => r.id === `bot:${botId}`);
  if (bot < 0) return { do: "none" };
  if (!rows[bot].expanded) return { do: "expand", index: bot };
  const children = (id: string) => rows.flatMap((r, i) => (r.parent === id ? [i] : []));
  const kids = children(rows[bot].id);
  if (!kids.length) return { do: "focus", index: bot, done: false };
  const first = rows[kids[0]];
  if (first.kind === "folder") {
    if (!first.expanded) return { do: "expand", index: kids[0] };
    const sessions = children(first.id);
    return { do: "focus", index: sessions.length ? sessions[0] : kids[0], done: true };
  }
  const more = kids.find((i) => rows[i].kind === "more");
  if (more !== undefined && !rows[more].expanded) return { do: "expand", index: more };
  const session = kids.find((i) => rows[i].kind === "thread");
  return session === undefined ? { do: "focus", index: bot, done: false } : { do: "focus", index: session, done: true };
}

let remembered: Remembered | undefined;
let held: string | undefined;
let follow: string | undefined;
let stopWatching = () => {};
let cancelDescend = () => {};

const ROW = "[data-nav]";

function readRows(tree: Element): { els: HTMLElement[]; rows: TreeRow[] } {
  const els = [...tree.querySelectorAll<HTMLElement>(ROW)];
  const rows = els.map((el) => ({
    id: el.dataset.navId ?? "", kind: el.dataset.nav as RowKind, parent: el.dataset.navParent ?? "",
    expanded: el.getAttribute("aria-expanded") === "true",
  }));
  return { els, rows };
}

function focusRow(el: HTMLElement | undefined, withContext = false) {
  if (!el) return;
  el.focus({ preventScroll: true });
  revealListRow(el, withContext ? el.closest(".bot")?.querySelector<HTMLElement>("[data-nav=bot]") : undefined);
}

const toggle = (el: HTMLElement) => (el.querySelector<HTMLElement>("[data-nav-toggle]") ?? el).click();

export function syncTabStops(tree: Element) {
  const { els, rows } = readRows(tree);
  const stop = recallIndex(rows, remembered);
  els.forEach((el, i) => { const t = i === stop ? "0" : "-1"; if (el.getAttribute("tabindex") !== t) el.setAttribute("tabindex", t); });
}

let pointer = false;

export function pointerDown(tree: Element) {
  pointer = true;
  clearFollow();
  setTimeout(() => { pointer = false; }, 0);
  const active = document.activeElement as HTMLElement | null;
  if (active?.matches?.(ROW) && tree.contains(active)) releaseAfterPress(active);
}

function releaseAfterPress(el: HTMLElement) {
  const done = () => {
    window.removeEventListener("pointerup", done, true);
    window.removeEventListener("dragend", done, true);
    if (document.activeElement === el) el.blur();
  };
  window.addEventListener("pointerup", done, true);
  window.addEventListener("dragend", done, true);
}

export function rememberRow(tree: Element, target: EventTarget | null) {
  const el = (target as Element | null)?.closest?.<HTMLElement>(ROW);
  if (!el || !tree.contains(el)) return;
  if (pointer) { if (el === target) releaseAfterPress(el); return; }
  const { els, rows } = readRows(tree);
  const at = els.indexOf(el);
  if (at < 0) return;
  if (follow && follow !== rows[at].id) clearFollow();
  remembered = { id: rows[at].id, above: rows.slice(0, at).map((r) => r.id) };
  held = rows[at].id;
  syncTabStops(tree);
}

export function releaseRow(e: FocusEvent) {
  if (e.relatedTarget) { held = undefined; return; }
  const id = held;
  setTimeout(() => {
    const active = document.activeElement as HTMLElement | null;
    if (held === id && active?.dataset?.navId !== id) held = undefined;
  }, 0);
}

export function afterRender(tree: Element) {
  if (held) {
    const active = document.activeElement as HTMLElement | null;
    const lost = !active || active === document.body;
    const swapped = !!active && active.dataset?.navId !== held && !!active.matches?.(ROW) && tree.contains(active);
    if (lost || swapped) {
      const { els, rows } = readRows(tree);
      const el = els[rows.findIndex((r) => r.id === held)];
      if (el) el.focus({ preventScroll: true });
      else held = undefined;
    }
  }
  if (follow) followRow(tree);
  syncTabStops(tree);
}

function followRow(tree: Element) {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body) {
    if (active.dataset?.navId !== follow && !active.closest?.(".modal-bg, .lightbox")) clearFollow();
    return;
  }
  if (document.querySelector(".modal-bg, .lightbox")) return;
  const { els, rows } = readRows(tree);
  const el = els[rows.findIndex((r) => r.id === follow)];
  if (el) { el.focus({ preventScroll: true, focusVisible: true } as FocusOptions); return; }
  clearFollow();
  focusRemembered(tree);
}

export function menuEnded(how: MenuEnd, opener: Element | null, tree: Element) {
  clearFollow();
  const row = (opener as HTMLElement | null)?.matches?.(ROW) ? (opener as HTMLElement) : undefined;
  if (how !== "enter" || !row) return;
  follow = row.dataset.navId;
  const observer = new MutationObserver(() => { if (follow) followRow(tree); });
  observer.observe(document.body, { childList: true, subtree: true });
  const click = (e: Event) => { if (!(e.target as Element | null)?.closest?.(".modal-bg, .lightbox")) clearFollow(); };
  const keydown = (e: Event) => {
    if (document.querySelector(".modal-bg, .lightbox, .menu")) return;
    if ((e.target as HTMLElement | null)?.dataset?.navId !== follow) clearFollow();
  };
  window.addEventListener("pointerdown", click, true);
  window.addEventListener("keydown", keydown, true);
  stopWatching = () => {
    observer.disconnect();
    window.removeEventListener("pointerdown", click, true);
    window.removeEventListener("keydown", keydown, true);
  };
}

function clearFollow() {
  follow = undefined;
  stopWatching();
  stopWatching = () => {};
}

export function focusRemembered(tree: Element): boolean {
  const { els, rows } = readRows(tree);
  const at = recallIndex(rows, remembered);
  focusRow(els[at], true);
  return at >= 0;
}

export function searchKey(e: KeyboardEvent, tree: Element, flat: boolean) {
  if (navKey(e) !== "down") return;
  const { els, rows } = readRows(tree);
  const first = flat ? 0 : rows.findIndex((r) => !r.parent);
  if (!els[first]) return;
  e.preventDefault();
  focusRow(els[first]);
}

export function openRowId(route: Route): string | undefined {
  return route.v === "bot" && route.session ? `thread:${route.bot}/${route.session}` : undefined;
}

export function searchEscape(e: KeyboardEvent): boolean {
  return plainEscape(e) && !document.querySelector(OVERLAY);
}

export function landOnList(tree: Element, openId: string | undefined) {
  cancelDescend();
  const { els, rows } = readRows(tree);
  if (!rows.length) return;
  const open = openId ? rows.findIndex((r) => r.id === openId) : -1;
  focusRow(els[open >= 0 ? open : 0]);
  if (open >= 0 || !openId) return;
  const placed = rows[0].id;
  const attempt = () => {
    if ((document.activeElement as HTMLElement | null)?.dataset?.navId !== placed) return true;
    const now = readRows(tree);
    const at = now.rows.findIndex((r) => r.id === openId);
    if (at < 0) return false;
    focusRow(now.els[at]);
    return true;
  };
  const observer = new MutationObserver(() => { if (attempt()) stop(); });
  const timer = setTimeout(() => stop(), 3000);
  const stop = () => { observer.disconnect(); clearTimeout(timer); cancelDescend = () => {}; };
  cancelDescend = stop;
  observer.observe(tree, { childList: true, subtree: true });
}

function untilDone(tree: Element, attempt: () => boolean) {
  cancelDescend();
  if (attempt()) return;
  const observer = new MutationObserver(() => { if (attempt()) stop(); });
  const timer = setTimeout(() => stop(), 3000);
  const stop = () => { observer.disconnect(); clearTimeout(timer); cancelDescend = () => {}; };
  cancelDescend = stop;
  observer.observe(tree, { childList: true, subtree: true });
}

function descendWhenShown(tree: Element, id: string) {
  untilDone(tree, () => {
    const active = document.activeElement as HTMLElement | null;
    if (active?.dataset?.navId !== id) return true;
    const { els, rows } = readRows(tree);
    const at = rows.findIndex((r) => r.id === id);
    if (at < 0) return true;
    if (rows[at + 1]?.parent !== id) return false;
    focusRow(els[at + 1]);
    return true;
  });
}

export function digitKey(e: KeyboardEvent): string | undefined {
  return /^[1-9]$/.test(e.key) && plainKey(e) ? e.key : undefined;
}

function jumpToBot(tree: Element, botId: string) {
  const opened = new Set<string>();
  let placed: string | undefined;
  untilDone(tree, () => {
    if (placed && (document.activeElement as HTMLElement | null)?.dataset?.navId !== placed) return true;
    const { els, rows } = readRows(tree);
    const next = digitStep(rows, botId);
    if (next.do === "none") return true;
    placed = rows[next.index].id;
    if (document.activeElement !== els[next.index]) focusRow(els[next.index], true);
    if (next.do === "focus") return next.done;
    if (!opened.has(placed)) { opened.add(placed); toggle(els[next.index]); }
    return false;
  });
}

function plainKey(e: KeyboardEvent): boolean {
  return !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && e.keyCode !== 229 && !e.repeat && !e.defaultPrevented;
}

export function slashKey(e: KeyboardEvent): boolean {
  return e.key === "/" && plainKey(e);
}

function openRowMenu(e: KeyboardEvent, row: HTMLElement) {
  const button = row.querySelector<HTMLElement>("[data-nav-menu]");
  if (!button || document.querySelector(OVERLAY)) return;
  e.preventDefault();
  const r = row.getBoundingClientRect();
  openByKeyboard();
  button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: r.left + 28, clientY: r.bottom }));
}

export function treeKey(e: KeyboardEvent, tree: Element, search: HTMLElement | null, flat: boolean, leaveSearch?: () => void, hotkeys: Record<string, string> = {}) {
  const target = e.target as HTMLElement | null;
  if (!target?.matches?.(ROW)) return;
  if (flat && leaveSearch && searchEscape(e)) { e.preventDefault(); leaveSearch(); return; }
  if (slashKey(e)) { openRowMenu(e, target); return; }
  const digit = digitKey(e);
  if (digit) {
    const bot = hotkeys[digit];
    if (flat || !bot || document.querySelector(OVERLAY)) return;
    if (!readRows(tree).rows.some((r) => r.id === `bot:${bot}`)) return;
    e.preventDefault();
    jumpToBot(tree, bot);
    return;
  }
  const key = navKey(e);
  if (!key) return;
  const { els, rows } = readRows(tree);
  const index = els.indexOf(target);
  if (index < 0) return;
  cancelDescend();
  const action = treeStep(rows, index, key, flat);
  e.preventDefault();
  switch (action.do) {
    case "focus": focusRow(els[action.index]); break;
    case "search": search?.focus(); break;
    case "collapse": case "toggle": toggle(els[action.index]); break;
    case "expand": toggle(els[action.index]); descendWhenShown(tree, rows[action.index].id); break;
    case "activate": {
      const el = els[action.index];
      const { navBot, navSession } = el.dataset;
      if (action.composer && navBot && navSession) askComposerFocus(navBot, navSession);
      el.click();
      break;
    }
  }
}
