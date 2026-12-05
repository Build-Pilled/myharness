import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { addBot, makeHome, REPO } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";
import { MockLLM } from "./support/mock-llm.ts";

const cli = join(REPO, "packages/cli/bin/myharness.ts");
const broken = "---\nname: broken\ndescription: Use this skill: when checking a bot\n---\nInstructions.\n";
const fixed = '---\nname: broken\ndescription: "Use this skill: when checking a bot"\n---\nInstructions.\n';

function run(home: string, args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: REPO,
    env: { ...process.env, HOME: home, MYHARNESS_HOME: home },
    encoding: "utf8",
    timeout: 10000,
  });
}

test("validate reports invalid skill YAML by path, and quoting the description repairs it", () => {
  const home = mkdtempSync(join(tmpdir(), "myharness-skill-yaml-"));
  try {
    addBot(home, { id: "reader", extra: 'skills = ["broken"]' });
    const files = ["skills/broken/SKILL.md", "bots/reader/skills/local/SKILL.md"];
    for (const rel of files) {
      mkdirSync(dirname(join(home, rel)), { recursive: true });
      writeFileSync(join(home, rel), broken);
    }
    const bad = run(home, ["validate"]);
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    for (const rel of files) assert.ok(bad.stdout.includes(`${rel}: front matter:`), bad.stdout);
    assert.match(bad.stdout, /2 problems\./);
    assert.doesNotMatch(bad.stdout, /OK/);

    for (const rel of files) writeFileSync(join(home, rel), fixed);
    const good = run(home, ["validate"]);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /OK/);
    const prompt = run(home, ["prompt", "reader"]);
    assert.equal(prompt.status, 0, prompt.stdout + prompt.stderr);
    assert.match(prompt.stdout, /<description>Use this skill: when checking a bot<\/description>/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("skill diagnostics reach the daemon; bot-local errors use last-good config or refuse without it", async () => {
  const mock = new MockLLM();
  await mock.start();
  const { root, home, env } = makeHome(mock, [{ id: "reader" }, { id: "cold" }]);
  const local = "bots/reader/skills/local/SKILL.md";
  const cold = "bots/cold/skills/local/SKILL.md";
  const shared = "skills/unused/SKILL.md";
  for (const [rel, text] of [[local, fixed], [cold, broken], [shared, broken]]) {
    mkdirSync(dirname(join(home, rel)), { recursive: true });
    writeFileSync(join(home, rel), text);
  }
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    daemon = await startDaemon(home, env);
    const { call } = daemon;
    const initial = await call("GET", "/bots");
    assert.ok(initial.problems.some((p: any) => p.file === join(home, shared) && /front matter:/.test(p.message)));
    assert.equal(initial.bots.find((b: any) => b.id === "reader").problems.length, 0);
    await assert.rejects(call("GET", "/bots/cold"), /404.*no bot/);

    const edited = await call("PUT", `/files/${local}`, broken);
    assert.match(edited.problems[0].message, /^front matter:/);
    await call("PUT", "/files/bots/reader/bot.toml", 'name = "Changed"\ndescription = "Changed config"\nmodel = "mock/mock-1"\n');
    const fallback = await call("GET", "/bots/reader");
    assert.equal(fallback.config.name, "Reader");
    assert.equal(fallback.problems[0].file, join(home, local));
    const { session } = await call("POST", "/sessions/reader/latest/say", { text: "still runs" });
    const view = await settled(call, "reader", session, 1);
    assert.ok(view.messages.some((m: any) => m.text === "echo: still runs"));

    await call("PUT", `/files/${local}`, fixed);
    const repaired = await call("GET", "/bots/reader");
    assert.equal(repaired.config.name, "Changed");
    assert.deepEqual(repaired.problems, []);
  } finally {
    if (daemon) await daemon.d.stop();
    await mock.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
