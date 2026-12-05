export function canDismissSettings(e: KeyboardEvent): boolean {
  return e.key === "Escape" && !e.isComposing && !e.defaultPrevented
    && !document.querySelector(".modal-bg, .lightbox, .menu")
    && !(e.target as Element | null)?.closest?.(".composer, .modal-bg");
}

export type NavKey = "up" | "down" | "left" | "right" | "enter";
const NAV_KEYS: Record<string, NavKey> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "enter" };

export function navKey(e: KeyboardEvent): NavKey | undefined {
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return undefined;
  return NAV_KEYS[e.key];
}

export function stepIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  return Math.min(count - 1, Math.max(0, index + delta));
}

export function appShortcut(e: KeyboardEvent, key: string): boolean {
  return !!(e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !e.defaultPrevented
    && e.key.toLowerCase() === key && !document.querySelector(".modal-bg, .lightbox, .menu");
}

export const ARROW_STEP = 40;
export const FAST_PAN_STEPS = 3;

export function fastPanDirection(e: KeyboardEvent): -1 | 0 | 1 {
  if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return 0;
  return e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
}

export function arrowStep(zoom: number | undefined = (globalThis as any).myharness?.zoomFactor?.()): number {
  return ARROW_STEP / (typeof zoom === "number" && zoom > 0 ? zoom : 1);
}

const panTargets = new WeakMap<Element, number>();

export function fastPan(el: HTMLElement, direction: -1 | 1, step = arrowStep()): number {
  const max = Math.max(0, el.scrollHeight - el.clientHeight);
  const pending = panTargets.get(el);
  const from = pending !== undefined && Math.abs(pending - el.scrollTop) > 1 ? pending : el.scrollTop;
  const top = Math.min(max, Math.max(0, from + direction * FAST_PAN_STEPS * step));
  if (Math.abs(top - el.scrollTop) < 1) { panTargets.delete(el); return top; }
  panTargets.set(el, top);
  el.addEventListener("scrollend", () => panTargets.delete(el), { once: true });
  el.scrollTo({ top, behavior: "smooth" });
  return top;
}

let lastPress: Element | null = null;
if (typeof window !== "undefined") window.addEventListener("mousedown", (e) => { if (e.isTrusted) lastPress = e.target as Element | null; }, true);

export function keysInPane(pane: Element, active: Element | null = document.activeElement, press: Element | null = lastPress,
  selection: Selection | null = typeof getSelection === "function" ? getSelection() : null): boolean {
  return (!active || active === active.ownerDocument?.body) && !!press?.isConnected && pane.contains(press) && selection?.type !== "Range";
}

export function paneHasKeys(pane: Element): boolean {
  return keysInPane(pane, undefined, undefined, null);
}

const LIVE = "a, button, input, textarea, select, summary, label, [tabindex], [contenteditable], [role=button], .annot-badge, .annot-box";

export function emptySpot(pane: Element, hit: (x: number, y: number) => Element | null = (x, y) => document.elementFromPoint(x, y)): { x: number; y: number } | undefined {
  const r = pane.getBoundingClientRect();
  const x = r.left + 6, mid = r.top + r.height / 2;
  for (let d = 0; d < r.height / 2; d += 16) for (const y of d ? [mid - d, mid + d] : [mid]) {
    const el = hit(x, y);
    if (el && pane.contains(el) && !el.closest(LIVE)) return { x, y };
  }
  return undefined;
}

export function pressPane(pane: HTMLElement, bridge: { pressPane?: (x: number, y: number) => Promise<unknown> } | undefined = (globalThis as any).myharness): void {
  const spot = emptySpot(pane);
  if (bridge?.pressPane) { if (spot) void bridge.pressPane(spot.x, spot.y).catch(() => {}); return; }
  (document.activeElement as HTMLElement | null)?.blur?.();
  const caret = spot && document.caretPositionFromPoint?.(spot.x, spot.y);
  if (caret && pane.contains(caret.offsetNode)) getSelection()?.collapse(caret.offsetNode, caret.offset);
  else getSelection()?.collapse(pane, 0);
}

const COMPOSER_FOCUS = "myharness-composer-focus";
const COMPOSER_WAIT = 3000;
let composerAsk: { target: string; at: number } | undefined;

export function askComposerFocus(bot: string, session: string, now = Date.now()): void {
  composerAsk = { target: `${bot}/${session}`, at: now };
  window.dispatchEvent(new Event(COMPOSER_FOCUS));
}

export function takeComposerFocus(bot: string, session: string, now = Date.now()): boolean {
  const ask = composerAsk;
  if (!ask || ask.target !== `${bot}/${session}`) return false;
  composerAsk = undefined;
  return now - ask.at <= COMPOSER_WAIT;
}

export function onComposerFocus(bot: string, session: string, focus: () => void): () => void {
  const on = () => { if (takeComposerFocus(bot, session)) focus(); };
  on();
  window.addEventListener(COMPOSER_FOCUS, on);
  return () => window.removeEventListener(COMPOSER_FOCUS, on);
}
