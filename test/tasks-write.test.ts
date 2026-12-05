import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome } from "./support/fixture.ts";
import { startDaemon, ownerAuth } from "./support/daemon.ts";

test("Tasks HTTP writes: allowlist, NULL-safe stale guard, append-only outcomes and per-field journal", async () => {
  const mock = new MockLLM();
  await mock.start();
  const { home, root, env } = makeHome(mock, []);
  mkdirSync(join(home, "tasks"));
  const db = new DatabaseSync(join(home, "tasks/factory.db"));
  db.exec(`CREATE TABLE tasks (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL,
    project_id TEXT, repo TEXT, branch TEXT, status TEXT NOT NULL,
    gate_kind TEXT, gate_ref TEXT, result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER
  );
  INSERT INTO tasks VALUES ('TEST-1','ship','Old title','Old prompt',NULL,NULL,NULL,'underway',NULL,NULL,'PR URL and report path',1793000000,NULL);
  INSERT INTO tasks VALUES ('TEST-D1','decision','Question','Choose',NULL,NULL,NULL,'blocked','captain',NULL,'Prior evidence',1793000000,1793000001);
  CREATE TRIGGER ts_guard BEFORE UPDATE ON tasks WHEN NEW.updated_at NOT GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
  BEGIN SELECT RAISE(ABORT, 'updated_at must be unix seconds'); END;`);
  const { d, url } = await startDaemon(home, env);
  const logPath = join(home, "tasks/task-edits.jsonl");
  const lines = (): any[] => existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((s) => JSON.parse(s)) : [];
  const row = (id = "TEST-1") => db.prepare("SELECT * FROM tasks WHERE id=?").get(id)!;
  const snapshot = (id: string) => Object.fromEntries(Object.entries(row(id)).map(([k, v]) => [k, v instanceof Uint8Array ? { blob: Buffer.from(v).toString("base64") } : v]));
  const write = async (id: string, body: Record<string, unknown>) => {
    const r = await fetch(`${url}/tasks/${id}`, { method: "PATCH", headers: { ...ownerAuth(home), "content-type": "application/json" }, body: JSON.stringify({ loaded: { ...snapshot(id), updated_at: body.updated_at }, ...body }) });
    return { status: r.status, body: await r.json() as any };
  };
  try {
    const saved = await write("TEST-1", { updated_at: null, action: "edit", title: "New title", prompt: "New prompt" });
    assert.equal(saved.status, 200, "the real daemon accepts permitted title/prompt edits");
    assert.equal(row().title, "New title");
    assert.equal(row().prompt, "New prompt");
    assert.equal(row().status, "underway");
    assert.equal(row().result, "PR URL and report path");
    assert.equal(typeof row().updated_at, "number");
    assert.deepEqual(lines().map((l) => [l.field, l.old, l.new]), [["title", "Old title", "New title"], ["prompt", "Old prompt", "New prompt"]]);
    assert.equal(lines()[0].ts, lines()[1].ts);
    assert.ok(lines().every((l) => l.by === "person" && l.via === "tasks-ui" && l.id === "TEST-1"));

    const stale = await write("TEST-1", { updated_at: null, action: "edit", title: "Stale" });
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /changed since you loaded it, reload/);
    assert.equal(row().title, "New title");
    assert.equal(lines().length, 2, "stale rejection logs nothing");
    const numericStale = await write("TEST-1", { updated_at: 1793000001, action: "done" });
    assert.equal(numericStale.status, 409);

    for (const field of ["id", "kind", "project_id", "repo", "branch", "gate_kind", "gate_ref", "created_at", "status", "result"]) {
      const denied = await write("TEST-1", { updated_at: row().updated_at, action: "edit", title: "Forbidden", [field]: "hacked" });
      assert.equal(denied.status, 400, `${field} must not be editable`);
    }
    assert.equal(lines().length, 2);
    assert.equal(row().title, "New title");
    const loaded = { ...row() };
    db.prepare("UPDATE tasks SET result = result || '\nCrew update in the same second' WHERE id = ?").run("TEST-1");
    const sameSecond = await write("TEST-1", { updated_at: loaded.updated_at, loaded, action: "edit", title: "Must not overwrite crew" });
    assert.equal(sameSecond.status, 409, "whole-row guard catches changes without a timestamp bump");
    assert.equal(row().title, "New title");
    assert.equal(lines().length, 2);
    const reasonless = await write("TEST-D1", { updated_at: 1793000001, action: "done", reason: "   " });
    assert.equal(reasonless.status, 400);
    assert.equal(row("TEST-D1").status, "blocked");
    assert.equal(lines().length, 2);

    assert.equal((await write("TEST-D1", { updated_at: 1793000001, action: "done", reason: "Use option 2" })).status, 200);
    assert.equal(row("TEST-D1").status, "done");
    assert.match(String(row("TEST-D1").result), /^Prior evidence\nPerson \d{4}-\d{2}-\d{2} \(via Tasks\): marked done — Use option 2$/);
    assert.equal((await write("TEST-1", { updated_at: row().updated_at, action: "cancel", reason: "Superseded" })).status, 200);
    assert.equal(row().status, "cancelled");
    assert.match(String(row().result), /^PR URL and report path\nCrew update in the same second\nPerson \d{4}-\d{2}-\d{2} \(via Tasks\): cancelled — Superseded$/);
    assert.equal(lines().length, 6, "two edited fields, then status+result per action");
    for (const pair of [lines().slice(2, 4), lines().slice(4, 6)]) {
      assert.deepEqual(pair.map((l) => l.field), ["status", "result"]);
      assert.equal(pair[0].ts, pair[1].ts);
      assert.ok(String(pair[1].new).startsWith(String(pair[1].old) + "\n"));
    }
    assert.equal((await write("TEST-D1", { updated_at: row("TEST-D1").updated_at, action: "done", reason: "Duplicate" })).status, 400, "done is not repeated on a done task");
    assert.equal((await write("TEST-1", { updated_at: row().updated_at, action: "cancel" })).status, 400, "cancellation is not repeated on a cancelled task");
    assert.equal(lines().length, 6, "same-status refusals log nothing");
    const blob = Buffer.from("Historical readfile() prompt\nKeep exact bytes.", "utf8");
    db.prepare("UPDATE tasks SET prompt=? WHERE id=?").run(blob, "TEST-1");
    assert.equal((await write("TEST-1", { updated_at: row().updated_at, action: "edit", title: "Blob preserved" })).status, 200);
    assert.deepEqual(row().prompt, new Uint8Array(blob));
    assert.equal(db.prepare("SELECT typeof(prompt) AS t FROM tasks WHERE id=?").get("TEST-1")!.t, "blob");
    assert.equal(lines().length, 7, "only the changed title is logged; BLOB prompt is untouched");
    const beforeBlobChange = snapshot("TEST-1");
    db.prepare("UPDATE tasks SET prompt=? WHERE id=?").run(Buffer.from("Other bytes"), "TEST-1");
    assert.equal((await write("TEST-1", { updated_at: row().updated_at, loaded: beforeBlobChange, action: "edit", title: "Stale blob" })).status, 409);
    assert.equal(lines().length, 7);
    db.prepare("UPDATE tasks SET prompt=? WHERE id=?").run(Buffer.from([0xff, 0xfe]), "TEST-1");
    assert.equal((await write("TEST-1", { updated_at: row().updated_at, action: "edit", prompt: "replacement" })).status, 400, "invalid UTF-8 is read-only");
    assert.equal(lines().length, 7);

  } finally {
    await d.stop(); db.close(); await mock.stop(); rmSync(root, { recursive: true, force: true });
  }
});
