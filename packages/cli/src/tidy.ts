import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { layout, myharnessHome } from "../../shared/src/home.ts";
import { SessionStore, type SessionMeta } from "../../shared/src/sessions.ts";
import { str, UsageError, type Args } from "./args.ts";

const DAY = 86_400_000;
const isStale = (meta: SessionMeta, days: number, now = Date.now()) => now - Date.parse(meta.last_turn ?? meta.created) > days * DAY;

export function sessionArchive(home: string = myharnessHome()): string {
  return join(home, "session-archive");
}

export function staleSessions(home: string, days: number, now = Date.now()): { bot: string; meta: SessionMeta; paths: string[] }[] {
  const bots = layout(home).bots;
  if (!existsSync(bots)) return [];
  return readdirSync(bots).flatMap((bot) => {
    const store = new SessionStore(home, bot);
    return store.list()
      .filter((m) => isStale(m, days, now))
      .map((meta) => ({ bot, meta, paths: store.paths(meta.id) }));
  });
}

export function cmdTidy(home: string, args: Args, archive = sessionArchive(home)): void {
  const days = Number(str(args, "days") ?? 15);
  if (!(days > 0) || !Number.isFinite(days)) throw new UsageError("usage: myharness tidy [--days n] [--list] [--put-back <session id>]");
  const putBack = args.flags["put-back"];
  if (putBack !== undefined) {
    if (typeof putBack !== "string") throw new UsageError("usage: myharness tidy --put-back <session id or its first characters>");
    const done = putBackSession(home, putBack, archive);
    console.log(`${done.bot}  ${done.id.slice(0, 8)}  ${done.title}  put back (${done.files} file${done.files === 1 ? "" : "s"}, from ${join(archive, done.date)}; without the work/ scratch, which the tidy deleted).`);
    return;
  }
  if (args.flags.list) {
    const rows = archivedSessions(archive);
    for (const r of rows) console.log(`${r.date}  ${r.bot}  ${r.id.slice(0, 8)}  ${r.title}`);
    console.log(`${rows.length} session${rows.length === 1 ? "" : "s"} in ${archive}, kept permanently.`);
    return;
  }
  const stale = staleSessions(home, days);
  const failed: string[] = [];
  let moved = 0;
  for (const { bot, meta: candidate } of stale) {
    try {
      const store = new SessionStore(home, bot);
      const paths = store.paths(candidate.id);
      const meta = store.get(candidate.id);
      if (!meta || !isStale(meta, days)) continue;
      archiveSession(archive, home, bot, meta, paths);
      moved++;
      console.log(`${bot}  ${meta.id.slice(0, 8)}  ${(meta.last_turn ?? meta.created).slice(0, 10)}  ${meta.title}`);
    } catch (e) {
      failed.push(`${bot} ${candidate.id.slice(0, 8)}: ${(e as Error).message}`);
    }
  }
  console.log(`${moved} session${moved === 1 ? "" : "s"} idle for more than ${days} days archived to ${archive}.`);
  if (failed.length) throw new Error(`${failed.length} session${failed.length === 1 ? "" : "s"} could not be archived:\n  ${failed.join("\n  ")}`);
}

type Manifest = { bot: string; id: string; title: string; tidied: string; moved: { from: string; to: string }[] };

const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const DATE_DIR = /^(\d{4})-(\d{2})-(\d{2})$/;
const MANIFESTS = "@sessions";
const OUTSIDE = "@outside";

function slot(archive: string, home: string, day: string, path: string): string {
  const rel = relative(home, path);
  const inside = rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
  return join(archive, day, inside ? rel : join(OUTSIDE, path));
}

function undo(moves: { from: string; to: string }[]): string {
  const stuck: string[] = [];
  for (const m of moves) { try { renameSync(m.from, m.to); } catch { stuck.push(`${m.from} (belongs at ${m.to})`); } }
  return stuck.length ? `; these files could not be moved back and are left where they are: ${stuck.join(", ")}` : "";
}

export function archiveSession(archive: string, home: string, bot: string, meta: SessionMeta, paths: string[], now = new Date()): string {
  const day = localDate(now);
  const moved: Manifest["moved"] = [];
  try {
    rmSync(layout(home).workspace(bot, meta.id), { recursive: true, force: true });
    for (const from of paths) {
      const to = slot(archive, home, day, from);
      if (existsSync(to)) throw new Error(`${to} already exists`);
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
      moved.push({ from, to });
    }
    const relativePath = (path: string) => { const rel=relative(home,path);return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? path : rel; };
    const manifest: Manifest = { bot, id: meta.id, title: meta.title, tidied: now.toISOString(), moved: moved.map(({from,to})=>({from:relativePath(from),to:relativePath(to)})) };
    const file = join(archive, day, MANIFESTS, `${bot}--${meta.id}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
  } catch (e) {
    const stranded = undo(moved.reverse().map((m) => ({ from: m.to, to: m.from })));
    throw new Error(`could not archive session ${meta.id}: ${(e as Error).message}${stranded}`);
  }
  return day;
}

export function archivedSessions(archive: string): (Manifest & { date: string })[] {
  if (!existsSync(archive)) return [];
  return readdirSync(archive).filter((d) => DATE_DIR.test(d)).sort().reverse().flatMap((date) => {
    const dir = join(archive, date, MANIFESTS);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((n) => n.endsWith(".json")).sort().flatMap((n) => {
      try { return [{ ...(JSON.parse(readFileSync(join(dir, n), "utf8")) as Manifest), date }]; } catch { return []; }
    });
  });
}

export function putBackSession(home: string, prefix: string, archive = sessionArchive(home)): { bot: string; id: string; title: string; date: string; files: number } {
  if (prefix.length < 4) throw new UsageError("give at least the first 4 characters of the session id (myharness tidy --list shows them)");
  const hits = archivedSessions(archive).filter((m) => m.id.startsWith(prefix));
  if (!hits.length) throw new Error(`no archived session starts with ${prefix} (myharness tidy --list)`);
  if (new Set(hits.map((m) => m.id)).size > 1) throw new Error(`${prefix} matches ${hits.length} sessions: ${hits.map((m) => m.id.slice(0, 8)).join(", ")}; give more characters`);
  const stored = hits[0];
  const m = {...stored,moved:stored.moved.map(f=>({from:isAbsolute(f.from)?f.from:join(home,f.from),to:join(home,f.to)}))};
  const missing = m.moved.find(f=>!existsSync(f.to) || (isAbsolute(stored.moved[m.moved.indexOf(f)].from) && !existsSync(dirname(f.from))));
  if (missing) throw new Error(`cannot put back: missing source or parent for ${missing.from}`);
  const clash = m.moved.find((f) => existsSync(f.from));
  if (clash) throw new Error(`cannot put back: ${clash.from} exists already`);
  const back: Manifest["moved"] = [];
  try {
    for (const f of m.moved) {
      mkdirSync(dirname(f.from), { recursive: true });
      renameSync(f.to, f.from);
      back.push(f);
    }
  } catch (e) {
    const stranded = undo(back.reverse().map((f) => ({ from: f.from, to: f.to })));
    throw new Error(`could not put session ${m.id} back: ${(e as Error).message}${stranded}`);
  }
  rmSync(join(archive, m.date, MANIFESTS, `${m.bot}--${m.id}.json`), { force: true });
  pruneEmpty(join(archive, m.date));
  return { bot: m.bot, id: m.id, title: m.title, date: m.date, files: m.moved.length };
}

function pruneEmpty(dir: string): boolean {
  if (!existsSync(dir)) return true;
  let empty = true;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && pruneEmpty(join(dir, e.name))) continue;
    empty = false;
  }
  if (empty) rmSync(dir, { recursive: true, force: true });
  return empty;
}

