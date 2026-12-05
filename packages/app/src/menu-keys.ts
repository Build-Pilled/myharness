import { navKey, stepIndex } from "./keyboard.ts";
import { plainEscape } from "./tools-keys.ts";

export type MenuKey = "up" | "down" | "enter" | "escape";

export function menuKeyOf(e: KeyboardEvent): MenuKey | undefined {
  if (plainEscape(e)) return "escape";
  const key = navKey(e);
  return key === "up" || key === "down" || key === "enter" ? key : undefined;
}

export type MenuAction = { do: "none" } | { do: "focus"; index: number } | { do: "close" };

export function menuStep(index: number, count: number, key: MenuKey): MenuAction {
  switch (key) {
    case "up": case "down": return count > 0 ? { do: "focus", index: stepIndex(index, key === "up" ? -1 : 1, count) } : { do: "none" };
    case "escape": return { do: "close" };
    case "enter": return { do: "none" };
  }
}

export function popupKeyDown(e: KeyboardEvent, items: HTMLElement[], close: () => void, onKey: () => void = () => {}): void {
  const key = menuKeyOf(e);
  if (!key) return;
  onKey();
  e.stopPropagation();
  if (key === "enter") {
    if (!items.includes(e.target as HTMLElement)) e.preventDefault();
    return;
  }
  e.preventDefault();
  const action = menuStep(items.indexOf(document.activeElement as HTMLElement), items.length, key);
  if (action.do === "focus") items[action.index].focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  else if (action.do === "close") close();
}

export function returnPopupFocus(opener: Element | null, visible: boolean): void {
  const back = opener as HTMLElement | null;
  if (back && back !== document.body && back.isConnected && typeof back.focus === "function") back.focus({ preventScroll: true, focusVisible: visible } as FocusOptions);
}

const OPEN_WAIT = 1000;
let keyboardOpen: number | undefined;

export function openByKeyboard(now = Date.now()): void { keyboardOpen = now; }

export function takeKeyboardOpen(now = Date.now()): boolean {
  const at = keyboardOpen;
  keyboardOpen = undefined;
  return at !== undefined && now - at <= OPEN_WAIT;
}

export type MenuEnd = "escape" | "enter" | "other";
const MENU_CLOSED = "myharness-menu-closed";

export function menuClosed(how: MenuEnd, opener: Element | null): void {
  window.dispatchEvent(new CustomEvent(MENU_CLOSED, { detail: { how, opener } }));
}

export function onMenuClosed(fn: (how: MenuEnd, opener: Element | null) => void): () => void {
  const on = (e: Event) => { const d = (e as CustomEvent<{ how: MenuEnd; opener: Element | null }>).detail; fn(d.how, d.opener); };
  window.addEventListener(MENU_CLOSED, on);
  return () => window.removeEventListener(MENU_CLOSED, on);
}
