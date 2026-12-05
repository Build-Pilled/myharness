import type { Route } from "./route.ts";
import { navKey, stepIndex, type NavKey } from "./keyboard.ts";

const TOOL_PAGES = new Set<Route["v"]>(["teams", "tasks", "routines", "bridges", "library", "changes"]);
export const isToolPage = (r: Route): boolean => TOOL_PAGES.has(r.v);

export type ReturnTarget = { bot: string; session?: string };

export function trackReturn(current: ReturnTarget | undefined, route: Route): ReturnTarget | undefined {
  return route.v === "bot" ? { bot: route.bot, session: route.session } : current;
}

export function returnRoute(target: ReturnTarget | undefined): Route | undefined {
  return target && { v: "bot", bot: target.bot, tab: "chat", session: target.session };
}

export type MenuAction = { do: "none" } | { do: "focus"; index: number } | { do: "open"; index: number } | { do: "close" };

export function menuStep(index: number, count: number, key: NavKey | "escape", choosing: boolean): MenuAction {
  switch (key) {
    case "up": case "down": return { do: "focus", index: stepIndex(index, key === "up" ? -1 : 1, count) };
    case "enter": case "right": return { do: "open", index };
    case "left": return { do: "none" };
    case "escape": return choosing ? { do: "close" } : { do: "none" };
  }
}

export function plainEscape(e: KeyboardEvent): boolean {
  return e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !e.repeat && !e.defaultPrevented;
}

export const OVERLAY = ".modal-bg, .lightbox, .menu, .popover";

const NOT_TEXT = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
export function isTyping(el: Element | null | undefined): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable || el.closest?.("textarea, select, .cm-editor, [contenteditable]:not([contenteditable=false])")) return true;
  return el.tagName === "INPUT" && !NOT_TEXT.has(((el as HTMLInputElement).type || "text").toLowerCase());
}

export function focusTasksTable(): void {
  document.querySelector<HTMLElement>(".tasks-table-wrap")?.focus({ preventScroll: true });
}

export function focusToolPage(route: Route): void {
  if (route.v === "tasks") { focusTasksTable(); return; }
  document.querySelector<HTMLElement>(`[data-tool-page="${route.v}"] [data-tool-landing]`)?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
}

export const ITEM = "[data-tool]";

let choosing: { before: Element | null } | undefined;

export function startChoosing(): void {
  const active = document.activeElement;
  choosing = { before: active?.closest?.(ITEM) ? choosing?.before ?? null : active };
}

export function stopChoosing(): void { choosing = undefined; }

export function menuFocusOut(e: FocusEvent): void {
  const to = e.relatedTarget as Element | null;
  if (to?.closest?.(ITEM)) return;
  if (to) { choosing = undefined; return; }
  setTimeout(() => { if (!document.activeElement?.closest?.(ITEM)) choosing = undefined; }, 0);
}

export function focusItem(menu: Element, index = 0): boolean {
  const el = menu.querySelectorAll<HTMLElement>(ITEM)[index];
  if (!el) return false;
  el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  el.scrollIntoView?.({ block: "nearest" });
  return true;
}

export function menuKey(e: KeyboardEvent, menu: Element, close: () => void): void {
  const target = e.target as HTMLElement | null;
  if (!target?.matches?.(ITEM) || document.querySelector(OVERLAY)) return;
  const key = plainEscape(e) ? "escape" : navKey(e);
  if (!key) return;
  const items = [...menu.querySelectorAll<HTMLElement>(ITEM)];
  const index = items.indexOf(target);
  if (index < 0) return;
  const action = menuStep(index, items.length, key, !!choosing);
  if (action.do === "none" && key === "escape") return;
  e.preventDefault();
  switch (action.do) {
    case "focus": focusItem(menu, action.index); break;
    case "open": choosing = undefined; items[action.index].click(); break;
    case "close": {
      const before = choosing?.before as HTMLElement | null | undefined;
      choosing = undefined;
      if (before?.isConnected && before !== document.body && typeof before.focus === "function") before.focus({ preventScroll: true });
      else target.blur();
      close();
      break;
    }
  }
}
