import { Fragment, type ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ago, api, useLive } from "./api.ts";
import { canDismissSettings } from "./keyboard.ts";
import { IdentityFields, LimitFields, ModelFields, SharedSkillFields, Switch, SystemMd, TomlText, ToolFields, useBotToml } from "./config.tsx";
import { focusHead, panelKey } from "./panel-keys.ts";
import { go, type BotTab } from "./route.ts";
import { join, RoutineEditor, scheduleLabel, split, type Routine } from "./routines.tsx";
import type { World } from "./sidebar.tsx";
import {
  ChevronIcon, ClockIcon, CloseIcon, CollapseIcon, ExpandIcon, FileBar, Mark, PlusIcon, SearchIcon, useAsk,
} from "./ui.tsx";
import { FileEditor, type Commit } from "./views.tsx";

type SectionId = "overview" | "identity" | "system" | "skills" | "routines" | "tools" | "model" | "limits" | "notes" | "history" | "toml";
const SECTIONS: Array<{ id: SectionId; title: string; token: string; path: ComponentChildren; words: string }> = [
  { id: "overview", title: "Overview", token: "*", path: "read-only", words: "roster teams bridges sessions read-only" },
  { id: "identity", title: "Identity", token: "@", path: <><b>bot.toml</b> › name</>, words: "name description mark bot.toml" },
  { id: "system", title: "System prompt", token: "#", path: <b>SYSTEM.md</b>, words: "SYSTEM.md prompt soul instructions" },
  { id: "toml", title: "bot.toml", token: "[]", path: <b>bot.toml</b>, words: "text toml file bot.toml" },
  { id: "skills", title: "Skills", token: "/", path: <><b>skills/</b> + bot.toml</>, words: "shared skills SKILL.md skills/ bot.toml" },
  { id: "routines", title: "Routines", token: ":00", path: <b>routines/</b>, words: "schedule cron heartbeat routines/" },
  { id: "tools", title: "Tools & MCP", token: "$", path: <><b>bot.toml</b> › tools, mcp</>, words: "built-in tools mcp servers working directory cwd context AGENTS.md bot.toml" },
  { id: "model", title: "Model", token: "ai", path: <><b>bot.toml</b> › model</>, words: "model thinking provider bot.toml" },
  { id: "limits", title: "Limits", token: "<=", path: <><b>bot.toml</b> › idle_timeout</>, words: "processes idle timeout idle_timeout max_processes bot.toml" },
  { id: "notes", title: "Notes", token: "//", path: <b>notes/</b>, words: "notes notes/" },
  { id: "history", title: "History", token: "±", path: <b>git log</b>, words: "git log changes revert commits" },
];

let requested: SectionId[] | undefined;
export function requestSections(ids: string[]): void { requested = ids as SectionId[]; }
export function takeSections(): SectionId[] | undefined { const r = requested; requested = undefined; return r; }

export function sectionsFor(tab: BotTab): SectionId[] {
  return tab === "routines" ? ["routines"] : tab === "files" ? ["skills", "notes"] : [];
}

function Files(p: { bot: string; dir: "skills" | "notes" }) {
  const root = `bots/${p.bot}/${p.dir}`;
  const [list, refresh] = useLive(() => api<Array<{ path: string; dir: boolean }>>("GET", `/list/${root}`).catch(() => []), [root], (e) => e.type === "files_changed");
  const [sel, setSel] = useState<string>();
  const { ask, node } = useAsk();
  const files = (list ?? []).filter((x) => !x.dir);
  const create = async () => {
    const v = await ask(p.dir === "skills" ? "New skill" : "New note", [{ key: "name", label: "Name", hint: "lowercase letters, digits, hyphens" }]);
    if (!v?.name) return;
    const path = p.dir === "skills" ? `${root}/${v.name}/SKILL.md` : `${root}/${v.name}.md`;
    const text = p.dir === "skills" ? `---\nname: ${v.name}\ndescription: Use when ... (one sentence Pi shows the model)\n---\n# ${v.name}\n\n` : "";
    await api("PUT", `/files/${path}`, text, true);
    setSel(path); refresh();
  };
  return (
    <div class="card">
      <div class="row"><div class="plabel" style={{ flex: 1 }}>{p.dir === "skills" ? "This bot's skills" : "Notes"}</div><button class="icon-btn add" onClick={create} title={p.dir === "skills" ? "New skill" : "New note"} aria-label={p.dir === "skills" ? "New skill" : "New note"}><PlusIcon size={14} /></button></div>
      {p.dir === "notes" && <div class="hint">The bot writes notes; nothing loads them into its prompt. Copy what matters into SYSTEM.md.</div>}
      {files.map((x) => {
        const path = `${root}/${x.path}`;
        const open = sel === path;
        return (
          <Fragment key={path}>
            <button class={`file-row ${open ? "active open" : ""}`} aria-label={`Open ${path}`} aria-expanded={open} onClick={(e) => { const row = e.currentTarget; setSel(open ? undefined : path); if (!open) requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" })); }}><span class="mono">{x.path}</span><ChevronIcon size={12} /></button>
            {open && <div class="panel-editor tall framed"><FileEditor path={path} /></div>}
          </Fragment>
        );
      })}
      {list && files.length === 0 && <div class="hint">None yet.</div>}
      {node}
    </div>
  );
}

function RoutineCards({ bot }: { bot: string }) {
  const [list, refresh] = useLive(() => api<Routine[]>("GET", `/routines?bot=${bot}`), [bot], (e) => e.type === "files_changed" || e.type === "routine_run" || e.type === "session_state");
  const [sel, setSel] = useState<string>();
  const { ask, node } = useAsk();
  const create = async () => {
    const v = await ask("New routine", [{ key: "name", label: "File name", hint: "lowercase, e.g. heartbeat" }, { key: "schedule", label: "Schedule", value: "0 9 * * *" }]);
    if (!v?.name) return;
    await api("PUT", `/files/bots/${bot}/routines/${v.name}.md`, join({ name: v.name, schedule: v.schedule, enabled: false }, "What the bot receives on each run.\n"), true);
    setSel(v.name); refresh();
  };
  const toggle = async (r: Routine) => {
    const text = await api<string>("GET", `/files/bots/${bot}/routines/${r.name}.md`);
    const { data, body } = split(text);
    await api("PUT", `/files/bots/${bot}/routines/${r.name}.md`, join({ ...data, enabled: !r.enabled }, body));
  };
  return (
    <>
      <div class="card">
        <div class="row"><ClockIcon /><div class="plabel" style={{ flex: 1, margin: 0 }}>Routines</div><span class="faint">{list?.length ?? ""}</span></div>
        <button class="btn primary wide" onClick={create}>New routine</button>
      </div>
      {(list ?? []).map((r) => {
        const last = r.runs.at(-1);
        return (
          <div class={`card routine-card ${sel === r.name ? "active" : ""}`}>
            <div class="row" onClick={() => setSel(sel === r.name ? undefined : r.name)} style={{ cursor: "pointer" }}>
              <strong style={{ flex: 1 }}>{r.title}</strong>
              <span class={`status-pill ${r.enabled ? "on" : ""}`}>{r.enabled ? "Active" : "Paused"}</span>
              <span onClick={(e) => e.stopPropagation()}><Switch on={r.enabled} onChange={() => void toggle(r)} label={`Enable ${r.title}`} /></span>
            </div>
            <div class="hint mono">{scheduleLabel(r.schedule)} · {r.tz}</div>
            {r.enabled && r.next[0] && <div class="hint">Next {new Date(r.next[0]).toLocaleString()}</div>}
            {last && <div class={`hint ${last.status === "missed" || last.status === "skipped-overlap" ? "danger" : last.ended ? "ok" : ""}`}>Latest: {last.status === "missed" ? "Missed" : last.status === "skipped-overlap" ? "Skipped: the last run was still going" : last.ended ? "Completed" : "Running or unfinished"}{last.manual ? " (manual)" : ""} · {ago(last.ts)}</div>}
            {sel === r.name && <div class="panel-editor tall framed"><RoutineEditor bot={bot} name={r.name} routine={r} /></div>}
          </div>
        );
      })}
      {list && list.length === 0 && <div class="hint" style={{ padding: "0 4px" }}>No routines. A routine sends this bot a message on a schedule.</div>}
      {node}
    </>
  );
}

function Overview({ bot, world }: { bot: string; world?: World }) {
  const b = world?.bots.find((x) => x.id === bot);
  const [bridges] = useLive(() => api<Array<{ a: string; b: string; note: string }>>("GET", "/bridges"), [], (e) => e.type === "files_changed");
  const name = (id: string) => world?.bots.find((x) => x.id === id)?.name ?? id;
  const leads = (world?.teams ?? []).filter((t) => t.lead === bot);
  const memberOf = (world?.teams ?? []).filter((t) => t.members.includes(bot));
  const peers = (bridges ?? []).filter((l) => l.a === bot || l.b === bot).map((l) => (l.a === bot ? l.b : l.a));
  if (!b) return null;
  return (
    <div class="card overview">
      <div class="plabel">What leads see</div>
      <div class="mono">- {bot}: {b.description || "(no description)"}</div>
      <div class="plabel">Teams</div>
      <div>{leads.length ? <>Leads {leads.map((t) => t.name).join(", ")} · roster: {b.roster.map(name).join(", ") || "empty"}</> : null}
        {memberOf.length ? <div>Member of {memberOf.map((t) => t.lead ? `${t.name} (lead ${name(t.lead)})` : `${t.name} (no lead)`).join(", ")}</div> : null}
        {!leads.length && !memberOf.length && <span class="muted">In Bots: no team, reachable only through its bridges.</span>}</div>
      <div class="plabel">Bot threads</div>
      <div>{peers.length ? peers.map(name).join(", ") : <span class="muted">None.</span>}</div>
      <div class="plabel">Live</div>
      <div>{b.live.length ? `${b.live.length} session${b.live.length === 1 ? "" : "s"} with a process${b.live.some((l) => l.running) ? ", one running a turn" : ""}` : <span class="muted">No live process.</span>}</div>
    </div>
  );
}

function History({ bot, world }: { bot: string; world?: World }) {
  const [commits] = useLive(() => api<Commit[]>("GET", "/changes?limit=200"), [], (e) => e.type === "files_changed");
  const mine = (commits ?? []).filter((c) => c.files.some((f) => f.startsWith(`bots/${bot}/`) || f.startsWith("teams/"))).slice(0, 30);
  const seed = (author: string) => { const id = author.replace(/^bot:/, ""); return world?.bots.find((b) => b.id === id)?.mark_seed ?? id; };
  return (
    <div class="card">
      <div class="hint">Git history of this bot's files and the team files. Open one to see the diff or revert it.</div>
      {mine.map((c) => (
        <button class="file-row" onClick={() => go({ v: "changes", sha: c.sha })}>
          {c.author.startsWith("bot:") ? <Mark seed={seed(c.author)} size={18} /> : <span class="pill">{c.author}</span>}
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" }}>{c.message}</span>
          <span class="when">{ago(c.date)}</span>
        </button>
      ))}
      {commits && mine.length === 0 && <div class="hint">No changes yet.</div>}
    </div>
  );
}

export function BotPanel(p: {
  bot: string; world?: World; open: SectionId[]; modelRequest?: number; onModelRequestHandled?: (id: number) => void;
  headRequest?: number; onHeadRequestHandled?: (id: number) => void; onClose: () => void;
}) {
  const t = useBotToml(p.bot);
  const [open, setOpen] = useState<Set<SectionId>>(() => new Set(p.open));
  const [wide, setWide] = useState(false);
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const shown = SECTIONS.filter((s) => !ql || `${s.title} ${s.words}`.toLowerCase().includes(ql));
  useEffect(() => {
    if (!p.modelRequest) return;
    const visible = ql ? shown.map((s) => s.id) : [];
    setQ(""); setOpen((sections) => new Set([...sections, ...visible, "model"]));
  }, [p.modelRequest]);
  const aside = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [toToml, setToToml] = useState(0);
  useEffect(() => {
    if (!p.headRequest) return;
    p.onHeadRequestHandled?.(p.headRequest);
    if (ql && !shown.some((s) => s.id === "toml")) {
      const visible = shown.map((s) => s.id);
      setQ(""); setOpen((sections) => new Set([...sections, ...visible]));
    }
    setToToml(p.headRequest);
  }, [p.headRequest]);
  useEffect(() => { if (toToml && aside.current) focusHead(aside.current, "toml"); }, [toToml]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (!canDismissSettings(e)) return;
      e.preventDefault(); p.onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [p.onClose]);
  const name = p.world?.bots.find((b) => b.id === p.bot)?.name ?? p.bot;
  const toggle = (id: SectionId) => { const n = new Set(open); n.has(id) ? n.delete(id) : n.add(id); setOpen(n); };
  const body = (id: SectionId) => {
    switch (id) {
      case "overview": return <Overview bot={p.bot} world={p.world} />;
      case "identity": return <IdentityFields t={t} />;
      case "system": return <SystemMd bot={p.bot} />;
      case "skills": return <><SharedSkillFields t={t} /><Files bot={p.bot} dir="skills" /></>;
      case "routines": return <RoutineCards bot={p.bot} />;
      case "tools": return <ToolFields t={t} />;
      case "model": return <ModelFields t={t} modelRequest={p.modelRequest} onModelRequestHandled={p.onModelRequestHandled} />;
      case "limits": return <LimitFields t={t} />;
      case "notes": return <Files bot={p.bot} dir="notes" />;
      case "history": return <History bot={p.bot} world={p.world} />;
      case "toml": return <TomlText t={t} />;
    }
  };
  const tomlBar = t.f.dirty || t.f.conflict !== undefined || t.f.problems.length > 0;
  return (
    <aside role="complementary" aria-label={`Bot panel ${p.bot}`} ref={aside} class={`panel ${wide ? "wide" : ""}`} onKeyDown={(e) => { if (aside.current) panelKey(e, aside.current, search.current); }}>
      <div class="panel-head">
        <strong style={{ flex: 1 }}>{name}</strong>
        <button class="icon-btn" aria-label={wide ? "Narrow panel" : "Widen panel"} title={wide ? "Narrow the panel" : "Widen the panel over the chat"} onClick={() => setWide(!wide)}>{wide ? <CollapseIcon /> : <ExpandIcon />}</button>
        <button class="icon-btn" title="Close" onClick={p.onClose}><CloseIcon /></button>
      </div>
      <label class="side-search panel-search"><SearchIcon size={14} /><input ref={search} aria-label="Search bot settings" type="search" placeholder="Search" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} /></label>
      {tomlBar && <div class="panel-savebar"><FileBar path={t.path} file={t.f} /></div>}
      <div class="panel-body">
        {shown.map((s) => {
          const isOpen = open.has(s.id) || !!ql;
          return (
            <div key={s.id} class={`psection ${isOpen ? "open" : ""}`}>
              <button class="psection-head" aria-label={s.title} data-section={s.id} aria-expanded={String(isOpen)} onClick={() => toggle(s.id)}><span class="psection-token" aria-hidden="true">{s.token}</span><span class="psection-title">{s.title}</span><span class="spacer" />{isOpen && <span class="psection-path">{s.path}</span>}<ChevronIcon size={12} /></button>
              {isOpen && <div class="psection-body">{body(s.id)}</div>}
            </div>
          );
        })}
        {shown.length === 0 && <div class="hint" style={{ padding: "12px 16px" }}>No section matches "{q}".</div>}
      </div>
    </aside>
  );
}
