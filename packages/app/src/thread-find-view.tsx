import { useMemo } from "preact/hooks";
import { markdown } from "./markdown.ts";
import { findMatches, highlightHTML } from "./thread-find.ts";

import { annotationRanges } from "./annotation-text.ts";

export function FindText({ text, query = "", annotations = false }: { text: string; query?: string; annotations?: boolean }) {
  const styled = annotations ? annotationRanges(text) : [];
  const slice = (start: number, end: number) => {
    if (!styled.length) return text.slice(start, end);
    const parts = [];
    let at = start;
    for (const range of styled) {
      const from = Math.max(start, range.start), to = Math.min(end, range.end);
      if (from >= to) continue;
      parts.push(text.slice(at, from), <span class={range.cls}>{text.slice(from, to)}</span>);
      at = to;
    }
    parts.push(text.slice(at, end));
    return parts;
  };
  if (!query) return <>{slice(0, text.length)}</>;
  const parts = [];
  let at = 0;
  for (const m of findMatches(text, query)) {
    parts.push(slice(at, m.start));
    parts.push(<mark class="thread-match" data-thread-match="" data-find-offset={m.start}>{slice(m.start, m.end)}</mark>);
    at = m.end;
  }
  parts.push(slice(at, text.length));
  return <span data-find-content="">{parts}</span>;
}

export function FindMarkdown({ text, query = "", class: cls = "bubble md" }: { text: string; query?: string; class?: string }) {
  const html = useMemo(() => highlightHTML(markdown(text), query), [text, query]);
  return <div class={cls} data-find-content="" dangerouslySetInnerHTML={{ __html: html }} />;
}
