import { scopedIO, scopedIOAsync } from "../../shared/src/scoped-io.ts";
import { compactCommand } from "../../shared/src/compaction.ts";

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, lstatSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { homedir, hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { isLoopbackListen, isValidTz, loadAll, validateText } from "../../shared/src/config.ts";
import { ensureRepo, changesLog, changeFiles, changesShow, revert } from "../../shared/src/git.ts";
import { DAEMON_OWNED, layout } from "../../shared/src/home.ts";
import { markData, markSvg } from "../../shared/src/mark.ts";
import { assemblePrompt, findSkills, promptInput, renderPrompt, skillPaths } from "../../shared/src/prompt.ts";
import { RpcClient } from "../../shared/src/rpc.ts";
import { rosterOf, leadsOf } from "../../shared/src/roster.ts";
import { DEFAULT_TITLE, nowIso, SessionStore, writeJson, type SessionMeta } from "../../shared/src/sessions.ts";
import { CLAUDE_CODE_PREFIX, engineFor, sessionEngine } from "../../shared/src/engine.ts";
import { CLAUDE_CODE_MODELS } from "../../shared/src/engines/claude-code.ts";
import { transcriptEngine } from "../../shared/src/engines/index.ts";
import { ClientFiles } from "../../shared/src/client-files.ts";
import { ensureOwnerToken, presented, sameSecret } from "../../shared/src/owner-token.ts";
import { History, summary, touchedPathOf } from "./history.ts";
import { HttpError, Router, send, sse, type Req } from "./http.ts";
import { Incidents } from "./incidents.ts";
import { botState, sessionState, transcriptState, type State } from "./states.ts";
import { Procs, type TurnTrigger } from "./procs.ts";
import { Scheduler } from "./scheduler.ts";
import { Switchboard } from "./switchboard.ts";
import { World } from "./world.ts";
import { ThreadSearch } from "./thread-search.ts";
import { editTask, listTasks } from "./tasks.ts";
import { formatInZone, loadRoutines, nextRuns } from "../../shared/src/routines.ts";

import { openVmPath } from "./vscode-open.ts";
import { VM_USER_HOME } from "../../shared/src/constants.ts";
import { vmPath } from "../../shared/src/vm-path.ts";

const TOUCHED_GRACE_MS = 2500;

export type DaemonOptions = { home: string; port?: number; quiet?: boolean; noScheduler?: boolean };

export class Daemon {
  readonly world: World;
  readonly procs: Procs;
  readonly history: History;
  readonly switchboard: Switchboard;
  readonly scheduler: Scheduler;
  readonly incidents: Incidents;
  private turnTrouble = new Map<string, { error?: string; exited?: string }>();
  private stopping = false;
  private heldTouched = new Map<string, { paths: Set<string>; timer?: NodeJS.Timeout }>();
  readonly router = new Router();
  server?: Server;
  url = "";
  private viewers = new Map<string, Set<(e: unknown) => void>>();
  private listeners = new Set<(e: unknown) => void>();
  private opts: DaemonOptions;
  private modelCache?: { at: number; models: unknown[] };
  private threadSearch: ThreadSearch;
  private ownerToken = "";

  constructor(opts: DaemonOptions) {
    this.opts = opts;
    this.threadSearch = new ThreadSearch(opts.home);
    ensureRepo(opts.home);
    this.world = new World(opts.home);
    this.procs = new Procs(this.world);
    this.history = new History(opts.home, () => this.heldTouchedPaths());
    this.switchboard = new Switchboard(this);
    this.scheduler = new Scheduler(this);
    this.incidents = new Incidents({
      home: this.opts.home,
      teams: () => this.world.teams,
      messages: (bot, meta) => transcriptEngine(meta, this.world.bot(bot)).messages(new SessionStore(this.opts.home, bot), meta),
      deliver: (bot, sid, text, from) => this.procs.deliver(bot, sid, { text, from }),
      changed: (bot, sid) => this.broadcast({ type: "session_updated", bot, session: sid }),
    });
    this.procs.onEvent = (bot, sid, e) => this.onPiEvent(bot, sid, e);
    this.procs.onSettled = (bot, sid, trigger) => this.onSettled(bot, sid, trigger);
    this.procs.onContinued = (bot, from, to) => {
      this.broadcast({ type: "session_created", bot, session: to });
      this.broadcast({ type: "session_updated", bot, session: from });
    };
    this.procs.hasViewers = (bot, sid) => (this.viewers.get(`${bot}/${sid}`)?.size ?? 0) > 0;
    this.history.onChange = (paths) => {
      if (paths.some((p) => p.endsWith(".toml") || p.endsWith(".md") || /^bots(?:\/[^/]+)?$/.test(p))) void scopedIOAsync({ path: this.opts.home, operation: "reload config" }, () => this.reloadConfig());
      this.broadcast({ type: "files_changed", paths });
    };
    this.history.onWatchLimit = (why) => console.error(`[history] the file watcher cannot cover every directory (${why}); changes made outside the API are committed by the once-a-minute sweep instead`);
    this.routes();
  }

  reloadConfig(): Promise<void> {
    this.world.reload();
    return this.procs.syncLaunch();
  }

  async start(): Promise<string> {
    if (!isLoopbackListen(this.world.config.listen)) throw new Error(`"listen" must be a loopback address, got "${this.world.config.listen}"`);
    const [host, portText] = splitListen(this.world.config.listen);
    const port = this.opts.port ?? Number(portText);
    this.ownerToken = ensureOwnerToken(this.opts.home);
    this.server = createServer((req, res) => void this.handleMain(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, host, resolve);
    });
    const addr = this.server.address() as { port: number };
    this.url = `http://${host.includes(":") ? `[${host}]` : host}:${addr.port}`;
    this.world.url = this.url;
    const L = layout(this.opts.home);
    mkdirSync(L.log, { recursive: true });
    writeFileSync(join(L.log, "daemon.json"), JSON.stringify({ pid: process.pid, url: this.url, started: nowIso() }) + "\n");
    for (const bot of this.world.botIds) new SessionStore(this.opts.home, bot).adoptOrphans();
    this.history.start();
    if (!this.opts.quiet) console.log(`[history] watching ${this.history.watched} directories of ${this.opts.home}`);
    void this.switchboard.replay();
    for (const bot of this.world.botIds) void this.procs.pumpBot(bot);
    if (!this.opts.noScheduler) this.scheduler.start();
    return this.url;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const rec of this.heldTouched.values()) if (rec.timer) clearTimeout(rec.timer);
    this.heldTouched.clear();
    this.scheduler.stop();
    this.history.stop();
    await this.threadSearch.stop();
    await this.procs.shutdown();
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
    rmSync(join(layout(this.opts.home).log, "daemon.json"), { force: true });
  }

  broadcast(event: unknown): void {
    for (const l of this.listeners) l(event);
  }

  private onPiEvent(bot: string, sid: string, e: { type: string; [k: string]: any }): void {
    if (e.type === "tool_execution_start" || e.type === "tool_execution_update") this.noteTouchedTool(bot, sid, e);
    else if (e.type === "agent_start") this.renewHeldTouched(bot, sid);
    else if (e.type === "myharness_process_exit") this.settleHeldTouched(bot, sid);
    const key = `${bot}/${sid}`;
    if (e.type === "myharness_error" && e.notice && !this.opts.quiet) console.log(`[launch ${key}] ${e.error}`);
    if (e.type === "agent_start") {
      this.turnTrouble.delete(key);
      const store = new SessionStore(this.opts.home, bot);
      const meta = store.get(sid);
      if (meta) {
        this.stateCache.delete(key);
        store.update(sid, { last_turn: nowIso(new Date(), true), ...(meta.archived ? { archived: false } : {}), ...(meta.failed ? { failed: null } : {}), ...(meta.marked_idle ? { marked_idle: null } : {}) });
        if (meta.archived) this.broadcast({ type: "session_updated", bot, session: sid });
      }
    }
    else if (e.type === "myharness_error" && !e.notice && this.procs.isRunning(bot, sid)) this.turnTrouble.set(key, { ...this.turnTrouble.get(key), error: e.error });
    else if (e.type === "myharness_process_exit") this.turnTrouble.set(key, { ...this.turnTrouble.get(key), exited: String(e.stderr ?? "").trim().split("\n").at(-1) || "no output" });
    const viewers = this.viewers.get(`${bot}/${sid}`);
    if (viewers) for (const v of viewers) v(e);
    if (e.type === "agent_start" || e.type === "agent_settled" || e.type === "compaction_start" || e.type === "compaction_end" || e.type === "myharness_process_exit" || e.type === "myharness_error") {
      this.broadcast({ type: "session_state", bot, session: sid, running: this.procs.isRunning(bot, sid), compacting: this.procs.isCompacting(bot, sid), live: !!this.procs.get(bot, sid), event: e.type, error: e.error });
    }
  }

  private onSettled(bot: string, sid: string, trigger?: TurnTrigger): void {
    this.settleHeldTouched(bot, sid);
    this.stateCache.delete(`${bot}/${sid}`);
    scopedIO({ bot, session: sid, path: new SessionStore(this.opts.home, bot).dir, operation: "settled session metadata" }, () => {
      const store = new SessionStore(this.opts.home, bot);
      const meta = store.get(sid);
      this.judgeTurn(bot, sid, meta);
      if (meta) {
        const unread = !meta.routine && !this.procs.hasViewers(bot, sid);
        const next = store.update(sid, { last_turn: nowIso(new Date(), true), unread: unread || meta.unread });
        if (unread) this.notify(bot, next);
      }
      const next = store.get(sid);
      const state = next && this.stateOf(bot, next);
      const lead = this.world.teams.some((team) => team.lead === bot);
      const person = trigger?.person === true;
      this.broadcast({ type: "session_state", bot, session: sid, running: false, compacting: this.procs.isCompacting(bot, sid), live: !!this.procs.get(bot, sid), event: "agent_settled",
        transition: state ? { from: "working", to: state.kind } : undefined,
        completionSound: !!next && !next.routine && state?.kind === "unread" && (lead || person) });
    });
    scopedIO({ bot, session: sid, path: new SessionStore(this.opts.home, bot).dir, operation: "settled routine" }, () => this.scheduler.settled(bot, sid));
    void this.procs.pumpBot(bot);
    this.history.schedule();
  }

  private stateCache = new Map<string, { sig: string; t: ReturnType<typeof transcriptState> }>();

  private noteTouchedTool(bot: string, sid: string, e: { type: string; [k: string]: any }): void {
    const raw = touchedPathOf(e.toolName, e.args);
    if (!raw) return;
    const cwd = this.world.bot(bot)?.cwd;
    if (!cwd) return;
    const abs = resolve(cwd, raw.replace(/^@/, "").replace(/^~(?=\/)/, homedir()));
    const rel = relative(this.opts.home, abs);
    if (!rel || rel.startsWith("..")) return;
    const rec = this.heldTouched.get(`${bot}/${sid}`) ?? { paths: new Set<string>() };
    this.renewHeldTouched(bot, sid, rec);
    this.heldTouched.set(`${bot}/${sid}`, rec);
    rec.paths.add(rel);
  }

  private renewHeldTouched(bot: string, sid: string, rec = this.heldTouched.get(`${bot}/${sid}`)): void {
    if (rec?.timer) { clearTimeout(rec.timer); rec.timer = undefined; }
  }

  private settleHeldTouched(bot: string, sid: string): void {
    const key = `${bot}/${sid}`;
    const rec = this.heldTouched.get(key);
    if (!rec || !rec.paths.size) return;
    if (rec.timer) clearTimeout(rec.timer);
    rec.timer = setTimeout(() => this.expireHeldTouched(key), TOUCHED_GRACE_MS);
    rec.timer.unref();
  }

  private releaseHeldTouched(bot: string, sid: string): void {
    const rec = this.heldTouched.get(`${bot}/${sid}`);
    if (!rec) return;
    if (rec.timer) clearTimeout(rec.timer);
    this.heldTouched.delete(`${bot}/${sid}`);
  }

  private expireHeldTouched(key: string): void {
    const rec = this.heldTouched.get(key);
    if (!rec) return;
    rec.timer = undefined;
    this.heldTouched.delete(key);
    this.history.schedule();
  }

  private heldTouchedPaths(): Set<string> {
    const out = new Set<string>();
    for (const { paths } of this.heldTouched.values()) for (const p of paths) out.add(p);
    return out;
  }

  stateOf(bot: string, meta: SessionMeta): State {
    const key = `${bot}/${meta.id}`;
    return sessionState(meta, {
      running: this.procs.isRunning(bot, meta.id),
      queued: this.procs.busyPending(bot, meta.id).length > 0,
      transcript: () => {
        const sig = `${meta.last_turn}|${meta.file}|${meta.engine}`;
        const hit = this.stateCache.get(key);
        if (hit?.sig === sig) return hit.t;
        let t: ReturnType<typeof transcriptState> = {};
        try { t = transcriptState(meta, transcriptEngine(meta, this.world.bot(bot)).messages(new SessionStore(this.opts.home, bot), meta)); } catch {   }
        this.stateCache.set(key, { sig, t });
        return t;
      },
    });
  }

  private judgeTurn(bot: string, sid: string, meta?: SessionMeta): void {
    const key = `${bot}/${sid}`;
    const trouble = this.turnTrouble.get(key);
    this.turnTrouble.delete(key);
    if (!meta || this.stopping) return;
    let kind: "failed" | "crashed" | undefined;
    let detail: string | undefined;
    if (trouble?.exited) { kind = "crashed"; detail = trouble.exited; }
    else if (trouble?.error) { kind = "failed"; detail = trouble.error; }
    else {
      const last = transcriptEngine(meta, this.world.bot(bot)).messages(new SessionStore(this.opts.home, bot), meta).at(-1);
      if (last?.role === "assistant" && last.error) { kind = "failed"; detail = last.error; }
    }
    if (kind) void this.incidents.raise({ bot, session: sid, kind, detail });
  }

  private notify(bot: string, meta: SessionMeta): void {
    this.broadcast({ type: "unread", bot, session: meta.id, title: meta.title });
    const cmd = this.world.config.notify;
    if (!cmd?.length) return;
    const clean = (s: string) => [...s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")].slice(0, 200).join("");
    const text = transcriptEngine(meta, this.world.bot(bot)).messages(this.store(bot), meta).filter((m) => m.role === "assistant" && m.text).at(-1)?.text ?? "";
    const values: Record<string, string> = { bot, session: meta.id, title: meta.title, text };
    const sub = (s: string) => clean(s.replace(/\{(bot|session|title|text)\}/g, (_, key) => values[key]));
    const failed = (err: unknown) => console.error(`[notify ${bot}/${meta.id}] ${err instanceof Error ? err.message : String(err)}`);
    try {
      const child = spawn(cmd[0], cmd.slice(1).map(sub), { detached: true, stdio: "ignore" });
      child.on("error", failed);
      child.unref();
    } catch (err) { failed(err); }
  }

  async models(): Promise<unknown[]> {
    if (this.modelCache && Date.now() - this.modelCache.at < 300000) return this.modelCache.models;
    const [cmd, ...pre] = this.world.config.pi;
    const rpc = new RpcClient({
      command: cmd,
      args: [...pre, "--mode", "rpc", "--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve"],
      cwd: this.opts.home, env: process.env,
    });
    try {
      const data = await rpc.call({ type: "get_available_models" }, 60000);
      const models = [
        ...CLAUDE_CODE_MODELS.map((m) => ({ id: `${CLAUDE_CODE_PREFIX}${m.id}`, name: m.name, provider: "claude-code", reasoning: true, contextWindow: undefined })),
        ...(data?.models ?? []).map((m: any) => ({
          id: `${m.provider}/${m.id}`, name: m.name ?? m.id, provider: m.provider, reasoning: !!m.reasoning, contextWindow: m.contextWindow,
        })),
      ];
      this.modelCache = { at: Date.now(), models };
      return models;
    } finally {
      await rpc.close();
    }
  }

  store(bot: string): SessionStore {
    if (!this.world.botIds.includes(bot) && !this.world.bot(bot)) throw new HttpError(404, `no bot "${bot}"`);
    return new SessionStore(this.opts.home, bot);
  }

  session(bot: string, ref: string): SessionMeta {
    const meta = this.store(bot).resolve(ref);
    if (!meta) throw new HttpError(404, `no session "${ref}" for ${bot}`);
    return meta;
  }

  sessionView(bot: string, meta: SessionMeta) {
    const cfg = this.world.bot(bot);
    const engine = transcriptEngine(meta, cfg);
    const want = engineFor(cfg?.model);
    const continuedIn = meta.continued_as ? this.store(bot).latestOf(meta.id) : undefined;
    const retired = meta.continued_as
      ? continuedIn ? `This conversation continued in "${continuedIn.title}" (${continuedIn.id.slice(0, 8)}). Open that session to carry on.` : this.store(bot).retiredReason(meta)
      : undefined;
    return {
      session: meta,
      continuedIn: continuedIn?.id,
      running: this.procs.isRunning(bot, meta.id),
      compacting: this.procs.isCompacting(bot, meta.id),
      live: !!this.procs.get(bot, meta.id),
      pending: this.procs.busyPending(bot, meta.id),
      outbound: this.procs.outbox.read(bot, meta.id).items,
      incoming: this.procs.incoming.read(bot, meta.id),
      attached: this.procs.isAttached(bot, meta.id),
      messages: engine.messages(this.store(bot), meta),
      links: this.switchboard.bridges.of(bot, meta.id),
      readOnly: retired ?? (sessionEngine(meta) && sessionEngine(meta) !== want ? `This session ran on ${engine.id === "pi" ? "the API route (Pi)" : "the subscription route (Claude Code)"}. Start a new session to continue with ${cfg?.model}.` : undefined),
    };
  }

  async say(bot: string, ref: string, text: string, images?: unknown[]): Promise<SessionMeta> {
    if (!text?.trim() && !images?.length) throw new HttpError(400, "text is required");
    const store = this.store(bot);
    let meta = this.session(bot, ref);
    if (meta.continued_as && !store.latestOf(meta.id)) throw new HttpError(409, store.retiredReason(meta));
    const patch: Partial<SessionMeta> = { unread: false };
    if (meta.title === DEFAULT_TITLE && text.trim()) patch.title = titleFrom(text);
    meta = store.update(meta.id, patch);
    if (patch.title) void this.procs.get(bot, meta.id)?.agent.setName(patch.title);
    const r = await this.procs.deliver(bot, meta.id, { text, images });
    if (r.error) void this.incidents.raise({ bot, session: r.session, kind: "could-not-start", detail: r.error });
    return r.session === meta.id ? meta : store.get(r.session)!;
  }

  private async handleMain(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let path = "/";
    try { path = new URL(req.url ?? "/", "http://localhost").pathname.replace(/\/+$/, "") || "/"; } catch {   }
    const token = presented(req.headers.authorization);
    const ok = BOT_ROUTES.has(path) ? !!this.procs.byToken(token) : !!token && sameSecret(token, this.ownerToken);
    if (!ok) {
      res.setHeader("www-authenticate", "Bearer");
      return send(res, 401, { error: BOT_ROUTES.has(path) ? "unknown bot token" : "unauthorized: this request needs the owner token" });
    }
    await this.router.handle(req, res);
  }

  private bearer(req: Req): { bot: string; sid: string } {
    const token = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const who = this.procs.byToken(token);
    if (!who) throw new HttpError(401, "unknown bot token");
    return who;
  }

  private filePath(rel: string): { abs: string; rel: string } {
    const clean = normalize(rel).replace(/^\/+/, "");
    const forms = [clean.normalize("NFKC").toLowerCase()];
    const canonical = this.canonicalRel(join(this.opts.home, clean));
    if (clean === ".." || clean.startsWith("../") || canonical === undefined) throw new HttpError(400, `${rel}: path outside ~/.myharness-home`);
    forms.push(canonical.normalize("NFKC").toLowerCase());
    if (forms.some((f) => f.split(/[\\/]/).includes(".git"))) throw new HttpError(400, `${rel}: path outside ~/.myharness-home`);
    if (forms.some((f) => DAEMON_OWNED.some((re) => re.test(f)))) throw new HttpError(400, `${rel}: that path belongs to the daemon`);
    return { abs: join(this.opts.home, clean), rel: clean };
  }

  private canonicalRel(abs: string): string | undefined {
    try {
      let existing = abs, rest = "";
      while (!(() => {try{lstatSync(existing);return true;}catch{return false;}})() && dirname(existing) !== existing) { rest = join(basename(existing), rest); existing = dirname(existing); }
      const out = relative(realpathSync.native(this.opts.home), join(realpathSync.native(existing), rest));
      return out === ".." || out.startsWith("../") || isAbsolute(out) ? undefined : out;
    } catch { return undefined; }
  }

  private routes(): void {
    const r = this.router;
    const home = this.opts.home;

    r.on("GET", "/health", () => ({ ok: true, pid: process.pid, home, url: this.url }));

    r.on("GET", "/events", (req) => {
      const write = sse(req.res, () => this.listeners.delete(listener));
      const listener = write;
      this.listeners.add(listener);
    });

    r.on("GET", "/bots", () => ({
      problems: this.world.problems,
      teams: this.world.teams,
      hotkeys: this.world.config.bot_hotkeys,
      bots: this.world.allBots().map((b) => {
        const store = new SessionStore(home, b.id);
        const sessions = store.list();
        const recent = sessions.find((s) => !s.archived && s.last_turn);
        const msg = recent ? transcriptEngine(recent, b).lastMessage(store, recent) : null;
        const states = sessions.filter((s) => !s.archived).map((s) => ({ ...this.stateOf(b.id, s), session: s.id }));
        return {
          id: b.id, name: b.name, description: b.description, mark_seed: b.mark_seed, model: b.model ?? null, thinking: b.thinking ?? null,
          mark: markData(b.mark_seed),
          roster: rosterOf(b.id, this.world.teams), leads: leadsOf(b.id, this.world.teams),
          live: this.procs.liveOf(b.id).map((l) => ({ session: l.sid, running: l.running })),
          unread: sessions.filter((s) => s.unread).length,
          state: botState(states),
          active: states.filter((s) => s.kind === "working" || s.kind === "waiting" || s.kind === "attention"),
          last: msg && recent ? { session: recent.id, role: msg.role, text: msg.text.slice(0, 200), at: msg.at ?? recent.last_turn } : null,
          problems: this.world.problemsOf(b.id),
        };
      }),
    }));

    r.on("GET", "/threads/search", (req) => {
      const query = req.query.get("q") ?? "";
      const offset = Number(req.query.get("offset") ?? 0);
      if (query.length > 500) throw new HttpError(400, "Search query is too long (maximum 500 characters)");
      if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, "Invalid search offset");
      if (!query.trim()) return { threads: [], total: 0, offset: 0, unreadable: 0 };
      return this.threadSearch.search(this.world.allBots(), query, offset);
    });

    r.on("POST", "/bots", (req) => {
      const id = String(req.body?.id ?? "");
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new HttpError(400, "invalid bot id");
      const dir = layout(home).bot(id);
      try { mkdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new HttpError(409, `bot ${id} already exists`); throw error; }
      try { writeFileSync(join(dir, "bot.toml"), String(req.body?.toml ?? ""), { flag: "wx" }); writeFileSync(join(dir,"SYSTEM.md"), "", { flag: "wx" }); }
      catch(error) { rmSync(dir,{recursive:true,force:true}); throw error; }
      this.world.reload(); this.history.commit([`bots/${id}`], { kind: "user" }, `new bot ${id}`);
      this.broadcast({ type: "files_changed", paths: [`bots/${id}`] }); return { id };
    });

    r.on("GET", "/bots/:id", (req) => {
      const id = req.params.id;
      const b = this.world.bot(id);
      if (!b) throw new HttpError(404, `no bot "${id}"`);
      const L = layout(home);
      const store = new SessionStore(home, id);
      return {
        config: b,
        system: existsSync(L.system(id)) ? readFileSync(L.system(id), "utf8") : "",
        roster: rosterOf(id, this.world.teams),
        leads: leadsOf(id, this.world.teams),
        index: store.index(),
        sessions: store.list(),
        problems: this.world.problemsOf(id),
      };
    });

    r.on("GET", "/bots/:id/prompt", (req) => assemblePrompt(home, req.params.id));

    r.on("GET", "/bots/:id/skills", (req) => {
      const b = this.world.bot(req.params.id);
      if (!b) throw new HttpError(404, `no bot "${req.params.id}"`);
      return findSkills(skillPaths(home, b)).map((s) => ({ name: s.name, description: s.description, manual: !!s.manual }));
    });

    r.on("GET", "/bots/:id/mark", (req) => {
      const b = this.world.bot(req.params.id);
      req.res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-cache" });
      req.res.end(markSvg(b?.mark_seed ?? req.params.id, { theme: req.query.get("theme") === "light" ? "light" : "dark", size: Number(req.query.get("size") ?? 128) }));
    });

    r.on("GET", "/bots/:id/sessions", (req) => {
      const store = this.store(req.params.id);
      return { index: store.index(), sessions: store.list().map((s) => ({ ...s, state: this.stateOf(req.params.id, s) })) };
    });

    r.on("POST", "/bots/:id/sessions", (req) => {
      const store = this.store(req.params.id);
      const meta = store.create({ title: req.body?.title || DEFAULT_TITLE, origin: "person", folder: req.body?.folder ?? null });
      this.broadcast({ type: "session_created", bot: req.params.id, session: meta.id });
      return meta;
    });

    r.on("PUT", "/bots/:id/folders", (req) => {
      const store = this.store(req.params.id);
      const create = typeof req.body?.create === "string" ? req.body.create.trim() : undefined;
      if (create && store.index().folders.includes(create)) throw new HttpError(409, `folder ${create} already exists`);
      const folders: string[] = create ? [...store.index().folders, create] : Array.isArray(req.body?.folders) ? req.body.folders.filter((f: unknown) => typeof f === "string") : [];
      const index = store.index();
      store.setIndex({ ...index, folders });
      for (const s of store.list()) if (s.folder && !folders.includes(s.folder)) store.update(s.id, { folder: null });
      this.broadcast({ type: "folders_changed", bot: req.params.id });
      return store.index();
    });

    r.on("POST", "/bots/:id/folders/rename", (req) => {
      const store = this.store(req.params.id);
      const from = String(req.body?.from ?? ""), to = String(req.body?.to ?? "").trim();
      if (!to) throw new HttpError(400, "a new name is required");
      try { store.renameFolder(from, to); } catch (e) { throw new HttpError(400, (e as Error).message); }
      this.broadcast({ type: "folders_changed", bot: req.params.id });
      return store.index();
    });

    r.on("DELETE", "/bots/:id/folders/:name", (req) => {
      const store = this.store(req.params.id);
      store.deleteFolder(req.params.name);
      this.broadcast({ type: "folders_changed", bot: req.params.id });
      return store.index();
    });

    r.on("GET", "/sessions/:bot/:sid", (req) => this.sessionView(req.params.bot, this.session(req.params.bot, req.params.sid)));

    r.on("PATCH", "/sessions/:bot/:sid", (req) => {
      const { bot } = req.params;
      const store = this.store(bot);
      const meta = this.session(bot, req.params.sid);
      const b = req.body ?? {};
      const patch: Partial<SessionMeta> = {};
      if (typeof b.title === "string" && b.title.trim()) patch.title = b.title.trim();
      if (b.folder === null || typeof b.folder === "string") patch.folder = b.folder || null;
      if (typeof b.archived === "boolean") patch.archived = b.archived;
      if (typeof b.unread === "boolean") patch.unread = b.unread;
      if (b.idle === true) {
        if (this.procs.isRunning(bot, meta.id) || this.procs.busyPending(bot, meta.id).length) throw new HttpError(409, "the session is working");
        patch.marked_idle = new Date().toISOString(); patch.unread = false;
      }
      const next = store.update(meta.id, patch);
      if (patch.title) void this.procs.get(bot, meta.id)?.agent.setName(patch.title);
      this.broadcast({ type: "session_updated", bot, session: meta.id });
      return next;
    });

    r.on("DELETE", "/sessions/:bot/:sid", async (req) => {
      const { bot } = req.params;
      const meta = this.session(bot, req.params.sid);
      await this.procs.stop(bot, meta.id);
      if (meta.continued_as && this.store(bot).latestOf(meta.id)) this.procs.current(bot, meta.id);
      await new ClientFiles(this.world.home).request({ scope: `${bot}/${meta.id}`, action: "delete" });
      this.store(bot).delete(meta.id);
      this.broadcast({ type: "session_deleted", bot, session: meta.id });
    });

    r.on("POST", "/sessions/:bot/:sid/attachments", (req) => {
      const meta = this.session(req.params.bot, req.params.sid);
      const name = String(req.body?.name ?? "").replace(/[\/\0]/g, "_").replace(/^\.+/, "").slice(0, 120) || "attachment";
      if (typeof req.body?.data !== "string") throw new HttpError(400, "data (base64) is required");
      const dir = join(this.store(req.params.bot).dir, "attachments", meta.id);
      mkdirSync(dir, { recursive: true });
      const ext = extname(name);
      let file = join(dir, name);
      for (let i = 2; existsSync(file); i++) file = join(dir, `${name.slice(0, name.length - ext.length)}-${i}${ext}`);
      writeFileSync(file, Buffer.from(req.body.data, "base64"));
      return { path: file };
    });

    r.on("GET", "/images/local", (req) => {
      let data: Buffer, mime: string;
      try {
        const path = req.query.get("path") ?? "";
        if (!isAbsolute(path)) throw new Error();
        const root = realpathSync.native(home);
        const real = realpathSync.native(path);
        const rel = relative(root, real);
        const lexical=relative(root,resolve(path));
        if(lexical === ".." || lexical.startsWith("../") || isAbsolute(lexical))throw new Error();
        if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) throw new Error();
        if ([rel,lexical].some(form=>form.normalize("NFKC").toLowerCase().split(/[\\/]/).some((part) => part === ".git" || part === "secrets"))) throw new Error();
        const types: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
        mime = types[extname(real).toLowerCase()];
        if (!mime || !statSync(real).isFile()) throw new Error();
        data = readFileSync(real);
      } catch { throw new HttpError(404, "no such image"); }
      req.res.writeHead(200, { "content-type": mime, "x-content-type-options": "nosniff", "cache-control": "no-store" });
      req.res.end(data);
    });

    r.on("GET", "/sessions/:bot/:sid/images/:entry/:i", (req) => {
      const meta = this.session(req.params.bot, req.params.sid);
      const img = transcriptEngine(meta, this.world.bot(req.params.bot)).image(this.store(req.params.bot), meta, req.params.entry, Number(req.params.i));
      if (!img) throw new HttpError(404, "no such image");
      req.res.writeHead(200, { "content-type": img.mimeType, "cache-control": "private, max-age=31536000, immutable" });
      req.res.end(Buffer.from(img.data, "base64"));
    });

    r.on("POST", "/sessions/:bot/:sid/say", async (req) => {
      const command = compactCommand(String(req.body?.text ?? ""));
      if (command) {
        if (req.body?.images?.length || req.body?.annotations?.length || /(?:^|\n)<annotations>\n[\s\S]*\n<\/annotations>(?:\s|$)/.test(String(req.body?.text))) throw new HttpError(400, "Compaction does not accept images or annotations. Draft kept.");
        const { bot, sid } = req.params;
        const store = this.store(bot);
        const meta = sid === "latest" ? store.list().find((m) => !m.archived) : store.resolve(sid);
        if (!meta) throw new HttpError(409, "Nothing to compact (session too small)");
        const compact = await this.procs.compact(bot, meta.id, command.instructions);
        if (!compact.ok) throw new HttpError(409, compact.error ?? "Compaction failed");
        return { session: meta.id, compact };
      }
      if (req.body?.mode !== undefined) {
        const { bot, sid } = req.params;
        const source = this.session(bot, sid);
        const { id, mode, text, images } = req.body;
        if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id) || !["steer", "followUp"].includes(mode)) throw new HttpError(400, "valid id and delivery mode required");
        if (typeof text !== "string" || (!text.trim() && !images?.length)) throw new HttpError(400, "text is required");
        const old = this.procs.outbox.read(bot, source.id).items.find((i) => i.id === id);
        if (old && !old.movedTo) return { session: source.id, item: old };
        if (mode === "followUp" && !this.procs.isRunning(bot, source.id)) return { session: source.id };
        const meta = this.session(bot, this.procs.current(bot, source.id));
        let item;
        try { item = this.procs.personSend(bot, meta.id, { id, mode, text, images }); }
        catch (err) { throw new HttpError(409, (err as Error).message); }
        if (item) {
          const patch: Partial<SessionMeta> = { unread: false };
          if (meta.title === DEFAULT_TITLE && text.trim()) patch.title = titleFrom(text);
          this.store(bot).update(meta.id, patch);
        }
        return { session: meta.id, item };
      }
      const meta = await this.say(req.params.bot, req.params.sid, String(req.body?.text ?? ""), req.body?.images);
      return { session: meta.id };
    });

    r.on("POST", "/sessions/:bot/:sid/outbound/:id/retry", (req) => {
      const { bot, sid, id } = req.params;
      const meta = this.session(bot, sid);
      const next = req.body?.id;
      if (typeof next !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(next)) throw new HttpError(400, "valid retry id required");
      try {
        const item = this.procs.retry(bot, meta.id, id, next, req.body?.confirmed === true);
        const session = this.procs.current(bot, meta.id);
        return { session, item: this.procs.outbox.read(bot, session).items.find((i) => i.id === item.id) ?? item };
      }
      catch (err) { throw new HttpError(409, (err as Error).message); }
    });

    r.on("POST", "/sessions/:bot/:sid/outbound/:id/dismiss", (req) => {
      const { bot, sid, id } = req.params;
      const meta = this.session(bot, sid);
      try { return { item: this.procs.outbox.dismiss(bot, meta.id, id) }; }
      catch (err) { throw new HttpError(409, (err as Error).message); }
    });

    r.on("POST", "/sessions/:bot/:sid/incoming/:id/dismiss", (req) => {
      const { bot, sid, id } = req.params;
      const meta = this.session(bot, sid);
      try { return { item: this.procs.incoming.cancel(bot, meta.id, id) }; }
      catch (err) { throw new HttpError(409, (err as Error).message); }
    });

    const clientFiles = new ClientFiles(this.world.home);
    r.on("POST", "/host/open-path", async (req) => {
      let path: string;
      try { path = vmPath(this.opts.home, VM_USER_HOME, req.body?.path); }
      catch (err) { throw new HttpError(400, (err as Error).message); }
      return openVmPath(path, req.body?.waitForWindow === true);
    });

    r.on("POST", "/app-outbox", async (req) => {
      try { return await clientFiles.request(req.body); }
      catch (e) { throw new HttpError(409, (e as Error).message); }
    });

    r.on("POST", "/sessions/:bot/:sid/queue/:id", (req) => {
      const { bot, sid, id } = req.params;
      let meta = this.session(bot, sid);
      let old = this.procs.outbox.read(bot, meta.id).items.find((i) => i.id === id);
      const incoming = req.body ?? {};
      if (["save", "steer", "promote"].includes(incoming.action) && compactCommand(incoming.text ?? old?.text ?? "")) throw new HttpError(400, "/compact cannot be saved or promoted in a follow-up queue card. Draft kept.");
      if (old?.state === "queued") this.procs.current(bot, meta.id);
      old = this.procs.outbox.read(bot, meta.id).items.find((i) => i.id === id);
      while (old?.movedTo) { meta = this.session(bot, this.store(bot).latestOf(meta.id)?.id ?? old.movedTo); old = this.procs.outbox.read(bot, meta.id).items.find((i) => i.id === id); }
      const { action, edit, text, images } = req.body ?? {};
      if (text !== undefined && typeof text !== "string") throw new HttpError(400, "text must be a string");
      try { return { session: meta.id, item: this.procs.queueAction(bot, meta.id, id, action, edit, text === undefined ? undefined : { text, images }) }; }
      catch (err) { throw new HttpError(409, (err as Error).message); }
    });

    r.on("POST", "/sessions/:bot/:sid/resolve", (req) => {
      const { bot } = req.params;
      const store = this.store(bot);
      const meta = this.session(bot, req.params.sid);
      if (meta.continued_as && !store.latestOf(meta.id)) throw new HttpError(409, store.retiredReason(meta));
      return { session: this.procs.current(bot, meta.id) };
    });

    r.on("POST", "/sessions/:bot/:sid/abort", async (req) => {
      const meta = this.session(req.params.bot, req.params.sid);
      const live = this.procs.get(req.params.bot, meta.id);
      await this.procs.abort(req.params.bot, meta.id);
    });

    r.on("POST", "/sessions/:bot/:sid/fork", async (req) => {
      const { bot } = req.params;
      const src = this.session(bot, req.params.sid);
      const cfg = this.world.bot(bot);
      if (!cfg) throw new HttpError(409, `bot "${bot}" has no valid configuration`);
      if (typeof req.body?.entry !== "string" || !req.body.entry.trim() || ![undefined,"at","before"].includes(req.body?.position)) throw new HttpError(400,"entry is required and position must be at or before");
      const out = await transcriptEngine(src, cfg)
        .fork({ home: this.opts.home, config: this.world.config, bot: cfg, store: this.store(bot), src, entry: req.body?.entry, position: req.body?.position === "before" ? "before" : "at" })
        .catch((err: Error) => { throw new HttpError(400, err.message); });
      this.broadcast({ type: "session_created", bot, session: out.session.id });
      return out;
    });

    r.on("GET", "/sessions/:bot/:sid/events", (req) => {
      const meta = this.session(req.params.bot, req.params.sid);
      const key = `${req.params.bot}/${meta.id}`;
      const set = this.viewers.get(key) ?? new Set();
      this.viewers.set(key, set);
      const write = sse(req.res, () => set.delete(write));
      set.add(write);
      if (meta.unread) {
        new SessionStore(home, req.params.bot).update(meta.id, { unread: false });
        this.broadcast({ type: "session_updated", bot: req.params.bot, session: meta.id });
      }
      write({ type: "myharness_hello", session: meta.id, running: this.procs.isRunning(req.params.bot, meta.id), compacting: this.procs.isCompacting(req.params.bot, meta.id) });
    });

    r.on("GET", "/files/:path*", (req) => {
      const { abs } = this.filePath(req.params.path);
      if (!existsSync(abs)) throw new HttpError(404, "no such file");
      return readFileSync(abs, "utf8");
    });
    r.on("PUT", "/files/:path*", (req) => {
      const { abs, rel } = this.filePath(req.params.path);
      mkdirSync(dirname(abs), { recursive: true });
      try { writeFileSync(abs, req.raw, req.headers["if-none-match"] === "*" ? { flag: "wx" } : {}); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new HttpError(409, `${rel} already exists`); throw error; }
      this.world.reload();
      const sha = this.history.commit([rel], { kind: "user" }, `edit ${rel}`);
      this.broadcast({ type: "files_changed", paths: [rel] });
      return { path: rel, commit: sha, problems: this.world.problems.filter((p) => p.file.endsWith(rel)) };
    });
    r.on("DELETE", "/files/:path*", (req) => {
      const { abs, rel } = this.filePath(req.params.path);
      rmSync(abs, { force: true, recursive: true });
      this.world.reload();
      return { path: rel, commit: this.history.commit([rel], { kind: "user" }, `delete ${rel}`) };
    });

    r.on("POST", "/touched", (req) => {
      const who = this.bearer(req);
      const paths: string[] = (req.body?.paths ?? []).filter((p: unknown) => typeof p === "string");
      const title = new SessionStore(home, who.bot).get(who.sid)?.title ?? who.sid;
      this.world.reload();
      const sha = this.history.commit(paths, { kind: "bot", bot: who.bot }, `${who.bot} · ${title}: ${summary(paths)}`);
      this.releaseHeldTouched(who.bot, who.sid);
      if (sha) this.broadcast({ type: "files_changed", paths, author: `bot:${who.bot}` });
      return { commit: sha };
    });

    r.on("GET", "/tasks", () => listTasks(home));
    r.on("PATCH", "/tasks/:id", (req) => editTask(home, req.params.id, req.body));

    r.on("GET", "/changes", (req) => {
      const raw = req.query.get("limit") ?? "50";
      const limit = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit <= 0) throw new HttpError(400, "limit must be a positive integer");
      return changesLog(home, limit);
    });

    r.on("GET", "/connections", async () => ({
      claude: await claudeStatus(this.world.config.claude),
      anthropicApi: { envKey: !!process.env.ANTHROPIC_API_KEY },
      host: { platform: process.platform, name: hostname() },
    }));
    r.on("POST", "/connections/claude/login", (req) => {
      const quote = (a: string) => `'${a.replace(/'/g, "'\\''")}'`;
      const claude = this.world.config.claude.map(quote).join(" ");
      const cmd = `${req.body?.switch ? `${claude} auth logout; ` : ""}${claude} auth login --claudeai`;
      if (process.platform !== "darwin") throw new HttpError(400, `This daemon runs on ${hostname()} (${process.platform}) and cannot open a terminal there. Run this in a terminal on ${hostname()}, finish the sign-in it prints, then press Check again: ${cmd}`);
      spawn("osascript", ["-e", `tell application "Terminal" to activate`, "-e", `tell application "Terminal" to do script ${JSON.stringify(cmd)}`], { detached: true, stdio: "ignore" }).unref();
      return { opened: true, command: cmd };
    });
    r.on("POST", "/connections/claude/logout", async () => {
      const [cmd, ...pre] = this.world.config.claude;
      const code = await new Promise<number | null>((resolve) => {
        const child = spawn(cmd, [...pre, "auth", "logout"], { stdio: "ignore" });
        child.on("error", () => resolve(-1));
        child.on("exit", resolve);
      });
      if (code !== 0) throw new HttpError(500, "`claude auth logout` did not succeed.");
      return { claude: await claudeStatus(this.world.config.claude) };
    });

    r.on("POST", "/bots/:id/prompt/preview", (req) => {
      const bot = this.world.bot(req.params.id);
      if (!bot) throw new HttpError(404, `no bot "${req.params.id}"`);
      const all = loadAll(home);
      const input = promptInput(home, bot, all.bots, all.teams);
      return renderPrompt({ ...input, system: String(req.body?.system ?? input.system) });
    });
    r.on("POST", "/validate", (req) => validateText(home, this.filePath(String(req.body?.path ?? "")).rel, String(req.body?.text ?? "")));
    r.on("POST", "/routines/preview", (req) => {
      const schedule = String(req.body?.schedule ?? "").trim().replace(/\s+/g, " ");
      const tz = String(req.body?.tz || this.world.config.tz);
      if (!isValidTz(tz)) return { error: `"${tz}" is not an IANA time zone` };
      try {
        return { next: nextRuns({ schedule, tz }, 5).map((d) => ({ iso: d.toISOString(), local: formatInZone(d, tz) })) };
      } catch (err) {
        return { error: (err as Error).message };
      }
    });
    const allowedFile = (path:string) => {try{this.filePath(relative(home,path));return true;}catch{return false;}};
    r.on("GET", "/list/:path*", (req) => listFiles(this.filePath(req.params.path).abs,6,allowedFile));
    r.on("GET", "/list", () => listFiles(home, 1,allowedFile));
    r.on("GET", "/models", () => this.models());


    r.on("GET", "/", (req) => serveStatic(req, "index.html"));
    r.on("GET", "/app/:file*", (req) => serveStatic(req, req.params.file));

    r.on("GET", "/routines", (req) => {
      const only = req.query.get("bot");
      return this.world.botIds.filter((b) => !only || b === only).flatMap((bot) => {
        const problems: { file: string; message: string }[] = [];
        return loadRoutines(home, bot, this.world.config.tz, problems).map((rt) => ({
          ...rt,
          next: nextRuns(rt, 5).map((d) => d.toISOString()),
          runs: this.scheduler.runs(rt).slice(-20),
        }));
      });
    });
    r.on("POST", "/routines/:bot/:name/run", (req) => this.scheduler.runNow(req.params.bot, req.params.name));

    r.on("POST", "/messages", async (req) => {
      const who = this.bearer(req);
      const out = await this.switchboard.send(who.bot, who.sid, req.body ?? {});
      return { session: out.session.id, title: out.session.title };
    });

    r.on("GET", "/reachable", (req) => {
      const who = this.bearer(req);
      return { reachable: this.switchboard.reachable(who.bot) };
    });

    r.on("GET", "/bridge-messages", (req) => this.switchboard.bridges.activity(req.query.get("before") ?? undefined));

    r.on("GET", "/bridges", () => this.switchboard.bridges.list().map((l) => {
      const last = this.switchboard.bridges.log(l.a, l.b, 1)[0];
      return { ...l, last: last ? { from: last.from.bot, text: last.text.slice(0, 200), at: last.ts } : null };
    }));
    r.on("GET", "/bridges/:a/:b", (req) => {
      const { a, b } = req.params;
      return { link: this.switchboard.bridges.link(a, b) ?? null, log: this.switchboard.bridges.log(a, b) };
    });
    r.on("POST", "/bridges", (req) => {
      const a = String(req.body?.a ?? ""), b = String(req.body?.b ?? "");
      if (!this.world.bot(a) || !this.world.bot(b) || a === b) throw new HttpError(400, "connect two different existing bots");
      const { link, changed } = this.switchboard.bridges.connectUser(a, b, req.body?.note === undefined ? undefined : String(req.body.note));
      if (changed) {
        this.history.commit([this.switchboard.bridges.linkRel(a, b)], { kind: "user" }, `connect ${a} and ${b}`);
        this.broadcast({ type: "files_changed", paths: [this.switchboard.bridges.linkRel(a, b)] });
      }
      return { ...link, changed };
    });
    r.on("DELETE", "/bridges/:a/:b", (req) => {
      const { a, b } = req.params;
      this.switchboard.bridges.disconnect(a, b);
      this.history.commit([this.switchboard.bridges.linkRel(a, b)], { kind: "user" }, `disconnect ${a} and ${b}`);
    });

    r.on("POST", "/sessions/:bot/:sid/token", async (req) => {
      const { bot } = req.params;
      const meta = this.session(bot, req.params.sid);
      if (meta.continued_as) throw new HttpError(409, new SessionStore(this.world.home, bot).retiredReason(meta));
      if (this.procs.isRunning(bot, meta.id) || this.procs.isAttached(bot, meta.id)) throw new HttpError(409, "this session is mid-turn or terminal-owned; try again when it finishes");
      await this.procs.stop(bot, meta.id);
      return { token: this.procs.issueToken(bot, meta.id), session: meta.id };
    });
    r.on("POST", "/attach", (req) => {
      const who = this.bearer(req);
      if (typeof req.body?.notice === "string") {
        this.onPiEvent(who.bot, who.sid, { type: "myharness_error", error: req.body.notice, notice: true });
      } else this.procs.attach(who.bot, who.sid, Number(req.body?.pid ?? 0), String(req.headers.authorization ?? "").replace(/^Bearer\s+/i,""), req.body?.engine === "claude-code" ? "claude-code" : "pi");
      return { ok: true };
    });
    r.on("POST", "/detach", (req) => {
      const who = this.bearer(req);
      this.procs.detach(who.bot, who.sid);
      return { ok: true };
    });
    r.on("GET", "/mailbox", async (req) => {
      const who = this.bearer(req);
      return { messages: await this.procs.mailbox(who.bot, who.sid, Math.min(Number(req.query.get("wait") ?? 25), 60) * 1000) };
    });
    const changeSha = (sha: string) => {
      if (!/^[a-f0-9]{7,40}$/i.test(sha)) throw new HttpError(400, "sha must be 7 to 40 hexadecimal characters");
      return sha;
    };
    r.on("GET", "/changes/:sha/files", req => {
      const offset = req.query.get("offset") ?? "0";
      if (!/^(0|[1-9][0-9]*)$/.test(offset) || !Number.isSafeInteger(Number(offset))) throw new HttpError(400,"offset must be a nonnegative integer");
      return changeFiles(home,changeSha(req.params.sha),Number(offset));
    });
    r.on("GET", "/changes/:sha", (req) => changesShow(home, changeSha(req.params.sha)));
    r.on("POST", "/changes/:sha/revert", (req) => {
      const sha = revert(home, changeSha(req.params.sha));
      this.world.reload();
      this.broadcast({ type: "files_changed", paths: [] });
      return { commit: sha };
    });
  }
}

const BOT_ROUTES = new Set(["/messages", "/touched", "/reachable", "/attach", "/detach", "/mailbox"]);

export function splitListen(listen: string): [string, string] {
  const i = listen.lastIndexOf(":");
  return [listen.slice(0, i).replace(/^\[|\]$/g, ""), listen.slice(i + 1)];
}

export function titleFrom(text: string): string {
  const line = text.split("\n").find((l) => l.trim())?.trim() ?? DEFAULT_TITLE;
  return line.length > 60 ? line.slice(0, 57).trimEnd() + "..." : line;
}

export function daemonInfo(home: string): { pid: number; url: string } | undefined {
  try {
    return JSON.parse(readFileSync(join(layout(home).log, "daemon.json"), "utf8"));
  } catch {
    return undefined;
  }
}

export { writeJson };

const APP_DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "app", "dist");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".map": "application/json" };

function serveStatic(req: Req, file: string): void {
  const abs = normalize(join(APP_DIST, file));
  if (!abs.startsWith(APP_DIST) || !existsSync(abs) || statSync(abs).isDirectory()) {
    if (file === "index.html") {
      req.res.writeHead(503, { "content-type": "text/plain" }).end("The app is not built. Run `npm run build:app`.");
      return;
    }
    throw new HttpError(404, "not found");
  }
  req.res.writeHead(200, { "content-type": MIME[extname(abs)] ?? "application/octet-stream", "cache-control": "no-cache" });
  req.res.end(readFileSync(abs));
}

function listFiles(dir: string, depth = 6, allowed: (path:string)=>boolean = ()=>true): Array<{ path: string; dir: boolean; size: number }> {
  if (!existsSync(dir)) return [];
  const out: Array<{ path: string; dir: boolean; size: number }> = [];
  const walk = (d: string, level: number) => {
    for (const name of readdirSync(d).sort()) {
      if (name === ".git" || name === ".DS_Store" || name === "sessions" || name.endsWith(".tmp")) continue;
      const abs = join(d, name);
      if(!allowed(abs))continue;
      const st = statSync(abs);
      out.push({ path: relative(dir, abs), dir: st.isDirectory(), size: st.size });
      if (st.isDirectory() && level < depth) walk(abs, level + 1);
    }
  };
  walk(dir, 1);
  return out;
}

async function claudeStatus(command: string[]): Promise<Record<string, unknown>> {
  const run = (args: string[]) => new Promise<{ code: number | null; out: string }>((resolve) => {
    let out = "";
    try {
      const child = spawn(command[0], [...command.slice(1), ...args], { stdio: ["ignore", "pipe", "ignore"] });
      child.stdout!.on("data", (d) => (out += d));
      child.on("error", () => resolve({ code: -1, out: "" }));
      child.on("exit", (code) => resolve({ code, out }));
      setTimeout(() => child.kill(), 15000).unref();
    } catch { resolve({ code: -1, out: "" }); }
  });
  const v = await run(["--version"]);
  if (v.code !== 0) return { installed: false };
  const version = /\d+\.\d+\.\d+/.exec(v.out)?.[0] ?? null;
  const [a, b, c] = (version ?? "0.0.0").split(".").map(Number);
  const supported = a * 1e6 + b * 1e3 + c >= 2001267;
  const s = await run(["auth", "status", "--json"]);
  let status: any = {};
  try { status = JSON.parse(s.out); } catch {   }
  return {
    installed: true, version, supported,
    loggedIn: status.loggedIn === true, authMethod: status.authMethod ?? null, email: status.email ?? null,
    subscriptionType: status.subscriptionType ?? null, apiProvider: status.apiProvider ?? null,
  };
}

