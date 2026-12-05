import { useState } from "preact/hooks";
import { findMatches } from "./thread-find.ts";
import { FindText } from "./thread-find-view.tsx";
import { ChevronIcon } from "./ui.tsx";

const tokenCount = (n: number) => (n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n));

function compactionHeadline(text: string): { engine?: string; tokens?: string } {
  const engine = /^Context compacted · (.+)$/m.exec(text)?.[1];
  const before = Number(/^before \([^)]+\): (\d+)$/m.exec(text)?.[1]);
  const after = Number(/^after \([^)]+\): (\d+)$/m.exec(text)?.[1]);
  return { engine, tokens: before > 0 && after > 0 ? `${tokenCount(before)} → ${tokenCount(after)}` : undefined };
}

export function CompactionBlock({ entry, text, query = "" }: { entry: string; text: string; query?: string }) {
  const [open, setOpen] = useState(false);
  const headline = compactionHeadline(text);
  const searchOwned = query !== "" && findMatches(text, query).length > 0;
  const expanded = open || searchOwned;
  return (
    <section class="compaction-block" aria-label={`Context compacted ${entry}`}>
      <button type="button" class="compaction-toggle" aria-label="Context compacted" aria-expanded={String(expanded)} aria-disabled={String(searchOwned)}
        title={searchOwned ? "Opened by search \u2013 clear search to fold" : undefined}
        onClick={() => { if (!searchOwned) setOpen(!open); }}>
        <ChevronIcon size={12} />
        <span>Context compacted</span>
        {headline.engine && <span class="faint">· {headline.engine}</span>}
        {headline.tokens && <span>{headline.tokens}</span>}
      </button>
      {expanded && <pre><FindText text={text} query={query} /></pre>}
    </section>
  );
}
