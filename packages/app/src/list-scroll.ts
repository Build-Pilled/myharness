export function revealListRow(row: HTMLElement | null | undefined, context?: HTMLElement | null) {
  if (!row) return;
  const list = row.closest<HTMLElement>(".safe-list");
  if (!list) { row.scrollIntoView({ block: "nearest", inline: "nearest" }); return; }

  const headers = [...list.querySelectorAll<HTMLElement>("[data-list-sticky]")];
  const inset = parseFloat(getComputedStyle(list).paddingTop) || 0;
  const header = Math.max(0, ...headers.map((el) => inset + el.getBoundingClientRect().height + (parseFloat(getComputedStyle(el).top) || 0)));
  list.style.setProperty("--list-header", `${header}px`);
  const css = getComputedStyle(list), box = list.getBoundingClientRect();
  const top = box.top + list.clientTop + (parseFloat(css.scrollPaddingTop) || 0);
  const bottom = box.top + list.clientTop + list.clientHeight - (parseFloat(css.scrollPaddingBottom) || 0);
  const rect = row.getBoundingClientRect();
  let start = rect.top, end = rect.bottom;
  if (context && list.contains(context)) {
    const group = context.getBoundingClientRect();
    const first = Math.min(start, group.top), last = Math.max(end, group.bottom);
    if (last - first <= bottom - top) { start = first; end = last; }
  }
  const nearest = (start: number, end: number, low: number, high: number) => {
    if (start < low && end > high) return 0;
    if (start < low) return end - start <= high - low ? start - low : end - high;
    if (end > high) return end - start <= high - low ? end - high : start - low;
    return 0;
  };
  list.scrollTop += nearest(start, end, top, bottom);
  list.scrollLeft += nearest(rect.left, rect.right, box.left + list.clientLeft, box.left + list.clientLeft + list.clientWidth);
}
