import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { changedPaths, log } from "../packages/shared/src/git.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO, waitUntil } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

test("CLI-created bot is listed and messageable without another config write or daemon restart", async () => {
  const mock = new MockLLM();
  await mock.start();
  const { home, env } = makeHome(mock, [{ id: "dev" }]);
  const { d, call } = await startDaemon(home, env);
  const bin = join(REPO, "packages/cli/bin/myharness.ts");
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, [bin, ...args], { env, timeout: 30000 });
  try {
    const created = spawnSync(process.execPath, [bin, "bot", "new", "qa", "--name", "QA", "--model", "mock/mock-1"], { env, encoding: "utf8" });
    assert.equal(created.status, 0, created.stderr);
    assert.match(created.stdout, /Created .*bots\/qa/);
    assert.deepEqual(changedPaths(home), [], "CLI already committed all the new bot's files");
    assert.equal(log(home, 1)[0].author, "user");
    assert.equal(log(home, 1)[0].message, "new bot qa");
    await waitUntil(async () => (await call("GET", "/bots")).bots.some((b: any) => b.id === "qa"), 5000);
    assert.match((await cli("bots")).stdout, /qa/);
    const said = await cli("say", "qa", "hello new bot");
    assert.match(said.stdout, /echo: hello new bot/);
    const sessions = await call("GET", "/bots/qa/sessions");
    const view = await settled(call, "qa", sessions.sessions[0].id, 1);
    assert.ok(view.messages.some((m: any) => m.role === "assistant" && m.text === "echo: hello new bot"));
    assert.equal(log(home, 1)[0].message, "new bot qa", "no extra config write was needed");
  } finally {
    await d.stop();
    await mock.stop();
  }
});
