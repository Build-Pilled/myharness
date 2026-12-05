import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

for (const path of ["person", "bot"] as const) {
  test(`an archived session unarchives at turn start via ${path} input`, async () => {
    const { home, env } = makeHome(mock, [{ id: "lead" }, { id: "dev" }], {
      teams: { crew: { lead: "lead", members: ["dev"] } },
    });
    const store = new SessionStore(home, "dev");
    const target = store.create({ title: "Archived work", origin: "person", reply_to: { bot: "lead", session: "prior-handoff" } });
    store.update(target.id, { archived: true, failed: "previous failure", marked_idle: "2026-10-01T00:00:00Z" });
    const { d, call } = await startDaemon(home, env);
    const starts: any[] = [];
    let startingTarget = false;
    const originalEvent = d.procs.onEvent;
    const originalBroadcast = d.broadcast.bind(d);
    const updates: any[] = [];
    d.broadcast = (event: any) => {
      if (startingTarget && event.type === "session_updated") updates.push(event);
      originalBroadcast(event);
    };
    d.procs.onEvent = (bot, sid, event) => {
      startingTarget = bot === "dev" && sid === target.id && event.type === "agent_start";
      originalEvent(bot, sid, event);
      if (startingTarget) starts.push(new SessionStore(home, "dev").get(sid));
      startingTarget = false;
    };
    try {
      const beforeRead = readFileSync(join(store.dir, `${target.id}.json`), "utf8");
      assert.equal((await call("GET", `/sessions/dev/${target.id}`)).session.archived, true);
      assert.equal((await call("GET", "/bots/dev/sessions")).sessions.find((s: any) => s.id === target.id).archived, true);
      assert.equal(readFileSync(join(store.dir, `${target.id}.json`), "utf8"), beforeRead);
      assert.equal(starts.length, 0);

      if (path === "person") {
        await call("POST", `/sessions/dev/${target.id}/say`, { text: "Resume work" });
      } else {
        const args = { to: "dev", session: target.id, text: "Resume work" };
        const { session } = await call("POST", "/sessions/lead/latest/say", {
          text: `MOCK_TOOL send_message ${JSON.stringify(args)}`,
        });
        const sender = await settled(call, "lead", session, 1);
        assert.ok(sender.messages.some((m: any) => m.role === "toolResult" && !m.isError), "real send_message succeeded");
      }
      const view = await settled(call, "dev", target.id, 1);
      assert.equal(view.session.archived, false);
      assert.equal(starts.length, 1);
      assert.equal(starts[0].archived, false, "persisted before the turn-start handler returns");
      assert.equal(starts[0].failed, null);
      assert.equal(starts[0].marked_idle, null);
      assert.deepEqual(updates, [{ type: "session_updated", bot: "dev", session: target.id }], "same live update as manual unarchive");
      assert.equal(new SessionStore(home, "dev").get(target.id)!.archived, false);
      assert.equal((await call("GET", "/bots/dev/sessions")).sessions.find((s: any) => s.id === target.id).archived, false);
      const cli = await promisify(execFile)(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), "sessions", "dev"], {
        env: { ...env, MYHARNESS_HOME: home }, timeout: 20000,
      });
      assert.match(cli.stdout, new RegExp(target.id.slice(0, 8)), "CLI default list includes it without --all");

      store.update(target.id, { last_turn: "2020-01-01T00:00:00Z" });
      starts.length = 0;
      updates.length = 0;
      let refreshedAtStart = false;
      const onEvent = d.procs.onEvent;
      d.procs.onEvent = (bot, sid, event) => {
        const isStart = bot === "dev" && sid === target.id && event.type === "agent_start";
        onEvent(bot, sid, event);
        if (isStart) refreshedAtStart = Date.parse(store.get(sid)!.last_turn!) > Date.now() - 30_000;
      };
      await call("POST", `/sessions/dev/${target.id}/say`, { text: "Continue work" });
      await settled(call, "dev", target.id, 2);
      assert.equal(refreshedAtStart, true);
      assert.deepEqual(updates, []);
    } finally {
      await d.stop();
    }
  });
}
