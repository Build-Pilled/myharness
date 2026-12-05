import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { setTomlKey } from "../../shared/src/tomledit.ts";
import { ago, api, useFile, useLive } from "./api.ts";
import { Switch } from "./config.tsx";
import { Editor } from "./editor.tsx";
import { markdown } from "./markdown.ts";
import { go } from "./route.ts";
import { join, split, scheduleLabel, type Routine } from "./routines.tsx";
import { focusEl } from "./panel-keys.ts";
import { focusToolPage, isTyping, OVERLAY, plainEscape } from "./tools-keys.ts";
import { focusToolRow, toolKey, toolListKey } from "./tool-list-keys.ts";
import { rowFor, settingsKey, settingsOutsideKey } from "./settings-keys.ts";
import { useBotOrder, useSectionOrder, type World } from "./sidebar.tsx";
import { teamSection } from "./team-order.ts";
import { readOutcome, shutdownResultText, type ShutdownOutcome } from "./vm-shutdown.ts";
import { ChevronIcon, CloseIcon, CrownIcon, FileBar, Mark, Menu, Modal, PlusIcon, SearchIcon, useAsk } from "./ui.tsx";
import { applyTheme, TeamEditor } from "./views.tsx";

const botName = (world: World | undefined, id: string) => world?.bots.find((b) => b.id === id)?.name ?? id;
const botSeed = (world: World | undefined, id: string) => world?.bots.find((b) => b.id === id)?.mark_seed ?? id;

const THEMES: Array<[string, string, string]> = [
  ["system", "System", "Follows this computer: Midnight when it is dark, Daylight when it is light."],
  ["dark", "Midnight", "Instrument dark: black display, orange keys."],
  ["light", "Daylight", "Instrument light: pale display, black config screen."],
];

type SettingsSection = "appearance" | "connections" | "daemon" | "about" | "vm";

export function SettingsDialog({ onClose, focusRequest = 0, onFocusHandled }: { onClose: () => void; focusRequest?: number; onFocusHandled?: (id: number) => void }) {
  const [section, setSection] = useState<SettingsSection>("appearance");
  const [q, setQ] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [toRow, setToRow] = useState(0);
  const [themeChoice, setThemeChoice] = useState(() => { try { return localStorage.getItem("myharness-theme") ?? "system"; } catch { return "system"; } });
  const f = useFile("myharness.toml");
  const [health] = useLive(() => api<{ pid: number; home: string; url: string }>("GET", "/health"), []);
  const land = () => {
    const row = dialog.current && rowFor(dialog.current, section);
    if (row) focusEl(row); else { setQ(""); setToRow((n) => n + 1); }
  };
  const latest = useRef({ section, land, onClose });
  latest.current = { section, land, onClose };
  useEffect(() => { if (focusRequest) { onFocusHandled?.(focusRequest); latest.current.land(); } }, [focusRequest]);
  useEffect(() => { if (toRow && dialog.current) focusEl(rowFor(dialog.current, section) ?? null); }, [toRow]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing) latest.current.onClose(); };
    const outside = (e: KeyboardEvent) => { if (dialog.current) settingsOutsideKey(e, dialog.current, () => latest.current.land()); };
    window.addEventListener("keydown", k);
    window.addEventListener("keydown", outside, true);
    return () => { window.removeEventListener("keydown", k); window.removeEventListener("keydown", outside, true); };
  }, []);
  const pick = (t: string) => { try { localStorage.setItem("myharness-theme", t); } catch {   } setThemeChoice(t); applyTheme(); location.reload(); };
  const vmBridge = !!(window as any).myharness?.hostShutdown;
  const nav: Array<[SettingsSection, string, string]> = [
    ["appearance", "Appearance", "theme dark light midnight daylight"],
    ["connections", "Connections", "anthropic claude subscription sign in login api key claude code"],
    ["daemon", "Daemon", "myharness.toml listen time zone tz pi command idle timeout processes"],
    ["about", "About", "version home daemon"],
    ...(vmBridge ? [["vm", "Shutdown VM", "host vm shutdown lima stop power off machine"] as [SettingsSection, string, string]] : []),
  ];
  const shown = nav.filter(([, label, words]) => !q || `${label} ${words}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div class="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="settings-dialog" role="dialog" aria-modal="true" aria-label="Settings" ref={dialog} onKeyDown={(e) => { if (dialog.current) settingsKey(e, dialog.current, { search: search.current, section, show: (id) => setSection(id as typeof section), land }); }}>
        <nav class="settings-nav">
          <div class="settings-title">Settings</div>
          <label class="side-search"><SearchIcon size={14} /><input ref={search} aria-label="Search settings" type="search" placeholder="Search" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} /></label>
          {shown.map(([id, label]) => <button class={`nav-item ${section === id ? "active" : ""}`} aria-pressed={section === id} aria-label={label} data-settings-row={id} onClick={() => setSection(id)}><span class="name">{label}</span></button>)}
        </nav>
        <div class="settings-body" role="region" aria-label={nav.find(([id])=>id===section)![1]}>
          <div class="settings-head"><strong>{nav.find(([id]) => id === section)![1]}</strong><span class="spacer" /><button class="icon-btn" title="Close" onClick={onClose}><CloseIcon /></button></div>
          {section === "appearance" && (
            <div class="card">
              <div class="plabel">Theme</div>
              <div class="hint">Applies instantly and is remembered on this machine.</div>
              <div class="theme-grid">
                {THEMES.map(([id, label, text]) => (
                  <button class={`theme-opt ${themeChoice === id ? "on" : ""}`} onClick={() => pick(id)}>
                    <span class={`swatch ${id}`} /><strong>{label}</strong><span class="hint">{text}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {section === "connections" && <Connections />}
          {section === "daemon" && (
            <div class="system-md">
              <FileBar path="myharness.toml" file={f} />
              <div class="panel-editor tall"><Editor lang="toml" value={f.text} onChange={f.setText} onSave={f.save} /></div>
            </div>
          )}
          {section === "about" && (
            <div class="card">
              <div class="plabel">Myharness 0.1</div>
              <div class="hint">A minimal harness for persistent, configurable bots on the Pi coding agent.</div>
              <div class="plabel">Home</div><div class="mono">{health?.home ?? "…"}</div>
              <div class="plabel">Daemon</div><div class="mono">{health ? `${health.url} · pid ${health.pid}` : "not reachable"}</div>
            </div>
          )}
          {section === "vm" && <ShutdownVm />}
        </div>
      </div>
    </div>
  );
}

function ShutdownVm() {
  const bridge = (window as any).myharness;
  const [avail, setAvail] = useState<{ ok: boolean; reason?: string; script: string }>();
  const [checkError, setCheckError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<Array<{ stream: string; text: string }>>([]);
  const [outcome, setOutcome] = useState<ShutdownOutcome>();
  const linesNow = useRef<Array<{ stream: string; text: string }>>([]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bridge?.hostShutdownCheck?.().then(setAvail, (e: any) => setCheckError(String(e?.message ?? e)));
  }, []);
  useEffect(() => {
    if (!bridge?.onHostShutdownLine) return;
    return bridge.onHostShutdownLine((l: any) => {
      linesNow.current = [...linesNow.current.slice(-999), { stream: l?.stream === "err" ? "err" : "out", text: String(l?.text ?? "") }];
      setLines(linesNow.current);
    });
  }, []);
  useEffect(() => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; }, [lines]);
  const start = async (force: boolean) => {
    linesNow.current = [];
    setLines([]);
    setOutcome(undefined);
    setRunning(true);
    try {
      const r = await bridge.hostShutdown(force);
      setOutcome(readOutcome(r?.code, linesNow.current, { error: r?.error }));
    } catch (e: any) {
      setOutcome({ kind: "error", message: String(e?.message ?? e) });
    }
    setRunning(false);
  };
  return (
    <div class="card">
      <div class="plabel">Host VM</div>
      <div class="hint">Stops the Host VM with a clean guest shutdown, so this Mac can be shut down afterwards. It runs the bundled clean-stop program, only when you press the button — never on its own.</div>
      {checkError && <div class="connection"><span class="state off">The app shell did not answer.</span><span class="hint">{checkError}</span></div>}
      {avail && !avail.ok && <div class="connection"><span class="state off">Not available on this computer.</span><span class="hint">{avail.reason}</span></div>}
      <div class="row">
        <button class="btn danger" disabled={running || !avail?.ok} onClick={() => void start(false)}>{running ? "Stopping…" : "Shut down VM"}</button>
        {!running && outcome?.kind === "refused" && <button class="btn danger" onClick={() => void start(true)}>Stop anyway</button>}
      </div>
      {running && <div class="hint">A clean stop can take up to about 100 s; this page waits for the script and has no shorter timeout.</div>}
      {outcome && (
        <div class="connection">
          <span class={`state ${outcome.kind === "stopped" || outcome.kind === "already" ? "ok" : "off"}`}>{shutdownResultText(outcome)}</span>
          {outcome.kind === "refused" && <span class="hint">Wait for these turns to finish and try again, or press <b>Stop anyway</b> to stop the VM now and interrupt them.</span>}
          {(outcome.kind === "stopped" || outcome.kind === "already") && <span class="hint">The Mac can be shut down now. The app then loses its connection to the VM daemon, so the “not reachable” note is expected until the VM is started again.</span>}
        </div>
      )}
      {outcome?.kind === "refused" && <ul class="shutdown-busy">{outcome.busy.map((b) => <li class="mono">{b}</li>)}</ul>}
      <div class="shutdown-output" ref={box}>
        {lines.length ? lines.map((l) => <div class={l.stream === "err" ? "err" : undefined}>{l.text || "\u00a0"}</div>)
          : <span class="hint">The script's output appears here while it runs.</span>}
      </div>
    </div>
  );
}

function Connections() {
  type Status = { claude: { installed: boolean; version?: string; supported?: boolean; loggedIn?: boolean; authMethod?: string | null; email?: string | null; subscriptionType?: string | null }; anthropicApi: { envKey: boolean }; host?: { platform: string; name: string } };
  const [s, refresh] = useLive(() => api<Status>("GET", "/connections"), []);
  const [opened, setOpened] = useState<string>();
  const [busy, setBusy] = useState(false);
  const signIn = async (switching: boolean) => {
    try {
      await api("POST", "/connections/claude/login", { switch: switching });
      setOpened(switching
        ? "Terminal signed out and opened the sign-in page. Sign in with the other account there, then press Check again."
        : "Terminal opened the sign-in page. Finish signing in there, then press Check again.");
    } catch (e: any) { setOpened(e.message); }
  };
  const signOut = async () => {
    if (!confirm(`Sign out of Claude? This is the login of ${where}: the same as Claude Code in a terminal there, so it signs that out too. Bots on subscription models stop until you sign in again.`)) return;
    setBusy(true);
    try { await api("POST", "/connections/claude/logout"); setOpened(undefined); refresh(); }
    catch (e: any) { setOpened(e.message); }
    setBusy(false);
  };
  const c = s?.claude;
  const remote = !!s?.host && s.host.platform !== "darwin";
  const where = remote ? `the computer the daemon runs on (${s!.host!.name})` : "this computer";
  const plan = c?.subscriptionType ? c.subscriptionType[0].toUpperCase() + c.subscriptionType.slice(1) : undefined;
  return (
    <>
      <div class="card">
        <div class="plabel">Anthropic · Subscription</div>
        {remote
          ? <div class="hint">Anthropic models on your Claude subscription run on Claude Code on {s!.host!.name}, the computer the daemon runs on, and use <b>its</b> sign-in: signing in, out or switching here does the same in a terminal there. Sign-in is a browser flow, so this page shows the command to run in a terminal on {s!.host!.name}. Myharness never sees or stores a token.</div>
          : <div class="hint">Anthropic models on your Claude subscription run on Claude Code, with the same sign-in as Claude Code in your terminal: signing in, out or switching here does the same there. Myharness never sees or stores a token.</div>}
        {!s && <div class="hint">Checking…</div>}
        {c && !c.installed && <div class="connection"><span class="state off">Claude Code is not installed.</span><span class="hint">Install it{remote ? ` on ${s!.host!.name}` : ""} from code.claude.com, then sign in.</span></div>}
        {c?.installed && !c.supported && <div class="connection"><span class="state off">Claude Code {c.version} is too old.</span><span class="hint">This build pins Claude Code 2.1.307. Install that exact version on the host; never update to an unpinned version.</span></div>}
        {c?.installed && c.supported && (c.loggedIn
          ? <div class="connection"><span class="state ok">Signed in{c.email ? ` as ${c.email}` : ""}{plan ? ` · ${plan}` : ""}</span></div>
          : <div class="connection"><span class="state off">{c.loggedIn ? `Signed in with ${c.authMethod}.` : "Not signed in."}</span></div>)}
        {c?.installed && opened && <div class="hint">{opened}</div>}
        <div class="row">
          {c?.installed && !c.loggedIn && <button class="btn small primary" onClick={() => void signIn(false)}>{remote ? "Show sign-in command" : "Sign in…"}</button>}
          {c?.installed && c.loggedIn && <button class="btn small" onClick={() => void signIn(true)}>{remote ? "Show switch command" : "Switch account…"}</button>}
          {c?.installed && c.loggedIn && <button class="btn small danger" disabled={busy} onClick={() => void signOut()}>Sign out</button>}
          <button class="btn small" onClick={refresh}>Check again</button>
        </div>
      </div>
      <div class="card">
        <div class="plabel">Anthropic · API</div>
        <div class="hint">Anthropic models on an API key, billed per token, run on Pi with Pi's own login. Set it up in a terminal: <span class="mono">pi</span>, then <span class="mono">/login</span> and choose Anthropic, or start the daemon with <span class="mono">ANTHROPIC_API_KEY</span> set.</div>
        {s && <div class="connection"><span class={`state ${s.anthropicApi.envKey ? "ok" : ""}`}>{s.anthropicApi.envKey ? "ANTHROPIC_API_KEY is set for the daemon." : "No ANTHROPIC_API_KEY in the daemon's environment; Pi's own login may still have a key."}</span></div>}
      </div>
    </>
  );
}

type Run = Routine["runs"][number];
const runLabel = (r: Run) => (r.status === "missed" ? "Missed" : r.status === "skipped-overlap" ? "Skipped: the last run was still going" : r.ended ? "Completed" : "Running or unfinished");
const runClass = (r: Run) => (r.status === "missed" || r.status === "skipped-overlap" ? "danger" : r.ended ? "ok" : "");

async function toggleRoutine(r: Routine) {
  const path = `/files/bots/${r.bot}/routines/${r.name}.md`;
  const { data, body } = split(await api<string>("GET", path));
  await api("PUT", path, join({ ...data, enabled: !r.enabled }, body));
}

function startOfWeek(d: Date): Date {
  const s = new Date(d); s.setHours(0, 0, 0, 0);
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
  return s;
}

function Calendar({ list, world, offset, setOffset }: { list: Routine[]; world?: World; offset: number; setOffset: (offset: number) => void }) {
  const start = startOfWeek(new Date()); start.setDate(start.getDate() + offset * 7);
  const days = [...Array(7)].map((_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  const end = new Date(start); end.setDate(end.getDate() + 7);
  type Ev = { at: Date; r: Routine; run?: Run };
  const events: Ev[] = [];
  for (const r of list) {
    for (const run of r.runs) { const at = new Date(run.ts); if (at >= start && at < end) events.push({ at, r, run }); }
    if (r.enabled) for (const n of r.next) { const at = new Date(n); if (at >= start && at < end && at > new Date()) events.push({ at, r }); }
  }
  const today = new Date().toDateString();
  const fmt = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <div class="calendar tool-list" tabIndex={-1} aria-label="Routine calendar" onKeyDown={(e) => {
      if (e.target !== e.currentTarget) return;
      const key = toolKey(e);
      if (key === "up" || key === "down") { e.preventDefault(); setOffset(offset + (key === "up" ? -1 : 1)); }
      else if (key === "enter") e.preventDefault();
    }}>
      <div class="row" style={{ marginBottom: "10px" }}>
        <button class="btn small" onClick={() => setOffset(offset - 1)}>‹</button>
        <button class="btn small" onClick={() => setOffset(0)}>Today</button>
        <button class="btn small" onClick={() => setOffset(offset + 1)}>›</button>
        <strong style={{ marginLeft: "8px" }}>{fmt(days[0])} – {fmt(days[6])}</strong>
        <span class="hint" style={{ marginLeft: "auto" }}>Past runs and upcoming times of enabled routines, in this computer's time zone.</span>
      </div>
      <div class="week">
        {days.map((d) => (
          <div class={`day ${d.toDateString() === today ? "today" : ""}`}>
            <div class="day-head"><span>{d.toLocaleDateString(undefined, { weekday: "short" })}</span><b>{d.getDate()}</b></div>
            {events.filter((e) => e.at.toDateString() === d.toDateString()).sort((a, b) => +a.at - +b.at).map((e) => (
              <div class={`event ${e.run ? `past ${runClass(e.run)}` : "upcoming"}`} title={e.run ? runLabel(e.run) : "Upcoming"}
                onClick={() => e.run?.session ? go({ v: "bot", bot: e.r.bot, tab: "chat", session: e.run.session }) : go({ v: "bot", bot: e.r.bot, tab: "routines" })}>
                <Mark seed={botSeed(world, e.r.bot)} size={14} />
                <span>{e.at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
                <span class="ev-title">{e.r.title}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function RoutinesPage({ world }: { world?: World }) {
  const [list] = useLive(() => api<Routine[]>("GET", "/routines"), [], (e) => e.type === "files_changed" || e.type === "routine_run" || e.type === "session_state");
  const [view, setView] = useState<"list" | "calendar" | "runs">("list");
  const [offset, setOffset] = useState(0);
  const showView = (next: typeof view) => { if (next !== view) setOffset(0); setView(next); };
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { focusToolPage({ v: "routines" }); }, []);
  const [bot, setBot] = useState("all");
  const [q, setQ] = useState("");
  const mine = (list ?? []).filter((r) => bot === "all" || r.bot === bot);
  const runs = mine.flatMap((r) => r.runs.map((run) => ({ r, run }))).sort((a, b) => b.run.ts.localeCompare(a.run.ts))
    .filter(({ r }) => !q || `${r.title} ${r.bot}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div class="page" ref={page} data-tool-page="routines" onKeyDown={(e) => {
      if (!plainEscape(e) || isTyping(e.target as Element) || document.querySelector(OVERLAY)) return;
      if ((e.target as Element)?.closest(".page-body")) { e.preventDefault(); focusToolPage({ v: "routines" }); }
    }}>
      <div class="page-bar">
        <div class="seg" role="tablist" aria-label="Routine views" onKeyDown={(e) => {
          const key = toolKey(e);
          const tabs = ["list", "calendar", "runs"] as const;
          if (key === "up" || key === "down") {
            e.preventDefault();
            const next = tabs[Math.max(0, Math.min(tabs.length - 1, tabs.indexOf(view) + (key === "up" ? -1 : 1)))];
            showView(next);
            page.current?.querySelector<HTMLElement>(`[data-routine-tab="${next}"]`)?.focus({ preventScroll: true });
          } else if (key === "enter") {
            e.preventDefault();
            if (view === "calendar") { setOffset(0); page.current?.querySelector<HTMLElement>(".calendar")?.focus({ preventScroll: true }); }
            else focusToolRow(page.current?.querySelector<HTMLElement>("[data-tool-row]"));
          }
        }}>
          {([ ["list", "List"], ["calendar", "Calendar"], ["runs", "Run logs"]] as const).map(([id, label]) => (
            <button aria-pressed={view === id} tabIndex={view === id ? 0 : -1} data-routine-tab={id} data-tool-landing={view === id || undefined} class={view === id ? "active" : ""} onClick={() => showView(id)}>{label}</button>
          ))}
        </div>
        <span class="spacer" />
        <select aria-label="Filter routines by bot" value={bot} onChange={(e) => setBot((e.target as HTMLSelectElement).value)} style={{ width: "auto" }}>
          <option value="all">All bots</option>
          {(world?.bots ?? []).map((b) => <option value={b.id}>{b.name}</option>)}
        </select>
      </div>
      <div class="page-body safe-list" onKeyDown={(e) => toolListKey(e, e.currentTarget, {
        open: (i) => {
          if (view === "list") go({ v: "bot", bot: mine[i].bot, tab: "routines" });
          else if (view === "runs" && runs[i].run.session) go({ v: "bot", bot: runs[i].r.bot, tab: "chat", session: runs[i].run.session });
        },
      })}>
        {view === "list" && (
          <div class="cards-col">
            <div class="hint">Every routine of every bot. A routine sends its bot a message on a schedule; edit one in its bot's panel.</div>
            {mine.map((r) => {
              const last = r.runs.at(-1);
              return (
                <div key={`${r.bot}/${r.name}`} class="card" role="region" aria-label={`Routine ${r.bot}/${r.name}`} data-tool-row tabIndex={-1}>
                  <div class="row">
                    <Mark seed={botSeed(world, r.bot)} size={20} />
                    <strong style={{ flex: 1 }}>{r.title}</strong>
                    <span class={`status-pill ${r.enabled ? "on" : ""}`}>{r.enabled ? "Active" : "Paused"}</span>
                    <Switch on={r.enabled} onChange={() => void toggleRoutine(r)} label="Enable routine" />
                  </div>
                  <div class="hint">{botName(world, r.bot)} · <span class="mono">{scheduleLabel(r.schedule)}</span> · {r.tz}</div>
                  {r.enabled && r.next[0] && <div class="hint">Next {new Date(r.next[0]).toLocaleString()}</div>}
                  {last && <div class={`hint ${runClass(last)}`}>Latest: {runLabel(last)} · {new Date(last.ts).toLocaleString()}</div>}
                  <div class="row"><button class="btn small" onClick={() => go({ v: "bot", bot: r.bot, tab: "routines" })}>Edit</button><button class="btn small" onClick={() => api("POST", `/routines/${r.bot}/${r.name}/run`)}>Run now</button></div>
                </div>
              );
            })}
            {list && mine.length === 0 && <div class="empty">No routines yet. Add one in a bot's panel, under Routines.</div>}
          </div>
        )}
        {view === "calendar" && <Calendar list={mine} world={world} offset={offset} setOffset={setOffset} />}
        {view === "runs" && (
          <div class="cards-col">
            <label class="side-search" style={{ margin: 0 }}><SearchIcon size={14} /><input type="search" placeholder="Search run logs" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} /></label>
            {runs.map(({ r, run }) => (
              <div key={`${r.bot}/${r.name}/${run.ts}`} class="card run" data-tool-row tabIndex={-1} onClick={() => run.session && go({ v: "bot", bot: r.bot, tab: "chat", session: run.session })} style={{ cursor: run.session ? "pointer" : "default" }}>
                <div class="row"><Mark seed={botSeed(world, r.bot)} size={18} /><strong style={{ flex: 1 }}>{r.title}</strong><span class={`status-pill ${runClass(run)}`}>{runLabel(run)}</span></div>
                <div class="hint">{botName(world, r.bot)} · {new Date(run.ts).toLocaleString()}{run.manual ? " · run by hand" : " · scheduled"}{run.ended ? ` · ended ${ago(run.ended)} ago` : ""}</div>
              </div>
            ))}
            {list && runs.length === 0 && <div class="empty">No runs yet.</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export async function moveMember(bot: string, from: string | null, to: string | null) {
  const edit = async (team: string, fn: (members: string[]) => string[]) => {
    const text = await api<string>("GET", `/files/teams/${team}.toml`);
    const raw: any = parseToml(text);
    await api("PUT", `/files/teams/${team}.toml`, setTomlKey(text, "members", fn(Array.isArray(raw.members) ? raw.members : [])));
  };
  if (from) await edit(from, (m) => m.filter((x) => x !== bot));
  if (to) await edit(to, (m) => [...new Set([...m, bot])]);
}

export function TeamMap({ world, team }: { world?: World; team?: string }) {
  const { ask, node } = useAsk();
  const [over, setOver] = useState<string | null>();
  const [overCard, setOverCard] = useState<{ id: string; after: boolean }>();
  const [moving, setMoving] = useState<string>();
  const [overColumn, setOverColumn] = useState<{ id: string; after: boolean }>();
  const { order, move } = useSectionOrder(world);
  const byId = new Map((world?.teams ?? []).map((t) => [teamSection(t.id), t]));
  const columns = order.filter((id) => id === "bots" || byId.has(id));
  const teams = columns.flatMap((id) => byId.get(id) ?? []);
  const inTeam = new Set(teams.flatMap((t) => t.lead ? [t.lead, ...t.members] : t.members));
  const { sort, save } = useBotOrder();
  const solo = sort((world?.bots ?? []).filter((b) => !inTeam.has(b.id)).map((b) => b.id), (id) => id);
  const members = (team: string | null) => team ? sort(teams.find((t) => t.id === team)?.members ?? [], (m) => m) : solo;
  const all = [...teams.flatMap((t) => members(t.id)), ...solo];
  const place = (bot: string, to: string | null, target?: { id: string; after: boolean }) => {
    if (target?.id === bot) return;
    const rest = all.filter((x) => x !== bot);
    const col = members(to).filter((x) => x !== bot);
    rest.splice(target ? rest.indexOf(target.id) + (target.after ? 1 : 0) : col.length ? rest.indexOf(col[col.length - 1]) + 1 : rest.length, 0, bot);
    save(rest);
  };
  const isMember = (e: DragEvent) => !!e.dataTransfer?.types.includes("text/member");
  const isColumn = (e: DragEvent) => !!moving && !!e.dataTransfer?.types.includes("text/column");
  const dropped = (e: DragEvent, to: string | null, target?: { id: string; after: boolean }) => {
    e.preventDefault(); e.stopPropagation(); setOver(undefined); setOverCard(undefined);
    try {
      const { bot, from } = JSON.parse(e.dataTransfer!.getData("text/member"));
      place(bot, to, target);
      if (from !== to) void moveMember(bot, from, to);
    } catch {   }
  };
  const create = async () => {
    const v = await ask("New team", [{ key: "id", label: "Id", hint: "file name under teams/" }, { key: "name", label: "Name" }]);
    if (!v?.id) return;
    await api("PUT", `/files/teams/${v.id}.toml`, stringifyToml({ name: v.name || v.id, members: [] }) + "\n", true);
    go({ v: "teams", team: v.id });
  };
  const card = (id: string, from: string | null, lead?: boolean) => {
    const b = world?.bots.find((x) => x.id === id);
    const target = (e: DragEvent) => {
      if (lead) { const first = members(from)[0]; return first ? { id: first, after: false } : undefined; }
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      return { id, after: e.clientY > r.top + r.height / 2 };
    };
    return (
      <div role="button" aria-label={`Open bot ${id}`} class={`bot-card ${lead ? "lead" : ""} ${overCard?.id === id ? (overCard.after ? "drop-after" : "drop-before") : ""}`} draggable={!lead}
        onDragStart={(e) => e.dataTransfer!.setData("text/member", JSON.stringify({ bot: id, from }))}
        onDragOver={(e) => { if (e.dataTransfer?.types.includes("text/member")) { e.preventDefault(); e.stopPropagation(); setOver(from ?? ""); setOverCard(target(e)); } }}
        onDrop={(e) => { if (isMember(e)) dropped(e, from, target(e)); }}
        onClick={() => go({ v: "bot", bot: id, tab: "chat" })}>
        <Mark seed={b?.mark_seed ?? id} size={28} />
        <div style={{ minWidth: 0 }}>
          <div class="bot-name"><span class="name">{b?.name ?? id}</span></div>
          {lead ? <div class="lead-badge"><CrownIcon size={12} />Lead</div> : <div class="bot-preview">{b?.description}</div>}
        </div>
      </div>
    );
  };
  const side = (e: DragEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
  const endColumnDrag = () => { setMoving(undefined); setOverColumn(undefined); };
  const drop = (to: string | null, id: string) => ({
    onDragOver: (e: DragEvent) => {
      if (isMember(e)) { e.preventDefault(); setOver(to ?? ""); setOverCard(undefined); }
      else if (isColumn(e)) { e.preventDefault(); setOverColumn({ id, after: side(e) }); }
    },
    onDragLeave: () => { setOver(undefined); setOverCard(undefined); setOverColumn(undefined); },
    onDrop: (e: DragEvent) => {
      if (isMember(e)) dropped(e, to);
      else if (isColumn(e)) { e.preventDefault(); move(moving!, id, side(e)); endColumnDrag(); }
    },
  });
  const columnDrag = (id: string) => moving === id ? "dragging" : overColumn?.id === id ? (overColumn.after ? "drop-right" : "drop-left") : "";
  const handle = (id: string) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => { e.dataTransfer!.setData("text/column", id); e.dataTransfer!.effectAllowed = "move"; setMoving(id); },
    onDragEnd: endColumnDrag,
  });
  return (
    <div class="body">
      <div class="page">
        <div class="page-bar">
          <span class="hint">Drag a member between teams to move it; drop it on Bots to take it out of its team. Every move is a commit to the team files. Drop it on another bot to place it there: the sidebar follows this order. Drag a column by its name to move it: the sidebar's sections follow.</span>
          <span class="spacer" /><button class="btn small" onClick={create}><PlusIcon size={14} /> New team</button>
        </div>
        <div class="board" role="region" aria-label="Team map">
          {columns.map((id) => {
            const t = byId.get(id);
            if (!t) return (
              <div key={id} role="group" aria-label="Bots" class={`column solo ${over === "" ? "drop" : ""} ${columnDrag(id)}`} {...drop(null, id)}>
                <div class="column-head" role="group" aria-label="Reorder Bots" {...handle(id)} title="Drag to move the column"><span>Bots</span><span class="faint">{solo.length}</span></div>
                {solo.map((b) => card(b, null))}
                {solo.length === 0 && <div class="hint" style={{ padding: "6px" }}>Every bot is in a team.</div>}
              </div>
            );
            return (
              <div key={id} role="group" aria-label={`Team ${t.id}`} class={`column ${team === t.id ? "active" : ""} ${over === t.id ? "drop" : ""} ${columnDrag(id)}`} {...drop(t.id, id)}>
                <button class="column-head" aria-label={`Edit team ${t.id}`} aria-expanded={team===t.id} {...handle(id)} onClick={() => go({ v: "teams", team: team === t.id ? undefined : t.id })} title="Edit the team file; drag to move the column">
                  <span>{t.name}</span><span class="faint">{t.members.length + (t.lead ? 1 : 0)}</span><ChevronIcon size={12} />
                </button>
                {t.lead && card(t.lead, t.id, true)}
                {members(t.id).map((m) => card(m, t.id))}
                {t.members.length === 0 && <div class="hint" style={{ padding: "6px" }}>Drop members here.</div>}
              </div>
            );
          })}
        </div>
      </div>
      {team && (
        <aside class="panel" aria-label={`Team editor ${team}`}>
          <div class="panel-head"><strong style={{ flex: 1 }}>{teams.find((t) => t.id === team)?.name ?? team}</strong><button class="icon-btn" title="Close" onClick={() => go({ v: "teams" })}><CloseIcon /></button></div>
          <div class="panel-body team-panel"><TeamEditor id={team} world={world} /></div>
        </aside>
      )}
      {node}
    </div>
  );
}

type Link = { a: string; b: string; created: string; by: string; kind: string; note: string; last?: { from: string; text: string; at: string } | null };
const FRAME = /^\[[^\]]+\]\n?/;

export function BridgePage({ world, pair }: { world?: World; pair: string }) {
  const [a, b] = pair.split("--");
  const [detail, refreshDetail] = useLive(() => api("GET", `/bridges/${a}/${b}`), [pair], (e) => e.type === "bridge_message");
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [disconnect, setDisconnect] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const disconnectingRef = useRef(false);
  const [disconnectError, setDisconnectError] = useState("");
  const removeLink = async () => {
    if (disconnectingRef.current) return;
    disconnectingRef.current = true;
    setDisconnecting(true); setDisconnectError("");
    try {
      await api("DELETE", `/bridges/${a}/${b}`);
      refreshDetail(); setDisconnect(false); go({ v: "home" });
    } catch (error) { setDisconnectError(String(error)); }
    finally { disconnectingRef.current = false; setDisconnecting(false); }
  };
  const origin = (l: Link) => (l.kind === "introduction" ? `introduced by ${botName(world, l.by)}` : l.kind === "user" ? "connected by you" : `first message from ${botName(world, l.by)}`);
  const link: Link | undefined = detail?.link ?? undefined;
  return (
    <div class="main">
      <div class="header">
        <span class="pair"><Mark seed={botSeed(world, a)} size={28} /><Mark seed={botSeed(world, b)} size={28} /></span>
        <div class="header-title"><h1>{botName(world, a)} ⇄ {botName(world, b)}</h1></div>
        <div class="header-tools"><button class="icon-btn hdr" title="Bridge actions" aria-label="Bridge actions" onClick={(e) => setMenu({ x: (e as MouseEvent).clientX - 180, y: (e as MouseEvent).clientY + 8 })}>⋯</button></div>
      </div>
      {link && <div class="bridge-note">{origin(link)} · {new Date(link.created).toLocaleDateString()}{link.note ? ` · ${link.note}` : ""}</div>}
      <div class="body"><div class="chat"><div class="transcript">
        {(detail?.log ?? []).map((e: any) => (
          <div class="msg bot">
            <div class="speaker"><Mark seed={botSeed(world, e.from.bot)} size={18} /><span>{botName(world, e.from.bot)} → {botName(world, e.to.bot)} · {ago(e.ts)}{e.delivered ? "" : " · not delivered yet"}</span></div>
            <div class="bubble md" dangerouslySetInnerHTML={{ __html: markdown(e.text.replace(FRAME, "")) }} />
          </div>
        ))}
        {detail && detail.log.length === 0 && <div class="empty">No messages yet.</div>}
        {detail && !link && <div class="empty">These two bots are not connected.</div>}
      </div></div></div>
      {menu && <Menu x={menu.x} y={menu.y} onClose={() => setMenu(undefined)} items={[
        [`Open ${botName(world, a)}`, () => go({ v: "bot", bot: a, tab: "chat" })],
        [`Open ${botName(world, b)}`, () => go({ v: "bot", bot: b, tab: "chat" })],
        ["Disconnect", () => { setDisconnectError(""); setDisconnect(true); }],
      ]} />}
      {disconnect && <Modal title="Disconnect bots" onClose={() => { if (!disconnectingRef.current) setDisconnect(false); }}>
        <p>Disconnect {botName(world, a)} and {botName(world, b)}? The log stays on disk. Team membership may still let them reach each other.</p>
        {disconnectError && <p role="alert">{disconnectError}</p>}
        <div class="row"><span class="spacer" />
          <button class="btn" disabled={disconnecting} onClick={() => setDisconnect(false)}>Cancel</button>
          <button class="btn danger" disabled={disconnecting} onClick={() => void removeLink()}>Disconnect</button>
        </div>
      </Modal>}
    </div>
  );
}
