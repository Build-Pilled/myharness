export function fitMenu(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const clamp = (point: number, size: number, viewport: number) => Math.max(8, Math.min(point, viewport - size - 8));
  return { x: clamp(x, width, viewportWidth), y: clamp(y, height, viewportHeight) };
}
