import { scopedIO, scopedIOAsync } from "../../shared/src/scoped-io.ts";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { layout } from "../../shared/src/home.ts";
import { cronOf, formatInZone, loadRoutines, oneShotAt, type Routine } from "../../shared/src/routines.ts";
import { SessionStore, type SessionMeta } from "../../shared/src/sessions.ts";
import { HttpError } from "./http.ts";
import type { Daemon } from "./daemon.ts";

export type RunRecord = { ts: string; session: string | null; status: "started" | "skipped-overlap" | "missed"; ended: string | null; manual?: boolean };

export class Scheduler {
  private d: Daemon;
  private timer?: NodeJS.Timeout;
  private lastTick = new Date();
  private running = new Map<string, { bot: string; routine: string; ts: string }>();

  constructor(d: Daemon) {
    this.d = d;
  }

  routines(): Routine[] {
    const tz = this.d.world.config.tz;
    return this.d.world.botIds.flatMap((bot) => scopedIO({ bot, path: layout(this.d.world.home).routines(bot), operation: "load routines" }, () => loadRoutines(this.d.world.home, bot, tz)) ?? []);
  }

  start(now = new Date(), { timer = true }: { timer?: boolean } = {}): void {
    this.lastTick = now;
    this.logMissed(now);
    if (!timer) return;
    this.timer = setInterval(() => void this.tick(new Date()), 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now: Date): Promise<void> {
    const from = this.lastTick;
    this.lastTick = now;
    for (const r of this.routines()) {
      await scopedIOAsync({ bot: r.bot, session: r.session, path: r.file, operation: "routine tick" }, async () => {
        if (!r.enabled) return;
        const once = oneShotAt(r);
        if (once) {
          if (this.runs(r).some((run) => run.status === "started" && run.ts === once.toISOString())) {
            this.removeOneShot(r);
          } else if (once <= now && !this.busy(r)) {
            await this.fire(r, once);
          }
          return;
        }
        const due = occurrences(r, from, now);
        if (!due.length) return;
        for (const missed of due.slice(0, -1)) this.record(r, { ts: missed.toISOString(), session: null, status: "missed", ended: null });
        await this.fire(r, due.at(-1)!);
      });
    }
  }

  private logMissed(now: Date): void {
    for (const r of this.routines()) {
      scopedIO({ bot: r.bot, session: r.session, path: r.file, operation: "missed routines" }, () => {
        if (!r.enabled || oneShotAt(r)) return;
        const last = this.runs(r).at(-1);
        if (!last) return;
        for (const t of occurrences(r, new Date(last.ts), now).slice(0, 50)) this.record(r, { ts: t.toISOString(), session: null, status: "missed", ended: null });
      });
    }
  }

  private busy(r: Routine): string | undefined {
    return [...this.running.entries()].find(([sid, run]) => run.bot === r.bot && run.routine === r.name && this.d.procs.isRunning(r.bot, sid))?.[0];
  }

  async fire(r: Routine, at: Date, manual = false): Promise<RunRecord> {
    const store = new SessionStore(this.d.world.home, r.bot);
    const once = oneShotAt(r);
    const busy = this.busy(r);
    if (busy) return this.record(r, { ts: at.toISOString(), session: busy, status: "skipped-overlap", ended: null, manual });
    const session = this.sessionFor(store, r, at);
    const text = `[routine ${r.name} · ${formatInZone(at, r.tz)}]\n${r.body}`;
    const rec = this.record(r, { ts: at.toISOString(), session: session.id, status: "started", ended: null, manual });
    this.running.set(session.id, { bot: r.bot, routine: r.name, ts: rec.ts });
    const out = await this.d.procs.deliver(r.bot, session.id, { text, from: `routine:${r.name}` });
    if (out.error) {
      const detail = once ? `One-shot routine ${r.name} scheduled for ${formatInZone(once, r.tz)}: ${out.error}` : out.error;
      void this.d.incidents.raise({ bot: r.bot, session: out.session, kind: "could-not-start", detail });
    }
    if (once) this.removeOneShot(r);
    this.d.broadcast({ type: "routine_run", bot: r.bot, routine: r.name, session: session.id, manual });
    return rec;
  }

  private sessionFor(store: SessionStore, r: Routine, at: Date): SessionMeta {
    const sessions = store.list();
    const target = sessions.find((s) => s.id === r.session);
    if (target) return target;
    if (r.session === "fresh") {
      return store.create({ title: `${r.title} ${formatInZone(at, r.tz).slice(0, 16)}`, origin: "routine", routine: r.name, folder: r.folder });
    }
    const sticky = sessions.find((s) => s.title === r.session && (s.routine === r.name || r.session === "main"));
    return sticky ?? store.create({ title: r.session, origin: "routine", routine: r.name, folder: r.folder });
  }

  settled(bot: string, sid: string): void {
    const run = this.running.get(sid);
    if (!run || run.bot !== bot) return;
    this.running.delete(sid);
    const r = this.routines().find((x) => x.bot === bot && x.name === run.routine);
    if (!r) return;
    const runs = this.runs(r);
    const i = runs.findLastIndex((x) => x.session === sid && x.ts === run.ts && x.status === "started");
    if (i >= 0) {
      runs[i] = { ...runs[i], ended: new Date().toISOString() };
      this.writeRuns(r, runs);
    }
  }

  async runNow(bot: string, name: string): Promise<RunRecord> {
    const r = this.routines().find((x) => x.bot === bot && x.name === name);
    if (!r) throw new HttpError(404, `no routine "${name}" for ${bot}`);
    return this.fire(r, new Date(), true);
  }

  private removeOneShot(r: Routine): void {
    const path = relative(this.d.world.home, r.file);
    this.d.history.commitQuietly([path], { kind: "external" }, `one-shot ${r.bot}/${r.name}: scheduled`);
    rmSync(r.file, { force: true });
    rmSync(this.runsFile(r), { force: true });
    this.d.history.commitQuietly([path], { kind: "external" }, `one-shot ${r.bot}/${r.name}: fired`);
  }

  private runsFile(r: Routine): string {
    return join(layout(this.d.world.home).routines(r.bot), `${r.name}.runs.jsonl`);
  }

  runs(r: Routine): RunRecord[] {
    const file = this.runsFile(r);
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }

  private writeRuns(r: Routine, runs: RunRecord[]): void {
    const file = this.runsFile(r);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, runs.slice(-500).map((x) => JSON.stringify(x)).join("\n") + "\n");
    renameSync(tmp, file);
  }

  private record(r: Routine, rec: RunRecord): RunRecord {
    const runs = this.runs(r);
    runs.push(rec);
    this.writeRuns(r, runs);
    return rec;
  }
}

export function occurrences(r: Pick<Routine, "schedule" | "tz">, from: Date, to: Date, limit = 1000): Date[] {
  const cron = cronOf(r);
  const out: Date[] = [];
  let cursor: Date | null = from;
  while (out.length < limit) {
    cursor = cron.nextRun(cursor);
    if (!cursor || cursor > to) break;
    out.push(cursor);
  }
  return out;
}
