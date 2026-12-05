export type Match = { start: number; end: number };
export function findMatches(text: string, query: string): Match[] {
  if (!query) return [];
  const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Array.from(text.matchAll(new RegExp(pattern, "giu")), (m) => ({ start: m.index, end: m.index + m[0].length }));
}

export function stepMatch(active: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return -1;
  if (active < 0 || active >= count) return direction === 1 ? 0 : count - 1;
  return (active + direction + count) % count;
}

export function canOpenThreadFind(target: Element | null): boolean {
  return !target?.closest("input, textarea, [contenteditable=true], .cm-editor")
    || !!target.closest(".composer, .thread-find");
}

export function highlightHTML(html: string, query: string): string {
  if (!query) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  let text = "";
  const boundary = /^(P|DIV|PRE|LI|UL|OL|H[1-6]|BLOCKQUOTE|TR|TD|TH|TABLE|HR|BR)$/;
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const start = text.length;
      text += node.textContent ?? "";
      nodes.push({ node: node as Text, start, end: text.length });
    } else if (node.nodeType === 1) {
      const el = node as Element;
      if (el.matches(".code-bar, button, script, style, .remote-image")) return;
      if (boundary.test(el.tagName)) text += "\n";
      for (const child of el.childNodes) walk(child);
      if (boundary.test(el.tagName)) text += "\n";
    }
  };
  for (const child of doc.body.childNodes) walk(child);
  const matches = findMatches(text, query);
  let first = 0;
  for (const { node, start, end } of nodes) {
    while (first < matches.length && matches[first].end <= start) first++;
    const fragment = doc.createDocumentFragment();
    let at = 0;
    const value = node.data;
    for (let i = first; i < matches.length && matches[i].start < end; i++) {
      const m = matches[i];
      const from = Math.max(start, m.start) - start;
      const to = Math.min(end, m.end) - start;
      if (to <= from) continue;
      fragment.append(doc.createTextNode(value.slice(at, from)));
      const mark = doc.createElement("mark");
      mark.className = "thread-match";
      mark.dataset.findOffset = String(m.start);
      if (m.start >= start) mark.dataset.threadMatch = "";
      mark.textContent = value.slice(from, to);
      fragment.append(mark);
      at = to;
    }
    if (at) {
      fragment.append(doc.createTextNode(value.slice(at)));
      node.replaceWith(fragment);
    }
  }
  return doc.body.innerHTML;
}
