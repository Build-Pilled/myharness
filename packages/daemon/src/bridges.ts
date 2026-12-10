import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { bridgeKey, layout } from "../../shared/src/home.ts";
import { nowIso } from "../../shared/src/sessions.ts";
import { activityOrder, type ActivityPage, type ActivityPosition, type BridgeMessage } from "../../shared/src/activity.ts";
import { HttpError } from "./http.ts";

export type LinkKind = "first-message" | "introduction" | "user";
export type Link = { a: string; b: string; created: string; by: string; kind: LinkKind; note: string };
export type LogEntry = BridgeMessage;

export class Bridges {
  private home: string;

  constructor(home: string) {
    this.home = home;
  }

  dir(a: string, b: string): string {
    return layout(this.home).bridge(a, b);
  }

  linkRel(a: string, b: string): string {
    return `bridges/${bridgeKey(a, b)}/link.toml`;
  }

  link(a: string, b: string): Link | undefined {
    const file = join(this.dir(a, b), "link.toml");
    if (!existsSync(file)) return undefined;
    try {
      const raw = parseToml(readFileSync(file, "utf8")) as Record<string, unknown>;
      const [x, y] = [a, b].sort();
      return {
        a: x, b: y,
        created: String(raw.created ?? ""),
        by: String(raw.by ?? "user"),
        kind: (raw.kind as LinkKind) ?? "user",
        note: String(raw.note ?? ""),
      };
    } catch {
      return undefined;
    }
  }

  connected(a: string, b: string): boolean {
    return !!this.link(a, b);
  }

  connect(a: string, b: string, by: string, kind: LinkKind, note = ""): Link {
    const dir = this.dir(a, b);
    mkdirSync(dir, { recursive: true });
    const created = nowIso();
    writeFileSync(join(dir, "link.toml"), stringifyToml({ created, by, kind, note }) + "\n");
    const [x, y] = [a, b].sort();
    return { a: x, b: y, created, by, kind, note };
  }

  connectUser(a: string, b: string, note?: string): { link: Link; changed: boolean } {
    const existing = this.link(a, b);
    if (!existing) return { link: this.connect(a, b, "user", "user", note ?? ""), changed: true };
    if (note === undefined || note === existing.note) return { link: existing, changed: false };
    const link = { ...existing, note };
    const { created, by, kind } = link;
    writeFileSync(join(this.dir(a, b), "link.toml"), stringifyToml({ created, by, kind, note }) + "\n");
    return { link, changed: true };
  }

  disconnect(a: string, b: string): void {
    rmSync(join(this.dir(a, b), "link.toml"), { force: true });
  }

  peers(bot: string): string[] {
    return this.list().filter((l) => l.a === bot || l.b === bot).map((l) => (l.a === bot ? l.b : l.a)).sort();
  }

  list(): Link[] {
    const root = layout(this.home).bridges;
    if (!existsSync(root)) return [];
    return readdirSync(root)
      .map((name) => name.split("--"))
      .filter((p) => p.length === 2)
      .map(([a, b]) => this.link(a, b))
      .filter((l): l is Link => !!l);
  }

  append(entry: LogEntry): void {
    const dir = this.dir(entry.from.bot, entry.to.bot);
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "log.jsonl"), JSON.stringify(entry) + "\n");
  }

  log(a: string, b: string, limit = 500): LogEntry[] {
    return readLogFile(join(this.dir(a, b), "log.jsonl")).slice(-limit);
  }

  activity(before?: string): ActivityPage {
    let cursor: ActivityPosition | undefined;
    if (before) {
      try {
        const value = JSON.parse(Buffer.from(before, "base64url").toString("utf8"));
        if (typeof value.ts !== "string" || typeof value.id !== "string" || !Number.isFinite(Date.parse(value.ts))) throw new Error();
        cursor = value;
      } catch { throw new HttpError(400, "invalid activity cursor"); }
    }
    const root = layout(this.home).bridges;
    const all = !existsSync(root) ? [] : readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.split("--").length === 2)
      .flatMap((e) => readLogFile(join(root, e.name, "log.jsonl")))
      .filter((e) => ["message", "auto-reply", "introduction"].includes(e.kind) && typeof e.id === "string" && typeof e.text === "string" && Number.isFinite(Date.parse(e.ts)) && e.from?.bot && e.from?.session && e.to?.bot && e.to?.session)
      .sort(activityOrder);
    const remaining = cursor ? all.filter((e) => activityOrder(e, cursor!) > 0) : all;
    const items = remaining.slice(0, 100);
    const last = items.at(-1);
    return { items, total: all.length, next: remaining.length > items.length && last ? Buffer.from(JSON.stringify({ ts: last.ts, id: last.id })).toString("base64url") : null };
  }

  of(bot: string, sid: string): LogEntry[] {
    return this.list()
      .filter((l) => l.a === bot || l.b === bot)
      .flatMap((l) => this.log(l.a, l.b))
      .filter((e) => e.kind === "message" && ((e.from.bot === bot && e.from.session === sid) || (e.to.bot === bot && e.to.session === sid)))
      .sort((x, y) => x.ts.localeCompare(y.ts));
  }

  markDelivered(entry: LogEntry, error?: string): void {
    const dir = this.dir(entry.from.bot, entry.to.bot);
    appendFileSync(join(dir, "log.jsonl"), JSON.stringify({ id: entry.id, delivered: nowIso(), ...(error ? { error } : {}) }) + "\n");
  }

  undelivered(): LogEntry[] {
    return this.list().flatMap((l) => this.log(l.a, l.b)).filter((e) => !e.delivered);
  }
}

export function readLogFile(file: string): LogEntry[] {
  if (!existsSync(file)) return [];
  const byId = new Map<string, LogEntry>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      byId.set(e.id, { ...byId.get(e.id), ...e });
    } catch {   }
  }
  return [...byId.values()];
}
