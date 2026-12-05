import { navKey } from "./keyboard.ts";
import { revealListRow } from "./list-scroll.ts";
import { isTyping, OVERLAY } from "./tools-keys.ts";

export function toolKey(e: KeyboardEvent) {
  if (isTyping(e.target as Element | null) || document.querySelector(OVERLAY)) return undefined;
  const key = navKey(e);
  return key === "enter" && e.repeat ? undefined : key;
}

export function focusToolRow(row: HTMLElement | null | undefined): void {
  row?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  revealListRow(row);
}

export function toolListKey(e: KeyboardEvent, list: HTMLElement, options: {
  selected?: number;
  select?: (index: number) => boolean | void;
  open?: (index: number) => void;
} = {}): void {
  const rows = [...list.querySelectorAll<HTMLElement>("[data-tool-row]")];
  const index = rows.indexOf(e.target as HTMLElement);
  if (e.target !== list && index < 0) return;
  const key = toolKey(e);
  if (key === "up" || key === "down") {
    e.preventDefault();
    const from = index < 0 ? options.selected ?? -1 : index;
    const next = from < 0 ? (key === "down" ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, from + (key === "down" ? 1 : -1)));
    if (rows[next] && options.select?.(next) !== false) focusToolRow(rows[next]);
  } else if (key === "enter") {
    e.preventDefault();
    if (index >= 0) options.open?.(index);
  }
}
