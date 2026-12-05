import { scopedIO, scopedIOAsync, reportIOError, isFileIOError } from "../../shared/src/scoped-io.ts";
import { compactCommand, type CompactResult } from "../../shared/src/compaction.ts";
import { HttpError } from "./http.ts";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BotConfig } from "../../shared/src/config.ts";
import { engineFor, sessionEngine, type Agent, type EngineEvent } from "../../shared/src/engine.ts";
import { getEngine } from "../../shared/src/engines/index.ts";
import { nowIso, readJson, SessionStore, writeJson } from "../../shared/src/sessions.ts";
import type { World } from "./world.ts";
import { Outbox } from "./outbound.ts";
import { Incoming } from "./incoming.ts";
import type { DeliveryMode } from "../../shared/src/outbound.ts";

const RETIRED = "This session was continued in another session, which no longer exists. Start a new session.";

export type Pending = { text: string; images?: unknown[]; from?: string; at: string };
export type TurnTrigger = { person: boolean };

export type Live = {
  bot: string;
  sid: string;
  agent: Agent;
  token: string;
  running: boolean;
  lastActive: number;
  turnTrigger?: TurnTrigger;
  appliedModel?: string;
  appliedThinking?: string;
};

export class Procs {
  private live = new Map<string, Live>();
  private tokens = new Map<string, { bot: string; sid: string }>();
  private starting = new Map<string, Promise<Live>>();
  private startupStop = new AbortController();
  private compacting = new Map<string, { cancelled: boolean }>();
  private nativeCompacting = new Map<string, { cancelled: boolean }>();
  private closing = false;
  private locks = new Map<string, Promise<void>>();
  private launchLocks = new Map<string, Promise<void>>();
  private attached = new Map<string, { pid: number; box: Pending[]; wake: Array<() => void>; tokenHash: string; engine: string }>();
  private reaper: NodeJS.Timeout;
  private world: World;
  readonly outbox: Outbox;
  readonly incoming: Incoming;
  onEvent: (bot: string, sid: string, e: EngineEvent) => void = () => {};
  onSettled: (bot: string, sid: string, trigger?: TurnTrigger) => void = () => {};
  onContinued: (bot: string, from: string, to: string) => void = () => {};
  hasViewers: (bot: string, sid: string) => boolean = () => false;

  constructor(world: World) {
    this.world = world;
    this.outbox = new Outbox(world.home, (bot, sid) => this.emit(bot, sid, { type: "outbound_changed" }));
    this.incoming = new Incoming(world.home, (bot, sid) => this.emit(bot, sid, { type: "incoming_changed" }));
    for (const bot of world.botIds) {
      const store = new SessionStore(world.home, bot);
      for (const meta of this.io(bot, "-", "list sessions for recovery", () => store.list()) ?? []) {
        this.io(bot, meta.id, "recover session", () => {
          const engine = getEngine(sessionEngine(meta) ?? "pi");
          const messages = engine.messages(store, meta), pickups = engine.pickups?.(store, meta);
          this.outbox.recover(bot, meta.id, messages, pickups);
          this.incoming.recover(bot, meta.id, messages, pickups);
        });
      }
    }
    const recovered = readJson<Record<string, {pid: number; box: Pending[]; tokenHash: string; engine: string}>>(join(world.home, "secrets", "terminals.json"), {});
    for (const [key, value] of Object.entries(recovered)) {
      if (typeof value.pid !== "number" || !Array.isArray(value.box) || typeof value.tokenHash !== "string") continue;
      this.attached.set(key, { ...value, wake: [] });
      const [bot,sid] = key.split("/"); this.attachedTo(bot,sid);
    }
    this.reaper = setInterval(() => this.reap(), 1000);
    this.reaper.unref();
  }

  private scope(bot: string, sid: string, operation: string) {
    return { bot, session: sid, path: new SessionStore(this.world.home, bot).dir, operation };
  }

  private io<T>(bot: string, sid: string, operation: string, run: () => T): T | undefined {
    return scopedIO(this.scope(bot, sid, operation), run);
  }

  private emit(bot: string, sid: string, e: EngineEvent): void {
    this.io(bot, sid, `engine event ${e.type}`, () => this.onEvent(bot, sid, e));
  }

  private settled(bot: string, sid: string, trigger?: TurnTrigger): void {
    this.io(bot, sid, "settlement", () => this.onSettled(bot, sid, trigger));
  }

  key(bot: string, sid: string): string {
    return `${bot}/${sid}`;
  }

  get(bot: string, sid: string): Live | undefined {
    return this.live.get(this.key(bot, sid));
  }

  byToken(token: string | undefined): { bot: string; sid: string } | undefined {
    if (!token) return undefined;
    const direct = this.tokens.get(token); if (direct) return direct;
    const digest = createHash("sha256").update(token).digest("hex");
    for (const [key, a] of this.attached) if (a.tokenHash === digest) {
      const [bot,sid] = key.split("/"); if (this.attachedTo(bot,sid)) return {bot,sid};
    }
    return undefined;
  }

  issueToken(bot: string, sid: string): string {
    const token = randomBytes(24).toString("hex");
    this.tokens.set(token, { bot, sid });
    return token;
  }

  liveOf(bot: string): Live[] {
    return [...this.live.values()].filter((l) => l.bot === bot);
  }

  all(): Live[] {
    return [...this.live.values()];
  }

  isRunning(bot: string, sid: string): boolean {
    return this.isCompacting(bot, sid) || !!this.get(bot, sid)?.running;
  }

  isCompacting(bot: string, sid: string): boolean {
    return this.compacting.has(this.key(bot, sid)) || this.nativeCompacting.has(this.key(bot, sid));
  }

  async compact(bot: string, sid: string, instructions?: string): Promise<CompactResult> {
    const k = this.key(bot, sid);
    const store = new SessionStore(this.world.home, bot);
    const meta = store.get(sid)!;
    const had = sessionEngine(meta);
    if (meta.continued_as || (had && had !== engineFor(this.world.bot(bot)?.model))) throw new HttpError(409, "this run is read-only; compact the session it continues in");
    const l = this.outbox.read(bot, sid);
    if (this.isRunning(bot, sid) || this.starting.has(k) || this.locks.has(k) || this.launchLocks.has(k)
      || this.isAttached(bot, sid) || this.pending(bot, sid).length
      || l.items.some((i) => i.state === "accepted" || i.state === "dispatching" || (l.active && i.state === "queued")))
      throw new HttpError(409, "Session is busy; compaction requires an idle session with no waiting work or attached terminal. Draft kept.");
    if (!this.get(bot, sid) && !this.makeRoom(bot)) throw new HttpError(409, "No process slot is available for compaction (max_processes). Draft kept.");
    const operation = { cancelled: false };
    this.compacting.set(k, operation);
    this.emit(bot, sid, { type: "compaction_start" });
    let succeeded = false;
    try {
      const live = await this.start(bot, sid);
      await this.applyLaunch(live);
      const result = operation.cancelled ? { ok: false, error: "Compaction cancelled" } : await live.agent.compact(instructions);
      succeeded = result.ok;
      if (!result.ok) {
        const error = result.error ?? "Compaction failed";
        console.error(`[compact ${k}] ${error}`);
        this.emit(bot, sid, { type: "compaction_error", error });
      }
      return result;
    } catch (e) {
      const error = (e as Error).message;
      console.error(`[compact ${k}] ${error}`);
      this.emit(bot, sid, { type: "compaction_error", error });
      return { ok: false, error };
    } finally {
      if (!succeeded) this.outbox.pause(bot, sid);
      this.compacting.delete(k);
      const live = this.get(bot, sid); if (live) { live.running = false; live.lastActive = Date.now(); }
      this.emit(bot, sid, { type: "compaction_end" });
      void this.pumpBot(bot);
    }
  }

  private pendingFile(bot: string, sid: string): string {
    return join(new SessionStore(this.world.home, bot).dir, `${sid}.pending.json`);
  }

  private legacyPending(bot: string, sid: string): Pending[] {
    return readJson<Pending[]>(this.pendingFile(bot, sid), []);
  }

  pending(bot: string, sid: string): Pending[] {
    return [...this.legacyPending(bot, sid), ...this.incoming.pending(bot, sid)].sort((a, b) => a.at.localeCompare(b.at));
  }

  busyPending(bot: string, sid: string): Pending[] {
    return [...this.legacyPending(bot, sid), ...this.incoming.pending(bot, sid).filter((i) => !i.error)].sort((a, b) => a.at.localeCompare(b.at));
  }

  private setPending(bot: string, sid: string, items: Pending[]): void {
    const file = this.pendingFile(bot, sid);
    if (items.length) writeJson(file, items);
    else rmSync(file, { force: true });
  }

  async deliver(bot: string, sid: string, msg: Omit<Pending, "at"> & { bridgeId?: string }): Promise<{ session: string; error?: string }> {
    const target = this.current(bot, sid);
    if (new SessionStore(this.world.home, bot).get(target)?.continued_as) return { session: target, error: RETIRED };
    const item = { ...msg, at: nowIso() };
    if (msg.bridgeId && msg.from) this.incoming.accept(bot, target, { id: msg.bridgeId, text: msg.text, from: msg.from, at: item.at });
    else this.setPending(bot, target, [...this.legacyPending(bot, target), item]);
    const error = await this.pump(bot, target);
    return { session: target, error };
  }

  personSend(bot: string, sid: string, msg: { id: string; text: string; images?: unknown[]; mode: DeliveryMode }) {
    if (this.isCompacting(bot, sid)) msg = { ...msg, mode: "followUp" };
    if (msg.mode === "followUp" && !this.isRunning(bot, sid)) return;
    if (this.isAttached(bot, sid)) throw new Error("Steering is disabled for terminal-attached sessions.");
    const item = this.outbox.accept(bot, sid, msg, this.isRunning(bot, sid));
    if (item?.state === "accepted") void this.pump(bot, sid);
    return item;
  }

  retry(bot: string, sid: string, oldId: string, newId: string, confirmed: boolean) {
    if (this.isAttached(bot, sid)) throw new Error("Steering is disabled for terminal-attached sessions.");
    const item = this.outbox.retry(bot, sid, oldId, newId, confirmed);
    void this.pump(bot, sid); return item;
  }

  queueAction(bot: string, sid: string, id: string, action: string, edit?: string, patch?: { text: string; images?: unknown[] }) {
    if (action === "steer" && this.isAttached(bot, sid)) throw new Error("Steering is disabled for terminal-attached sessions.");
    const item = this.outbox.queueAction(bot, sid, id, action, edit, patch);
    void this.pump(bot, sid);
    return item;
  }

  async abort(bot: string, sid: string) {
    const operation = this.compacting.get(this.key(bot, sid)) ?? this.nativeCompacting.get(this.key(bot, sid)); if (operation) operation.cancelled = true;
    this.incoming.unknown(bot, sid, "Stopped before confirmed bot-message pickup. May already have been read; no automatic replay. Resend intentionally with a new message ID if needed.");
    this.outbox.pause(bot, sid);
    this.outbox.failOutstanding(bot, sid, "Stopped before confirmed pickup. May already have been picked up; Retry manually.");
    const live = this.get(bot, sid);
    if (live) { this.emit(bot,sid,{type:"myharness_error",notice:true,error:"stopped"});await live.agent.abort(); }
  }

  current(bot: string, sid: string): string {
    const cfg = this.world.bot(bot);
    const store = new SessionStore(this.world.home, bot);
    const meta = store.get(sid);
    if (meta?.continued_as) {
      const latest = store.latestOf(sid);
      if (!latest) return sid;
      const queued = this.legacyPending(bot, sid);
      if (queued.length) { this.setPending(bot, latest.id, [...this.legacyPending(bot, latest.id), ...queued]); this.setPending(bot, sid, []); }
      this.outbox.migrate(bot, sid, latest.id);
      this.incoming.migrate(bot, sid, latest.id);
      return this.current(bot, latest.id);
    }
    const had = meta && sessionEngine(meta);
    if (!cfg || !meta || !had || had === engineFor(cfg.model) || this.get(bot, sid)) return sid;
    const next = store.continueAs(meta);
    const queued = this.legacyPending(bot, sid);
    if (queued.length) { this.setPending(bot, next.id, queued); this.setPending(bot, sid, []); }
    this.outbox.migrate(bot, sid, next.id);
    this.incoming.migrate(bot, sid, next.id);
    this.onContinued(bot, sid, next.id);
    return next.id;
  }

  pendingSessions(bot: string): string[] {
    const store = new SessionStore(this.world.home, bot);
    return store.list().filter((m) => (existsSync(this.pendingFile(bot, m.id)) || this.incoming.pending(bot, m.id).length > 0)).map((m) => m.id);
  }

  pump(bot: string, sid: string): Promise<string | undefined> {
    const k = this.key(bot, sid);
    const prev = this.locks.get(k) ?? Promise.resolve();
    const next = prev.then(() => this.pumpLocked(bot, sid)).catch((err: Error) => {
      if (isFileIOError(err)) reportIOError(this.scope(bot, sid, "pump"), err);
      this.emit(bot, sid, { type: "myharness_error", error: err.message });
      return err.message;
    });
    const tail = next.then(() => undefined).finally(() => { if (this.locks.get(k) === tail) this.locks.delete(k); });
    this.locks.set(k, tail);
    return next;
  }

  async pumpBot(bot: string): Promise<void> {
    await scopedIOAsync(this.scope(bot, "-", "pump bot"), async () => {
      const store = new SessionStore(this.world.home, bot);
      const sessions = new Set([...this.pendingSessions(bot), ...store.list().filter((m) => {
        const l = this.outbox.read(bot, m.id);
        return l.items.some((i) => i.state === "accepted" || (l.active && i.state === "queued"));
      }).map((m) => m.id)]);
      for (const sid of sessions) await this.pump(bot, sid);
    });
  }

  private async pumpLocked(bot: string, sid: string): Promise<string | undefined> {
    if (this.isCompacting(bot, sid)) return;
    const ledger = this.outbox.read(bot, sid);
    const hasSteer = ledger.items.some((i) => i.state === "accepted");
    const hasQueue = ledger.active && ledger.items.some((i) => i.state === "queued" && !i.edit);
    if (!this.pending(bot, sid).length && !hasSteer && !hasQueue) return;
    const target = this.current(bot, sid);
    if (target !== sid) return this.pump(bot, target);
    const att = this.attachedTo(bot, sid);
    if (att) {
      if (att.engine === "claude-code") return;
      att.box.push(...[...this.legacyPending(bot, sid), ...this.incoming.terminal(bot, sid)].sort((a, b) => a.at.localeCompare(b.at))); this.persistTerminals(); this.setPending(bot, sid, []);
      for (const w of att.wake.splice(0)) w();
      return;
    }
    let live = this.get(bot, sid);
    if (live?.running && !hasSteer && !this.incoming.pending(bot, sid).length) return;
    let sent: Awaited<ReturnType<Procs["dispatchOne"]>>;
    try {
      if (!live) {
        if (!this.makeRoom(bot)) return;
        live = await this.start(bot, sid);
      }
      sent = live.running ? await this.dispatchOne(live, true) : await this.dispatchIdle(live);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      for (const i of ledger.items) if (i.state === "accepted") this.outbox.state(bot, sid, i.id, "failed", error);
      this.incoming.pendingError(bot, sid, error);
      throw err;
    }
    if (!sent) return;
    const { person, item, wasRunning, r, automation } = sent;
    let error: string | undefined;
    if (!r.ok || r.handled) {
      if (person) this.outbox.state(bot, sid, person.id, r.handled ? "handled" : "failed", r.error);
      if (automation) {
        const detail = r.error ?? "Bot input had no conversational pickup";
        if (r.unsent) this.incoming.unsent(bot, sid, automation.id, detail);
        else this.incoming.state(bot, sid, automation.id, "delivery_unknown", `${detail}. May already have been read; no automatic replay.`);
      }
      if (!wasRunning) { live.running = false; live.turnTrigger = undefined; }
      if (!r.ok) { error = r.error ?? "prompt rejected"; this.emit(bot, sid, { type: (person || automation) && wasRunning ? "input_delivery_error" : "myharness_error", id: person?.id ?? automation?.id, error }); }
    }
    if (automation && (!r.ok || r.handled)) return error;
    if (this.outbox.read(bot, sid).items.some((i) => i.state === "accepted") || this.incoming.pending(bot, sid).length || !live.running) {
      const next = await this.pumpLocked(bot, sid);
      return error ?? next;
    }
    return error;
  }

  private async dispatchOne(live: Live, wasRunning: boolean) {
    const { bot, sid } = live;
    const person = this.outbox.claim(bot, sid, wasRunning);
    let item: Pending & { id?: string; mode?: DeliveryMode } | undefined;
    let automation: ReturnType<Incoming["claim"]>;
    if (person) item = { ...person };
    else {
      const queued = this.legacyPending(bot, sid);
      const botHead = this.incoming.pending(bot, sid)[0];
      if (botHead && (wasRunning || !queued.length || botHead.at < queued[0].at)) {
        automation = this.incoming.claim(bot, sid, wasRunning);
        item = automation;
      } else if (!wasRunning) {
        item = queued[0];
        if (item) this.setPending(bot, sid, queued.slice(1));
      }
    }
    if (!item) return;
    if (item.from === undefined && compactCommand(item.text)) {
      return { person, item, wasRunning, automation, r: { ok: false, unsent: true, error: "/compact cannot be dispatched from a queue card. Draft kept." } };
    }
    if (!wasRunning) live.turnTrigger = { person: false };
    if (!person && item.from === undefined) live.turnTrigger = { ...live.turnTrigger, person: true };
    live.running = true;
    live.lastActive = Date.now();
    const r = await live.agent.send({ text: item.text, images: item.images, id: item.id, source: item.from === undefined ? "person" : "automation" }, wasRunning && item.mode === "steer" ? "steer" : false)
      .catch((err: Error) => ({ ok: false, error: err.message, handled: false, unsent: false }));
    return { person, item, wasRunning, r, automation };
  }

  private dispatchIdle(live: Live) {
    const k = this.key(live.bot, live.sid);
    const prev = this.launchLocks.get(k) ?? Promise.resolve();
    const run = prev.then(async () => {
      await this.applyLaunchLocked(live);
      if (this.live.get(k) !== live || live.running) return;
      return this.dispatchOne(live, false);
    });
    const tail = run.then(() => undefined, () => undefined).finally(() => { if (this.launchLocks.get(k) === tail) this.launchLocks.delete(k); });
    this.launchLocks.set(k, tail);
    return run;
  }

  syncLaunch(): Promise<void> {
    return Promise.all([...this.live.values()].map((live) => scopedIOAsync(this.scope(live.bot, live.sid, "sync launch"), () => this.ensureLaunch(live)).then(() => undefined))).then(() => undefined);
  }

  private sameEngine(live: Live, cfg: BotConfig): boolean {
    const meta = new SessionStore(this.world.home, live.bot).get(live.sid);
    const had = meta && sessionEngine(meta);
    return !had || had === engineFor(cfg.model);
  }

  private launchStale(live: Live, cfg: BotConfig): boolean {
    return live.appliedModel !== cfg.model || live.appliedThinking !== cfg.thinking;
  }

  private evaluated(live: Live, cfg: BotConfig): boolean {
    const launch = new SessionStore(this.world.home, live.bot).get(live.sid)?.launch;
    if (!launch || launch.requestedModel !== cfg.model || launch.requestedThinking !== cfg.thinking) return false;
    return !!launch.notice || (live.appliedModel === launch.model && live.appliedThinking === launch.thinking);
  }

  private async ensureLaunch(live: Live): Promise<boolean> {
    const cfg = this.world.bot(live.bot);
    const meta = new SessionStore(this.world.home, live.bot).get(live.sid);
    if (!cfg || !meta || !live.agent.setLaunch) return false;
    if (this.isRunning(live.bot, live.sid)) return true;
    if (!this.sameEngine(live, cfg)) return false;
    await this.applyLaunch(live);
    return false;
  }

  private applyLaunch(live: Live): Promise<void> {
    const k = this.key(live.bot, live.sid);
    const prev = this.launchLocks.get(k) ?? Promise.resolve();
    const run = prev.then(() => this.applyLaunchLocked(live));
    const tail = run.then(() => undefined, () => undefined).finally(() => { if (this.launchLocks.get(k) === tail) this.launchLocks.delete(k); });
    this.launchLocks.set(k, tail);
    return run;
  }

  private async applyLaunchLocked(live: Live): Promise<void> {
    const cfg = this.world.bot(live.bot);
    const k = this.key(live.bot, live.sid);
    if (!cfg || this.live.get(k) !== live || live.running || !this.sameEngine(live, cfg) || this.evaluated(live, cfg)) return;
    const store = new SessionStore(this.world.home, live.bot);
    let notice: string | undefined;
    if (this.launchStale(live, cfg)) {
      const r = await live.agent.setLaunch!(cfg.model, cfg.thinking).catch((err: Error) => ({ ok: false, error: err.message }));
      if (this.live.get(k) !== live) return;
      if (!r.ok) {
        notice = `Requested ${cfg.model ?? "default model"} (thinking ${cfg.thinking}); using ${live.appliedModel ?? "default model"} (thinking ${live.appliedThinking}): ${r.error ?? "could not switch launch"}`;
      } else {
        live.appliedModel = live.agent.launchState?.model ?? cfg.model;
        live.appliedThinking = live.agent.launchState?.thinking ?? cfg.thinking;
      }
    }
    store.update(live.sid, { launch: {
      requestedModel: cfg.model, requestedThinking: cfg.thinking,
      model: live.appliedModel, thinking: live.appliedThinking!, notice,
    } });
    if (notice) this.emit(live.bot, live.sid, { type: "myharness_error", error: notice, notice: true });
    return;
  }

  private makeRoom(bot: string): boolean {
    const cfg = this.world.bot(bot);
    const limit = cfg?.max_processes ?? 3;
    const mine = this.liveOf(bot);
    const starts = [...this.starting.keys()].filter((k) => k.startsWith(`${bot}/`)).length;
    if (mine.length + starts < limit) return true;
    const idle = mine.filter((l) => !this.isRunning(l.bot, l.sid) && !this.hasViewers(l.bot, l.sid)).sort((a, b) => a.lastActive - b.lastActive);
    if (!idle.length) return false;
    void scopedIOAsync(this.scope(bot, idle[0].sid, "evict idle process"), () => this.stop(bot, idle[0].sid));
    this.live.delete(this.key(idle[0].bot, idle[0].sid));
    return true;
  }

  async start(bot: string, sid: string): Promise<Live> {
    const k = this.key(bot, sid);
    const existing = this.live.get(k);
    if (this.isAttached(bot, sid)) throw new HttpError(409, "session is held by a terminal");
    if (existing) return existing;
    if (this.closing) throw new Error("the daemon is stopping");
    const inflight = this.starting.get(k);
    if (inflight) return inflight;
    const p = this.spawn(bot, sid).finally(() => this.starting.delete(k));
    this.starting.set(k, p);
    return p;
  }

  private async spawn(bot: string, sid: string): Promise<Live> {
    const cfg: BotConfig | undefined = this.world.bot(bot);
    if (!cfg) throw new Error(`bot "${bot}" has no valid configuration`);
    const store = new SessionStore(this.world.home, bot);
    const meta = store.get(sid);
    if (!meta) throw new Error(`no session ${sid} for ${bot}`);
    if (meta.continued_as) throw new Error(RETIRED);
    const want = engineFor(cfg.model);
    const had = sessionEngine(meta);
    if (had && had !== want) throw new Error(`This session ran on ${had === "pi" ? "the API route (Pi)" : "the subscription route (Claude Code)"}. Start a new session to continue with ${cfg.model}.`);
    if (!meta.engine) store.update(sid, { engine: want });
    const token = randomBytes(24).toString("hex");
    const logFile = join(store.dir, `${sid}.rpc.log`);
    this.tokens.set(token, { bot, sid });
    let agent: Agent;
    try {
      agent = await getEngine(want).start({
        home: this.world.home, config: this.world.config, bot: cfg, store, meta: store.get(sid)!, api: this.world.url, token, signal: this.startupStop.signal,
        log: (dir, line) => this.io(bot, sid, "RPC log", () => appendFileSync(logFile, `${dir === "in" ? "<" : ">"} ${line.slice(0, 4000)}\n`)),
      });
    } catch (err) {
      this.tokens.delete(token);
      throw err;
    }
    const live: Live = { bot, sid, agent, token, running: false, lastActive: Date.now(),
      appliedModel: agent.launchState?.model ?? cfg.model, appliedThinking: agent.launchState?.thinking ?? cfg.thinking,
    };
    if (this.closing) { await agent.close(); throw new Error("the daemon is stopping"); }
    this.live.set(this.key(bot, sid), live);
    agent.onEvent((e: EngineEvent) => {
      if (this.compacting.has(this.key(bot, sid))) {
        if (!["agent_start", "agent_settled", "turn_end", "compaction_start", "compaction_end"].includes(e.type)) this.emit(bot, sid, e);
        return;
      }
      if (want === "pi" && e.type === "compaction_start") {
        this.nativeCompacting.set(this.key(bot, sid), { cancelled: false });
      }
      if (want === "pi" && e.type === "compaction_end") {
        const operation = this.nativeCompacting.get(this.key(bot, sid));
        this.nativeCompacting.delete(this.key(bot, sid));
        if (operation?.cancelled || e.aborted || e.errorMessage || !e.result) {
          this.outbox.pause(bot, sid);
          this.emit(bot, sid, { type: "compaction_error", error: e.errorMessage ?? "Compaction cancelled" });
        }
        e = { ...e, running: live.running };
        void this.pumpBot(bot);
      }
      if (e.type === "agent_start") live.running = true;
      live.lastActive = Date.now();
      if (e.type === "input_state" && typeof e.id === "string") {
        const persisted = this.io(bot, sid, "input state", () => {
          if (e.state === "picked_up" || e.state === "delivery_unknown") this.incoming.state(bot, sid, e.id, e.state, e.error, e.entry);
          const item = this.outbox.read(bot, sid).items.find((i) => i.id === e.id);
          if (item) this.outbox.state(bot, sid, e.id, e.state, e.error, e.entry);
          if (e.state === "picked_up" && item && item.state !== "picked_up") {
            live.turnTrigger = { person: true };
          }
          return true;
        });
        if (!persisted) return;
      }
      this.emit(bot, sid, e);
      if (e.type === "agent_settled") {
        this.io(bot, sid, "settled incoming", () => this.incoming.unknown(bot, sid, "Engine settled before confirmed bot-message pickup. May already have been read; no automatic replay."));
        if (e.failed) this.io(bot, sid, "settled outbox", () => this.outbox.failOutstanding(bot, sid, "Engine failed before confirmed pickup. Retry manually; it may already have been picked up."));
        const trigger = live.turnTrigger;
        live.turnTrigger = undefined;
        live.running = false;
        void scopedIOAsync(this.scope(bot, sid, "settled launch"), () => this.ensureLaunch(live)).then(() => {
          if (this.get(bot, sid) === live) this.settled(bot, sid, trigger);
        });
      }
    });
    agent.onExit(() => {
      this.nativeCompacting.delete(this.key(bot, sid));
      if (this.live.get(this.key(bot, sid)) === live) this.live.delete(this.key(bot, sid));
      this.tokens.delete(token);
      this.io(bot, sid, "exit incoming", () => this.incoming.unknown(bot, sid, "Engine exited before confirmed bot-message pickup. May already have been read; no automatic replay."));
      this.io(bot, sid, "exit outbox", () => this.outbox.failOutstanding(bot, sid, "Engine exited before confirmed pickup. May already have been picked up; Retry manually."));
      this.emit(bot, sid, { type: "myharness_process_exit", stderr: agent.stderrTail().slice(-1000) });
      if (live.running && !this.compacting.has(this.key(bot, sid))) { live.running = false; this.settled(bot, sid, live.turnTrigger); }
    });
    await this.ensureLaunch(live);
    return live;
  }

  async stop(bot: string, sid: string): Promise<void> {
    const live = this.get(bot, sid);
    if (!live) return;
    this.live.delete(this.key(bot, sid));
    await live.agent.close();
  }

  private reap(): void {
    for (const key of [...this.attached.keys()]) { const [bot,sid] = key.split("/"); if (!this.attachedTo(bot,sid)) void this.pumpBot(bot); }
    const now = Date.now();
    for (const l of this.live.values()) {
      this.io(l.bot, l.sid, "reap session", () => {
        const idle = this.world.bot(l.bot)?.idle_timeout_ms ?? this.world.config.idle_timeout_ms;
        if (!this.isRunning(l.bot, l.sid) && !this.hasViewers(l.bot, l.sid) && now - l.lastActive > idle && !this.pending(l.bot, l.sid).length) {
          void scopedIOAsync(this.scope(l.bot, l.sid, "stop idle process"), () => this.stop(l.bot, l.sid));
        }
      });
    }
  }

  async shutdown(): Promise<void> {
    clearInterval(this.reaper);
    this.closing = true;
    this.startupStop.abort();
    for (const a of this.attached.values()) for (const w of a.wake.splice(0)) w();
    await Promise.race([Promise.allSettled([...this.starting.values()]), new Promise((r) => setTimeout(r, 3000).unref())]);
    await Promise.all([...this.live.values()].map((l) => this.stop(l.bot, l.sid)));
  }

  private attachedTo(bot: string, sid: string) {
    const a = this.attached.get(this.key(bot, sid));
    if (!a) return undefined;
    try { process.kill(a.pid, 0); return a; } catch { this.detach(bot, sid); return undefined; }
  }

  isAttached(bot: string, sid: string): boolean {
    return !!this.attachedTo(bot, sid);
  }

  private persistTerminals(): void {
    const dir = join(this.world.home, "secrets"); mkdirSync(dir, {recursive:true, mode:0o700});
    const path = join(dir,"terminals.json"), tmp = path + ".tmp";
    const records = Object.fromEntries([...this.attached].map(([key,{wake,...value}]) => [key,value]));
    writeFileSync(tmp, JSON.stringify(records), {mode:0o600}); renameSync(tmp,path);
  }

  attach(bot: string, sid: string, pid: number, token = "", engine = "pi"): void {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new HttpError(400,"invalid terminal pid");
    try { process.kill(pid,0); } catch { throw new HttpError(400,"terminal process is not live"); }
    if (this.isRunning(bot,sid) || this.starting.has(this.key(bot,sid)) || this.get(bot,sid)) throw new HttpError(409,"session is held by a daemon engine");
    const digest = createHash("sha256").update(token).digest("hex"), old = this.attachedTo(bot,sid);
    if (old && old.tokenHash !== digest) throw new HttpError(409,"session already has a terminal owner");
    this.attached.set(this.key(bot, sid), { pid, box: old?.box ?? [], wake: old?.wake ?? [], tokenHash: digest, engine });
    this.persistTerminals();
    this.emit(bot, sid, { type: "outbound_changed" });
    void this.pump(bot, sid);
  }

  detach(bot: string, sid: string): void {
    const a = this.attached.get(this.key(bot, sid));
    if (!a) return;
    this.attached.delete(this.key(bot, sid));
    this.persistTerminals();
    this.emit(bot, sid, { type: "outbound_changed" });
    for (const w of a.wake.splice(0)) w();
    if (a.box.length) this.setPending(bot, sid, [...a.box, ...this.legacyPending(bot, sid)]);
    void this.pumpBot(bot);
  }

  async mailbox(bot: string, sid: string, waitMs: number): Promise<Pending[]> {
    const a = this.attachedTo(bot, sid);
    if (!a) throw new HttpError(409, "not attached");
    if (!a.box.length) await new Promise<void>((resolve) => { a.wake.push(resolve); setTimeout(resolve, waitMs).unref(); });
    const messages = a.box.splice(0); this.persistTerminals(); return messages;
  }
}
