import { closeSync, existsSync, realpathSync, fsyncSync, fstatSync, ftruncateSync, openSync, writeFileSync } from "node:fs";
import { join, relative, dirname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import type { TaskRow, TaskLoadedValue, TaskRecord, TaskSnapshot } from "../../shared/src/tasks.ts";
import { HttpError } from "./http.ts";

function confined(home: string, path: string) {
  if (!existsSync(path)) return;
  const rel = relative(realpathSync(home),realpathSync(path));
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) throw new HttpError(400,"task data path is outside the harness home");
}
function open(home: string, write = false): DatabaseSync | undefined {
  const path = join(home, "tasks/factory.db");
  confined(home, dirname(path));
  if (existsSync(path)) confined(home,path);
  const journal = join(home,"tasks/task-edits.jsonl"); if (existsSync(journal)) confined(home,journal);
  if (!existsSync(path)) return undefined;
  const uri = pathToFileURL(path); uri.searchParams.set("mode", write ? "rw" : "ro");
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(uri.href, { readOnly: !write });
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

type DbValue = string | number | null | Uint8Array;
const wire = (v: DbValue): TaskLoadedValue => v instanceof Uint8Array ? { blob: Buffer.from(v).toString("base64") } : v;
const display = (v: DbValue): string | number | null => v instanceof Uint8Array ? new TextDecoder().decode(v) : v;
function record(raw: Record<string, DbValue>): TaskRecord {
  const row: Record<string, string | number | null> = {}, loaded: Record<string, TaskLoadedValue> = {}, readOnly: string[] = [];
  for (const [field, value] of Object.entries(raw)) {
    row[field] = display(value); loaded[field] = wire(value);
    if (value instanceof Uint8Array) {
      try { new TextDecoder("utf-8", { fatal: true }).decode(value); }
      catch { readOnly.push(field); }
    }
  }
  return { row: row as TaskRow, loaded, readOnly, key: JSON.stringify(loaded.id) };
}
function fromWire(v: unknown): DbValue {
  if (v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) return v;
  if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && "blob" in v && typeof v.blob === "string") {
    const bytes = Buffer.from(v.blob, "base64");
    if (bytes.toString("base64") === v.blob) return bytes;
  }
  throw new HttpError(400, "invalid loaded column value");
}

export function listTasks(home: string): TaskSnapshot {
  const db = open(home);
  if (!db) return { exists: false, tasks: [], pending: [] };
  try {
    db.exec("BEGIN");
    const tasks = (db.prepare("SELECT * FROM tasks").all() as Record<string, DbValue>[]).map(record);
    const pending = db.prepare("SELECT id FROM tasks WHERE status NOT IN ('done','cancelled')").all().map((r) => JSON.stringify(wire(r.id as DbValue)));
    db.exec("COMMIT");
    return { exists: true, tasks, pending };
  } finally { db.close(); }
}

export function editTask(home: string, id: string, body: unknown): TaskRecord {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "expected a Tasks action");
  const b = body as Record<string, unknown>;
  const action = b.action;
  if (!["edit", "done", "cancel"].includes(String(action))) throw new HttpError(400, "unknown Tasks action");
  const allowed = action === "edit" ? ["action", "updated_at", "loaded", "title", "prompt"] : ["action", "updated_at", "loaded", "reason"];
  for (const key of Object.keys(b)) if (!allowed.includes(key)) throw new HttpError(400, `field ${key} is not editable`);
  if (!(b.updated_at === null || (typeof b.updated_at === "number" && Number.isSafeInteger(b.updated_at)))) throw new HttpError(400, "loaded updated_at is required (unix seconds or NULL)");
  if (action === "edit") {
    if (!("title" in b || "prompt" in b)) throw new HttpError(400, "title or prompt is required");
    for (const field of ["title", "prompt"]) if (field in b && typeof b[field] !== "string") throw new HttpError(400, `${field} must be text`);
  } else if (b.reason !== undefined && typeof b.reason !== "string") throw new HttpError(400, "reason must be text");
  if (!b.loaded || typeof b.loaded !== "object" || Array.isArray(b.loaded)) throw new HttpError(400, "loaded task row is required");
  const loaded = b.loaded as Record<string, unknown>;
  const rawId = fromWire(loaded.id);
  if (display(rawId) !== id) throw new HttpError(400, "loaded task ID does not match request");
  const db = open(home, true);
  if (!db) throw new HttpError(404, "factory.db does not exist; reload");
  let journal: number | undefined;
  let length = 0;
  let inTransaction = false;
  try {
    db.exec("BEGIN IMMEDIATE"); inTransaction = true;
    const raw = db.prepare("SELECT * FROM tasks WHERE id IS ?").get(rawId) as Record<string, DbValue> | undefined;
    if (!raw) throw new HttpError(404, "task no longer exists; reload");
    const prior = record(raw);
    const old = prior.row;
    const columns = Object.keys(raw);
    if (Object.keys(loaded).length !== columns.length || columns.some((c) => !Object.hasOwn(loaded, c))) throw new HttpError(400, "send every column of the loaded task row");
    const same = db.prepare(`SELECT 1 FROM tasks WHERE id IS ? AND ${columns.map((c) => `"${c.replaceAll('"', '""')}" IS ?`).join(" AND ")}`).get(rawId, ...columns.map((c) => fromWire(loaded[c])));
    if (loaded.updated_at !== b.updated_at || !same) throw new HttpError(409, "changed since you loaded it, reload");
    const changes: Record<string, string> = {};
    if (action === "edit") {
      for (const field of ["title", "prompt"]) if (field in b) {
        if (prior.readOnly.includes(field)) throw new HttpError(400, `${field} contains invalid UTF-8 and is read-only`);
        if (b[field] !== old[field]) changes[field] = b[field] as string;
      }
    } else {
      if ((action === "done" && old.status === "done") || (action === "cancel" && old.status === "cancelled")) throw new HttpError(400, `task is already ${old.status}`);
      if (prior.readOnly.includes("result")) throw new HttpError(400, "result contains invalid UTF-8 and is read-only");
      const reason = typeof b.reason === "string" ? b.reason.trim() : "";
      if (action === "done" && old.kind === "decision" && !reason) throw new HttpError(400, "A decision marked done requires the captain's answer as a reason.");
      changes.status = action === "done" ? "done" : "cancelled";
      const now = new Date();
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const line = `Person ${day} (via Tasks): ${action === "done" ? "marked done" : "cancelled"}${reason ? ` — ${reason}` : ""}`;
      changes.result = `${old.result ?? ""}${old.result && !old.result.endsWith("\n") ? "\n" : ""}${line}`;
    }
    const fields = Object.keys(changes).filter((field) => changes[field] !== old[field]);
    if (fields.length) {
      db.prepare(`UPDATE tasks SET ${fields.map((f) => `${f} = ?`).join(", ")}, updated_at = strftime('%s','now') WHERE id IS ?`).run(...fields.map((f) => changes[f]), rawId);
      const ts = Number((db.prepare("SELECT strftime('%s','now') AS ts").get()!).ts);
      journal = openSync(join(home, "tasks/task-edits.jsonl"), "a+");
      length = fstatSync(journal).size;
      writeFileSync(journal, fields.map((field) => JSON.stringify({ ts, id, field, old: old[field], new: changes[field], by: "person", via: "tasks-ui" }) + "\n").join(""));
      fsyncSync(journal);
    }
    const saved = record(db.prepare("SELECT * FROM tasks WHERE id IS ?").get(rawId) as Record<string, DbValue>);
    db.exec("COMMIT"); inTransaction = false;
    return saved;
  } catch (e) {
    if (journal !== undefined) { ftruncateSync(journal, length); fsyncSync(journal); }
    if (inTransaction) db.exec("ROLLBACK");
    throw e;
  } finally {
    if (journal !== undefined) closeSync(journal);
    db.close();
  }
}
