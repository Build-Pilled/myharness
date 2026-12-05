import { mkdirBelow } from "./scoped-io.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { claudeConfigDir, transcriptFile } from "./engines/claude-code.ts";
import { layout } from "./home.ts";
import { latestContinuation } from "./continuation.ts";
import { CONTRACT_VERSION } from "./prompt.ts";

export type Origin = "person" | "bot" | "routine" | "fork";
export type SessionRef = { bot: string; session: string };

export type SessionMeta = {
  id: string;
  title: string;
  file: string | null;
  folder: string | null;
  origin: Origin;
  created: string;
  last_turn: string | null;
  reply_to: SessionRef | null;
  forked_from: { session: string; entry: string | null } | null;
  routine: string | null;
  archived: boolean;
  unread: boolean;
  contract: number;
  engine?: "pi" | "claude-code";
  launch?: { requestedModel?: string; requestedThinking: string; model?: string; thinking: string; notice?: string };
  failed?: string | null;
  continued_as?: string | null;
  continues?: string[];
  fork_at?: string | null;
  marked_idle?: string | null;
};

export type SessionIndex = { folders: string[] };

export class AmbiguousSessionError extends Error {
  constructor(ref: string, bot: string, count: number) {
    super(`ambiguous session prefix ${JSON.stringify(ref)}: matches ${count} sessions for ${bot}; use a longer id from \`myharness sessions ${bot} --all\` or a full id`);
  }
}

export function sessionIdPrefixes(sessions: readonly { id: string }[]): Map<string, string> {
  const ids = [...new Set(sessions.map((s) => s.id))].sort();
  return new Map(ids.map((id, i) => {
    let length = Math.min(8, id.length);
    for (const other of [ids[i - 1], ids[i + 1]]) {
      if (!other) continue;
      let common = 0;
      while (common < id.length && common < other.length && id[common] === other[common]) common++;
      length = Math.max(length, Math.min(common + 1, id.length));
    }
    return [id, id.slice(0, length)];
  }));
}

export const DEFAULT_TITLE = "New session";

export function nowIso(date = new Date(), milliseconds = false): string {
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  const local = new Date(date.getTime() + off * 60000).toISOString().slice(0, milliseconds ? 23 : 19);
  return `${local}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

export function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

export function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return fallback; }
}

export class SessionStore {
  readonly dir: string;
  readonly bot: string;

  constructor(home: string, bot: string) {
    this.bot = bot;
    this.dir = layout(home).sessions(bot);
  }

  private metaPath(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  get(id: string): SessionMeta | undefined {
    const m = readJson<SessionMeta | null>(this.metaPath(id), null);
    return m ?? undefined;
  }

  list(): SessionMeta[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((n) => /^[^.]+\.json$/.test(n) && n !== "index.json")
      .map((n) => this.get(n.slice(0, -5)))
      .filter((m): m is SessionMeta => !!m && typeof m === "object" && typeof m.id === "string" && typeof m.created === "string")
      .sort((a, b) => Date.parse(b.last_turn ?? b.created) - Date.parse(a.last_turn ?? a.created));
  }

  create(init: Partial<SessionMeta> & { title: string; origin: Origin }): SessionMeta {
    mkdirBelow(join(this.dir, ".."), this.dir);
    const meta: SessionMeta = {
      id: init.id ?? randomUUID(),
      title: init.title,
      file: init.file ?? null,
      folder: init.folder ?? null,
      origin: init.origin,
      created: nowIso(),
      last_turn: null,
      reply_to: init.reply_to ?? null,
      forked_from: init.forked_from ?? null,
      routine: init.routine ?? null,
      archived: false,
      unread: false,
      contract: CONTRACT_VERSION,
      ...(init.engine ? { engine: init.engine } : {}),
      ...(init.fork_at !== undefined ? { fork_at: init.fork_at } : {}),
    };
    if (init.folder) this.addFolder(init.folder);
    writeJson(this.metaPath(meta.id), meta);
    return meta;
  }

  update(id: string, patch: Partial<SessionMeta>): SessionMeta {
    const meta = JSON.parse(readFileSync(this.metaPath(id), "utf8")) as SessionMeta | null;
    if (!meta) throw new Error(`no session ${id} for bot ${this.bot}`);
    const next = { ...meta, ...patch, id };
    if (patch.folder) this.addFolder(patch.folder);
    writeJson(this.metaPath(id), next);
    return next;
  }

  paths(id: string): string[] {
    const meta = this.get(id);
    const found = meta?.engine === "claude-code" ? transcriptFile(meta) : undefined;
    const transcript = found && resolve(found);
    const file = meta?.file ?? this.findPiFile(id);
    return [
      ...(transcript?.startsWith(join(claudeConfigDir(), "projects") + sep) ? [transcript] : []),
      ...(file && !isAbsolute(file) ? [join(this.dir, file)] : []),
      ...[".json", ".rpc.log", ".system.md", ".pending.json", ".outbound.json", ".incoming.json"].map((ext) => join(this.dir, id + ext)),
      join(this.dir, id),
      join(this.dir, "attachments", id),
    ].filter((p) => existsSync(p));
  }

  delete(id: string): void {
    for (const p of this.paths(id)) rmSync(p, { recursive: true, force: true });
  }

  findPiFile(id: string): string | null {
    if (!existsSync(this.dir)) return null;
    return readdirSync(this.dir).find((n) => n.endsWith(`_${id}.jsonl`)) ?? null;
  }

  piFile(id: string): string | null {
    const meta = this.get(id);
    const name = meta?.file ?? this.findPiFile(id);
    if (name && meta && !meta.file) this.update(id, { file: name });
    return name ? join(this.dir, name) : null;
  }

  adoptOrphans(): SessionMeta[] {
    if (!existsSync(this.dir)) return [];
    const adopted: SessionMeta[] = [];
    for (const name of readdirSync(this.dir)) {
      const m = /_([0-9a-f-]{36})\.jsonl$/.exec(name);
      if (!m || existsSync(this.metaPath(m[1]))) continue;
      adopted.push(this.create({ id: m[1], title: "Untitled session", origin: "person", file: name }));
    }
    return adopted;
  }

  index(): SessionIndex {
    const index = readJson<SessionIndex & { main?: unknown }>(join(this.dir, "index.json"), { folders: [] });
    delete index.main;
    return { folders: Array.isArray(index.folders) ? index.folders : [] };
  }

  setIndex(index: SessionIndex): void {
    mkdirBelow(join(this.dir, ".."), this.dir);
    writeJson(join(this.dir, "index.json"), index);
  }

  addFolder(name: string): void {
    const index = this.index();
    if (!index.folders.includes(name)) this.setIndex({ ...index, folders: [...index.folders, name] });
  }

  renameFolder(from: string, to: string): void {
    const index = this.index();
    if (!index.folders.includes(from)) throw new Error(`no folder "${from}"`);
    if (from !== to && index.folders.includes(to)) throw new Error(`a folder "${to}" already exists`);
    this.setIndex({ ...index, folders: index.folders.map((f) => (f === from ? to : f)) });
    for (const s of this.list()) if (s.folder === from) writeJson(this.metaPath(s.id), { ...s, folder: to });
  }

  deleteFolder(name: string): void {
    const index = this.index();
    this.setIndex({ ...index, folders: index.folders.filter((f) => f !== name) });
    for (const s of this.list()) if (s.folder === name) writeJson(this.metaPath(s.id), { ...s, folder: null });
  }

  continueAs(meta: SessionMeta): SessionMeta {
    const next = this.create({ title: meta.title, origin: meta.origin, reply_to: meta.reply_to, folder: meta.folder, routine: meta.routine });
    this.update(meta.id, { continued_as: next.id });
    return this.update(next.id, { continues: [...(meta.continues ?? []), meta.id] });
  }

  latestOf(id: string): SessionMeta | undefined {
    return latestContinuation(id, (id) => this.get(id), () => this.list());
  }

  retiredReason(meta: SessionMeta): string {
    const next = this.latestOf(meta.id);
    return next
      ? `session ${meta.id.slice(0, 8)} was continued as ${next.id.slice(0, 8)} on another engine; open that one`
      : `session ${meta.id.slice(0, 8)} was continued on another engine and that session no longer exists; start a new one`;
  }

  lineage(id: string): Set<string> {
    return new Set([...(this.get(id)?.continues ?? []), id]);
  }

  latest(): SessionMeta {
    return this.list().find((s) => !s.archived) ?? this.create({ title: DEFAULT_TITLE, origin: "person" });
  }

  resolve(ref: string): SessionMeta | undefined {
    if (ref === "latest") return this.latest();
    const exact = this.get(ref);
    if (exact) return exact;
    const sessions = this.list();
    const byId = sessions.filter((m) => m.id.startsWith(ref));
    if (byId.length > 1) throw new AmbiguousSessionError(ref, this.bot, byId.length);
    if (byId.length === 1) return byId[0];
    return sessions.find((m) => m.title === ref);
  }
}
