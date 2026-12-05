import { revealListRow } from "./list-scroll.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { TaskRow, TaskRecord, TaskSnapshot } from "../../shared/src/tasks.ts";
import { api } from "./api.ts";
import { navKey } from "./keyboard.ts";
import { focusTasksTable, isTyping, OVERLAY } from "./tools-keys.ts";
import { CloseIcon, SearchIcon } from "./ui.tsx";

type Sort = "id" | "title" | "kind" | "status" | "project_id" | "gate" | "created_at" | "updated_at";
const columns: [Sort, string][] = [["id", "ID"], ["title", "Title"], ["kind", "Kind"], ["status", "Status"], ["project_id", "Project"], ["gate", "Gate"], ["created_at", "Created"], ["updated_at", "Updated"]];
const searchFields = ["id", "title", "prompt", "result", "branch", "repo"] as const;
const date = (n: number | null) => n === null ? "NULL" : new Date(n * 1000).toLocaleString();
const shortDate = (n: number | null) => n === null ? "—" : new Date(n * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "2-digit" });
const family = (id: string) => id.replace(/-\d+$/, "");

function Status({ value }: { value: string }) { return <span class={`tasks-status ${value}`}><i class={`tasks-led ${value}`} />{value}</span>; }
function FullText({ text }: { text: string | null }) {
  if (text === null) return <span class="tasks-null">NULL</span>;
  return <div class="tasks-prose">{text.split(/(https?:\/\/[^\s<>]+)/g).map((s) => /^https?:\/\//.test(s) ? <a href={s} target="_blank" rel="noopener noreferrer">{s}</a> : s)}</div>;
}
function Highlight({ text, words }: { text: string; words: string[] }) {
  const unique = [...new Set(words)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!unique.length) return <>{text}</>;
  const re = new RegExp(`(${unique.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
  return <>{text.split(re).map((s, i) => i % 2 ? <mark>{s}</mark> : s)}</>;
}

function TaskDetail({ record, tasks, select, reload }: { record: TaskRecord; tasks: TaskRow[]; select: (id: string | undefined) => void; reload: () => Promise<void> }) {
  const task = record.row;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [prompt, setPrompt] = useState(task.prompt);
  const [confirm, setConfirm] = useState<"done" | "cancel">();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const errorBox = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) errorBox.current?.scrollIntoView({ block: "nearest" }); }, [error]);
  const reasonRequired = confirm === "done" && task.kind === "decision";
  async function save(action: "edit" | "done" | "cancel") {
    setBusy(true); setError("");
    try {
      await api("PATCH", `/tasks/${encodeURIComponent(task.id)}`, { updated_at: task.updated_at, loaded: record.loaded, action, ...(action === "edit" ? { ...(title !== task.title ? { title } : {}), ...(prompt !== task.prompt ? { prompt } : {}) } : { reason }) });
      setEditing(false); setConfirm(undefined); setReason("");
      await reload();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const related = [
    ["Gated on", tasks.filter((t) => t.id === task.gate_ref)],
    ["Gated by", tasks.filter((t) => t.gate_ref === task.id && t.id !== task.id)],
    ["Same ID family", tasks.filter((t) => t.id !== task.id && family(t.id) === family(task.id))],
  ] as const;
  return <aside class="tasks-drawer" aria-label="Task detail">
    <div class="tasks-detail-top"><button class="icon-btn" aria-label="Close task detail" disabled={busy} onClick={() => select(undefined)}><CloseIcon size={16} /></button><span class="tasks-id">{task.id}</span><span class="spacer" /><Status value={task.status} /></div>
    <div class="tasks-detail-body">
      <h2>{task.title}</h2>
      {error && <div ref={errorBox} class="problems tasks-error" role="alert" aria-label="Tasks error"><span>{error === "changed since you loaded it, reload" ? "Changed since you loaded it." : error}</span><button class="tasks-link" disabled={busy} onClick={() => void reload()}>Reload</button></div>}
      {record.readOnly.length > 0 && <p class="tasks-warning">Invalid UTF-8 (shown with replacement characters); read-only: {record.readOnly.join(", ")}</p>}
      {editing ? <div class="tasks-edit">
        {task.status === "underway" && <p class="tasks-warning">This only changes the record; the bot already working on it keeps its original instructions.</p>}
        <label>title<input aria-label="Task title" value={title} disabled={busy || record.readOnly.includes("title")} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
        <label>prompt<textarea aria-label="Task prompt" rows={9} value={prompt} disabled={busy || record.readOnly.includes("prompt")} onInput={(e) => setPrompt(e.currentTarget.value)} /></label>
        <div class="tasks-row"><button class="btn" disabled={busy || (title === task.title && prompt === task.prompt)} onClick={() => void save("edit")}>Save</button><button class="btn" disabled={busy} onClick={() => { setEditing(false); setError(""); }}>Cancel</button></div>
      </div> : <div class="tasks-row tasks-actions"><button class="btn" disabled={busy || !!confirm || ["title", "prompt"].every((f) => record.readOnly.includes(f))} onClick={() => { setTitle(task.title); setPrompt(task.prompt); setEditing(true); setError(""); }}>Edit title and prompt</button>{task.status !== "done" && <button class="btn" disabled={busy || !!confirm || record.readOnly.includes("result")} onClick={() => { setConfirm("done"); setError(""); }}>Mark done</button>}{task.status !== "cancelled" && <button class="btn" disabled={busy || !!confirm || record.readOnly.includes("result")} onClick={() => { setConfirm("cancel"); setError(""); }}>Cancel task</button>}</div>}
      {confirm && <div class="tasks-confirm" role="group" aria-label="Confirm task status">
        <p>{confirm === "done" ? "Mark this task done?" : "Cancel this task?"} This appends to result; it does not message any bot.</p>
        <label>{reasonRequired ? "Your answer (required)" : "Reason (optional)"}<textarea aria-label="Task reason" rows={3} required={reasonRequired} value={reason} disabled={busy} onInput={(e) => setReason(e.currentTarget.value)} /></label>
        <div class="tasks-row"><button class="btn" disabled={busy || (reasonRequired && !reason.trim())} onClick={() => void save(confirm)}>Confirm {confirm === "done" ? "done" : "cancellation"}</button><button class="btn" disabled={busy} onClick={() => { setConfirm(undefined); setReason(""); setError(""); }}>Back</button></div>
      </div>}
      <div class="tasks-section">All fields</div>
      <dl class="tasks-fields">{Object.entries(task).map(([key, value]) => <><dt>{key}{record.readOnly.includes(key) && <span class="tasks-readonly">invalid UTF-8 · read-only</span>}</dt><dd>{value === null ? <span class="tasks-null">NULL</span> : key === "prompt" || key === "result" ? <FullText text={String(value)} /> : key === "created_at" || key === "updated_at" ? <>{value}<span class="tasks-human">{date(Number(value))}</span></> : key === "gate_ref" && tasks.some((t) => t.id === value) ? <button class="tasks-link" onClick={() => select(String(value))}>{value}</button> : String(value)}</dd></>)}</dl>
      {related.map(([label, rows]) => <><div class="tasks-section">{label}</div>{rows.length ? rows.map((t) => <button class="tasks-related" aria-label={t.id} onClick={() => select(t.id)}><span class="tasks-id">{t.id}</span><span>{t.title}</span><Status value={t.status} /></button>) : <span class="faint">None</span>}</>)}
    </div>
  </aside>;
}

export function Tasks() {
  const [snapshot, setSnapshot] = useState<TaskSnapshot>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<string[]>([]);
  const [project, setProject] = useState("");
  const [gate, setGate] = useState("");
  const [screen, setScreen] = useState("");
  const [sort, setSort] = useState<Sort>("updated_at");
  const [direction, setDirection] = useState(-1);
  const [selected, setSelected] = useState<string>();
  useLayoutEffect(() => { focusTasksTable(); }, []);
  const search = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  async function reload() {
    const n = ++sequence.current; setLoading(true); setError("");
    try { const data = await api<TaskSnapshot>("GET", "/tasks"); if (n === sequence.current) { setSnapshot(data); setRevision((v) => v + 1); } }
    catch (e) { if (n === sequence.current) { setError((e as Error).message); throw e; } }
    finally { if (n === sequence.current) setLoading(false); }
  }
  useEffect(() => { void reload().catch(() => {}); return () => { ++sequence.current; }; }, []);
  const records = snapshot?.tasks ?? [];
  const tasks = records.map((r) => r.row);
  const metadata = new Map(records.map((r) => [r.row, r]));
  const rowKey = (t: TaskRow) => metadata.get(t)!.key;
  const pending = new Set(snapshot?.pending ?? []);
  const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  function matches(t: TaskRow, omit?: string) {
    return words.every((w) => searchFields.some((f) => (t[f] ?? "").toLowerCase().includes(w)))
      && (omit === "status" || ((!open || pending.has(rowKey(t))) && (!status.length || status.includes(t.status))))
      && (omit === "kind" || !kind.length || kind.includes(t.kind))
      && (omit === "project" || !project || t.project_id === project)
      && (omit === "gate" || !gate || (t.gate_kind ?? "none") === gate)
      && (screen !== "Waiting on you" || t.kind === "decision" || t.gate_kind === "captain");
  }
  const sortValue = (t: TaskRow) => sort === "gate" ? `${t.gate_kind ?? ""} ${t.gate_ref ?? ""}` : sort === "updated_at" ? t.updated_at ?? t.created_at : t[sort] ?? "";
  const rows = tasks.filter((t) => matches(t)).sort((a, b) => {
    const pin = Number(b.id.toLowerCase() === q.trim().toLowerCase()) - Number(a.id.toLowerCase() === q.trim().toLowerCase());
    if (pin) return pin;
    const av = sortValue(a), bv = sortValue(b);
    return direction * (typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv))) || a.id.localeCompare(b.id);
  });
  const chosen = records.find((r) => r.key === selected);
  const selectId = (id: string | undefined) => setSelected(id === undefined ? undefined : byId.has(id) ? rowKey(byId.get(id)!) : undefined);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || document.querySelector(OVERLAY)) return;
      if (e.key === "Escape" && chosen) { e.preventDefault(); setSelected(undefined); return; }
      if (isTyping(e.target as Element) || (e.target as Element)?.closest?.(".sidebar")) return;
      if (/^[0-8]$/.test(e.key)) {
        if (e.repeat || e.keyCode === 229 || !(e.target as Element)?.closest?.(".tasks-page")) return;
        const screens = ["Open", "Recently created", "Recently updated", "Waiting on you", "Blocked"];
        const chip = ({ "6": "decision", "7": "scout", "8": "ship" } as Record<string, string>)[e.key];
        if (chip && !kinds.includes(chip)) return;
        e.preventDefault();
        if (e.key === "0") clear();
        else if (chip) toggleKind(chip);
        else preset(screens[Number(e.key) - 1]);
        return;
      }
      if (e.key === "/") { e.preventDefault(); search.current?.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const index = rows.findIndex((t) => rowKey(t) === selected);
        const next = index < 0 ? (e.key === "ArrowDown" ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)));
        if (rows[next]) { setSelected(rowKey(rows[next])); revealListRow(document.querySelector<HTMLElement>(`[data-task-index="${next}"]`)); }
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [rows, selected, chosen]);
  function searchKey(e: KeyboardEvent) {
    if (navKey(e) !== "enter" || e.repeat || document.querySelector(OVERLAY)) return;
    e.preventDefault();
    setSelected(undefined);
    focusTasksTable();
  }
  function clear() { setQ(""); setStatus([]); setOpen(false); setKind([]); setProject(""); setGate(""); setScreen(""); }
  function preset(name: string) {
    clear(); setScreen(name); setSort(name === "Recently created" ? "created_at" : "updated_at"); setDirection(-1);
    if (name === "Open" || name === "Waiting on you") setOpen(true);
    if (name === "Blocked") setStatus(["blocked"]);
  }
  const toggle = (values: string[], value: string) => values.includes(value) ? values.filter((s) => s !== value) : [...values, value];
  function toggleKind(value: string) { setKind(toggle(kind, value)); setScreen(""); }
  const statuses = [...new Set(["queued", "underway", "blocked", "done", "cancelled", ...tasks.map((t) => t.status)])];
  const kinds = [...new Set(tasks.map((t) => t.kind))].sort();
  const projects = [...new Set(tasks.flatMap((t) => t.project_id ? [t.project_id] : []))].sort();
  const gates = [...new Set(["none", "after-task", "at-time", "captain", ...tasks.flatMap((t) => t.gate_kind ? [t.gate_kind] : [])])];
  const count = (facet: string, fn: (t: TaskRow) => boolean) => tasks.filter((t) => matches(t, facet) && fn(t)).length;
  return <div class="main tasks-page" role="main" aria-labelledby="tools-page-title">
    <div class="header"><h1 id="tools-page-title">Tasks</h1><span class="faint" role="status" aria-label="Task counts">{tasks.length} tasks · {pending.size} open · {projects.length} projects</span><span class="spacer" /><button class="icon-btn" aria-label="Refresh tasks" disabled={loading} onClick={() => void reload().catch(() => {})}><svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M13 7a5 5 0 1 0-1 4M13 2v5H8" /></svg></button></div>
    <div class="tasks-screener">
      <div class="tasks-row" role="region" aria-label="Screens"><label class="tasks-search"><SearchIcon size={14} /><input ref={search} type="search" aria-label="Search tasks" placeholder="Search ID or keyword in title, prompt, result, branch…" value={q} onKeyDown={searchKey} onInput={(e) => { setQ(e.currentTarget.value); setScreen((s) => s === "Waiting on you" ? s : ""); }} /><kbd>/</kbd></label><span class="tasks-label">Screens</span>{["Open", "Recently created", "Recently updated", "Waiting on you", "Blocked"].map((s) => <button aria-pressed={screen===s} class={`tasks-screen ${screen === s ? "on" : ""}`} onClick={() => preset(s)}>{s}</button>)}</div>
      <div class="tasks-row" role="region" aria-label="Filters"><button class={`tasks-chip ${open ? "on" : ""}`} aria-pressed={open} onClick={() => { setOpen(!open); setStatus([]); setScreen(""); }}>Open <span>{count("status", (t) => pending.has(rowKey(t)))}</span></button>
        {statuses.map((s) => <button class={`tasks-chip ${status.includes(s) ? "on" : ""}`} aria-pressed={status.includes(s)} onClick={() => { setStatus(toggle(status, s)); setOpen(false); setScreen(""); }}><i class={`tasks-led ${s}`} />{s}<span>{count("status", (t) => t.status === s)}</span></button>)}
        <span class="tasks-separator" />{kinds.map((k) => <button class={`tasks-chip ${kind.includes(k) ? "on" : ""}`} aria-pressed={kind.includes(k)} onClick={() => toggleKind(k)}>{k}<span>{count("kind", (t) => t.kind === k)}</span></button>)}
        <select aria-label="Project" value={project} onChange={(e) => { setProject(e.currentTarget.value); setScreen(""); }}><option value="">All projects</option>{projects.map((p) => <option value={p}>{p} ({count("project", (t) => t.project_id === p)})</option>)}</select>
        <select aria-label="Gate" value={gate} onChange={(e) => { setGate(e.currentTarget.value); setScreen(""); }}><option value="">Any gate</option>{gates.map((g) => <option value={g}>gate: {g} ({count("gate", (t) => (t.gate_kind ?? "none") === g)})</option>)}</select>
        <button class="tasks-link tasks-clear" onClick={clear}>Clear all</button>
      </div>
      {error && <div class="problems" role="alert" aria-label="Tasks error">{error}</div>}
      <div class="tasks-table-area"><div class="tasks-table-wrap safe-list" tabIndex={0} aria-label="Tasks table">
        <table class="tasks-table" aria-label="Tasks"><colgroup>{[224, undefined, 70, 90, 85, 110, 85, 85].map((width) => <col style={{ width }} />)}</colgroup><thead><tr>{columns.map(([key, label]) => <th data-list-sticky aria-sort={sort === key ? direction < 0 ? "descending" : "ascending" : "none"}><button aria-label={`Sort by ${label}`} onClick={() => { setSort(key); setDirection(sort === key ? -direction : 1); setScreen((s) => s === "Waiting on you" ? s : ""); }}>{label}{sort === key && <span class="tasks-sort">{direction < 0 ? " ▼" : " ▲"}</span>}</button></th>)}</tr></thead>
          <tbody>{rows.map((t, index) => {
            const outside = words.length && !words.every((w) => [t.id, t.title].some((s) => s.toLowerCase().includes(w))) ? searchFields.filter((f) => f !== "id" && f !== "title" && words.some((w) => (t[f] ?? "").toLowerCase().includes(w))) : [];
            return <tr aria-label={`Task ${t.id}`} data-task-id={t.id} data-task-index={index} aria-selected={selected === rowKey(t)} class={`${selected === rowKey(t) ? "selected" : ""} ${t.id.toLowerCase() === q.trim().toLowerCase() ? "pinned" : ""}`} onClick={() => setSelected(rowKey(t))}>
              <td title={t.id}><span class="tasks-id"><Highlight text={t.id} words={words} /></span></td><td title={t.title}><div class="tasks-title-cell"><span><Highlight text={t.title} words={words} /></span>{outside && outside.length > 0 && <span class="tasks-match">in {outside.join(", ")}</span>}</div></td><td class="tasks-kind">{t.kind}</td><td><Status value={t.status} /></td><td>{t.project_id ?? "—"}</td>
              <td title={`${t.gate_kind ?? "NULL"}: ${t.gate_ref ?? "NULL"}`}><div class="tasks-gate-cell">{t.gate_kind && <span class="tasks-kind">{t.gate_kind}</span>}{t.gate_ref && <span class="tasks-gate-ref" title={t.gate_ref}>{byId.has(t.gate_ref) ? <button class="tasks-link" onClick={(e) => { e.stopPropagation(); selectId(t.gate_ref!); }}>{t.gate_ref}</button> : t.gate_ref}</span>}</div></td>
              <td class="tasks-time" title={`${t.created_at} · ${date(t.created_at)}`}>{shortDate(t.created_at)}</td><td class="tasks-time" title={`${t.updated_at ?? "NULL (using created_at)"} · ${date(t.updated_at ?? t.created_at)}`}>{shortDate(t.updated_at ?? t.created_at)}</td>
            </tr>;
          })}</tbody>
        </table>
        {!rows.length && <div class="empty">{!snapshot ? loading ? "Loading tasks…" : "Tasks could not be loaded." : !snapshot.exists ? "No task table yet." : !tasks.length ? "No tasks yet." : "No tasks match these filters."}</div>}
      </div>
        {chosen && <TaskDetail key={`${chosen.key}:${revision}`} record={chosen} tasks={tasks} select={selectId} reload={reload} />}
      </div>
      <div class="tasks-foot"><span>{rows.length} of {tasks.length} tasks</span><span class="spacer" /><span><kbd>/</kbd> search · <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Esc</kbd> close</span></div>
    </div>
  </div>;
}
