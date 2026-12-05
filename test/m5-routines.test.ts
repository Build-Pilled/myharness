import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadAll } from "../packages/shared/src/config.ts";
import { formatInZone, loadRoutines, nextRuns, oneShotAt } from "../packages/shared/src/routines.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { occurrences } from "../packages/daemon/src/scheduler.ts";
import { Daemon } from "../packages/daemon/src/daemon.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { log, show } from "../packages/shared/src/git.ts";
import { ownerAuth, settled } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

function routine(home: string, bot: string, name: string, fm: Record<string, unknown>, body: string) {
  mkdirSync(join(home, "bots", bot, "routines"), { recursive: true });
  const yaml = Object.entries(fm).map(([k, v]) => `${k}: ${typeof v === "string" ? JSON.stringify(v) : v}`).join("\n");
  writeFileSync(join(home, "bots", bot, "routines", `${name}.md`), `---\n${yaml}\n---\n${body}\n`);
}

async function daemon(home: string, env: NodeJS.ProcessEnv) {
  process.env.PI_CODING_AGENT_DIR = env.PI_CODING_AGENT_DIR;
  const d = new Daemon({ home, port: 0, noScheduler: true });
  const url = await d.start();
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, { method, headers: { ...ownerAuth(home), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text();
    if (!r.ok) throw new Error(`${method} ${path}: ${t}`);
    return t ? JSON.parse(t) : undefined;
  };
  return { d, call };
}

test("dates: zones, last day of month, the heartbeat in Asia/Kolkata", () => {
  const hb = { schedule: "6 */6 * * *", tz: "Asia/Kolkata" };
  const next = nextRuns(hb, 2, new Date("2026-09-30T00:00:00Z"));
  assert.deepEqual(next.map((d) => formatInZone(d, hb.tz)), ["2026-09-30 06:06 +05:30", "2026-09-30 12:06 +05:30"]);
  assert.equal(nextRuns({ schedule: "0 9 L * *", tz: "UTC" }, 1, new Date("2026-02-01T00:00:00Z"))[0].toISOString(), "2026-02-28T09:00:00.000Z");
  assert.equal(occurrences({ schedule: "*/15 * * * *", tz: "UTC" }, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T01:00:00Z")).length, 4);
});

test("validation reports bad routines", () => {
  const { home } = makeHome(mock, [{ id: "a" }]);
  routine(home, "a", "bad", { schedule: "* * * *" }, "x");
  routine(home, "a", "zone", { schedule: "0 9 * * *", tz: "Mars/Olympus" }, "x");
  const msgs = loadAll(home).problems.map((p) => p.message);
  assert.ok(msgs.some((m) => /five fields/.test(m)));
  assert.ok(msgs.some((m) => /IANA/.test(m)));
});

test("a scheduled tick fires into the routine's own session with the framing line; disabled routines do not fire", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  routine(home, "fm", "heartbeat", { schedule: "6 */6 * * *", tz: "Asia/Kolkata", enabled: true }, "Check in-flight work.");
  routine(home, "fm", "off", { schedule: "* * * * *", enabled: false }, "never");
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-09-30T00:35:00Z"), { timer: false });
    await d.scheduler.tick(new Date("2026-09-30T00:36:30Z"));
    const own = new SessionStore(home, "fm").list().find((s) => s.routine === "heartbeat")!;
    assert.equal(own.title, "heartbeat", "a routine without a session setting uses a session named after it");
    const view = await settled(call, "fm", own.id, 1);
    assert.equal(view.messages[0].text, "[routine heartbeat · 2026-09-30 06:06 +05:30]\nCheck in-flight work.");
    const [hb] = (await call("GET", "/routines?bot=fm")).filter((r: any) => r.name === "heartbeat");
    await waitUntil(async () => !!(await call("GET", "/routines?bot=fm")).find((r: any) => r.name === "heartbeat").runs.at(-1).ended);
    assert.equal(hb.runs.length, 1);
    assert.equal(hb.runs[0].status, "started");
    assert.equal(new SessionStore(home, "fm").list().length, 1, "the disabled routine did not create anything");
  } finally {
    await d.stop();
  }
});

test("fresh and sticky sessions, overlap skipped, run now", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  routine(home, "fm", "digest", { schedule: "0 * * * *", tz: "UTC", enabled: true, session: "fresh", folder: "Digests" }, "Digest.");
  routine(home, "fm", "watch", { schedule: "30 3 * * *", tz: "UTC", enabled: true, session: "Watch log" }, "Slow check MOCK_SLOW 1500");
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-09-30T00:59:00Z"), { timer: false });
    await d.scheduler.tick(new Date("2026-09-30T01:00:01Z"));
    const ended = async () => (await call("GET", "/routines?bot=fm")).find((r: any) => r.name === "digest").runs.at(-1)?.ended;
    await waitUntil(async () => !!(await ended()));
    await d.scheduler.tick(new Date("2026-09-30T02:00:01Z"));
    await waitUntil(async () => !!(await ended()));
    const digests = new SessionStore(home, "fm").list().filter((s) => s.routine === "digest");
    assert.equal(digests.length, 2, "one fresh session per run");
    assert.ok(digests.every((s) => s.folder === "Digests" && s.origin === "routine"));

    const first = await call("POST", "/routines/fm/watch/run");
    assert.equal(first.status, "started");
    await waitUntil(() => d.procs.isRunning("fm", first.session));
    const second = await call("POST", "/routines/fm/watch/run");
    assert.equal(second.status, "skipped-overlap");
    await settled(call, "fm", first.session, 1);
    const third = await call("POST", "/routines/fm/watch/run");
    assert.equal(third.session, first.session, "the sticky session is reused");
    assert.equal(new SessionStore(home, "fm").get(first.session)!.title, "Watch log");
  } finally {
    await d.stop();
  }
});

test("occurrences missed while the daemon was down are logged, not replayed", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  routine(home, "fm", "hourly", { schedule: "0 * * * *", tz: "UTC", enabled: true }, "Hourly.");
  writeFileSync(join(home, "bots", "fm", "routines", "hourly.runs.jsonl"),
    JSON.stringify({ ts: "2026-09-30T01:00:00.000Z", session: "x", status: "started", ended: "2026-09-30T01:00:05.000Z" }) + "\n");
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-09-30T04:30:00Z"), { timer: false });
    const [r] = await call("GET", "/routines?bot=fm");
    assert.deepEqual(r.runs.map((x: any) => x.status), ["started", "missed", "missed", "missed"]);
    assert.equal(new SessionStore(home, "fm").list().length, 0, "nothing was replayed");
  } finally {
    await d.stop();
  }
});

test("a routine that still says session: main lands in the session titled main", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  const old = new SessionStore(home, "fm").create({ title: "main", origin: "person" });
  routine(home, "fm", "heartbeat", { schedule: "6 */6 * * *", tz: "UTC", enabled: false, session: "main" }, "Check in.");
  const { d, call } = await daemon(home, env);
  try {
    const run = await call("POST", "/routines/fm/heartbeat/run");
    assert.equal(run.session, old.id);
    await settled(call, "fm", old.id, 1);
  } finally {
    await d.stop();
  }
});

test("one-shot validation: local date-times, optional seconds, zone and malformed values", () => {
  const { home } = makeHome(mock, [{ id: "a" }]);
  routine(home, "a", "once", { schedule: "2026-10-13T01:35", tz: "Asia/Kolkata", enabled: true }, "Wake.");
  routine(home, "a", "seconds", { schedule: "2026-10-13T01:35:12", tz: "Asia/Kolkata" }, "Wake.");
  const valid = loadRoutines(home, "a", "UTC");
  assert.equal(loadAll(home).problems.length, 0);
  assert.equal(valid[0].enabled, true);
  assert.equal(valid[1].enabled, false, "one-shots still require enabled: true");
  assert.equal(oneShotAt(valid[0])!.toISOString(), "2026-10-12T20:05:00.000Z");
  assert.deepEqual(nextRuns(valid[1], 5, new Date("2026-10-12T00:00Z")).map((d) => d.toISOString()), ["2026-10-12T20:05:12.000Z"]);
  for (const [i, schedule] of ["2026-10-13 01:35", "2026-10-13T01:35Z", "2026-02-30T01:35", "2026-10-13T25:35", "@daily", "0 0 9 * * *"].entries()) {
    routine(home, "a", `bad-${i}`, { schedule }, "x");
  }
  const problems: any[] = [];
  assert.equal(loadRoutines(home, "a", "UTC", problems).length, 2);
  assert.equal(problems.length, 6);
  assert.ok(problems.every((p) => /local date-time/.test(p.message)));
});

test("one-shot fires once into an existing session, deletes both files and retains git history", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  const store = new SessionStore(home, "fm");
  const target = store.create({ title: "Current work", origin: "person" });
  routine(home, "fm", "once", { schedule: "2026-10-13T01:35:12", tz: "Asia/Kolkata", enabled: true, session: target.id }, "Wake this thread.");
  routine(home, "fm", "off-once", { schedule: "2026-10-13T01:35", tz: "Asia/Kolkata" }, "Never.");
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-10-12T20:04Z"), { timer: false });
    const preview = await call("POST", "/routines/preview", { schedule: "2099-10-13T01:35", tz: "Asia/Kolkata" });
    assert.equal(preview.next[0].iso, "2099-10-12T20:05:00.000Z");
    assert.match((await call("POST", "/routines/preview", { schedule: "2026-02-30T01:35", tz: "UTC" })).error, /valid local date-time/);
    const once = (await call("GET", "/routines?bot=fm")).find((r: any) => r.name === "once");
    assert.equal(once.schedule, "2026-10-13T01:35:12");
    assert.ok(Array.isArray(once.next));
    await d.scheduler.tick(new Date("2026-10-12T20:05:11Z"));
    assert.equal(store.list().length, 1);
    await d.scheduler.tick(new Date("2026-10-12T20:05:12Z"));
    const view = await settled(call, "fm", target.id, 1);
    assert.equal(view.messages[0].text, "[routine once · 2026-10-13 01:35 +05:30]\nWake this thread.");
    const dir = join(home, "bots", "fm", "routines");
    assert.equal(existsSync(join(dir, "once.md")), false);
    assert.equal(existsSync(join(dir, "once.runs.jsonl")), false);
    assert.ok(existsSync(join(dir, "off-once.md")));
    await d.scheduler.tick(new Date("2026-10-14T20:05Z"));
    assert.equal((await call("GET", `/sessions/fm/${target.id}`)).messages.filter((m: any) => m.role === "user").length, 1);
    assert.equal(store.list().length, 1, "the person session was reused, not retitled or replaced");
    assert.equal(store.get(target.id)!.title, "Current work");
    assert.ok(log(home).some((c) => show(home, c.sha).includes('schedule: "2026-10-13T01:35:12"')));
  } finally { await d.stop(); }
});

test("one-shots catch up after downtime and when written late, using the scheduled framing time", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  routine(home, "fm", "downtime", { schedule: "2026-10-13T01:35", tz: "UTC", enabled: true }, "Late wake.");
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-10-14T04:00Z"), { timer: false });
    assert.equal(new SessionStore(home, "fm").list().length, 0, "waits for the next tick");
    await d.scheduler.tick(new Date("2026-10-14T04:00:01Z"));
    const target = new SessionStore(home, "fm").list()[0];
    const view = await settled(call, "fm", target.id, 1);
    assert.equal(view.messages[0].text, "[routine downtime · 2026-10-13 01:35 +00:00]\nLate wake.");
    routine(home, "fm", "written-late", { schedule: "2026-10-13T02:35", tz: "UTC", enabled: true, session: target.id }, "Written late.");
    await d.scheduler.tick(new Date("2026-10-14T04:00:02Z"));
    const second = await settled(call, "fm", target.id, 2);
    assert.equal(second.messages.filter((m: any) => m.role === "user")[1].text, "[routine written-late · 2026-10-13 02:35 +00:00]\nWritten late.");
    assert.deepEqual(await call("GET", "/routines?bot=fm"), []);
  } finally { await d.stop(); }
});

test("recurring session ids work too; unknown values retain sticky title semantics and stay bot-local", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }, { id: "other" }]);
  const store = new SessionStore(home, "fm");
  const target = store.create({ title: "Person thread", origin: "person" });
  const foreign = new SessionStore(home, "other").create({ title: "Foreign thread", origin: "person" });
  for (const [name, session] of [["id", target.id], ["unknown", "unknown-id"], ["foreign", foreign.id], ["path", `../sessions/${target.id}`]]) {
    routine(home, "fm", name, { schedule: "0 * * * *", tz: "UTC", enabled: true, session }, "Recurring.");
  }
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-10-13T00:59Z"), { timer: false });
    await d.scheduler.tick(new Date("2026-10-13T01:00Z"));
    for (const r of await call("GET", "/routines?bot=fm")) {
      const sid = r.runs[0].session;
      await settled(call, "fm", sid, 1);
      if (r.name === "id") assert.equal(sid, target.id);
      else {
        assert.notEqual(sid, foreign.id);
        assert.notEqual(sid, target.id);
        assert.equal(store.get(sid)!.title, r.session);
        const again = await call("POST", `/routines/fm/${r.name}/run`);
        assert.equal(again.session, sid, "unknown value reuses its routine's sticky title");
        await settled(call, "fm", sid, 2);
      }
    }
    assert.equal((await call("GET", "/routines?bot=fm")).length, 4, "recurring routines are not deleted");
  } finally { await d.stop(); }
});

test("Run now consumes even a disabled future one-shot", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  routine(home, "fm", "manual", { schedule: "2099-10-13T01:35", tz: "UTC", enabled: false }, "Manual wake.");
  const { d, call } = await daemon(home, env);
  try {
    const run = await call("POST", "/routines/fm/manual/run");
    await settled(call, "fm", run.session, 1);
    assert.deepEqual(await call("GET", "/routines?bot=fm"), []);
    assert.equal(existsSync(join(home, "bots", "fm", "routines", "manual.runs.jsonl")), false);
  } finally { await d.stop(); }
});

test("one-shot startup failure consumes the routine while the message remains durably queued", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  writeFileSync(join(home, "myharness.toml"), `listen = "127.0.0.1:0"\ntz = "UTC"\npi = "/no-such-pi"\n`);
  routine(home, "fm", "failed-once", { schedule: "2026-10-13T01:35", tz: "UTC", enabled: true }, "Recoverable wake.");
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-10-13T02:00Z"), { timer: false });
    await d.scheduler.tick(new Date("2026-10-13T02:00:01Z"));
    const target = new SessionStore(home, "fm").list().find((s) => s.routine === "failed-once")!;
    const view = await call("GET", `/sessions/fm/${target.id}`);
    assert.equal(view.pending.length, 1);
    assert.match(view.pending[0].text, /Recoverable wake/);
    assert.deepEqual(await call("GET", "/routines?bot=fm"), []);
    assert.equal(existsSync(join(home, "bots", "fm", "routines", "failed-once.runs.jsonl")), false);
    await d.scheduler.tick(new Date("2026-10-13T02:00:02Z"));
    assert.equal((await call("GET", `/sessions/fm/${target.id}`)).pending.length, 1, "no routine retry");
  } finally { await d.stop(); }
});

test("a rearmed same-name one-shot waits for the prior turn without flooding overlap records", async () => {
  const { home, env } = makeHome(mock, [{ id: "fm" }]);
  const target = new SessionStore(home, "fm").create({ title: "Self wake", origin: "person" });
  routine(home, "fm", "self-wake", { schedule: "2026-10-13T01:35", tz: "UTC", enabled: true, session: target.id }, "Slow wake MOCK_SLOW 1500");
  const { d, call } = await daemon(home, env);
  try {
    d.scheduler.start(new Date("2026-10-13T01:34Z"), { timer: false });
    await d.scheduler.tick(new Date("2026-10-13T01:35Z"));
    await waitUntil(() => d.procs.isRunning("fm", target.id));
    routine(home, "fm", "self-wake", { schedule: "2026-10-13T01:40", tz: "UTC", enabled: true, session: target.id }, "Rearmed wake.");
    await d.scheduler.tick(new Date("2026-10-13T01:40Z"));
    await d.scheduler.tick(new Date("2026-10-13T01:40:01Z"));
    const [waiting] = await call("GET", "/routines?bot=fm");
    assert.deepEqual(waiting.runs, [], "waiting for overlap must not append a record every tick");
    await settled(call, "fm", target.id, 1);
    await d.scheduler.tick(new Date("2026-10-13T01:40:02Z"));
    const view = await settled(call, "fm", target.id, 2);
    assert.equal(view.messages.filter((m: any) => m.role === "user")[1].text, "[routine self-wake · 2026-10-13 01:40 +00:00]\nRearmed wake.");
    assert.deepEqual(await call("GET", "/routines?bot=fm"), []);
  } finally { await d.stop(); }
});
