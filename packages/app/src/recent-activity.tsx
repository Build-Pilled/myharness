import { revealListRow } from "./list-scroll.ts";
import { Fragment } from "preact";
import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { activityOrder, type ActivityPage, type BridgeMessage } from "../../shared/src/activity.ts";
import { blocksOf, type Link, type Msg } from "../../shared/src/display-text.ts";
import type { BotDelivery } from "../../shared/src/bot-delivery.ts";
import { api, onDaemonEvent } from "./api.ts";
import { popupKeyDown, returnPopupFocus } from "./menu-keys.ts";
import { plainEscape } from "./tools-keys.ts";
import { go } from "./route.ts";
import type { World } from "./sidebar.tsx";
import { CloseIcon, ExchangeIcon, Mark } from "./ui.tsx";

const TASK_ID = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+\b/;

export function activityPreview(text: string): { preview: string; task?: string } {
  const body = text.replace(/^\[from [^\n]*\]\r?\n?/, "");
  const task = body.match(TASK_ID)?.[0];
  const preview = body.split(/\r?\n/).find((line) => line.trim()) ?? "";
  return { preview, task };
}

function mergeMessages(old: BridgeMessage[], fresh: BridgeMessage[]): BridgeMessage[] {
  const byId = new Map(old.map((e) => [e.id, e]));
  for (const e of fresh) byId.set(e.id, e);
  return [...byId.values()].sort(activityOrder);
}

const ACTIVITY_SEEN = "myharness-recent-activity-seen";
const EMPTY_ACTIVITY = "1970-01-01T00:00:00.000Z";
function activityCheckpoint(at: string): string {
  try { localStorage.setItem(ACTIVITY_SEEN, at); } catch {   }
  return at;
}
export function useActivitySeen(newest: string | undefined, ready: boolean): [string | undefined, () => void] {
  const [seen, setSeen] = useState<string | undefined>(() => {
    try {
      const value = localStorage.getItem(ACTIVITY_SEEN);
      if (value && Number.isFinite(Date.parse(value))) return value;
    } catch {   }
    return undefined;
  });
  const acknowledge = () => { if (ready) setSeen(activityCheckpoint(newest ?? EMPTY_ACTIVITY)); };
  useEffect(() => { if (seen === undefined && ready) acknowledge(); }, [seen, newest, ready]);
  return [seen, acknowledge];
}

export function useActivity() {
  const [page, setPage] = useState<ActivityPage>({ items: [], next: null, total: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const initialized = useRef(false);
  const lastAttempt = useRef<{ before?: string; refresh?: boolean }>({});
  const load = async (before?: string, refresh = false) => {
    if (busy.current) return;
    const wasReady = initialized.current;
    lastAttempt.current = { before, refresh };
    busy.current = true; setLoading(true); setError(undefined);
    try {
      const fresh = await api<ActivityPage>("GET", `/bridge-messages${before ? `?before=${encodeURIComponent(before)}` : ""}`);
      setPage((old) => ({ items: mergeMessages(old.items, fresh.items), next: refresh && wasReady ? old.next : fresh.next, total: Math.max(old.total, fresh.total + (!before && fresh.items.length ? old.items.filter((e) => activityOrder(e, fresh.items[0]) < 0).length : 0)) }));
      initialized.current = true;
    } catch (e) { setError((e as Error).message); }
    finally { busy.current = false; setLoading(false); }
  };
  useEffect(() => {
    const off = onDaemonEvent((e) => {
      if (e.type !== "bridge_message" || !e.message) return;
      const message = e.message as BridgeMessage;
      setPage((old) => ({ ...old, items: mergeMessages(old.items, [message]), total: old.total + (old.items.some((m) => m.id === message.id) ? 0 : 1) }));
    });
    void load();
    return off;
  }, []);
  return { ...page, loading, error, ready: initialized.current, refresh: () => { void load(undefined, true); }, retry: () => { void load(lastAttempt.current.before, lastAttempt.current.refresh); }, loadMore: () => { if (!initialized.current || page.next) void load(page.next ?? undefined); } };
}

function dayKey(ts: string): string { return new Date(ts).toDateString(); }
function dayLabel(ts: string): string {
  const date = new Date(ts), today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const label = date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return dayKey(ts) === today.toDateString() ? `Today · ${label}` : dayKey(ts) === yesterday.toDateString() ? `Yesterday · ${label}` : date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

export type ActivityPosition = { id?: string; top?: number; offset?: number; first?: string };

function rawMessage(text: string) {
  return text.split(/((?:https?:\/\/|mailto:)[^\s<>]+[^\s<>.,;:!?)])/g).map((part, i) =>
    i % 2 ? <a href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part);
}

export function RecentActivity(p: { feed: ReturnType<typeof useActivity>; world?: World; since?: string; opener: Element | null; position: { current: ActivityPosition }; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const chose = useRef(false);
  const restoring = useRef(false);
  const restoreList = useRef(true);
  const messageBox = useRef<HTMLDivElement>(null);
  const [viewing, setViewing] = useState<BridgeMessage>();
  const [jumpError, setJumpError] = useState<string>();
  const jumping = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const rows = () => [...(box.current?.querySelectorAll<HTMLButtonElement>(".ra-row") ?? [])];
  const selectedRow = () => rows().find((r) => r.dataset.activityId === p.position.current.id);
  const remember = () => {
    const el = list.current, row = selectedRow();
    if (!el || viewing || restoring.current) return;
    p.position.current = { ...p.position.current, top: el.scrollTop, first: p.feed.items[0]?.id,
      offset: row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top : undefined };
  };
  const peek = (message: BridgeMessage) => {
    p.position.current.id = message.id; remember(); setJumpError(undefined); setViewing(message);
  };
  const back = () => { restoreList.current = true; setViewing(undefined); };
  const close = () => { remember(); returnPopupFocus(p.opener, true); p.onClose(); };
  useLayoutEffect(() => {
    if (viewing) return;
    if (restoreList.current) {
      const row = selectedRow() ?? rows()[0];
      if (row) {
        restoring.current = true;
        row.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
        const el = list.current!, pos = p.position.current;
        el.scrollTop = pos.top ?? 0;
        if (pos.first !== p.feed.items[0]?.id && pos.offset !== undefined)
          el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - pos.offset;
        restoring.current = false;
        p.position.current.id = row.dataset.activityId;
        chose.current = true; restoreList.current = false; remember();
      } else if (!chose.current) box.current?.focus({ preventScroll: true });
    }
  }, [viewing, p.feed.items.length]);
  useLayoutEffect(() => { if (viewing) messageBox.current?.focus({ preventScroll: true }); }, [viewing]);
  useEffect(() => {
    const el = list.current;
    if (!viewing && el && !p.feed.loading && !p.feed.error && p.feed.next && el.scrollHeight <= el.clientHeight) p.feed.loadMore();
  }, [p.feed.items.length, p.feed.loading, viewing]);
  const jump = async (message: BridgeMessage) => {
    if (jumping.current) return;
    jumping.current = true; setJumpError(undefined);
    const pair = [message.from.bot, message.to.bot].sort().join("--");
    try {
      const view = await api<{ messages: Msg[]; links?: Link[]; incoming?: BotDelivery[] }>("GET", `/sessions/${encodeURIComponent(message.to.bot)}/${encodeURIComponent(message.to.session)}`);
      const targetable = blocksOf(view.messages, view.links, { bot: message.to.bot, sid: message.to.session })
        .some((b) => b.kind === "framed" && b.link?.id === message.id)
        || (view.incoming ?? []).some((i) => i.id === message.id && (i.state === "delivery_unknown" || (i.state === "pending" && i.error)));
      if (!alive.current) return;
      close();
      go(targetable
        ? { v: "bot", bot: message.to.bot, tab: "chat", session: message.to.session, msg: message.id }
        : { v: "bridges", pair });
    } catch (e) {
      if (!alive.current) return;
      if ((e as { status?: number }).status === 404) { close(); go({ v: "bridges", pair }); }
      else setJumpError((e as Error).message);
    } finally { jumping.current = false; }
  };
  const bots = new Map((p.world?.bots ?? []).map((b) => [b.id, b]));
  const who = (id: string, to = false) => <span class={`ra-who ${to ? "to" : "from"}`}>
    {!to && <Mark seed={bots.get(id)?.mark_seed ?? id} />}
    <span class="ra-name">{bots.get(id)?.name ?? id}</span>
    {to && <Mark seed={bots.get(id)?.mark_seed ?? id} />}
  </span>;
  const unread = (e: BridgeMessage) => p.since !== undefined && Date.parse(e.ts) > Date.parse(p.since);
  return createPortal(<div class="modal-bg ra-bg" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div class="ra-modal" ref={box} role="dialog" aria-modal="true" aria-label="Recent activity" tabIndex={-1}
      onFocusIn={(e) => {
        const row = e.target as HTMLElement;
        if (row.matches(".ra-row")) {
          p.position.current.id = row.dataset.activityId;
          if (!restoring.current) { revealListRow(row); remember(); }
        }
      }}
      onKeyDown={(e) => {
        if (viewing && plainEscape(e)) { e.preventDefault(); e.stopPropagation(); back(); return; }
        if (!e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && !e.metaKey && !e.ctrlKey && !e.altKey) {
          if (!e.shiftKey && (e.key === "ArrowLeft" && viewing || e.key === "ArrowRight" && !viewing)) {
            e.preventDefault(); e.stopPropagation();
            if (viewing) back();
            else { const message = p.feed.items.find((m) => m.id === p.position.current.id); if (message) peek(message); }
            return;
          }
          if (!e.shiftKey && e.key === "Enter" && !(e.target as HTMLElement).closest("a, button:not(.ra-row)")) {
            const message = viewing ?? p.feed.items.find((m) => m.id === (e.target as HTMLElement).dataset.activityId);
            if (message) { e.preventDefault(); e.stopPropagation(); void jump(message); return; }
          }
          if (!viewing && !e.shiftKey && (e.key === "Home" || e.key === "End")) {
            e.preventDefault(); e.stopPropagation(); const items = rows(); (e.key === "Home" ? items[0] : items.at(-1))?.focus({ preventScroll: true, focusVisible: true } as FocusOptions); return;
          }
          if (e.key === "Tab") {
            const items = [...(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], .ra-message") ?? [])].filter((el) => el.getClientRects().length);
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            e.preventDefault(); items[(index + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus(); return;
          }
        }
        if (viewing) return;
        if (e.key === "Enter" && (e.target as HTMLElement).closest("button:not(.ra-row)")) return;
        popupKeyDown(e, rows(), close);
      }}>
      <div class="ra-top"><span class="ra-title"><ExchangeIcon />Recent activity <span class="ra-count">{p.feed.total}</span></span><span class="spacer" />
        <button class="icon-btn" title="Close" aria-label="Close" onClick={close}><CloseIcon /></button></div>
      {jumpError && <div class="error" role="alert">{jumpError}</div>}
      {viewing && <div class="ra-message-view">
        <div class="ra-message-top"><button class="icon-btn" aria-label="Back to activity list" title="Back (←)" onClick={back}>←</button>
          <button class="ra-open" onClick={() => void jump(viewing)}>Open in conversation</button></div>
        <div class="ra-message" ref={messageBox} tabIndex={0} role="region" aria-label="Message text">
          <div class="ra-message-meta">{who(viewing.from.bot)}<span class="ra-arrow" aria-hidden="true">→</span>{who(viewing.to.bot, true)}
            <time dateTime={viewing.ts}>{new Date(viewing.ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
            {activityPreview(viewing.text).task && <span class="ra-task">{activityPreview(viewing.text).task}</span>}</div>
          <div class="ra-message-text">{rawMessage(viewing.text)}</div>
        </div>
      </div>}
      <div class="ra-list safe-list" hidden={!!viewing} ref={list} onScroll={() => { if (viewing) return; remember(); const el = list.current; if (el && !p.feed.error && el.scrollHeight - el.scrollTop - el.clientHeight < 100) p.feed.loadMore(); }}>
        {p.feed.items.map((message, i, items) => {
          const { preview, task } = activityPreview(message.text);
          const inlineTask = preview.match(TASK_ID);
          const isNew = unread(message);
          return <Fragment key={message.id}>
            {(i === 0 || dayKey(items[i - 1].ts) !== dayKey(message.ts)) && <div class="ra-day" data-list-sticky>{dayLabel(message.ts)}</div>}
            <button type="button" class={`ra-row ${isNew ? "unread" : ""}`} data-activity-id={message.id} onClick={() => peek(message)}>
              {who(message.from.bot)}<span class="ra-arrow" aria-hidden="true">→</span>{who(message.to.bot, true)}
              <span class="ra-preview"><time dateTime={message.ts}>{new Date(message.ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}</time>
                {message.error && <span class="ra-failed" title={message.error} aria-label="Delivery failed" />}
                {task && !inlineTask && <span class="ra-task">{task}</span>}
                <span class={`ra-text ${inlineTask?.index === 0 ? "ra-task-start" : ""}`}>
                  {inlineTask ? <>{preview.slice(0, inlineTask.index)}<span class="ra-inline-task">{inlineTask[0]}</span><span class="ra-text-tail">{preview.slice(inlineTask.index! + inlineTask[0].length)}</span></> : preview}
                </span></span>
              {isNew && <span class="ra-led" aria-label="New" />}
            </button>
            {isNew && (i === items.length - 1 || !unread(items[i + 1])) && <div class="ra-new-rule">New since you last looked ↑</div>}
          </Fragment>;
        })}
        {p.feed.loading && <div class="ra-status" role="status">Loading…</div>}
        {p.feed.error && <div class="ra-status" role="alert">{p.feed.error} <button class="act" onClick={p.feed.retry}>Retry</button></div>}
        {!p.feed.loading && !p.feed.error && !p.feed.items.length && <div class="ra-status">No messages between bots yet.</div>}
      </div>
    </div>
  </div>, document.body);
}
