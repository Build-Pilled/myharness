import { useEffect, useRef, useState } from "preact/hooks";
import type { ThreadSearchPage } from "../../shared/src/thread-search.ts";
import { ago, api } from "./api.ts";
import { go, type Route } from "./route.ts";
import type { World } from "./sidebar.tsx";
import { Mark } from "./ui.tsx";

export function SidebarSearch({ query, world, route }: { query: string; world?: World; route: Route }) {
  const [page, setPage] = useState<ThreadSearchPage>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const more = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    let current: ThreadSearchPage | undefined;
    let busy = false;
    setPage(undefined); setError(undefined); setLoading(true);
    const load = async (append = false) => {
      if (busy) return;
      busy = true;
      setLoading(true); setError(undefined);
      try {
        const next = await api<ThreadSearchPage>("GET", `/threads/search?q=${encodeURIComponent(query)}&offset=${append ? current?.threads.length ?? 0 : 0}`);
        if (!alive) return;
        current = append && current ? { ...next, threads: [...current.threads, ...next.threads] } : next;
        setPage(current);
      } catch (e: any) { if (alive) setError(e.message ?? String(e)); }
      finally { busy = false; if (alive) setLoading(false); }
    };
    const timer = setTimeout(() => void load(), 250);
    more.current = () => { clearTimeout(timer); void load(true); };
    return () => { alive = false; clearTimeout(timer); };
  }, [query]);

  const needle = query.toLowerCase();
  const bots = (world?.bots ?? []).filter((b) => b.name.toLowerCase().includes(needle) || b.id.toLowerCase().includes(needle));
  const owner = (id: string) => world?.bots.find((b) => b.id === id);
  return <div class="sidebar-search-results">
    <section aria-label="Bots search results">
      <div class="section-title">Bots</div>
      {bots.map((b) => <button key={b.id} class={`nav-item ${route.v === "bot" && route.bot === b.id ? "active" : ""}`} onClick={() => go({ v: "bot", bot: b.id, tab: "chat" })}
        role="treeitem" tabIndex={-1} data-nav="bot" data-nav-id={`bot:${b.id}`} data-nav-parent="" data-nav-bot={b.id}>
        <Mark seed={b.mark_seed} size={24} /><span class="name">{b.name}</span>
      </button>)}
      {world && !bots.length && <div class="hint side-hint">No matching bots.</div>}
    </section>
    <section aria-label="Threads search results">
      <div class="section-title">Threads</div>
      {page?.threads.map((hit) => <button key={`${hit.bot}/${hit.session}`} class={`nav-item thread-search-hit ${route.v === "bot" && route.bot === hit.bot && route.session === hit.session ? "active" : ""}`}
        onClick={() => go({ v: "bot", bot: hit.bot, tab: "chat", session: hit.session })} title={hit.title}
        role="treeitem" tabIndex={-1} data-nav="thread" data-nav-id={`thread:${hit.bot}/${hit.session}`} data-nav-parent="" data-nav-bot={hit.bot} data-nav-session={hit.session}>
        <div class="thread-search-title">{hit.title}</div>
        <div class="thread-search-meta"><span>{owner(hit.bot)?.name ?? hit.bot}</span><time dateTime={hit.at} title={new Date(hit.at).toLocaleString()}>{ago(hit.at)}</time></div>
        {hit.snippet && <div class="thread-search-snippet">{hit.snippet}</div>}
      </button>)}
      <div role="status" aria-live="polite" class="hint side-hint">
        {loading ? "Searching threads…" : error ? `Thread search failed: ${error}` : !page?.total ? "No matching threads." : `${page.threads.length} of ${page.total} matching threads`}
        {!!page?.unreadable && <div>{page.unreadable} unreadable transcript(s); title matches still included.</div>}
      </div>
      {page && page.threads.length < page.total && <button class="nav-item" aria-disabled={String(loading)} onClick={() => { if (!loading) more.current(); }}
        role="treeitem" tabIndex={-1} data-nav="more" data-nav-id="more:search" data-nav-parent="">Show more threads</button>}
    </section>
  </div>;
}
