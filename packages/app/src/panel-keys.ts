import { navKey, stepIndex, type NavKey } from "./keyboard.ts";

export type HeadAction =
  | { do: "none" }
  | { do: "head"; index: number }
  | { do: "search" }
  | { do: "expand"; index: number }
  | { do: "descend"; index: number }
  | { do: "collapse"; index: number };

const NONE: HeadAction = { do: "none" };

export function headStep(open: boolean[], index: number, key: NavKey): HeadAction {
  if (index < 0 || index >= open.length) return NONE;
  switch (key) {
    case "up": return index === 0 ? { do: "search" } : { do: "head", index: index - 1 };
    case "down": return index === open.length - 1 ? NONE : { do: "head", index: index + 1 };
    case "right": return open[index] ? { do: "descend", index } : { do: "expand", index };
    case "left": return open[index] ? { do: "collapse", index } : NONE;
    default: return NONE;
  }
}

export function stopStep(index: number, count: number, key: NavKey): { do: "stop"; index: number } | { do: "header" } | undefined {
  if (key === "left") return { do: "header" };
  if (key === "up" || key === "down") return { do: "stop", index: stepIndex(index, key === "up" ? -1 : 1, count) };
  return undefined;
}

const BUTTON_INPUTS = new Set(["button", "checkbox", "color", "file", "image", "reset", "submit"]);

export function keepsArrows(el: Element): boolean {
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !BUTTON_INPUTS.has((el as HTMLInputElement).type);
  return !!(el as HTMLElement).isContentEditable;
}

const HEAD = ".psection-head";
const CANDIDATE = "a[href], button, input, select, textarea, [tabindex], [contenteditable]";

const tabbable = (el: HTMLElement) => el.tabIndex >= 0
  || (el.isContentEditable && !el.hasAttribute("tabindex") && !el.parentElement?.isContentEditable);

export function sectionStops(body: Element): HTMLElement[] {
  return [...body.querySelectorAll<HTMLElement>(CANDIDATE)].filter((el) =>
    tabbable(el) && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0 && !el.closest("[inert]"));
}

const bodyOf = (head: Element) => head.closest(".psection")?.querySelector<HTMLElement>(":scope > .psection-body") ?? null;
const headOf = (el: Element) => el.closest(".psection")?.querySelector<HTMLElement>(`:scope > ${HEAD}`) ?? null;

export function focusEl(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  el.scrollIntoView?.({ block: "nearest" });
  return document.activeElement === el;
}

let cancelDescend = () => {};

function descend(head: HTMLElement) {
  cancelDescend();
  const first = () => { const body = bodyOf(head); return body ? sectionStops(body)[0] : undefined; };
  if (focusEl(first())) return;
  const section = head.closest(".psection");
  if (!section) return;
  const stop = () => { watch.disconnect(); clearTimeout(timer); cancelDescend = () => {}; };
  const watch = new MutationObserver(() => {
    if (document.activeElement !== head || !head.isConnected) return stop();
    if (focusEl(first())) stop();
  });
  watch.observe(section, { childList: true, subtree: true });
  const timer = setTimeout(stop, 1000);
  cancelDescend = stop;
}

export function focusHead(panel: Element, id: string): boolean {
  cancelDescend();
  return focusEl(panel.querySelector<HTMLElement>(`${HEAD}[data-section="${id}"]`));
}

export function panelKey(e: KeyboardEvent, panel: HTMLElement, search: HTMLInputElement | null) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  const target = e.target as HTMLElement;
  if (target.closest?.(".modal-bg") || document.querySelector(".modal-bg, .lightbox, .menu")) return;
  const heads = [...panel.querySelectorAll<HTMLElement>(HEAD)];
  const inBody = target.closest?.(".psection-body");
  if (e.key === "Escape") {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !inBody) return;
    const head = headOf(inBody);
    if (head) { e.preventDefault(); cancelDescend(); focusEl(head); }
    return;
  }
  const key = navKey(e);
  if (!key) return;
  if (target === search) {
    if (key === "down" && heads.length) { e.preventDefault(); cancelDescend(); focusEl(heads[0]); }
    return;
  }
  const at = heads.indexOf(target);
  if (at >= 0) {
    const act = headStep(heads.map((h) => h.getAttribute("aria-expanded") === "true"), at, key);
    if (act.do === "none") return;
    e.preventDefault();
    cancelDescend();
    switch (act.do) {
      case "head": focusEl(heads[act.index]); break;
      case "search": focusEl(search); break;
      case "expand": heads[act.index].click(); descend(heads[act.index]); break;
      case "descend": descend(heads[act.index]); break;
      case "collapse": if (!search?.value.trim()) heads[act.index].click(); break;
    }
    return;
  }
  if (!inBody || keepsArrows(target)) return;
  const stops = sectionStops(inBody);
  const i = stops.indexOf(target);
  if (i < 0) return;
  const act = stopStep(i, stops.length, key);
  if (!act) return;
  e.preventDefault();
  cancelDescend();
  if (act.do === "header") focusEl(headOf(inBody));
  else focusEl(stops[act.index]);
}
