import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureRepo } from "../packages/shared/src/git.ts";
import { DAEMON_OWNED, layout } from "../packages/shared/src/home.ts";
import { staleSessions } from "../packages/cli/src/tidy.ts";
import { addBot, REPO } from "./support/fixture.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";

test("stale sessions: last turn, or creation when there is none, older than the cutoff", () => {
  const home = mkdtempSync(join(tmpdir(), "myharness-tidy-"));
  addBot(home, { id: "solo" });
  const store = new SessionStore(home, "solo");
  const old = store.create({ title: "Old", origin: "person", file: "2026-01-01_x.jsonl" });
  store.update(old.id, { last_turn: "2026-09-01T10:00:00+00:00", archived: true });
  writeFileSync(join(store.dir, "2026-01-01_x.jsonl"), "");
  mkdirSync(join(store.dir, old.id, "work"), { recursive: true });
  mkdirSync(join(store.dir, "attachments", old.id), { recursive: true });
  const recent = store.create({ title: "Recent", origin: "person" });
  store.update(recent.id, { created: "2026-08-01T10:00:00+00:00", last_turn: "2026-09-25T10:00:00+00:00" });
  const untouched = store.create({ title: "Never used", origin: "person" });
  store.update(untouched.id, { created: "2026-09-10T10:00:00+00:00" });

  const now = Date.parse("2026-10-02T10:00:00+00:00");
  const stale = staleSessions(home, 15, now);
  assert.deepEqual(stale.map((s) => s.meta.title).sort(), ["Never used", "Old"]);
  const paths = stale.find((s) => s.meta.id === old.id)!.paths;
  assert.deepEqual(paths.map((p) => p.slice(store.dir.length + 1)).sort(),
    ["2026-01-01_x.jsonl", `${old.id}`, `${old.id}.json`, `attachments/${old.id}`].sort());
  assert.deepEqual(staleSessions(home, 30, now).map((s) => s.meta.title), ["Old"]);
});

test("tidy rechecks a candidate refreshed after its upfront snapshot and preserves its scratch", () => {
  const root = mkdtempSync(join(tmpdir(), "myharness-tidy-recheck-"));
  const home = join(root, "myharness");
  addBot(home, { id: "solo" });
  const store = new SessionStore(home, "solo");
  const first = store.create({ title: "Move first", origin: "person" });
  store.update(first.id, { last_turn: "2020-02-01T00:00:00Z" });
  const resumed = store.create({ title: "Resume during tidy", origin: "person" });
  store.update(resumed.id, { last_turn: "2020-01-01T00:00:00Z" });
  const work = join(store.dir, resumed.id, "work");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "keep.txt"), "keep");
  const code = `
    import { cmdTidy } from './packages/cli/src/tidy.ts';
    import { SessionStore } from './packages/shared/src/sessions.ts';
    const home = ${JSON.stringify(home)}, id = ${JSON.stringify(resumed.id)};
    const log = console.log;
    console.log = (...args) => {
      log(...args);
      if (String(args[0]).includes(${JSON.stringify(first.id.slice(0, 8))})) {
        new SessionStore(home, 'solo').update(id, { last_turn: new Date().toISOString() });
      }
    };
    cmdTidy(home, { words: [], flags: {} });
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: REPO, env: { ...process.env, HOME: join(root, "user") }, encoding: "utf8", timeout: 30_000,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /1 session idle/);
  assert.equal(store.get(first.id), undefined);
  assert.ok(store.get(resumed.id));
  assert.ok(existsSync(join(work, "keep.txt")), "fresh session scratch is not deleted");
});

const tmp = () => mkdtempSync(join(tmpdir(), "myharness-tidy-agent-"));
