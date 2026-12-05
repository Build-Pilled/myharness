import { useEffect, useRef, useState } from "preact/hooks";
import type { SessionMeta } from "../../shared/src/sessions.ts";
import { ago, api, useLive } from "./api.ts";
import { go } from "./route.ts";
import { ChevronIcon, CloseIcon, FolderIcon, Menu, Modal, PlusIcon, useAsk } from "./ui.tsx";

export type Session = {
  id: string; title: string; folder: string | null; origin: string; created: string; last_turn: string | null;
  archived: boolean; unread: boolean; forked_from: { session: string; entry: string | null } | null; routine: string | null;
  file?: SessionMeta["file"];
  engine?: SessionMeta["engine"];
  reply_to?: SessionMeta["reply_to"];
  launch?: SessionMeta["launch"];
  state?: SessionState;
};

export type SessionState = { kind: "working" | "attention" | "unread" | "waiting" | "idle"; detail?: string };
export type BotState = SessionState & { session?: string; count?: number };

const STATE_LABEL: Record<SessionState["kind"], string> = {
  working: "Working", attention: "Needs attention", unread: "Unread", waiting: "Waiting on a teammate", idle: "",
};

export function StateDot({ state }: { state?: BotState }) {
  if (!state || state.kind === "idle") return null;
  const count = state.count && state.count > 1 ? ` (${state.count} sessions)` : "";
  const title = `${STATE_LABEL[state.kind]}${count}${state.detail ? `: ${state.detail}` : ""}`;
  return <span class={`state-dot ${state.kind}`} title={title} aria-label={title} role="img" />;
}
export type Listing = { index: { folders: string[] }; sessions: Session[] };

const SESSION_EVENTS = ["session_created", "session_updated", "session_deleted", "session_state", "unread", "folders_changed"];

export function useSessions(bot: string) {
  return useLive(() => api<Listing>("GET", `/bots/${bot}/sessions`), [bot], (e) => SESSION_EVENTS.includes(e.type) && (!e.bot || e.bot === bot));
}

export async function newSession(bot: string, folder?: string | null) {
  const s = await api<Session>("POST", `/bots/${bot}/sessions`, folder ? { folder } : {});
  go({ v: "bot", bot, tab: "chat", session: s.id });
}

export async function newFolder(bot: string, ask: ReturnType<typeof useAsk>["ask"], folders: string[]) {
  const v = await ask("New folder", [{ key: "name", label: "Name" }]);
  if (v?.name?.trim() && !folders.includes(v.name.trim())) await api("PUT", `/bots/${bot}/folders`, { create: v.name.trim() });
}

export function markItems(s: Session): Array<{ label: string; body: { unread: true } | { idle: true } }> {
  const kind = s.state?.kind;
  if (kind === "idle") return [{ label: "Mark as unread", body: { unread: true } }];
  if (kind === "waiting" || kind === "attention" || kind === "unread") return [{ label: "Mark as read", body: { idle: true } }];
  return [];
}

export function markReadTargets(sessions: Session[] | undefined): string[] {
  return (sessions ?? []).filter((s) => !s.archived && markItems(s).some((m) => "idle" in m.body)).map((s) => s.id);
}

export async function markBotRead(bot: string, ids: string[], refresh: () => void) {
  await Promise.all(ids.map(async (id) => {
    try { await api("PATCH", `/sessions/${bot}/${id}`, { idle: true }); }
    catch (error) { if ((error as { status?: number }).status !== 409) console.error("Could not mark the thread", error); }
  }));
  refresh();
}

export function markReadItem(bot: string, toRead: { ids: string[]; refresh: () => void }): [string, () => void] | null {
  return toRead.ids.length ? ["Mark as read", () => void markBotRead(bot, toRead.ids, toRead.refresh)] : null;
}

function useSessionMenu(bot: string, data: Listing | undefined, current: string | undefined, refresh: () => void, abovePopover = false) {
  const [menu, setMenu] = useState<{ s: Session; x: number; y: number }>();
  const [copied, setCopied] = useState<string>();
  const [deletion, setDeletion] = useState<Session>();
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [deleteError, setDeleteError] = useState("");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  const copyId = async (s: Session) => {
    try {
      await navigator.clipboard.writeText(`${bot}/${s.id}`);
      clearTimeout(copyTimer.current);
      setCopied(s.id);
      copyTimer.current = setTimeout(() => setCopied(undefined), 1200);
    } catch (error) {
      console.error("Could not copy thread ID", error);
    }
  };
  const { ask, node } = useAsk();
  const folders = data?.index.folders ?? [];
  const patch = async (s: Session, body: object) => { await api("PATCH", `/sessions/${bot}/${s.id}`, body); refresh(); };
  const open = (s: Session, e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); setMenu({ s, x: e.clientX, y: e.clientY }); };
  const live = menu && data?.sessions.find((x) => x.id === menu.s.id);
  const marks = live ? markItems(live) : [];
  const mark = (s: Session, body: object) => patch(s, body).catch((error) => { console.error("Could not mark the thread", error); refresh(); });
  const el = menu && (
    <Menu label="Session actions" abovePopover={abovePopover} x={menu.x} y={menu.y} onClose={() => setMenu(undefined)} items={[
      ["Copy thread ID", () => void copyId(menu.s)],
      ["Rename", async () => { const v = await ask("Rename session", [{ key: "title", label: "Title", value: menu.s.title }]); if (v?.title) await patch(menu.s, { title: v.title }); }],
      ...folders.filter((f) => f !== menu.s.folder).map((f): [string, () => void] => [`Move to ${f}`, () => void patch(menu.s, { folder: f })]),
      menu.s.folder ? ["Remove from folder", () => void patch(menu.s, { folder: null })] : null,
      ...marks.map((m): [string, () => void] => [m.label, () => void mark(menu.s, m.body)]),
      [menu.s.archived ? "Unarchive" : "Archive", () => void patch(menu.s, { archived: !menu.s.archived })],
      ["Delete…", () => { setDeleteError(""); setDeletion(menu.s); }],
    ]} />
  );
  const target = deletion && (data?.sessions.find((s) => s.id === deletion.id) ?? deletion);
  const dependents = target ? (data?.sessions ?? []).filter((s) => s.engine === "claude-code" && s.file === null && s.forked_from?.session === target.id) : [];
  const remove = async () => {
    if (!target || deletingRef.current) return;
    deletingRef.current = true; setDeleting(true); setDeleteError("");
    try {
      await api("DELETE", `/sessions/${bot}/${target.id}`);
      setDeletion(undefined); refresh();
      if (target.id === current) go({ v: "bot", bot, tab: "chat" });
    } catch (error) { setDeleteError(String(error)); }
    finally { deletingRef.current = false; setDeleting(false); }
  };
  const confirmation = target && <Modal title="Delete session" onClose={() => { if (!deletingRef.current) setDeletion(undefined); }}>
    <p>Delete "{target.title}"? The transcript is not in instruction history and cannot be recovered by it.</p>
    {dependents.length > 0 && <><p>These unstarted Claude Code branches still read this session and will lose their history:</p>
      <ul>{dependents.map((s) => <li key={s.id}>{s.title} ({bot}/{s.id})</li>)}</ul></>}
    {deleteError && <p role="alert">{deleteError}</p>}
    <div class="row"><span class="spacer" />
      <button class="btn" disabled={deleting} onClick={() => setDeletion(undefined)}>Cancel</button>
      <button class="btn danger" disabled={deleting} onClick={() => void remove()}>Delete</button>
    </div>
  </Modal>;
  return { open, patch, copied, node: <>{el}{node}{confirmation}</> };
}

function SessionRow(p: { bot: string; s: Session; parent: string; folder: string; level: number; current?: string; copied?: string; onMenu: (s: Session, e: MouseEvent) => void }) {
  const { s } = p;
  return (
    <div class={`tree-row ${s.id === p.current ? "active" : ""} ${s.unread ? "unread" : ""}`} draggable
      role="treeitem" aria-label={`Session ${p.bot}/${s.id}`} aria-selected={s.id === p.current} aria-level={p.level} tabIndex={-1} data-nav="thread" data-nav-id={`thread:${p.bot}/${s.id}`} data-nav-parent={p.parent}
      data-nav-bot={p.bot} data-nav-session={s.id} data-nav-folder={p.folder}
      onDragStart={(e) => e.dataTransfer!.setData("text/session", s.id)}
      onClick={() => go({ v: "bot", bot: p.bot, tab: "chat", session: s.id })}
      onContextMenu={(e) => p.onMenu(s, e as unknown as MouseEvent)}>
      <span class="title" title={s.title}>{s.title}</span>
      <StateDot state={s.state} />
      {p.copied === s.id ? <span class="when" role="status">Copied</span> :
        <span class="when" title={s.origin}>{s.origin !== "person" ? `${s.origin} · ` : ""}{ago(s.last_turn ?? s.created)}</span>}
      <button class="icon-btn more" title="Session actions" aria-label="Session actions" data-nav-menu onClick={(e) => p.onMenu(s, e as unknown as MouseEvent)}>⋯</button>
    </div>
  );
}

export function SessionTree(p: { bot: string; current?: string; filter: string }) {
  const [data, refresh] = useSessions(p.bot);
  const [all, setAll] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [drop, setDrop] = useState<string | null>();
  const [folderMenu, setFolderMenu] = useState<{ f: string; x: number; y: number }>();
  const [folderDelete, setFolderDelete] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [deleteError, setDeleteError] = useState("");
  const { open, patch, copied, node } = useSessionMenu(p.bot, data, p.current, refresh);
  const { ask, node: askNode } = useAsk();
  if (!data) return null;
  const q = p.filter.toLowerCase();
  const visible = data.sessions.filter((s) => !s.archived && (!q || s.title.toLowerCase().includes(q)));
  const folders = data.index.folders;
  const rest = visible.filter((s) => !s.folder || !folders.includes(s.folder));
  const above = rest.filter((s) => s.id === p.current);
  const unfiled = q || all ? rest : above;
  const dropZone = (name: string | null) => ({
    onDragOver: (e: DragEvent) => { if (e.dataTransfer?.types.includes("text/session")) { e.preventDefault(); e.stopPropagation(); setDrop(name ?? ""); } },
    onDragLeave: () => setDrop(undefined),
    onDrop: (e: DragEvent) => {
      e.preventDefault(); e.stopPropagation(); setDrop(undefined);
      const s = data.sessions.find((x) => x.id === e.dataTransfer!.getData("text/session"));
      if (s && s.folder !== name) void patch(s, { folder: name });
    },
  });
  const toggle = (f: string) => { const n = new Set(closed); n.has(f) ? n.delete(f) : n.add(f); setClosed(n); };
  const renameFolder = async (f: string) => {
    const v = await ask("Rename folder", [{ key: "name", label: "Name", value: f }]);
    if (v?.name?.trim() && v.name.trim() !== f) await api("POST", `/bots/${p.bot}/folders/rename`, { from: f, to: v.name.trim() });
  };
  const deleteFolder = async () => {
    if (!folderDelete || deletingRef.current) return;
    deletingRef.current = true; setDeleting(true); setDeleteError("");
    try {
      await api("DELETE", `/bots/${p.bot}/folders/${encodeURIComponent(folderDelete)}`);
      refresh(); setFolderDelete(undefined);
    } catch (error) { setDeleteError(String(error)); }
    finally { deletingRef.current = false; setDeleting(false); }
  };
  const botId = `bot:${p.bot}`;
  return (
    <div class="tree" role="group">
      {folders.map((f) => {
        const list = visible.filter((s) => s.folder === f);
        if (q && !list.length) return null;
        const isOpen = !closed.has(f);
        return (
          <div key={f} class={`tree-folder ${drop === f ? "drop" : ""}`} {...dropZone(f)}>
            <div class={`tree-row folder ${isOpen ? "open" : ""}`} onClick={() => toggle(f)}
              role="treeitem" aria-label={`Folder ${p.bot}/${f}`} aria-level={2} aria-expanded={String(isOpen)} tabIndex={-1} data-nav="folder" data-nav-id={`folder:${p.bot}/${f}`} data-nav-parent={botId} data-nav-bot={p.bot} data-nav-folder={f}>
              <ChevronIcon size={12} /><FolderIcon size={14} /><span class="title">{f}</span>
              <span class="when count">{list.length || ""}</span>
              <span class="folder-actions" onClick={(e) => e.stopPropagation()}>
                <button class="icon-btn" title={`New session in ${f}`} aria-label={`New session in ${f}`} onClick={() => void newSession(p.bot, f)}><PlusIcon size={14} /></button>
                <button class="icon-btn" title="Folder actions" aria-label="Folder actions" data-nav-menu onClick={(e) => setFolderMenu({ f, x: (e as MouseEvent).clientX, y: (e as MouseEvent).clientY })}>⋯</button>
              </span>
            </div>
            {isOpen && (
              <div class="folder-body" role="group">
                {list.map((s) => <SessionRow key={s.id} bot={p.bot} s={s} parent={`folder:${p.bot}/${f}`} folder={f} level={3} current={p.current} copied={copied} onMenu={open} />)}
                {list.length === 0 && <div class="tree-empty">No sessions. Use + or drag one here.</div>}
              </div>
            )}
          </div>
        );
      })}
      <div class={`tree-folder unfiled ${drop === "" ? "drop" : ""}`} {...dropZone(null)}>
        {unfiled.map((s) => <SessionRow key={s.id} bot={p.bot} s={s} parent={botId} folder="" level={2} current={p.current} copied={copied} onMenu={open} />)}
        {!q && rest.length > above.length && <button class="tree-more" onClick={() => setAll(!all)}
          role="treeitem" aria-level={2} aria-expanded={String(all)} tabIndex={-1} data-nav="more" data-nav-id={`more:${p.bot}`} data-nav-parent={botId} data-nav-bot={p.bot}>{all ? "Show fewer" : `Show all ${rest.length} session${rest.length === 1 ? "" : "s"}`}</button>}
      </div>
      {folderMenu && <Menu label="Folder actions" x={folderMenu.x} y={folderMenu.y} onClose={() => setFolderMenu(undefined)} items={[
        ["Rename", () => void renameFolder(folderMenu.f)],
        ["Delete…", () => { setDeleteError(""); setFolderDelete(folderMenu.f); }],
      ]} />}
      {folderDelete && <Modal title="Delete folder" onClose={() => { if (!deletingRef.current) setFolderDelete(undefined); }}>
        <p>Delete the folder "{folderDelete}"? Its sessions return to unfiled. The sessions and their transcripts are not deleted.</p>
        {deleteError && <p role="alert">{deleteError}</p>}
        <div class="row"><span class="spacer" />
          <button class="btn" disabled={deleting} onClick={() => setFolderDelete(undefined)}>Cancel</button>
          <button class="btn danger" disabled={deleting} onClick={() => void deleteFolder()}>Delete</button>
        </div>
      </Modal>}
      {node}{askNode}
    </div>
  );
}

export function SessionFinder(p: { bot: string; current?: string }) {
  const [data, refresh] = useSessions(p.bot);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [origin, setOrigin] = useState("all");
  const [archived, setArchived] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menu = useSessionMenu(p.bot, data, p.current, refresh, true);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest(".menu, .modal-bg")) setOpen(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const sessions = (data?.sessions ?? []).filter((s) =>
    (archived || !s.archived) && (origin === "all" || s.origin === origin) && (!q || s.title.toLowerCase().includes(q.toLowerCase())));
  const count = (data?.sessions ?? []).filter((s) => !s.archived).length;
  return (
    <div class="finder" ref={box}>
      <button class="chip-btn" aria-label="All sessions" aria-expanded={open} onClick={() => setOpen(!open)}>All sessions<ChevronIcon size={12} /></button>
      <span class="faint">{count}</span>
      {open && (
        <div class="popover finder-pop" role="dialog" aria-label="All sessions" aria-modal="false">
          <div class="row">
            <input type="search" aria-label="Search sessions" placeholder="Search sessions" style={{ flex: 1, minWidth: 0 }} value={q} autoFocus onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
            <button class="icon-btn" aria-label="Close" title="Close" onClick={() => setOpen(false)}><CloseIcon size={14} /></button>
          </div>
          <div class="row">
            <select aria-label="Origin" value={origin} onChange={(e) => setOrigin((e.target as HTMLSelectElement).value)}>
              <option value="all">All origins</option><option value="person">Person</option><option value="bot">Bot</option><option value="routine">Routine</option><option value="fork">Fork</option>
            </select>
            <label class="row muted" style={{ whiteSpace: "nowrap" }}><input type="checkbox" checked={archived} onChange={(e) => setArchived((e.target as HTMLInputElement).checked)} />Include archived</label>
          </div>
          <div class="finder-list" role="tree" aria-label="All sessions">
            {sessions.map((s) => (
              <div class={`tree-row ${s.id === p.current ? "active" : ""}`} role="treeitem" aria-label={`Session ${p.bot}/${s.id}`} aria-selected={s.id === p.current} onClick={() => { setOpen(false); go({ v: "bot", bot: p.bot, tab: "chat", session: s.id }); }}
                onContextMenu={(e) => menu.open(s, e as unknown as MouseEvent)}>
                <button class="finder-open" aria-label={`Open ${p.bot}/${s.id}`}>
                  <span class="title">{s.title}{s.archived ? <span class="faint"> · archived</span> : null}</span>
                  {menu.copied === s.id ? <span class="when" role="status">Copied</span> :
                    <span class="when">{s.origin !== "person" ? `${s.origin} · ` : ""}{ago(s.last_turn ?? s.created)}</span>}
                </button>
                <button class="icon-btn more" aria-label="Session actions" title="Session actions" onClick={(e) => menu.open(s, e as unknown as MouseEvent)}>⋯</button>
              </div>
            ))}
            {sessions.length === 0 && <div class="hint" style={{ padding: "8px" }}>No sessions match.</div>}
          </div>
        </div>
      )}
      {menu.node}
    </div>
  );
}
