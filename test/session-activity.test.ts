import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO, waitUntil } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

for (const input of ["person", "bot", "routine"] as const) {
  test(`${input} turn makes an old session fresh at start, before tidy, and at settle`, async () => {
    const { home, env, root } = makeHome(mock, [{ id: "lead" }, { id: "dev" }], {
      teams: { crew: { lead: "lead", members: ["dev"] } },
    });
    const store = new SessionStore(home, "dev");
    const target = store.create({ title: "Old work", origin: input, folder: "Work", reply_to: { bot: "lead", session: "prior-handoff" }, ...(input === "routine" ? { routine: "check" } : {}) });
    const old = "2020-01-01T00:00:00+00:00";
    store.update(target.id, { created: old, last_turn: old });
    const other = store.create({ title: "More recent work", origin: "person", folder: "Work" });
    store.update(other.id, { last_turn: new Date(Date.now() - 60_000).toISOString() });
    const work = join(store.dir, target.id, "work");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "keep.txt"), "working");
    if (input === "routine") {
      const dir = join(home, "bots", "dev", "routines");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "check.md"), '---\nschedule: "0 0 * * *"\nenabled: false\nsession: "Old work"\n---\nResume MOCK_SLOW 1500\n');
    }
    const { d, call } = await startDaemon(home, env);
    const starts: string[] = [];
    const onEvent = d.procs.onEvent;
    d.procs.onEvent = (bot, sid, event) => {
      onEvent(bot, sid, event);
      if (bot === "dev" && sid === target.id && event.type === "agent_start") starts.push(store.get(sid)!.last_turn!);
    };
    try {
      assert.equal((await call("GET", "/bots/dev/sessions")).sessions[0].id, other.id);
      if (input === "person") await call("POST", `/sessions/dev/${target.id}/say`, { text: "Resume MOCK_SLOW 1500" });
      else if (input === "bot") {
        const args = { to: "dev", session: target.id, text: "Resume MOCK_SLOW 1500" };
        await call("POST", "/sessions/lead/latest/say", { text: `MOCK_TOOL send_message ${JSON.stringify(args)}` });
      } else await call("POST", "/routines/dev/check/run");
      await waitUntil(() => starts.length > 0);
      assert.ok(Date.parse(starts[0]) > Date.now() - 30_000, "activity is persisted at agent_start, not only settle");
      assert.equal((await call("GET", "/bots/dev/sessions")).sessions[0].id, target.id, "working session jumps above newer-created sibling");
      assert.equal(d.procs.isRunning("dev", target.id), true);
      const tidy = spawnSync(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), "tidy"], {
        cwd: REPO, env: { ...env, HOME: join(root, "user"), MYHARNESS_HOME: home }, encoding: "utf8", timeout: 10_000,
      });
      assert.equal(tidy.status, 0, tidy.stderr);
      assert.match(tidy.stdout, /0 sessions idle/);
      assert.ok(existsSync(join(work, "keep.txt")), "tidy leaves live scratch alone");
      const view = await settled(call, "dev", target.id, 1);
      assert.ok(Date.parse(view.session.last_turn) >= Date.parse(starts[0]));
      assert.equal(view.session.unread, input !== "routine", "routine still returns to idle, other unviewed inputs unread");
      assert.equal((await call("GET", "/bots/dev/sessions")).sessions[0].id, target.id);
    } finally { await d.stop(); }
  });
}

test("session API orders activity by instant, not local offset or creation", async () => {
  const { home, env } = makeHome(mock, [{ id: "dev" }]);
  const store = new SessionStore(home, "dev");
  const older = store.create({ title: "Older Kolkata", origin: "person" });
  store.update(older.id, { last_turn: "2026-10-13T05:45:00+05:30" });
  const newer = store.create({ title: "Newer UTC", origin: "person" });
  store.update(newer.id, { last_turn: "2026-10-13T00:20:00Z" });
  const { d, call } = await startDaemon(home, env);
  try { assert.deepEqual((await call("GET", "/bots/dev/sessions")).sessions.map((s: any) => s.id), [newer.id, older.id]); }
  finally { await d.stop(); }
});
