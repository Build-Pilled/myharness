import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { log } from "../packages/shared/src/git.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, PI_BIN, waitUntil } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
const version = spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout?.match(/(\d+)\.(\d+)\.(\d+)/);
const claudeHere = !!version && Number(version[1]) * 1e6 + Number(version[2]) * 1e3 + Number(version[3]) >= 2001287;
let claudeWrapper = "";

before(async () => {
  await mock.start();
  if (claudeHere) {
    process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "myharness-claude-config-"));
    const claudeHome = mkdtempSync(join(tmpdir(), "myharness-claude-home-"));
    claudeWrapper = join(mkdtempSync(join(tmpdir(), "myharness-claude-bin-")), "claude");
    writeFileSync(claudeWrapper, [
      "#!/bin/sh",
      `export HOME=${JSON.stringify(claudeHome)} ANTHROPIC_BASE_URL=http://127.0.0.1:${mock.port} ANTHROPIC_API_KEY=mock-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1`,
      'exec claude "$@"',
      "",
    ].join("\n"));
    chmodSync(claudeWrapper, 0o755);
  }
});
after(() => mock.stop().catch(() => {}));

const put = (home: string, rel: string, text = rel) => { mkdirSync(dirname(join(home, rel)), { recursive: true }); writeFileSync(join(home, rel), text); };
const committed = (home: string, author: string, file: string) => log(home, 30).some((c) => c.author === author && c.files.includes(file));

test("an external change commits while a turn runs, not only after it settles", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/solo/latest/say", { text: "a long turn MOCK_SLOW 8000" });
    await waitUntil(async () => (await call("GET", `/sessions/solo/${session}`)).running, 20000);
    put(home, "factory/factory.sql", "-- written by an external job mid-turn\n");
    await waitUntil(() => committed(home, "external", "factory/factory.sql"), 5000);
    assert.ok(committed(home, "external", "factory/factory.sql"), "committed within the debounce while the turn ran");
    await settled(call, "solo", session, 1);
  } finally {
    await d.stop();
  }
});

test("a bot's write path waits for its turn's /touched and lands as bot:<id>", async () => {
  const { home, env } = makeHome(mock, [{ id: "maker" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    const target = join(home, "bots", "maker", "notes", "report.md");
    const args = JSON.stringify({ path: target, content: "written by the bot\n" });
    const { session } = await call("POST", "/sessions/maker/latest/say", { text: `MOCK_TOOL write ${args}\nMOCK_SLOW_TOOLS 6000` });
    await waitUntil(() => existsSync(target), 20000);
    put(home, "factory/heartbeat.runs.jsonl", "{}\n");
    await waitUntil(() => committed(home, "external", "factory/heartbeat.runs.jsonl"), 8000);
    assert.equal((await call("GET", `/sessions/maker/${session}`)).running, true, "the external change committed while the turn still ran");
    assert.ok(!committed(home, "external", "bots/maker/notes/report.md"), "the bot's write is held for /touched, not committed external mid-turn");
    await settled(call, "maker", session, 1);
    await waitUntil(() => committed(home, "bot:maker", "bots/maker/notes/report.md"), 8000);
    assert.equal(readFileSync(target, "utf8"), "written by the bot\n");
  } finally {
    await d.stop();
  }
});

test("a Claude Code bot's Write path waits for its turn's /touched and lands as bot:<id>", { skip: claudeHere ? false : "Claude Code 2.1.287 or newer is not installed" }, async () => {
  const { home, env } = makeHome(mock, [{ id: "cc", model: "claude-code/claude-sonnet-5-5" }], { claude: claudeWrapper });
  const { d, call } = await startDaemon(home, env);
  try {
    const target = join(home, "bots", "cc", "notes", "report.md");
    const args = JSON.stringify({ file_path: target, content: "written by the bot\n" });
    const { session } = await call("POST", "/sessions/cc/latest/say", { text: `MOCK_TOOL Write ${args}\nMOCK_SLOW_TOOLS 8000` });
    await waitUntil(() => existsSync(target), 60000);
    put(home, "factory/factory.sql", "-- written by an external job mid-turn\n");
    await waitUntil(() => committed(home, "external", "factory/factory.sql"), 8000);
    assert.equal((await call("GET", `/sessions/cc/${session}`)).running, true, "the external change committed while the turn still ran");
    assert.ok(!committed(home, "external", "bots/cc/notes/report.md"), "the Claude Code write is held for /touched, not committed external mid-turn");
    await settled(call, "cc", session, 1, 60000);
    await waitUntil(() => committed(home, "bot:cc", "bots/cc/notes/report.md"), 8000);
  } finally {
    await d.stop();
  }
});

test("process exit releases held paths when stopping during launch skips the settle callback", async () => {
  const { root, home, env } = makeHome(mock, [{ id: "solo" }]);
  const block = join(root, "block-launch"), blocked = join(root, "launch-blocked");
  const wrapper = join(root, "pi-fault-injector.mjs");
  writeFileSync(wrapper, `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const child = spawn(${JSON.stringify(PI_BIN)}, process.argv.slice(2), {
  env: { ...process.env, MYHARNESS_API: "http://127.0.0.1:1" }, stdio: ["pipe", "pipe", "pipe"],
});
child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
createInterface({ input: process.stdin }).on("line", line => {
  const command = JSON.parse(line);
  if (existsSync(${JSON.stringify(block)}) && command.type === "prompt" && command.message?.startsWith("/myharness-launch ")) {
    writeFileSync(${JSON.stringify(blocked)}, "launch command held in transit");
  } else child.stdin.write(line + "\\n");
});
process.stdin.on("end", () => child.stdin.end());
process.on("SIGTERM", () => child.kill("SIGTERM"));
process.on("SIGINT", () => child.kill("SIGINT"));
child.on("exit", code => process.exit(code ?? 0));
`);
  chmodSync(wrapper, 0o755);
  const config = join(home, "myharness.toml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/^pi = .*/m, `pi = ${JSON.stringify(wrapper)}`));
  const { d, call } = await startDaemon(home, env);
  let settleCallbacks = 0;
  const original = d.procs.onSettled;
  d.procs.onSettled = (...args) => { settleCallbacks++; original(...args); };
  try {
    const target = join(home, "bots/solo/notes/report.md");
    const { session } = await call("POST", "/sessions/solo/latest/say", {
      text: `MOCK_TOOL write ${JSON.stringify({ path: target, content: "bot write awaiting attribution\n" })}\nMOCK_SLOW_TOOLS 3000`,
    });
    await waitUntil(() => existsSync(target));
    writeFileSync(block, "block the post-settle launch change");
    const botFile = join(home, "bots/solo/bot.toml");
    await call("PUT", "/files/bots/solo/bot.toml", readFileSync(botFile, "utf8") + 'thinking = "low"\n');
    await waitUntil(() => existsSync(blocked));
    assert.equal(d.procs.isRunning("solo", session), false, "Pi settled but its launch change is pending");
    assert.equal(settleCallbacks, 0);
    assert.ok(!committed(home, "external", "bots/solo/notes/report.md"));
    await d.procs.stop("solo", session);
    assert.equal(settleCallbacks, 0, "stopping removed the live entry before its settle callback");
    await waitUntil(() => committed(home, "external", "bots/solo/notes/report.md"), 7000);
    const beforeEdit = log(home, 1)[0].sha;
    writeFileSync(target, "later external edit\n");
    await waitUntil(() => log(home, 1)[0].sha !== beforeEdit, 5000);
    assert.equal(log(home, 1)[0].author, "external");
    assert.ok(log(home, 1)[0].files.includes("bots/solo/notes/report.md"));
  } finally {
    await d.stop();
  }
});
