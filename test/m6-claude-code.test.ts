import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { assemblePrompt } from "../packages/shared/src/prompt.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO, waitUntil } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

const version = spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout?.match(/(\d+)\.(\d+)\.(\d+)/);
const available = !!version && Number(version[1]) * 1e6 + Number(version[2]) * 1e3 + Number(version[3]) >= 2001287;
const skip = available ? false : "Claude Code 2.1.287 or newer is not installed";

const mock = new MockLLM();
let wrapper = "";
before(async () => {
  if (skip) return;
  await mock.start();
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "myharness-claude-config-"));
  wrapper = join(mkdtempSync(join(tmpdir(), "myharness-claude-bin-")), "claude");
  const claudeHome = mkdtempSync(join(tmpdir(), "myharness-claude-home-"));
  writeFileSync(wrapper, [
    "#!/bin/sh",
    `export HOME=${JSON.stringify(claudeHome)} ANTHROPIC_BASE_URL=http://127.0.0.1:${mock.port} ANTHROPIC_API_KEY=mock-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1`,
    'exec claude "$@"',
    "",
  ].join("\n"));
  chmodSync(wrapper, 0o755);
});
after(() => mock.stop().catch(() => {}));

const texts = (view: any) => view.messages.filter((m: any) => m.text).map((m: any) => `${m.role}: ${m.text}`);

test("a Claude Code bot: its own prompt, replies, continues, picks up a changed SYSTEM.md, forks without a call, deletes its files", { skip }, async () => {
  const { home, env } = makeHome(mock, [{ id: "cc", model: "claude-code/claude-sonnet-5-5", system: "You are CC, a test bot.\n" }], { claude: wrapper });
  const settings = join(home, "bots", "cc", "hooks.json");
  writeFileSync(settings, "{}");
  const botToml = join(home, "bots", "cc", "bot.toml");
  writeFileSync(botToml, readFileSync(botToml, "utf8") + `claude_settings = ${JSON.stringify(settings)}\n`);
  const { d, call } = await startDaemon(home, env);
  const events: any[] = [];
  const broadcast = d.broadcast.bind(d);
  d.broadcast = (event) => { events.push(event); broadcast(event); };
  try {
    const { session } = await call("POST", "/sessions/cc/latest/say", { text: "hello there" });
    let view = await settled(call, "cc", session, 1, 60000);
    assert.deepEqual(texts(view), ["user: hello there", "assistant: echo: hello there"]);
    assert.equal(view.session.engine, "claude-code");
    const req = mock.requests.at(-1)!;
    assert.equal(req.model, "claude-sonnet-5-5");
    const ours = assemblePrompt(home, "cc");
    assert.ok(req.system.endsWith(ours), "the whole assembled prompt, unchanged");
    assert.match(req.system.slice(0, -ours.length), /^x-anthropic-billing-header: [^\n]*\nYou are a Claude agent, built on Anthropic's Claude Agent SDK\.\n$/);
    assert.ok(req.tools.includes("Read") && req.tools.includes("Bash"), "Pi's default tools, mapped");
    assert.ok(!req.tools.some((t) => /^(Agent|Task)$/.test(t)), "no sub-agents");
    assert.ok(new SessionStore(home, "cc").get(session)!.file, "the transcript path is recorded");

    writeFileSync(join(home, "bots", "cc", "SYSTEM.md"), "You are CC, renamed.\n");
    await call("POST", `/sessions/cc/${session}/say`, { text: "second" });
    view = await settled(call, "cc", session, 2, 60000);
    assert.deepEqual(texts(view).slice(-2), ["user: second", "assistant: echo: second"]);
    assert.match(mock.requests.at(-1)!.system, /\nYou are CC, renamed\./, "a changed SYSTEM.md applies on the next turn");
    const history = mock.requests.at(-1)!.messages.filter((m: any) => m.role === "assistant").length;
    assert.ok(history >= 1, "the conversation continued with its history");

    const firstReply = view.messages.find((m: any) => m.role === "assistant" && m.text);
    const before = mock.requests.length;
    const { session: fork } = await call("POST", `/sessions/cc/${session}/fork`, { entry: firstReply.entry, position: "at" });
    assert.equal(mock.requests.length, before, "forking made no model call");
    let fview = await call("GET", `/sessions/cc/${fork.id}`);
    assert.deepEqual(texts(fview), ["user: hello there", "assistant: echo: hello there"]);
    await call("POST", `/sessions/cc/${fork.id}/say`, { text: "in the fork" });
    fview = await settled(call, "cc", fork.id, 2, 60000);
    assert.deepEqual(texts(fview), ["user: hello there", "assistant: echo: hello there", "user: in the fork", "assistant: echo: in the fork"]);
    const sent = JSON.stringify(mock.requests.at(-1)!.messages);
    assert.doesNotMatch(sent, /second/, "the fork does not carry what came after its fork point");

    assert.equal(fview.live, true, "restart scenario begins with a live Claude process");
    writeFileSync(settings, '{"secret":"RESTART_CONTENT_MUST_NOT_LEAK"');
    writeFileSync(join(home, "bots", "cc", "SYSTEM.md"), "You are CC, changed again.\n");
    const beforeRestart = mock.requests.length;
    await call("POST", `/sessions/cc/${fork.id}/say`, { text: "refuse this restart" });
    const error = events.filter((e) => e.session === fork.id && e.event === "myharness_error").at(-1)?.error;
    assert.equal(typeof error, "string");
    assert.ok(error.includes('bot "cc"') && error.includes(settings), error);
    assert.doesNotMatch(error, /RESTART_CONTENT_MUST_NOT_LEAK|not writable/);
    assert.equal(mock.requests.length, beforeRestart, "invalid settings restart sent no model request");
    assert.equal((await call("GET", `/sessions/cc/${fork.id}`)).live, false, "failed restart removes the dead agent");
    writeFileSync(settings, "{}");
    await call("POST", `/sessions/cc/${fork.id}/say`, { text: "after settings repair" });
    fview = await settled(call, "cc", fork.id, 3, 60000);
    assert.deepEqual(texts(fview).slice(-2), ["user: after settings repair", "assistant: echo: after settings repair"]);
    assert.match(mock.requests.at(-1)!.system, /You are CC, changed again\./);

    const store = new SessionStore(home, "cc");
    const transcript = store.get(session)!.file!;
    await call("DELETE", `/sessions/cc/${session}`);
    assert.equal(existsSync(transcript), false, "the transcript is gone");
    assert.equal(existsSync(join(store.dir, `${session}.system.md`)), false, "the prompt file is gone");
    assert.ok(existsSync(store.get(fork.id)!.file!), "the fork's transcript stays");
  } finally {
    await d.stop();
  }
});

test("a Claude Code lead messages a Pi member through Myharness's MCP tools", { skip }, async () => {
  const { home, env } = makeHome(mock, [
    { id: "lead", model: "claude-code/claude-sonnet-5-5", description: "Leads." },
    { id: "dev", description: "Owns the repository." },
  ], { claude: wrapper, teams: { crew: { lead: "lead", members: ["dev"] } } });
  const { d, call } = await startDaemon(home, env);
  try {
    const handoff = `MOCK_TOOL send_message ${JSON.stringify({ to: "dev", text: "T1: look at the build", new_session: "T1 build" })}`;
    const { session } = await call("POST", "/sessions/lead/latest/say", { text: handoff });
    let devSession: any;
    await waitUntil(() => !!(devSession = new SessionStore(home, "dev").list().find((s) => s.title === "T1 build")), 60000);
    const dview = await settled(call, "dev", devSession.id, 1, 60000);
    assert.match(dview.messages[0].text, /^\[from lead · "[^\n]*"\]\nT1: look at the build$/);
    const lview = await settled(call, "lead", session, 1, 60000);
    assert.ok(lview.messages.some((m: any) => m.role === "assistant" && m.toolCalls.some((t: any) => t.name === "send_message")), "the tool call shows under its Myharness name");
  } finally {
    await d.stop();
  }
});

test("a session stays on its engine: after a switch to a Pi model it can be read, not continued", { skip }, async () => {
  const { home, env } = makeHome(mock, [{ id: "sw", model: "claude-code/claude-haiku-4-5" }], { claude: wrapper });
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/sw/latest/say", { text: "on claude" });
    await settled(call, "sw", session, 1, 60000);
    const toml = join(home, "bots", "sw", "bot.toml");
    const { readFileSync } = await import("node:fs");
    writeFileSync(toml, readFileSync(toml, "utf8").replace('model = "claude-code/claude-haiku-4-5"', 'model = "mock/mock-1"'));
    d.world.reload();
    const view = await call("GET", `/sessions/sw/${session}`);
    assert.deepEqual(texts(view), ["user: on claude", "assistant: echo: on claude"]);
    assert.match(view.readOnly, /ran on the subscription route \(Claude Code\)\. Start a new session to continue with mock\/mock-1/);
  } finally {
    await d.stop();
  }
});

test("/skill:name runs a manual skill the same way on both engines", { skip }, async () => {
  const { home, env } = makeHome(mock, [
    { id: "cc", model: "claude-code/claude-sonnet-5-5", extra: 'skills = ["fmt"]' },
    { id: "pi", extra: 'skills = ["fmt"]' },
  ], { claude: wrapper });
  mkdirSync(join(home, "skills", "fmt"), { recursive: true });
  writeFileSync(join(home, "skills", "fmt", "SKILL.md"), "---\nname: fmt\ndescription: Report format.\ndisable-model-invocation: true\n---\nREPORT IN THE FORMAT.\n");
  const { d, call } = await startDaemon(home, env);
  const lastUser = (body: string) => {
    const req = [...mock.requests].reverse().find((r) => JSON.stringify(r.messages).includes(body))!;
    const content: any = req.messages.filter((m: any) => m.role === "user").at(-1)!.content;
    return typeof content === "string" ? content : content.filter((b: any) => b.type === "text" && !b.text.startsWith("<system-reminder>")).map((b: any) => b.text).join("\n");
  };
  try {
    assert.doesNotMatch(assemblePrompt(home, "cc"), /fmt/, "a manual skill is not in the prompt");
    assert.deepEqual(await call("GET", "/bots/cc/skills"), [{ name: "fmt", description: "Report format.", manual: true }]);
    const sent: Record<string, string> = {};
    for (const bot of ["pi", "cc"]) {
      const { session } = await call("POST", `/sessions/${bot}/latest/say`, { text: `/skill:fmt status of ${bot}` });
      await settled(call, bot, session, 1, 60000);
      sent[bot] = lastUser(`status of ${bot}`);
    }
    assert.match(sent.pi, /^<skill name="fmt" location="[^"]+">\nReferences are relative to [^\n]+\.\n\nREPORT IN THE FORMAT\.\n<\/skill>\n\nstatus of pi$/);
    assert.equal(sent.cc, sent.pi.replace("status of pi", "status of cc"), "Claude Code gets exactly what Pi gets");
  } finally {
    await d.stop();
  }
});

test("a message sent mid-turn runs as the next turn, and the session settles", { skip }, async () => {
  const { home, env } = makeHome(mock, [{ id: "cc", model: "claude-code/claude-sonnet-5-5" }], { claude: wrapper });
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/cc/latest/say", { text: `MOCK_TOOL Bash ${JSON.stringify({ command: "sleep 4" })}` });
    await waitUntil(async () => (await call("GET", `/sessions/cc/${session}`)).running, 60000);
    await new Promise((r) => setTimeout(r, 1000));
    await call("POST", `/sessions/cc/${session}/say`, { text: "meanwhile" });
    const view = await settled(call, "cc", session, 2, 60000);
    assert.deepEqual(texts(view).slice(-2), ["user: meanwhile", "assistant: echo: meanwhile"]);
  } finally {
    await d.stop();
  }
});

test("Claude Code launches pin the updater and honor per-bot settings paths for daemon bots and myharness pi", async (t) => {
  const captureDir = mkdtempSync(join(tmpdir(), "myharness-claude-launch-"));
  const capture = join(captureDir, "claude");
  const keys = ["DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_ATTACHMENTS", "CLAUDE_CODE_DISABLE_AUTO_MEMORY", "CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS", "CLAUDE_CODE_DISABLE_CLAUDE_MDS"];
  writeFileSync(capture, `#!${process.execPath}
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const env = Object.fromEntries(${JSON.stringify(keys)}.map(k => [k, process.env[k]]));
writeFileSync(${JSON.stringify(captureDir)} + (args.includes("-p") ? "/daemon.json" : "/terminal.json"), JSON.stringify({args, env, bot: process.env.MYHARNESS_BOT}));
`);
  chmodSync(capture, 0o755);
  const settings = join(captureDir, "hook settings.json");
  writeFileSync(settings, "{}");
  const { home, env } = makeHome(mock, [
    { id: "cc", model: "claude-code/claude-sonnet-5-5" },
    { id: "absolute", model: "claude-code/claude-sonnet-5-5", extra: `claude_settings = ${JSON.stringify(settings)}` },
    { id: "tilde", model: "claude-code/claude-sonnet-5-5", extra: `claude_settings = ${JSON.stringify(`~/${relative(homedir(), settings)}`)}` },
    { id: "relative", model: "claude-code/claude-sonnet-5-5", extra: 'claude_settings = "hooks.json"' },
  ], { claude: capture });
  const old = process.env.DISABLE_AUTOUPDATER;
  process.env.DISABLE_AUTOUPDATER = "0";
  const { d, call } = await startDaemon(home, env);
  const events: any[] = [];
  const broadcast = d.broadcast.bind(d);
  d.broadcast = (event) => { events.push(event); broadcast(event); };
  try {
    for (const [id, expected] of [["cc", undefined], ["absolute", settings], ["tilde", settings]] as const) {
      assert.ok(d.world.bot(id), `${id}: settings path is valid bot configuration`);
      await call("POST", `/sessions/${id}/latest/say`, { text: "capture the launch" });
      await waitUntil(() => existsSync(join(captureDir, "daemon.json")) && JSON.parse(readFileSync(join(captureDir, "daemon.json"), "utf8")).bot === id);
      await promisify(execFile)(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), "pi", id], {
        env: { ...env, DISABLE_AUTOUPDATER: "0" }, timeout: 20000,
      });
      for (const mode of ["daemon", "terminal"]) {
        const launched = JSON.parse(readFileSync(join(captureDir, `${mode}.json`), "utf8"));
        assert.equal(launched.args.includes("-p"), mode === "daemon");
        assert.equal(launched.args[launched.args.indexOf("--setting-sources") + 1], "");
        if (expected) {
          assert.equal(launched.args.filter((a: string) => a === "--settings").length, 1);
          assert.equal(launched.args[launched.args.indexOf("--settings") + 1], expected);
        } else assert.equal(launched.args.includes("--settings"), false);
        for (const key of keys) assert.equal(launched.env[key], "1", `${mode}: ${key}`);
      }
    }
    const cli = join(REPO, "packages/cli/bin/myharness.ts");
    const invalid = await promisify(execFile)(process.execPath, [cli, "validate"], { env, timeout: 20000 }).then(() => null, (e) => e);
    assert.ok(invalid, "validate rejects a relative settings path");
    assert.match(invalid.stdout, /claude_settings.*absolute|absolute.*claude_settings/);
    assert.equal(d.world.bot("relative"), undefined, "daemon does not launch an unresolved settings path");
    await assert.rejects(promisify(execFile)(process.execPath, [cli, "pi", "relative"], { env, timeout: 20000 }), /no valid bot/);
    const secret = "SETTINGS_CONTENT_MUST_NOT_LEAK";
    for (const state of ["malformed", "missing", "unreadable"] as const) for (const mode of ["daemon", "terminal"]) {
      await t.test(`${state} settings refuse ${mode} launch without leaking contents`, async () => {
        writeFileSync(settings, state === "malformed" ? `{\"secret\":\"${secret}\"` : "{}");
        if (state === "missing") rmSync(settings);
        if (state === "unreadable") chmodSync(settings, 0o000);
        const beforeDaemon = readFileSync(join(captureDir, "daemon.json"), "utf8");
        const beforeTerminal = readFileSync(join(captureDir, "terminal.json"), "utf8");
        const session = new SessionStore(home, "absolute").create({ title: state, origin: "person" });
        const safeError = (error: unknown) => {
          const message = (error as Error).message;
          assert.ok(message.includes('bot "absolute"'), message);
          assert.ok(message.includes(settings), message);
          assert.equal(message.includes(secret), false);
          return true;
        };
        try {
          if (mode === "daemon") {
            await call("POST", `/sessions/absolute/${session.id}/say`, { text: "must not launch" });
            const error = events.find((e) => e.session === session.id && e.event === "myharness_error")?.error;
            assert.equal(typeof error, "string", "daemon reports launch failure through its session_state error event");
            safeError(new Error(error));
            assert.equal((await call("GET", `/sessions/absolute/${session.id}`)).live, false);
          } else await assert.rejects(promisify(execFile)(process.execPath, [cli, "pi", "absolute"], { env, timeout: 20000 }), safeError);
          assert.equal(readFileSync(join(captureDir, "daemon.json"), "utf8"), beforeDaemon, "daemon executable was not started");
          assert.equal(readFileSync(join(captureDir, "terminal.json"), "utf8"), beforeTerminal, "terminal executable was not started");
        } finally {
          if (existsSync(settings)) chmodSync(settings, 0o600);
          writeFileSync(settings, "{}");
        }
      });
    }
  } finally {
    await d.stop();
    if (old === undefined) delete process.env.DISABLE_AUTOUPDATER;
    else process.env.DISABLE_AUTOUPDATER = old;
  }
});
