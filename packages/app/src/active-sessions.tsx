import { api } from "./api.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { askComposerFocus } from "./keyboard.ts";
import { popupKeyDown, returnPopupFocus } from "./menu-keys.ts";
import { go } from "./route.ts";
import { StateDot } from "./sessions.tsx";
import type { BotSummary } from "./sidebar.tsx";
import { Mark } from "./ui.tsx";

type Item = { b: BotSummary; state: BotSummary["active"][number] };
const idOf = ({ b, state }: Item) => `${b.id}/${state.session}`;

export function ActiveSessions(p: { items: Item[]; keyboardAsk: number; suspended: boolean; opener: { current: Element | null }; onClose: () => void; box: { current: HTMLDivElement | null } }) {
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [titleError, setTitleError] = useState("");
  const itemKey = p.items.map(idOf).join(",");
  useEffect(() => {
    let live = true;
    const ids = itemKey ? itemKey.split(",") : [];
    const bots = [...new Set(ids.map((id) => id.split("/")[0]))];
    void Promise.all(bots.map(async (bot) => {
      try {
        const data = await api<{ sessions: Array<{ id: string; title: string }> }>("GET", `/bots/${bot}/sessions`);
        return { rows: data.sessions.map((s) => [`${bot}/${s.id}`, s.title] as const), error: "" };
      } catch (e) { return { rows: [], error: `${bot}: ${String(e)}` }; }
    })).then((results) => {
      if (!live) return;
      const fresh = Object.fromEntries(results.flatMap((r) => r.rows));
      setTitles((old) => Object.fromEntries(ids.filter((id) => fresh[id] !== undefined || old[id] !== undefined).map((id) => [id, fresh[id] ?? old[id]])));
      setTitleError(results.map((r) => r.error).filter(Boolean).join("; "));
    });
    return () => { live = false; };
  }, [itemKey]);
  const selected = useRef<string>();
  const before = useRef<string[]>([]);
  const asked = useRef(0);
  const choosing = useRef(false);
  const buttons = () => [...(p.box.current?.querySelectorAll<HTMLButtonElement>("button[data-active-session]") ?? [])];
  const ownedFocus = choosing.current && !!p.box.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    if (p.suspended) return;
    if (ownedFocus) choosing.current = true;
    const ids = p.items.map(idOf);
    if (asked.current !== p.keyboardAsk) {
      asked.current = p.keyboardAsk;
      choosing.current = true;
      selected.current = ids[0];
    } else if (choosing.current && !ids.includes(selected.current ?? "")) {
      const index = before.current.indexOf(selected.current ?? "");
      selected.current = before.current.slice(0, index < 0 ? 0 : index).reverse().find((id) => ids.includes(id)) ?? ids[0];
    }
    before.current = ids;
    if (choosing.current) {
      const item = buttons()[ids.indexOf(selected.current ?? "")];
      (item ?? p.box.current)?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    }
  });
  return <div ref={p.box} class="popover active-pop" role="dialog" aria-label="Active sessions" aria-modal="false" tabIndex={-1}
    onFocusIn={(e) => {
      const id = (e.target as HTMLElement).dataset.activeSession;
      if (id) { choosing.current = true; selected.current = id; }
    }}
    onFocusOut={(e) => { if (!p.box.current?.contains(e.relatedTarget as Node | null)) choosing.current = false; }}
    onKeyDown={(e) => popupKeyDown(e, buttons(), () => { returnPopupFocus(p.opener.current, true); p.onClose(); })}>
    <div class="section-title">Active sessions <button aria-label="Close" onClick={p.onClose}>×</button></div>
    {titleError && <div role="alert">{titleError}</div>}
    {p.items.map(({ b, state }) => <button key={`${b.id}/${state.session}`} class="nav-item" aria-label={`Open ${b.id}/${state.session}`} data-active-session={`${b.id}/${state.session}`} onClick={(e) => {
      if ((e as MouseEvent).detail === 0) askComposerFocus(b.id, state.session);
      p.onClose();
      go({ v: "bot", bot: b.id, tab: "chat", session: state.session });
    }}><Mark seed={b.mark_seed} size={20} /><span class="name">{b.name}</span><span>{titles[idOf({ b, state })] ?? state.session}</span><StateDot state={state} /></button>)}
    {p.items.length === 0 && <div class="hint" style={{ padding: "4px 8px 8px" }}>No session is working, waiting on a teammate, or waiting on you.</div>}
  </div>;
}
