import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { loadAll } from "../packages/shared/src/config.ts";
import { piEngine } from "../packages/shared/src/engines/pi.ts";
import { settleTerminal } from "../packages/cli/src/local.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import myharnessExtension from "../packages/pi-extension/src/myharness.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { settled, startDaemon } from "./support/daemon.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

function longIdle(home: string): void {
  const file = join(home, "myharness.toml");
  writeFileSync(file, readFileSync(file, "utf8").replace('idle_timeout = "2s"', 'idle_timeout = "30m"'));
}

function patchModels(agentDir: string): void {
  const file = join(agentDir, "models.json");
  const spec = JSON.parse(readFileSync(file, "utf8"));
  const base = spec.providers.mock.models[0];
  spec.providers.mock.models = [
    { ...base, reasoning: true },
    { ...base, id: "mock-2", name: "Mock 2", reasoning: true },
  ];
  writeFileSync(file, JSON.stringify(spec, null, 2));
}

function setBot(home: string, bot: string, model: string, thinking?: string): void {
  const file = join(home, "bots", bot, "bot.toml");
  let text = readFileSync(file, "utf8").replace(/model = ".*"/, `model = "${model}"`);
  if (thinking) {
    text = /^thinking = /m.test(text) ? text.replace(/^thinking = .*/m, `thinking = "${thinking}"`) : `${text}thinking = "${thinking}"\n`;
  }
  writeFileSync(file, text);
}

function askedModel(text: string): string | undefined {
  return [...mock.requests].reverse().find((r) => JSON.stringify(r.messages).includes(text))?.model;
}

function askedThinking(home: string, bot: string, sid: string, text: string): string | undefined {
  const file = new SessionStore(home, bot).piFile(sid);
  if (!file) return undefined;
  const entries = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const user = entries.find((e) => e.type === "message" && e.message?.role === "user" && JSON.stringify(e.message.content).includes(text));
  if (!user) return undefined;
  const assistant = entries.find((e) => e.type === "message" && e.message?.role === "assistant" && e.parentId === user.id);
  return assistant?.message?.thinkingLevel;
}

test("a live idle session uses the new model and thinking on its next message, same session", async () => {
  const { home, env, agentDir } = makeHome(mock, [{ id: "switch" }]);
  longIdle(home);
  patchModels(agentDir);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/switch/latest/say", { text: "before switch" });
    await settled(call, "switch", session, 1);
    assert.equal(askedModel("before switch"), "mock-1");
    assert.ok(d.procs.get("switch", session), "the process is still live");

    setBot(home, "switch", "mock/mock-2", "low");
    await d.reloadConfig();
    assert.equal((await call("POST", `/sessions/switch/${session}/say`, { text: "after switch" })).session, session, "not a new session");
    await settled(call, "switch", session, 2);
    assert.equal(askedModel("after switch"), "mock-2");
    assert.equal(askedThinking(home, "switch", session, "after switch"), "low");
    assert.equal(new SessionStore(home, "switch").list().length, 1);
  } finally {
    await d.stop();
  }
});

test("a session mid-reply is not interrupted; a message queued after the change is kept and uses the new model", async () => {
  const { home, env, agentDir } = makeHome(mock, [{ id: "slow" }]);
  longIdle(home);
  patchModels(agentDir);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/slow/latest/say", { text: "MOCK_SLOW 1500 hold this reply" });
    await waitUntil(() => mock.requests.some((r) => JSON.stringify(r.messages).includes("MOCK_SLOW 1500")), 30000);
    assert.equal(askedModel("MOCK_SLOW 1500"), "mock-1", "the reply in progress stays on the old model");
    assert.equal((await call("GET", `/sessions/slow/${session}`)).running, true);

    setBot(home, "slow", "mock/mock-2");
    await d.reloadConfig();
    assert.equal((await call("POST", `/sessions/slow/${session}/say`, { text: "queued after the change" })).session, session);
    const view = await settled(call, "slow", session, 2, 30000);
    const texts = view.messages.filter((m: any) => m.text).map((m: any) => m.text);
    assert.ok(texts.some((t: string) => t.includes("MOCK_SLOW 1500")), "the reply in progress was not dropped");
    assert.ok(texts.some((t: string) => t.includes("queued after the change")), "the queued message was not lost");
    assert.equal(askedModel("queued after the change"), "mock-2");
    assert.equal(new SessionStore(home, "slow").list().length, 1);
  } finally {
    await d.stop();
  }
});

test("a session whose process is not live picks up the new model and thinking on its next start", async () => {
  const { home, env, agentDir } = makeHome(mock, [{ id: "cold" }]);
  patchModels(agentDir);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/cold/latest/say", { text: "while live" });
    await settled(call, "cold", session, 1);
    await d.procs.stop("cold", session);
    assert.equal(d.procs.get("cold", session), undefined);

    setBot(home, "cold", "mock/mock-2", "low");
    await d.reloadConfig();
    assert.equal((await call("POST", `/sessions/cold/${session}/say`, { text: "after restart" })).session, session);
    await settled(call, "cold", session, 2);
    assert.equal(askedModel("after restart"), "mock-2", "resume honours --model over the session file");
    assert.equal(askedThinking(home, "cold", session, "after restart"), "low");
    assert.equal(new SessionStore(home, "cold").get(session)!.continued_as, undefined);
  } finally {
    await d.stop();
  }
});

function fakeClaude(dir: string): { bin: string; launches: () => string[][] } {
  const bin = join(dir, "claude.mjs"), log = join(dir, "launches.jsonl");
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const out = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const e = JSON.parse(line);
  if (e.type !== "user") return;
  out({ type: "system", subtype: "init" });
  out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "fake claude" }] } });
  out({ type: "result", is_error: false });
});
`);
  chmodSync(bin, 0o755);
  return { bin, launches: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [] };
}

function switchableClaude(dir: string) {
  const bin = join(dir, "switchable-claude.mjs"), log = join(dir, "switchable.jsonl");
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { join } from "node:path";
const args = process.argv.slice(2), value = name => args[args.indexOf(name) + 1];
let model = value("--model"), effort = value("--effort");
const record = e => appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, ...e }) + "\\n");
const out = e => process.stdout.write(JSON.stringify(e) + "\\n");
record({ type: "launch", args });
createInterface({ input: process.stdin }).on("line", line => {
  const e = JSON.parse(line);
  if (e.type === "control_request") {
    record({ type: "control", request: e.request });
    if (e.request.subtype === "set_model") {
      if (e.request.model === "timeout-model") return;
      if (e.request.model === "refused-model") {
        out({ type: "control_response", response: { subtype: "error", request_id: e.request_id, error: "model refused" } });
        return;
      }
      const apply = () => {
        model = e.request.model;
        out({ type: "control_response", response: { subtype: "success", request_id: e.request_id } });
      };
      if (e.request.model.startsWith("slow-")) setTimeout(apply, 500); else apply();
      return;
    }
    if (e.request.subtype === "apply_flag_settings") effort = e.request.settings.effortLevel;
    out({ type: "control_response", response: { subtype: "success", request_id: e.request_id } });
    return;
  }
  if (e.type !== "user") return;
  const text = typeof e.message.content === "string" ? e.message.content : "";
  record({ type: "turn", text, model, effort });
  out({ type: "system", subtype: "init", model });
  const finish = () => {
    const projects = join(process.env.CLAUDE_CONFIG_DIR, "projects", "fake");
    mkdirSync(projects, { recursive: true });
    const file = join(projects, process.env.MYHARNESS_SESSION + ".jsonl");
    const prior = existsSync(file) ? readFileSync(file, "utf8").trim().split("\\n").filter(Boolean).map(JSON.parse) : [];
    const parent = prior.at(-1)?.uuid ?? null, assistant = randomUUID(), at = new Date().toISOString();
    appendFileSync(file, JSON.stringify({ type: "user", uuid: e.uuid, parentUuid: parent, timestamp: at, message: e.message }) + "\\n");
    appendFileSync(file, JSON.stringify({ type: "assistant", uuid: assistant, parentUuid: e.uuid, timestamp: at, message: { id: assistant, role: "assistant", content: [{ type: "text", text: "model=" + model + " effort=" + effort }] } }) + "\\n");
    out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "model=" + model + " effort=" + effort }] } });
    record({ type: "settled", text });
    out({ type: "result", is_error: false });
  };
  if (text.includes("SLOW")) setTimeout(finish, 800); else finish();
});
`);
  chmodSync(bin, 0o755);
  const events = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  return { bin, events };
}

async function withSwitchableClaude(name: string, run: (o: { home: string; env: NodeJS.ProcessEnv; d: any; call: any; fake: ReturnType<typeof switchableClaude> }) => Promise<void>) {
  const scratch = mkdtempSync(join(tmpdir(), `myharness-cc-switch-${name}-`));
  const fake = switchableClaude(scratch), saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(scratch, "config");
  const { root, home, env } = makeHome(mock, [{ id: "cc", model: "claude-code/old-model", extra: 'thinking = "high"' }], { claude: fake.bin });
  longIdle(home);
  const { d, call } = await startDaemon(home, env);
  try { await run({ home, env, d, call, fake }); }
  finally {
    await d.stop();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(root, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

test("live idle Claude Code applies model and thinking on the next turn without respawning", async () => {
  await withSwitchableClaude("success", async ({ home, d, call, fake }) => {
    const { session } = await call("POST", "/sessions/cc/latest/say", { text: "before Claude switch" });
    await idle(call, "cc", session);
    setBot(home, "cc", "claude-code/new-model", "low");
    await d.reloadConfig();
    await call("POST", `/sessions/cc/${session}/say`, { text: "after Claude switch" });
    await idle(call, "cc", session);
    const launches = fake.events().filter((e: any) => e.type === "launch");
    const controls = fake.events().filter((e: any) => e.type === "control");
    const after = fake.events().find((e: any) => e.type === "turn" && e.text === "after Claude switch");
    assert.equal(launches.length, 1, "the existing Claude process stays alive");
    assert.deepEqual(controls.map((e: any) => e.request.subtype), ["set_model", "apply_flag_settings"]);
    assert.equal(after.model, "new-model");
    assert.equal(after.effort, "low");
  });
});

test("Claude Code is not switched mid-turn; the queued next turn uses the new launch", async () => {
  await withSwitchableClaude("busy", async ({ home, d, call, fake }) => {
    const { session } = await call("POST", "/sessions/cc/latest/say", { text: "SLOW running Claude turn" });
    await waitUntil(() => fake.events().some((e: any) => e.type === "turn" && e.text.includes("SLOW")));
    setBot(home, "cc", "claude-code/new-model", "low");
    await d.reloadConfig();
    assert.equal(fake.events().filter((e: any) => e.type === "control").length, 0, "no control request while running");
    await call("POST", `/sessions/cc/${session}/say`, { text: "queued after Claude change" });
    await waitUntil(() => fake.events().some((e: any) => e.type === "turn" && e.text === "queued after Claude change"));
    const turns = fake.events().filter((e: any) => e.type === "turn");
    assert.deepEqual(turns.map((e: any) => [e.text, e.model, e.effort]), [
      ["SLOW running Claude turn", "old-model", "high"],
      ["queued after Claude change", "new-model", "low"],
    ]);
    assert.equal(fake.events().filter((e: any) => e.type === "launch").length, 1);
  });
});

test("overlapping Claude config saves cannot enter between an idle launch check and dispatch", async () => {
  await withSwitchableClaude("overlap", async ({ home, d, call, fake }) => {
    const { session } = await call("POST", "/sessions/cc/latest/say", { text: "seed overlapping saves" });
    await idle(call, "cc", session);
    d.history.stop();
    setBot(home, "cc", "claude-code/slow-first", "low");
    d.world.reload();
    const first = d.procs.syncLaunch();
    await waitUntil(() => fake.events().some((e: any) => e.type === "control" && e.request.model === "slow-first"));
    const key = d.procs.key("cc", session), firstLock = d.procs.launchLocks.get(key);
    const text = "SLOW after overlapping saves";
    const sent = d.procs.deliver("cc", session, { text });
    setBot(home, "cc", "claude-code/slow-second", "low");
    d.world.reload();
    await waitUntil(() => d.procs.launchLocks.get(key) !== firstLock);
    await waitUntil(() => fake.events().some((e: any) => e.type === "control" && e.request.model === "slow-second"));
    setBot(home, "cc", "claude-code/slow-latest", "max");
    d.world.reload();
    const latest = d.procs.syncLaunch();
    await Promise.all([first, latest, sent]);
    await waitUntil(() => fake.events().some((e: any) => e.type === "control" && e.request.model === "slow-latest"));
    await idle(call, "cc", session);
    const events = fake.events(), turnAt = events.findIndex((e: any) => e.type === "turn" && e.text === text);
    const settledAt = events.findIndex((e: any) => e.type === "settled" && e.text === text);
    const turn = events[turnAt];
    assert.equal(turn.model, "slow-second", "the checked launch is used for the turn already entering dispatch");
    assert.equal(turn.effort, "low");
    assert.ok(events.every((e: any, i: number) => e.type !== "control" || i < turnAt || i > settledAt), "no launch control runs during the turn");
    assert.ok(events.findIndex((e: any) => e.type === "control" && e.request.model === "slow-latest") > settledAt, "the later save waits for settlement");
    await call("POST", `/sessions/cc/${session}/say`, { text: "after latest launch" });
    await waitUntil(() => fake.events().some((e: any) => e.type === "turn" && e.text === "after latest launch"));
    const after = fake.events().find((e: any) => e.type === "turn" && e.text === "after latest launch");
    assert.equal(after.model, "slow-latest");
    assert.equal(after.effort, "max");
  });
});

test("closing during a Claude launch control cannot respawn an untracked process", async () => {
  await withSwitchableClaude("close", async ({ home, d, call, fake }) => {
    const { session } = await call("POST", "/sessions/cc/latest/say", { text: "seed close race" });
    await idle(call, "cc", session);
    setBot(home, "cc", "claude-code/slow-close", "low");
    const changing = d.reloadConfig();
    await waitUntil(() => fake.events().some((e: any) => e.type === "control" && e.request.model === "slow-close"));
    await d.procs.stop("cc", session);
    await changing;
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(fake.events().filter((e: any) => e.type === "launch").length, 1);
    assert.equal(d.procs.get("cc", session), undefined);
  });
});

for (const failedModel of ["refused-model", "timeout-model"]) {
  test(`Claude Code ${failedModel === "refused-model" ? "refusal" : "control timeout"} falls back to a resumed process`, async () => {
    await withSwitchableClaude(failedModel, async ({ home, d, call, fake }) => {
      const { session } = await call("POST", "/sessions/cc/latest/say", { text: `seed ${failedModel}` });
      await idle(call, "cc", session);
      setBot(home, "cc", `claude-code/${failedModel}`, "low");
      await d.reloadConfig();
      await waitUntil(() => fake.events().filter((e: any) => e.type === "launch").length === 2);
      const fallback = fake.events().filter((e: any) => e.type === "launch")[1];
      assert.equal(fallback.args[fallback.args.indexOf("--model") + 1], failedModel);
      assert.equal(fallback.args[fallback.args.indexOf("--effort") + 1], "low");
      assert.equal(fallback.args[fallback.args.indexOf("--resume") + 1], session);
      await call("POST", `/sessions/cc/${session}/say`, { text: `after fallback ${failedModel}` });
      await waitUntil(() => fake.events().some((e: any) => e.type === "turn" && e.text === `after fallback ${failedModel}`));
      const after = fake.events().find((e: any) => e.type === "turn" && e.text === `after fallback ${failedModel}`);
      assert.equal(after.model, failedModel);
      assert.equal(after.effort, "low");
    });
  });
}

test("an engine change keeps today's continuation: a live process stays, a dead one continues in a new session", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "myharness-engine-switch-"));
  const claude = fakeClaude(scratch);
  const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(scratch, "claude-config");
  const { root, home, env, agentDir } = makeHome(mock, [{ id: "eng" }], { claude: claude.bin });
  longIdle(home);
  patchModels(agentDir);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/eng/latest/say", { text: "on pi" });
    await settled(call, "eng", session, 1);
    assert.ok(d.procs.get("eng", session));

    setBot(home, "eng", "claude-code/claude-haiku-4-5");
    await d.reloadConfig();
    assert.equal((await call("POST", `/sessions/eng/${session}/say`, { text: "still on the live process" })).session, session);
    await settled(call, "eng", session, 2);
    assert.equal(askedModel("still on the live process"), "mock-1", "a live process is not moved onto the other engine");
    assert.equal(new SessionStore(home, "eng").get(session)!.continued_as, undefined);
    assert.equal(claude.launches().length, 0, "the live Pi turn never launched Claude Code");

    await d.procs.stop("eng", session);
    const next = await call("POST", `/sessions/eng/${session}/say`, { text: "after the process exited" });
    assert.notEqual(next.session, session);
    const old = new SessionStore(home, "eng").get(session)!;
    assert.equal(old.continued_as, next.session);
    assert.equal(new SessionStore(home, "eng").list().filter((m) => m.title === old.title).length, 2);

    await waitUntil(() => claude.launches().length === 1 && !d.procs.isRunning("eng", next.session));
    const args = claude.launches()[0];
    assert.equal(args[args.indexOf("--model") + 1], "claude-haiku-4-5");
    assert.equal(args[args.indexOf("--session-id") + 1], next.session);
  } finally {
    await d.stop();
    if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
    rmSync(root, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});

async function idle(call: (m: string, p: string) => Promise<any>, bot: string, sid: string) {
  let view: any;
  await waitUntil(async () => {
    view = await call("GET", `/sessions/${bot}/${sid}`);
    return !view.running && view.pending.length === 0;
  });
  return view;
}

for (const cold of [false, true]) {
  for (const refusal of ["unknown", "capacity", "auth"]) {
    test(`${cold ? "non-live resume" : "live idle"}: ${refusal} refusal runs the turn on the old launch, evaluated once`, async () => {
      const bot = `refuse-${refusal}-${cold}`;
      const { home, env, agentDir } = makeHome(mock, [{ id: bot }]);
      longIdle(home);
      patchModels(agentDir);
      const modelsFile = join(agentDir, "models.json");
      const models = JSON.parse(readFileSync(modelsFile, "utf8"));
      models.providers.mock.models.push({ ...models.providers.mock.models[0], id: "small", contextWindow: 20000 });
      models.providers.noauth = { api: "openai-completions", baseUrl: mock.baseUrl, models: [{ ...models.providers.mock.models[0], id: "noauth" }] };
      writeFileSync(modelsFile, JSON.stringify(models));
      const settingsFile = join(agentDir, "settings.json");
      const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
      settings.compaction = { modelOverrides: { "mock/small": { reserveTokens: 19990 } } };
      writeFileSync(settingsFile, JSON.stringify(settings));
      const { d, call } = await startDaemon(home, env);
      try {
        const seed = `seed ${bot}`;
        const { session } = await call("POST", `/sessions/${bot}/latest/say`, { text: seed });
        await settled(call, bot, session, 1);
        if (cold) await d.procs.stop(bot, session);
        const requested = refusal === "unknown" ? "mock/not-a-real-model" : refusal === "capacity" ? "mock/small" : "noauth/noauth";
        setBot(home, bot, requested, "low");
        await d.reloadConfig();
        const text = `fallback ${bot}`;
        await call("POST", `/sessions/${bot}/${session}/say`, { text });
        const view = await settled(call, bot, session, 2);
        assert.equal(askedModel(text), "mock-1");
        assert.equal(askedThinking(home, bot, session, text), "high");
        assert.equal(view.pending.length, 0);
        assert.match(view.session.launch.notice, new RegExp(requested));
        assert.match(view.session.launch.notice, /using mock\/mock-1/);
        assert.match(view.session.launch.notice, refusal === "capacity" ? /minus Pi reserve 19990/ : /Unknown|unavailable|login|API key/);
        assert.equal(view.session.failed, undefined, "a refused launch is not a failed turn");
        const logFile = join(new SessionStore(home, bot).dir, `${session}.rpc.log`);
        const attempts = () => readFileSync(logFile, "utf8").split("\n").filter((l) => l.startsWith(">") && l.includes("/myharness-launch ")).length;
        const count = attempts();
        assert.equal(count, 1);
        await d.reloadConfig();
        await call("POST", `/sessions/${bot}/${session}/say`, { text: `no retry ${bot}` });
        await settled(call, bot, session, 3);
        assert.equal(attempts(), count);
        await d.procs.stop(bot, session);
        await call("POST", `/sessions/${bot}/${session}/say`, { text: `no retry after reap ${bot}` });
        await settled(call, bot, session, 4);
        assert.equal(attempts(), count, "refusal survives reaping");
        assert.equal(askedModel(`no retry after reap ${bot}`), "mock-1");
        assert.match(readFileSync(join(home, "bots", bot, "bot.toml"), "utf8"), new RegExp(requested));
        setBot(home, bot, "mock/mock-2", "low");
        await d.reloadConfig();
        await call("POST", `/sessions/${bot}/${session}/say`, { text: `valid again ${bot}` });
        await settled(call, bot, session, 5);
        assert.equal(askedModel(`valid again ${bot}`), "mock-2");
      } finally { await d.stop(); }
    });
  }
}

for (const cold of [false, true]) {
  test(`${cold ? "non-live resume" : "live idle"}: rejected thinking runs on old level without retries`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "myharness-thinking-refusal-"));
    const bin = join(dir, "pi.mjs"), log = join(dir, "requests");
    writeFileSync(bin, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const out = e => process.stdout.write(JSON.stringify(e) + "\\n");
createInterface({ input: process.stdin }).on("line", line => {
  const c = JSON.parse(line);
  appendFileSync(${JSON.stringify(log)}, JSON.stringify(c) + "\\n");
  let data;
  if (c.type === "get_state") data = { model: { provider: "mock", id: "mock-1" }, thinkingLevel: "high" };
  if (c.type === "prompt" && c.message.startsWith("/myharness-launch ")) out({ type: "extension_error", extensionPath: "command:myharness-launch", error: "thinking level rejected" });
  out({ type: "response", id: c.id, command: c.type, success: true, data });
  if (c.type === "prompt" && !c.message.startsWith("/myharness-launch ")) {
    out({ type: "agent_start" }); out({ type: "agent_settled" });
  }
});
`);
    chmodSync(bin, 0o755);
    const { home, env } = makeHome(mock, [{ id: "think" }]);
    const cf = join(home, "myharness.toml");
    writeFileSync(cf, readFileSync(cf, "utf8").replace(/^pi = .*/m, `pi = ${JSON.stringify(bin)}`));
    longIdle(home);
    const { d, call } = await startDaemon(home, env);
    try {
      const { session } = await call("POST", "/sessions/think/latest/say", { text: "seed thinking" });
      await idle(call, "think", session);
      if (cold) await d.procs.stop("think", session);
      setBot(home, "think", "mock/mock-1", "low"); await d.reloadConfig();
      await call("POST", `/sessions/think/${session}/say`, { text: "thinking fallback" });
      const view = await idle(call, "think", session);
      assert.match(view.session.launch.notice, /thinking low.*using mock\/mock-1 \(thinking high\).*thinking level rejected/);
      await d.reloadConfig();
      await call("POST", `/sessions/think/${session}/say`, { text: "thinking no retry" });
      await idle(call, "think", session);
      const requests = readFileSync(log, "utf8").trim().split("\n").map(l => JSON.parse(l));
      assert.equal(requests.filter(c => c.message?.startsWith("/myharness-launch ")).length, 1);
      assert.ok(requests.some(c => c.message === "thinking fallback"));
      assert.ok(requests.some(c => c.message === "thinking no retry"));
      assert.equal(d.procs.get("think", session)?.appliedThinking, "high");
    } finally { await d.stop(); }
  });
}

test("a thinking failure after a model change rolls both settings back", async () => {
  const { home } = makeHome(mock, [{ id: "effort" }]);
  const saved = { home: process.env.MYHARNESS_HOME, bot: process.env.MYHARNESS_BOT };
  process.env.MYHARNESS_HOME = home;
  process.env.MYHARNESS_BOT = "effort";
  try {
    const old = { provider: "mock", id: "mock-1", contextWindow: 128000 };
    const next = { provider: "mock", id: "mock-2", contextWindow: 128000 };
    let model = old, thinking = "high";
    const commands = new Map<string, any>();
    myharnessExtension({
      on() {}, registerTool() {}, registerCommand(name: string, command: any) { commands.set(name, command); },
      getThinkingLevel: () => thinking, getSettings: () => ({}),
      setModel: async (m: typeof old) => { model = m; return true; },
      setThinkingLevel: (level: string) => { if (level === "low") throw new Error("thinking level rejected"); thinking = level; },
    });
    await assert.rejects(commands.get("myharness-launch").handler(JSON.stringify({ model: "mock/mock-2", thinking: "low" }), {
      model: old, isIdle: () => true, modelRegistry: { getAvailable: () => [old, next] }, getContextUsage: () => ({ tokens: 15 }),
    }), /thinking level rejected/);
    assert.equal(model, old);
    assert.equal(thinking, "high");
    await assert.rejects(commands.get("myharness-launch").handler(JSON.stringify({ model: "mock/mock-2", thinking: "bogus" }), {
      model: old, isIdle: () => true, modelRegistry: { getAvailable: () => [old, next] }, getContextUsage: () => ({ tokens: 15 }),
    }), /Unknown thinking level/);
    assert.equal(model, old);
  } finally {
    if (saved.home === undefined) delete process.env.MYHARNESS_HOME; else process.env.MYHARNESS_HOME = saved.home;
    if (saved.bot === undefined) delete process.env.MYHARNESS_BOT; else process.env.MYHARNESS_BOT = saved.bot;
  }
});

test("capacity waits for the complete in-flight reply and preserves a previously queued Pi follow-up", async () => {
  const { home, env, agentDir } = makeHome(mock, [{ id: "grow" }]);
  longIdle(home); patchModels(agentDir);
  const f = join(agentDir, "models.json"), spec = JSON.parse(readFileSync(f, "utf8"));
  spec.providers.mock.models.push({ ...spec.providers.mock.models[0], id: "small", contextWindow: 16414 });
  writeFileSync(f, JSON.stringify(spec));
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/grow/latest/say", { text: "initial grow context" });
    await settled(call, "grow", session, 1);
    await call("POST", `/sessions/grow/${session}/say`, { text: "MOCK_SLOW 1200 MOCK_USAGE 100 growing response" });
    await waitUntil(() => !!askedModel("growing response"));
    await call("POST", `/sessions/grow/${session}/say`, { text: "queued before growth switch" });
    setBot(home, "grow", "mock/small"); await d.reloadConfig();
    const busy = await call("GET", `/sessions/grow/${session}`);
    assert.equal(busy.session.launch.requestedModel, "mock/mock-1", "not evaluated against incomplete context");
    const view = await settled(call, "grow", session, 3);
    assert.match(view.session.launch.notice, /105 tokens.*16414 minus Pi reserve 16384/);
    assert.equal(askedModel("queued before growth switch"), "mock-1");
    assert.equal(view.pending.length, 0);
  } finally { await d.stop(); }
});

test("a saved successful launch is restored if Pi resumes another physical model", async () => {
  const { home, env, agentDir } = makeHome(mock, [{ id: "restore" }]);
  longIdle(home); patchModels(agentDir);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/restore/latest/say", { text: "MOCK_SLOW 800 physical A" });
    await waitUntil(() => !!askedModel("physical A"));
    setBot(home, "restore", "mock/mock-2", "low"); await d.reloadConfig();
    await settled(call, "restore", session, 1);
    await waitUntil(() => d.procs.get("restore", session)?.appliedModel === "mock/mock-2");
    await d.procs.stop("restore", session);
    const store = new SessionStore(home, "restore"), f = store.piFile(session)!;
    const entries = readFileSync(f,"utf8").trim().split("\n").map(l => JSON.parse(l));
    const oldAssistant = entries.find(e => e.type === "message" && e.message?.role === "assistant");
    entries.push({ ...oldAssistant, id: randomUUID(), parentId: entries.at(-1).id });
    writeFileSync(f, entries.map(e => JSON.stringify(e)).join("\n")+"\n");
    await call("POST", `/sessions/restore/${session}/say`, { text: "restored successful B" });
    await settled(call, "restore", session, 3);
    assert.equal(askedModel("restored successful B"), "mock-2");
    assert.equal(askedThinking(home,"restore",session,"restored successful B"), "low");
  } finally { await d.stop(); }
});

async function terminalTurn(home: string, env: NodeJS.ProcessEnv, sid: string, text: string) {
  const all = loadAll(home), bot = all.bots.get("terminal")!, store = new SessionStore(home,"terminal");
  const launch = piEngine.terminal({ home, config: all.config, bot, store, meta: store.get(sid)! });
  const child = spawn(launch.command, [...launch.args, "--mode", "json", "--print", text], { cwd: launch.cwd, env: { ...env, ...launch.env, PI_CODING_AGENT_DIR: env.PI_CODING_AGENT_DIR, MYHARNESS_API: undefined, MYHARNESS_TOKEN: undefined }, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = ""; child.stderr.on("data", b => { stderr += b; }); child.stdout.resume();
  const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  assert.equal(code, 0, stderr);
}

test("myharness pi: each terminal turn lifts a person's Mark as idle, as the daemon's agent_start does", async () => {
  const { home, env } = makeHome(mock, [{ id: "terminal" }]);
  const store = new SessionStore(home, "terminal"), meta = store.create({ title: "Terminal mark", origin: "person", engine: "pi" });
  await terminalTurn(home, env, meta.id, "terminal first");
  store.update(meta.id, { marked_idle: new Date().toISOString() });
  await terminalTurn(home, env, meta.id, "terminal second");
  assert.equal(store.get(meta.id)!.marked_idle, null);
});

test("myharness pi on exit: last_turn is stamped; a mark is lifted only by a message newer than it (any engine)", () => {
  const { home } = makeHome(mock, [{ id: "terminal" }]);
  const store = new SessionStore(home, "terminal");
  const meta = store.create({ title: "Exit", origin: "person", engine: "claude-code" });
  const last = (at: string | undefined) => ({ lastMessage: () => ({ role: "assistant", text: "reply", at }) });
  store.update(meta.id, { marked_idle: "2026-10-05T12:00:05.000Z" });
  settleTerminal(store, last("2026-10-05T12:00:00.000Z"), meta.id);
  assert.equal(store.get(meta.id)!.marked_idle, "2026-10-05T12:00:05.000Z", "a mark newer than the last message is kept");
  assert.ok(store.get(meta.id)!.last_turn);
  settleTerminal(store, last(undefined), meta.id);
  assert.equal(store.get(meta.id)!.marked_idle, "2026-10-05T12:00:05.000Z", "a message without a time cannot be ordered: kept");
  settleTerminal(store, last("2026-10-05T12:00:09.000Z"), meta.id);
  assert.equal(store.get(meta.id)!.marked_idle, null, "a newer message lifts it");
  const empty = store.create({ title: "Empty", origin: "person" });
  settleTerminal(store, { lastMessage: () => null }, empty.id);
  assert.equal(store.get(empty.id)!.last_turn, null, "no transcript: nothing stamped, as before");
});

test("terminal Pi resume guards an unknown model, retains old launch and does not retry", async () => {
  const { home, env, agentDir } = makeHome(mock, [{ id: "terminal" }]); patchModels(agentDir);
  const modelsFile = join(agentDir, "models.json"), models = JSON.parse(readFileSync(modelsFile, "utf8"));
  models.providers.mock.models.push({ ...models.providers.mock.models[0], id: "small", contextWindow: 16390 });
  writeFileSync(modelsFile, JSON.stringify(models));
  const store = new SessionStore(home,"terminal"), meta = store.create({ title: "Terminal guard", origin: "person", engine: "pi" });
  await terminalTurn(home,env,meta.id,"terminal original");
  assert.equal(askedModel("terminal original"),"mock-1");
  setBot(home,"terminal","mock/unknown","low");
  await terminalTurn(home,env,meta.id,"terminal fallback");
  assert.equal(askedModel("terminal fallback"),"mock-1");
  const notice = store.get(meta.id)!.launch!.notice;
  assert.match(notice!,/Requested mock\/unknown.*using mock\/mock-1.*Unknown/);
  await terminalTurn(home,env,meta.id,"terminal no retry");
  assert.equal(store.get(meta.id)!.launch!.notice,notice);
  assert.equal(askedModel("terminal no retry"),"mock-1");
  setBot(home,"terminal","mock/mock-2","low");
  await terminalTurn(home,env,meta.id,"terminal new configuration");
  assert.equal(askedModel("terminal new configuration"),"mock-2");
  setBot(home,"terminal","mock/small","high");
  await terminalTurn(home,env,meta.id,"terminal capacity fallback");
  assert.equal(askedModel("terminal capacity fallback"),"mock-2");
  assert.match(store.get(meta.id)!.launch!.notice!, /15 tokens.*16390 minus Pi reserve 16384/);
});

test("live terminal Pi synchronizes idle turns and checks capacity only at a completed response boundary", async () => {
  const { home } = makeHome(mock,[{id:"terminal"}]);
  const store = new SessionStore(home,"terminal"), meta = store.create({title:"Live terminal",origin:"person",engine:"pi"});
  const saved = Object.fromEntries(["MYHARNESS_HOME","MYHARNESS_BOT","MYHARNESS_SESSION","MYHARNESS_API","MYHARNESS_TOKEN"].map(k => [k,process.env[k]]));
  Object.assign(process.env,{MYHARNESS_HOME:home,MYHARNESS_BOT:"terminal",MYHARNESS_SESSION:meta.id});
  delete process.env.MYHARNESS_API; delete process.env.MYHARNESS_TOKEN;
  try {
    const models = [{provider:"mock",id:"mock-1",contextWindow:128000},{provider:"mock",id:"mock-2",contextWindow:128000},{provider:"mock",id:"small",contextWindow:16414}];
    let model = models[0], thinking = "high", tokens = 15;
    const hooks = new Map<string,any[]>(), notices: string[] = [];
    myharnessExtension({
      on(name:string,fn:any) { hooks.set(name,[...(hooks.get(name)??[]),fn]); }, registerCommand() {}, registerTool() {},
      getThinkingLevel:()=>thinking, getSettings:()=>({}), setModel:async(m:typeof model)=>{model=m;return true;}, setThinkingLevel:(t:string)=>{thinking=t;},
    });
    const ctx = {mode:"tui",get model(){return model;},sessionManager:{getSessionId:()=>meta.id,getSessionFile:()=>undefined},modelRegistry:{getAvailable:()=>models},getContextUsage:()=>({tokens}),ui:{notify:(n:string)=>notices.push(n)}};
    const emit = async(name:string,e:any={}) => { for(const h of hooks.get(name)??[]) await h(e,ctx); };
    await emit("session_start");
    setBot(home,"terminal","mock/mock-2","low");
    await emit("before_agent_start",{});
    assert.equal(model.id,"mock-2"); assert.equal(thinking,"low");
    setBot(home,"terminal","mock/small","high");
    await emit("turn_end",{message:{stopReason:"toolUse",content:[{type:"toolCall"}]}});
    assert.equal(model.id,"mock-2"); assert.equal(notices.length,0);
    tokens=105;
    await emit("turn_end",{message:{stopReason:"stop",content:[]}});
    assert.equal(model.id,"mock-2"); assert.equal(thinking,"low");
    assert.match(notices[0],/105 tokens.*minus Pi reserve/);
    await emit("before_agent_start",{});
    assert.equal(notices.length,1,"refused terminal request not retried");
    setBot(home,"terminal","claude-code/claude-haiku-4-5");
    await emit("before_agent_start",{});
    assert.equal(model.id,"mock-2","terminal engine boundary retained");
  } finally { for (const [k,v] of Object.entries(saved)) { if (v===undefined) delete process.env[k]; else process.env[k]=v; } }
});

test("myharness say prints refused-switch notices nonfatally and streams the old-model reply", async () => {
  const {home,env,agentDir}=makeHome(mock,[{id:"cli-notice"}]);longIdle(home);patchModels(agentDir);
  const {d,call}=await startDaemon(home,env);
  try {
    const {session}=await call("POST","/sessions/cli-notice/latest/say",{text:"cli notice seed"});await settled(call,"cli-notice",session,1);
    d.world.bot("cli-notice")!.model = "mock/missing";
    const child=spawn(process.execPath,[join(import.meta.dirname,"..","packages","cli","bin","myharness.ts"),"say","cli-notice","--session",session,"cli fallback streamed"],{env:{...env,MYHARNESS_HOME:home},stdio:["ignore","pipe","pipe"]});
    let stdout="",stderr="";child.stdout.on("data",b=>{stdout+=b;});child.stderr.on("data",b=>{stderr+=b;});
    const code=await new Promise((resolve,reject)=>{child.once("error",reject);child.once("exit",resolve);});
    assert.equal(code,0,stderr);assert.match(stderr,/Requested mock\/missing.*using mock\/mock-1/);assert.match(stdout,/echo: cli fallback streamed/);
    assert.equal(askedModel("cli fallback streamed"),"mock-1");
  } finally {await d.stop();}
});

for (const reject of [false, true]) {
  test(`a ${reject ? "rejected" : "handled"} Pi item cannot strand the following durable queue`, async () => {
    const { home, env, agentDir } = makeHome(mock, [{ id: "progress" }]);
    longIdle(home); patchModels(agentDir);
    const extension = join(home, "progress-extension.ts");
    writeFileSync(extension, `export default function(pi) { pi.registerCommand("status", { handler: async () => {} }); }`);
    const botFile = join(home,"bots","progress","bot.toml");
    writeFileSync(botFile, readFileSync(botFile,"utf8")+`extensions = ${JSON.stringify([extension])}\n`);
    const { d, call } = await startDaemon(home, env);
    try {
      const { session } = await call("POST","/sessions/progress/latest/say",{text:`MOCK_SLOW 1000 queue ${reject}`});
      await waitUntil(() => !!askedModel(`queue ${reject}`));
      const live = d.procs.get("progress",session)!;
      const send = live.agent.send.bind(live.agent);
      if (reject) live.agent.send = async (item, followUp) => item.text === "/status" ? {ok:false,error:"prompt preflight rejected"} : send(item,followUp);
      await call("POST",`/sessions/progress/${session}/say`,{text:"/status"});
      await call("POST",`/sessions/progress/${session}/say`,{text:`after no-agent item ${reject}`});
      const view = await settled(call,"progress",session,2);
      assert.equal(view.pending.length,0);
      assert.equal(askedModel(`after no-agent item ${reject}`),"mock-1");
    } finally { await d.stop(); }
  });
}
