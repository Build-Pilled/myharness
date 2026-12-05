import { navKey, stepIndex, type NavKey } from "./keyboard.ts";
import { focusEl, keepsArrows, sectionStops, stopStep } from "./panel-keys.ts";
import { plainEscape } from "./tools-keys.ts";

export type RowAction =
  | { do: "none" }
  | { do: "row"; index: number }
  | { do: "search" }
  | { do: "body"; index: number };

const NONE: RowAction = { do: "none" };

export function rowStep(index: number, count: number, key: NavKey): RowAction {
  if (index < 0 || index >= count) return NONE;
  switch (key) {
    case "up": return index === 0 ? { do: "search" } : { do: "row", index: index - 1 };
    case "down": return index === count - 1 ? NONE : { do: "row", index: index + 1 };
    case "right": case "enter": return { do: "body", index };
    default: return NONE;
  }
}

export function searchStep(count: number, key: NavKey): RowAction {
  return key === "down" && count > 0 ? { do: "row", index: 0 } : NONE;
}

const ROW = "[data-settings-row]";
const BODY = ".settings-body";
const HEAD = ".settings-head";

export type SettingsCtx = {
  search: HTMLInputElement | null;
  section: string;
  show: (id: string) => void;
  land: () => void;
};

const rowsOf = (dialog: Element) => [...dialog.querySelectorAll<HTMLElement>(ROW)];
const idOf = (row: HTMLElement) => row.dataset.settingsRow!;

export function rowFor(dialog: Element, id: string): HTMLElement | undefined {
  return rowsOf(dialog).find((r) => idOf(r) === id);
}

function bodyStops(body: Element): HTMLElement[] {
  return sectionStops(body).filter((el) => !el.closest(HEAD));
}

let cancelDescend = () => {};

function descend(dialog: Element, row: HTMLElement, sectionChanged: boolean) {
  cancelDescend();
  const body = dialog.querySelector(BODY);
  if (!body) return;
  const first = () => bodyStops(body)[0];
  if (!sectionChanged && focusEl(first())) return;
  const stop = () => { watch.disconnect(); clearTimeout(timer); cancelDescend = () => {}; };
  const watch = new MutationObserver(() => {
    if (document.activeElement !== row || !row.isConnected) return stop();
    if (focusEl(first())) stop();
  });
  watch.observe(body, { childList: true, subtree: true });
  const timer = setTimeout(stop, 1000);
  cancelDescend = stop;
}

export function settingsKey(e: KeyboardEvent, dialog: HTMLElement, ctx: SettingsCtx) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  const target = e.target as HTMLElement;
  if (document.querySelector(".lightbox, .menu")) return;
  if (e.key === "Escape") {
    if (plainEscape(e) && target.closest(BODY) && !target.closest(HEAD)) { e.preventDefault(); cancelDescend(); ctx.land(); }
    return;
  }
  const key = navKey(e);
  if (!key) return;
  const rows = rowsOf(dialog);
  const toRow = (index: number) => {
    cancelDescend();
    focusEl(rows[index]);
    ctx.show(idOf(rows[index]));
  };
  if (target === ctx.search) {
    const act = searchStep(rows.length, key);
    if (act.do === "row") { e.preventDefault(); toRow(act.index); }
    return;
  }
  const at = rows.indexOf(target);
  if (at >= 0) {
    const act = rowStep(at, rows.length, key);
    if (act.do === "none") return;
    e.preventDefault();
    switch (act.do) {
      case "row": toRow(act.index); break;
      case "search": cancelDescend(); focusEl(ctx.search); break;
      case "body": {
        const id = idOf(rows[act.index]);
        const changed = id !== ctx.section;
        if (changed) ctx.show(id);
        descend(dialog, rows[act.index], changed);
        break;
      }
    }
    return;
  }
  const body = target.closest(BODY);
  if (!body || keepsArrows(target)) return;
  const stops = bodyStops(body);
  const i = stops.indexOf(target);
  if (i < 0) return;
  const act = stopStep(i, stops.length, key);
  if (!act) return;
  e.preventDefault();
  cancelDescend();
  if (act.do === "header") ctx.land();
  else focusEl(stops[act.index]);
}

export function settingsOutsideKey(e: KeyboardEvent, dialog: HTMLElement, land: () => void) {
  const key = navKey(e);
  if (key !== "up" && key !== "down") return;
  const target = e.target as Element | null;
  if (target && dialog.contains(target)) return;
  if (target && target !== document.body && keepsArrows(target)) return;
  if (document.querySelector(".lightbox, .menu")) return;
  e.preventDefault();
  land();
}
