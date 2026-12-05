import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadAll } from "../packages/shared/src/config.ts";
import { piLaunch } from "../packages/shared/src/launch.ts";
import { assemblePrompt } from "../packages/shared/src/prompt.ts";
import { RpcClient } from "../packages/shared/src/rpc.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome } from "./support/fixture.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

async function turn(home: string, env: NodeJS.ProcessEnv, botId: string, message: string) {
  const { config, bots } = loadAll(home);
  const launch = piLaunch({ home, config, bot: bots.get(botId)!, mode: "rpc", sessionId: crypto.randomUUID(), env });
  const pi = new RpcClient(launch);
  try {
    await pi.call({ type: "prompt", message });
    await pi.waitFor((e) => e.type === "agent_settled");
    return mock.requests.at(-1)!;
  } finally {
    await pi.close();
  }
}

test("the model receives exactly the assembled prompt, skills included", async () => {
  const { home, env } = makeHome(mock, [
    { id: "lead", system: "You lead.\n", extra: 'skills = ["shared-one"]' },
    { id: "crew", description: "Does crew work." },
  ], { teams: { crew: { lead: "lead", members: ["crew"] } } });
  mkdirSync(join(home, "skills", "shared-one"), { recursive: true });
  writeFileSync(join(home, "skills", "shared-one", "SKILL.md"), "---\nname: shared-one\ndescription: A shared skill.\n---\nBody.\n");
  mkdirSync(join(home, "bots", "lead", "skills", "own"), { recursive: true });
  writeFileSync(join(home, "bots", "lead", "skills", "own", "SKILL.md"), "---\nname: own\ndescription: The lead's own skill.\n---\nBody.\n");

  const req = await turn(home, env, "lead", "hello");
  assert.equal(req.system, assemblePrompt(home, "lead"));
  assert.match(req.system, /^You lead\./);
  assert.match(req.system, /- crew: Does crew work\./);
  assert.match(req.system, /<name>own<\/name>/);
  assert.match(req.system, /<name>shared-one<\/name>/);
});

test("a member's prompt names no other bot", async () => {
  const { home, env } = makeHome(mock, [{ id: "lead" }, { id: "crew" }, { id: "other" }], {
    teams: { crew: { lead: "lead", members: ["crew", "other"] } },
  });
  const req = await turn(home, env, "crew", "hi");
  assert.equal(req.system, assemblePrompt(home, "crew"));
  assert.doesNotMatch(req.system, /\blead\b|\bother\b/);
  assert.doesNotMatch(req.system, /Bots you lead/);
});

test("SYSTEM.md edits apply on the next turn of a live session", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo", system: "Version one.\n" }]);
  const { config, bots } = loadAll(home);
  const pi = new RpcClient(piLaunch({ home, config, bot: bots.get("solo")!, mode: "rpc", sessionId: crypto.randomUUID(), env }));
  try {
    await pi.call({ type: "prompt", message: "one" });
    await pi.waitFor((e) => e.type === "agent_settled");
    assert.match(mock.lastSystem(), /^Version one\./);
    writeFileSync(join(home, "bots", "solo", "SYSTEM.md"), "Version two.\n");
    await pi.call({ type: "prompt", message: "two" });
    await pi.waitFor((e) => e.type === "agent_settled");
    assert.match(mock.lastSystem(), /^Version two\./);
  } finally {
    await pi.close();
  }
});

test("the built-in tool allowlist restricts only Pi's built-ins", async () => {
  const { home, env } = makeHome(mock, [{ id: "reader", extra: 'tools = ["read", "grep", "ls"]' }]);
  const req = await turn(home, env, "reader", "hi");
  assert.deepEqual([...req.tools].sort(), ["grep", "ls", "read"]);
});

test("each session gets its own workspace, removed with the session", () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { config, bots } = loadAll(home);
  const store = new SessionStore(home, "solo");
  const meta = store.create({ title: "t", origin: "person" });
  const launch = piLaunch({ home, config, bot: bots.get("solo")!, mode: "rpc", sessionId: meta.id, env });
  const workspace = join(home, "bots", "solo", "sessions", meta.id, "work");
  assert.equal(launch.env.MYHARNESS_WORKSPACE, workspace);
  assert.ok(existsSync(workspace));
  store.delete(meta.id);
  assert.ok(!existsSync(join(home, "bots", "solo", "sessions", meta.id)));
});
