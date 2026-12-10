export interface PressTarget {
  getZoomFactor(): number;
  sendInputEvent(event: { type: "mouseDown" | "mouseUp" | "mouseMove"; x: number; y: number; button?: "left"; clickCount?: number }): void;
}

export function pressPane(target: PressTarget, x: unknown, y: unknown, size: { width: number; height: number }, cursor?: { x: number; y: number }): boolean {
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  const zoom = target.getZoomFactor();
  const px = Math.round(x * (zoom > 0 ? zoom : 1)), py = Math.round(y * (zoom > 0 ? zoom : 1));
  if (px < 0 || py < 0 || px >= size.width || py >= size.height) return false;
  target.sendInputEvent({ type: "mouseDown", x: px, y: py, button: "left", clickCount: 1 });
  target.sendInputEvent({ type: "mouseUp", x: px, y: py, button: "left", clickCount: 1 });
  if (cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) target.sendInputEvent({ type: "mouseMove", x: Math.round(cursor.x), y: Math.round(cursor.y) });
  return true;
}
