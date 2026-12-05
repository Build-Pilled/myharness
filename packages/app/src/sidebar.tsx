import { useEffect, useRef, useState } from "preact/hooks";
import { ago, api, useLive } from "./api.ts";
import { go, type Route } from "./route.ts";
import { markReadItem, markReadTargets, newFolder, newSession, SessionTree, StateDot, useSessions, type BotState } from "./sessions.tsx";
import { asTyped } from "../../shared/src/display-text.ts";
import { SidebarSearch } from "./sidebar-search.tsx";
import { afterRender, focusRemembered, landOnList, menuEnded, openRowId, pointerDown, releaseRow, rememberRow, searchEscape, searchKey, syncTabStops, treeKey } from "./sidebar-keys.ts";
import { RecentActivity, useActivity, useActivitySeen, type ActivityPosition } from "./recent-activity.tsx";
import { ActiveSessions } from "./active-sessions.tsx";
import { appShortcut } from "./keyboard.ts";
import { rowOf, rowTarget } from "./new-session-key.ts";
import { newSessionAt } from "./new-session-at.ts";
import { onMenuClosed } from "./menu-keys.ts";
import { focusToolPage, focusItem, isToolPage, isTyping, menuFocusOut, menuKey, OVERLAY, plainEscape, returnRoute, startChoosing, stopChoosing, trackReturn, type ReturnTarget } from "./tools-keys.ts";
import { moveMember } from "./pages.tsx";
import { moveSection, reconcile, sameOrder, shown, teamSection } from "./team-order.ts";
import { ActivityIcon, ExchangeIcon, ChevronIcon, CrownIcon, FolderPlusIcon, GearIcon, GripIcon, Mark, Menu, Modal, PlusIcon, SearchIcon, ToolsIcon, useAsk } from "./ui.tsx";

export type BotSummary = {
  id: string; name: string; description: string; mark_seed: string; model: string | null; thinking: string | null;
  roster: string[]; leads: string[]; live: Array<{ session: string; running: boolean }>; unread: number; problems: unknown[];
  state: BotState;
  active: Array<BotState & { session: string }>;
  last: { session: string; role: string; text: string; at: string | null } | null;
};
export type World = { bots: BotSummary[]; teams: Array<{ id: string; name: string; lead?: string; members: string[] }>; problems: Array<{ file: string; message: string }>;
    hotkeys?: Record<string, string> };
type Bridge = { a: string; b: string; last: { from: string; text: string; at: string } | null };

function useRemembered(key: string): [Set<string>, (id: string) => void, (id: string, on: boolean) => void] {
  const [set, setSet] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(key) ?? "[]")); } catch { return new Set(); } });
  const save = (n: Set<string>) => { try { localStorage.setItem(key, JSON.stringify([...n])); } catch {   } };
  const toggle = (id: string) => {
    const n = new Set(set); n.has(id) ? n.delete(id) : n.add(id); setSet(n);
    save(n);
  };
  const put = (id: string, on: boolean) => setSet((cur) => {
    if (cur.has(id) === on) return cur;
    const n = new Set(cur); on ? n.add(id) : n.delete(id); save(n);
    return n;
  });
  return [set, toggle, put];
}

const BOT_ORDER = "myharness-bot-order";
const readBotOrder = (): string[] => { try { return JSON.parse(localStorage.getItem(BOT_ORDER) ?? "[]"); } catch { return []; } };
export function useBotOrder(): { sort: <T>(xs: T[], id: (x: T) => string) => T[]; save: (order: string[]) => void } {
  const [order, setOrder] = useState(readBotOrder);
  useEffect(() => {
    const on = () => setOrder(readBotOrder());
    window.addEventListener(BOT_ORDER, on);
    return () => window.removeEventListener(BOT_ORDER, on);
  }, []);
  const rank = (id: string) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  return {
    sort: (xs, id) => [...xs].sort((a, b) => rank(id(a)) - rank(id(b))),
    save: (next) => { try { localStorage.setItem(BOT_ORDER, JSON.stringify(next)); } catch {   } window.dispatchEvent(new Event(BOT_ORDER)); },
  };
}

const oneLine = (s: string) => asTyped(s).replace(/^\[(from|introduction|routine) [^\]]*\]\n?/, "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();

type Reorder = { dragging?: string; over?: string; start: (id: string) => void; enter: (id: string) => void; drop: (id: string) => void; end: () => void };

function Section(p: { id: string; title: string; closed: Set<string>; toggle: (id: string) => void; actions?: any; children: any; reorder?: Reorder }) {
  const open = !p.closed.has(p.id);
  const r = p.reorder;
  const over = (e: DragEvent) => { if (r?.dragging && e.dataTransfer?.types.includes("text/section")) { e.preventDefault(); r.enter(p.id); } };
  return (
    <div class={`section ${r?.dragging === p.id ? "dragging" : ""} ${r?.over === p.id && r.dragging !== p.id ? "drop-before" : ""}`}
      onDragOver={over} onDrop={(e) => { if (r?.dragging) { e.preventDefault(); r.drop(p.id); } }}>
      <div class="section-title">
        <button class={`section-toggle ${open ? "open" : ""}`} aria-label={p.title} aria-expanded={open} onClick={() => p.toggle(p.id)}>{p.title}<ChevronIcon size={11} /></button>
        <span class="spacer" />{p.actions}
        {r && <span class="grip" draggable title="Drag to reorder" aria-label={`Reorder ${p.title}`}
          onDragStart={(e) => { e.dataTransfer!.setData("text/section", p.id); e.dataTransfer!.effectAllowed = "move"; r.start(p.id); }}
          onDragEnd={r.end}><GripIcon size={14} /></span>}
      </div>
      {open && <div role="region" aria-label={p.title}><div role="group">{p.children}</div></div>}
    </div>
  );
}

const SECTION_ORDER = "myharness-sidebar-order";
let pageOrder: string[] | undefined;
const readSectionOrder = (): string[] => {
  if (pageOrder) return pageOrder;
  try { const v = JSON.parse(localStorage.getItem(SECTION_ORDER) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
};
const writeSectionOrder = (next: string[]) => {
  pageOrder = next;
  try { localStorage.setItem(SECTION_ORDER, JSON.stringify(next)); } catch {   }
  window.dispatchEvent(new Event(SECTION_ORDER));
};
export function useSectionOrder(world: World | undefined): { order: string[]; move: (id: string, target: string, after?: boolean) => void } {
  const [stored, setStored] = useState(readSectionOrder);
  useEffect(() => {
    const on = () => setStored(readSectionOrder());
    window.addEventListener(SECTION_ORDER, on);
    return () => window.removeEventListener(SECTION_ORDER, on);
  }, []);
  const ids = [...(world?.teams ?? []).map((t) => teamSection(t.id)), "bots", "threads"];
  const next = reconcile(stored, ids);
  useEffect(() => { if (world && !sameOrder(next, readSectionOrder())) writeSectionOrder(next); }, [next.join("\n"), !!world]);
  return {
    order: shown(next, ids),
    move: (id, target, after) => { if (world) writeSectionOrder(moveSection(next, id, target, after)); },
  };
}

function BotRow(p: { b: BotSummary; route: Route; lead?: boolean; expanded: boolean; toggle: () => void; filter: string; onMenu: (b: BotSummary, e: MouseEvent, toRead: { ids: string[]; refresh: () => void }) => void }) {
  const { b } = p;
  const current = p.route.v === "bot" && p.route.bot === b.id;
  const [listing, refreshListing] = useSessions(b.id);
  const { ask, node } = useAsk();
  const open = p.expanded || !!(p.filter && current);
  return (
    <div class="bot" role="region" aria-label={`Bot ${b.id}`}><div role="group">
      <div class={`bot-row ${current ? "active" : ""}`} onClick={() => go({ v: "bot", bot: b.id, tab: "chat" })} title={b.description}
        role="treeitem" aria-label={`Bot ${b.id}`} aria-selected={current} aria-level={1} aria-expanded={String(open)} tabIndex={-1} data-nav="bot" data-nav-id={`bot:${b.id}`} data-nav-parent="" data-nav-bot={b.id}>
        <button class={`twisty ${p.expanded ? "open" : ""}`} title={p.expanded ? "Hide sessions" : "Show sessions"} data-nav-toggle onClick={(e) => { e.stopPropagation(); p.toggle(); }}><ChevronIcon size={12} /></button>
        <Mark seed={b.mark_seed} size={32} />
        <div class="bot-text">
          <div class="bot-name"><span class="name">{b.name}</span>{b.problems.length > 0 && <span class="danger" title="Configuration problems">!</span>}</div>
          {p.lead && <div class="lead-badge"><CrownIcon size={12} />Lead</div>}
          {b.last && <div class="bot-preview">{oneLine(b.last.text)}</div>}
        </div>
        <div class="bot-side">
          <span class="when">{ago(b.last?.at)}</span>
          <StateDot state={b.state} />
        </div>
        <div class="hover-actions" onClick={(e) => e.stopPropagation()}>
          <button class="icon-btn" title="New session" onClick={() => void newSession(b.id)}><PlusIcon /></button>
          <button class="icon-btn" title="New folder" onClick={() => void newFolder(b.id, ask, listing?.index.folders ?? [])}><FolderPlusIcon /></button>
          <button class="icon-btn" title={`Actions for ${b.name}`} aria-label={`Actions for ${b.id}`} data-nav-menu onClick={(e) => p.onMenu(b, e as unknown as MouseEvent, { ids: markReadTargets(listing?.sessions), refresh: refreshListing })}>⋯</button>
        </div>
      </div>
      {open && <SessionTree bot={b.id} current={current && p.route.v === "bot" ? p.route.session : undefined} filter={p.filter} />}
      </div>{node}
    </div>
  );
}

function MoveToTeam({ bot, world, onClose }: { bot: string; world?: World; onClose: () => void }) {
  const teams = world?.teams ?? [];
  const b = world?.bots.find((x) => x.id === bot);
  const current = teams.find((t) => t.members.includes(bot))?.id ?? null;
  const leads = teams.find((t) => t.lead === bot);
  const [pick, setPick] = useState<string | null>(current);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const save = async () => {
    setBusy(true);
    try { if (pick !== current) await moveMember(bot, current, pick); onClose(); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <Modal title={`Move ${b?.name ?? bot} to a team`} onClose={onClose}>
      {leads ? (
        <div class="hint">{b?.name ?? bot} leads {leads.name}. To move it, first choose another lead for {leads.name} in the Team map.</div>
      ) : (
        <>
          <div class="hint">A bot belongs to one team. Leave every box clear to keep it in Bots, with no team.</div>
          <div class="team-picks">
            {teams.map((t) => (
              <label class="row team-pick">
                <input type="checkbox" checked={pick === t.id} onChange={(e) => setPick((e.target as HTMLInputElement).checked ? t.id : null)} />
                <span style={{ flex: 1 }}>{t.name}</span><span class="faint">{t.lead ? `lead ${world?.bots.find((x) => x.id === t.lead)?.name ?? t.lead}` : "no lead"}</span>
              </label>
            ))}
            {teams.length === 0 && <div class="hint">There are no teams yet. Create one in the Team map.</div>}
          </div>
          {err && <div class="problems">{err}</div>}
        </>
      )}
      <div class="row"><span class="spacer" /><button class="btn" onClick={onClose}>{leads ? "Close" : "Cancel"}</button>{!leads && <button class="btn primary" disabled={busy || pick === current} onClick={save}>Move</button>}</div>
    </Modal>
  );
}

export function Sidebar({ world, route, onSettings }: { world?: World; route: Route; onSettings: () => void }) {
  const { ask, node } = useAsk();
  const [closed, toggleSection, putClosed] = useRemembered("myharness-sidebar-closed");
  const [expanded, toggleBot] = useRemembered("myharness-sidebar-expanded");
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState<{ items: Array<[string, () => void] | null>; x: number; y: number }>();
  const activity = useActivity();
  const [recentOpen, setRecentOpen] = useState(false);
  const [activitySeen, acknowledgeActivity] = useActivitySeen(activity.items[0]?.ts, activity.ready);
  const [activitySince, setActivitySince] = useState(activitySeen);
  const recentPosition = useRef<ActivityPosition>({});
  const recentOpener = useRef<Element | null>(null);
  const openRecent = useRef<(opener: Element | null) => void>(() => {});
  openRecent.current = (opener) => {
    if (recentOpen) return;
    recentOpener.current = opener;
    setActivitySince(activitySeen);
    acknowledgeActivity();
    setRecentOpen(true);
    activity.refresh();
  };
  const closeRecent = () => { acknowledgeActivity(); setRecentOpen(false); };
  const [activeOpen, setActiveOpen] = useState(false);
  const [activeAsk, setActiveAsk] = useState(0);
  const activeOpener = useRef<Element | null>(null);
  const activeKeyboard = useRef(false);
  const closeActive = () => { activeKeyboard.current = false; setActiveOpen(false); };
  const activeBtn = useRef<HTMLButtonElement>(null);
  const activePop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!activeOpen) return;
    const close = (e: MouseEvent) => { const t = e.target as Node; if (!activeBtn.current?.contains(t) && !activePop.current?.contains(t)) closeActive(); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [activeOpen]);
  const [moving, setMoving] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<string>();
  const tree = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const searching = !!q.trim();
  const landing = useRef(false);
  const now = useRef(route);
  now.current = route;
  const leaveSearch = () => {
    setQ("");
    if (searching) landing.current = true;
    else if (tree.current) landOnList(tree.current, openRowId(now.current));
  };
  useEffect(() => {
    if (searching || !landing.current) return;
    landing.current = false;
    if (tree.current) landOnList(tree.current, openRowId(now.current));
  }, [searching]);
  useEffect(() => {
    const el = tree.current;
    if (!el) return;
    syncTabStops(el);
    const rows = new MutationObserver(() => afterRender(el));
    rows.observe(el, { childList: true, subtree: true });
    const ended = onMenuClosed((how, opener) => menuEnded(how, opener, el));
    return () => { rows.disconnect(); ended(); };
  }, []);
  const tools = useRef<HTMLDivElement>(null);
  const [toolsAsk, setToolsAsk] = useState(0);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (appShortcut(e, "3")) { e.preventDefault(); if (tree.current) focusRemembered(tree.current); }
      else if (appShortcut(e, "6")) {
        e.preventDefault();
        if (!activeKeyboard.current) activeOpener.current = document.activeElement;
        activeKeyboard.current = true;
        setActiveOpen(true); setActiveAsk((n) => n + 1);
      }
      else if (appShortcut(e, "/")) { e.preventDefault(); openRecent.current(document.activeElement); }
      else if (appShortcut(e, "p")) { e.preventDefault(); search.current?.focus(); }
      else if (appShortcut(e, "n")) {
        const target = rowTarget(rowOf(e.target));
        if (target) { e.preventDefault(); if (!e.repeat) void newSessionAt(target); }
      }
      else if (appShortcut(e, ".")) { e.preventDefault(); startChoosing(); putClosed("tools", false); setToolsAsk((n) => n + 1); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  useEffect(() => { if (toolsAsk && tools.current) focusItem(tools.current); }, [toolsAsk]);
  const returnTo = useRef<ReturnTarget>();
  returnTo.current = trackReturn(returnTo.current, route);
  useEffect(() => {
    let overlay = false;
    const capture = () => { overlay = !!document.querySelector(OVERLAY); };
    const k = (e: KeyboardEvent) => {
      if (overlay || !plainEscape(e) || !isToolPage(now.current) || isTyping(e.target as Element | null)) return;
      const back = returnRoute(returnTo.current);
      if (!back) return;
      e.preventDefault();
      putClosed("tools", true);
      go(back);
    };
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", k);
    return () => { window.removeEventListener("keydown", capture, true); window.removeEventListener("keydown", k); };
  }, []);
  const [bridges] = useLive(() => api<Bridge[]>("GET", "/bridges"), [], (e) => e.type === "files_changed" || e.type === "bridge_message");

  const bots = new Map((world?.bots ?? []).map((b) => [b.id, b]));
  const name = (id: string) => bots.get(id)?.name ?? id;
  const inTeam = new Set((world?.teams ?? []).flatMap((t) => t.lead ? [t.lead, ...t.members] : t.members));
  const botOrder = useBotOrder();
  const loose = botOrder.sort((world?.bots ?? []).filter((b) => !inTeam.has(b.id)), (b) => b.id);
  const active = (world?.bots ?? []).flatMap((b) => b.active.map((state) => ({ b, state })));
  const { order, move } = useSectionOrder(world);
  const reorder: Reorder = {
    dragging, over,
    start: setDragging, enter: setOver,
    end: () => { setDragging(undefined); setOver(undefined); },
    drop: (target) => {
      if (dragging) move(dragging, target);
      setDragging(undefined); setOver(undefined);
    },
  };

  useEffect(() => { if (route.v === "bot" && route.session && !expanded.has(route.bot)) toggleBot(route.bot); }, [route.v === "bot" ? route.bot : ""]);

  const newBot = async () => {
    const v = await ask("New bot", [
      { key: "id", label: "Id", hint: "lowercase letters, digits and hyphens; also the directory name" },
      { key: "name", label: "Name" },
      { key: "description", label: "Description", hint: "One sentence. Leads see this line." },
    ]);
    if (!v?.id) return;
    const toml = `name = ${JSON.stringify(v.name || v.id)}\ndescription = ${JSON.stringify(v.description || "")}\n`;
    await api("POST", "/bots", { id: v.id, toml });
    go({ v: "bot", bot: v.id, tab: "config" });
  };
  const connect = async () => {
    const v = await ask("Connect two bots", [{ key: "a", label: "First bot id" }, { key: "b", label: "Second bot id" }, { key: "note", label: "Why", hint: "Recorded in link.toml" }]);
    if (!v?.a || !v?.b) return;
    await api("POST", "/bridges", v);
    go({ v: "bridges", pair: [v.a, v.b].sort().join("--") });
  };
  const at = (e: MouseEvent) => ({ x: Math.min(e.clientX, window.innerWidth - 220), y: e.clientY + 6 });
  const plusMenu = (e: MouseEvent) => setMenu({ ...at(e), items: [
    route.v === "bot" ? [`New session with ${name(route.bot)}`, () => void newSession(route.bot)] : null,
    ["New bot…", () => void newBot()],
    ["New team…", () => go({ v: "teams" })],
    ["Connect two bots…", () => void connect()],
  ] });
  const botMenu = (b: BotSummary, e: MouseEvent, toRead: { ids: string[]; refresh: () => void }) => setMenu({ ...at(e), items: [
    ["New session", () => void newSession(b.id)],
    markReadItem(b.id, toRead),
    ["Edit configuration", () => go({ v: "bot", bot: b.id, tab: "config" })],
    ["Routines", () => go({ v: "bot", bot: b.id, tab: "routines" })],
    ["Skills & notes", () => go({ v: "bot", bot: b.id, tab: "files" })],
    ["Move to team…", () => setMoving(b.id)],
    (window as any).myharness?.openVmPath ? ["Open in VS Code", () => void (window as any).myharness.openVmPath(`bots/${b.id}`).catch(() => {})] : null,
    (window as any).myharness?.copyVmPath ? ["Copy path", () => void (window as any).myharness.copyVmPath(`bots/${b.id}`).catch(() => {})] : null,
    ["Copy bot id", () => void navigator.clipboard.writeText(b.id)],
  ] });
  const row = (b: BotSummary | undefined, lead?: boolean) => b && (
    <BotRow key={b.id} b={b} route={route} lead={lead} expanded={expanded.has(b.id)} toggle={() => toggleBot(b.id)} filter="" onMenu={botMenu} />
  );
  const toolLink = (label: string, r: Route) => (
    <button class={`nav-item ${route.v === r.v ? "active" : ""}`} data-tool onClick={() => { stopChoosing(); go(r); focusToolPage(r); }}><span class="name">{label}</span></button>
  );

  return (
    <aside class="sidebar">
      <div class="top-bar">
        <span class="spacer" />
        <button ref={activeBtn} class={`icon-btn ${active.some((a) => a.state.kind === "working") ? "lit" : ""}`} title="Active sessions" aria-expanded={activeOpen} onClick={() => { if (activeOpen) closeActive(); else { activeOpener.current = document.activeElement; setActiveAsk(0); setActiveOpen(true); } }}><ActivityIcon size={18} /></button>
        <button class="icon-btn recent-activity-btn" title="Recent activity (⌘/)" aria-label="Recent activity" onClick={(e) => openRecent.current(e.currentTarget)}><ExchangeIcon size={18} />
          {!recentOpen && activitySeen !== undefined && activity.items.some((message) => Date.parse(message.ts) > Date.parse(activitySeen)) && <span class="ra-badge" aria-label="New activity" />}</button>
        <button class="icon-btn" title="New" onClick={(e) => plusMenu(e as unknown as MouseEvent)}><PlusIcon size={18} /></button>
      </div>
      {recentOpen && <RecentActivity position={recentPosition} feed={activity} world={world} since={activitySince ?? activitySeen} opener={recentOpener.current} onClose={closeRecent} />}
      {activeOpen && <ActiveSessions items={active} keyboardAsk={activeAsk} suspended={recentOpen} opener={activeOpener} box={activePop} onClose={closeActive} />}
      <label class="side-search"><SearchIcon size={14} /><input ref={search} type="search" aria-label="Search bots and threads" placeholder="Search" maxLength={500} value={q}
        onInput={(e) => setQ((e.target as HTMLInputElement).value)} onKeyDown={(e) => {
          if (searchEscape(e)) { e.preventDefault(); leaveSearch(); return; }
          if (tree.current) searchKey(e, tree.current, searching);
        }} /></label>

      <div class="scroll safe-list" ref={tree} role="tree" aria-label={searching ? "Search results" : "Bots and threads"}
        onKeyDown={(e) => { if (tree.current) treeKey(e, tree.current, search.current, searching, leaveSearch, world?.hotkeys); }}
        onPointerDown={() => { if (tree.current) pointerDown(tree.current); }}
        onFocusIn={(e) => { if (tree.current) rememberRow(tree.current, e.target); }}
        onFocusOut={(e) => releaseRow(e as unknown as FocusEvent)}>
        {searching ? <SidebarSearch key={q.trim()} query={q.trim()} world={world} route={route} /> : order.map((id) => {
          if (id === "threads") return (
            <Section id="threads" title="Bot threads" closed={closed} toggle={toggleSection} reorder={reorder}
              actions={<button class="icon-btn" title="Connect two bots" onClick={connect}><PlusIcon size={14} /></button>}>
              {(bridges ?? []).map((l) => {
                const pair = `${l.a}--${l.b}`;
                return (
                  <div key={pair} class={`bot-row thread ${route.v === "bridges" && route.pair === pair ? "active" : ""}`} onClick={() => go({ v: "bridges", pair })}
                    role="button" aria-label={`Thread ${l.a} and ${l.b}`} aria-level={1} tabIndex={-1} data-nav="bridge" data-nav-id={`bridge:${pair}`} data-nav-parent="">
                    <span class="pair"><Mark seed={bots.get(l.a)?.mark_seed ?? l.a} size={24} /><Mark seed={bots.get(l.b)?.mark_seed ?? l.b} size={24} /></span>
                    <div class="bot-text">
                      <div class="bot-name"><span class="name">{name(l.a)} ⇄ {name(l.b)}</span></div>
                      {l.last && <div class="bot-preview">{name(l.last.from)}: {oneLine(l.last.text)}</div>}
                    </div>
                    <div class="bot-side"><span class="when">{ago(l.last?.at)}</span></div>
                  </div>
                );
              })}
              {bridges && bridges.length === 0 && <div class="hint side-hint">No bot threads yet. The first message between two bots starts one, or use + above to connect two bots.</div>}
            </Section>
          );
          if (id === "bots") return (
            <Section id="bots" title="Bots" closed={closed} toggle={toggleSection} reorder={reorder}
              actions={<button class="icon-btn" title="New bot" onClick={newBot}><PlusIcon size={14} /></button>}>
              {loose.map((b) => row(b))}
              {world && world.bots.length === 0 && <div class="hint side-hint">No bots yet.</div>}
              {world && world.bots.length > 0 && loose.length === 0 && <div class="hint side-hint">Every bot is in a team. A bot in no team appears here.</div>}
            </Section>
          );
          const t = (world?.teams ?? []).find((x) => `team:${x.id}` === id);
          return t && (
            <Section id={id} title={t.name} closed={closed} toggle={toggleSection} reorder={reorder}>
              {t.lead && row(bots.get(t.lead), true)}
              {botOrder.sort(t.members, (m) => m).map((m) => row(bots.get(m)))}
            </Section>
          );
        })}
      </div>

      <div class="footer" ref={tools} onKeyDown={(e) => { if (tools.current) menuKey(e, tools.current, () => putClosed("tools", true)); }}
        onFocusOut={(e) => menuFocusOut(e as unknown as FocusEvent)}>
        <Section id="tools" title="Tools" closed={closed} toggle={toggleSection} actions={<ToolsIcon size={14} />}>
          {toolLink("Team map", { v: "teams" })}
          {toolLink("Tasks", { v: "tasks" })}
          {toolLink("Routines", { v: "routines" })}
          {toolLink("Skills & MCP", { v: "library" })}
          {toolLink("Changes", { v: "changes" })}
        </Section>
        <button class="nav-item settings" onClick={onSettings}><GearIcon size={18} /><span class="name">Settings</span></button>
      </div>
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(undefined)} />}
      {moving && <MoveToTeam bot={moving} world={world} onClose={() => setMoving(undefined)} />}
      {node}
    </aside>
  );
}
