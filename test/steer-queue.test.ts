import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { ClientFiles } from "../packages/shared/src/client-files.ts";
import { Outbox } from "../packages/daemon/src/outbound.ts";
import { QueueKeys } from "../packages/app/src/queue-keys.ts";
import { InputOrder } from "../packages/pi-extension/src/input-receipts.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start()); after(() => mock.stop());
function box() {
  const { home } = makeHome(mock, [{ id: "bot" }]);
  const sid = new SessionStore(home, "bot").create({ title: "test", origin: "person" }).id;
  return { outbox: new Outbox(home, () => {}), home, sid };
}
const msg = (text: string, mode: "steer" | "followUp" = "followUp") => ({ id: randomUUID(), text, mode });

test("queue cap, idempotent acceptance, idle Insert no-op and stable FIFO editing", () => {
  const { outbox: b, sid } = box();
  assert.equal(b.accept("bot", sid, msg("idle"), false), undefined);
  const items = [1, 2, 3].map((n) => b.accept("bot", sid, msg(String(n)), true)!);
  assert.throws(() => b.accept("bot", sid, msg("four"), true), /Queue full/);
  assert.equal(b.accept("bot", sid, items[0], true)?.id, items[0].id);
  b.queueAction("bot", sid, items[1].id, "edit", "lease");
  b.mutate("bot", sid, (l) => { l.active = true; });
  assert.equal(b.claim("bot", sid, false)?.id, items[0].id);
  assert.equal(b.claim("bot", sid, false), undefined, "held N also holds all behind it");
  b.queueAction("bot", sid, items[1].id, "save", "lease", { text: "edited" });
  assert.equal(b.claim("bot", sid, false)?.text, "edited");
  assert.equal(b.claim("bot", sid, false)?.id, items[2].id);
  assert.throws(() => b.queueAction("bot", sid, items[0].id, "edit", "lease"), /already sent/);
});

test("promote/delete/settlement races: synchronous claims have exactly one winner", () => {
  for (const winner of ["dispatch", "edit", "delete", "promote"]) {
    const { outbox: b, sid } = box();
    const i = b.accept("bot", sid, msg("old"), true)!;
    b.mutate("bot", sid, (l) => { l.active = true; });
    if (winner === "dispatch") {
      assert.equal(b.claim("bot", sid, false)?.id, i.id);
      for (const action of ["edit", "delete", "steer"]) assert.throws(() => b.queueAction("bot", sid, i.id, action, "lease"), /already sent/);
    } else if (winner === "edit") {
      b.queueAction("bot", sid, i.id, "edit", "lease");
      assert.equal(b.claim("bot", sid, false), undefined);
      b.queueAction("bot", sid, i.id, "cancel", "lease");
      assert.equal(b.claim("bot", sid, false)?.text, "old");
    } else if (winner === "delete") {
      b.queueAction("bot", sid, i.id, "delete");
      assert.equal(b.claim("bot", sid, false), undefined);
    } else {
      b.queueAction("bot", sid, i.id, "edit", "lease");
      b.queueAction("bot", sid, i.id, "steer", "lease", { text: "replacement" });
      assert.equal(b.claim("bot", sid, true)?.text, "replacement");
      assert.equal(b.claim("bot", sid, false), undefined);
    }
  }
});

test("Stop pause/resume; daemon restart rehydrates queue and receipts without replay", () => {
  const { outbox: b, home, sid } = box();
  const q = b.accept("bot", sid, msg("queued"), true)!;
  b.pause("bot", sid);
  assert.equal(b.claim("bot", sid, false), undefined);
  const normal = b.accept("bot", sid, msg("Enter", "steer"), false)!;
  assert.equal(b.claim("bot", sid, false)?.id, normal.id);
  assert.equal(b.claim("bot", sid, true), undefined);
  assert.equal(b.claim("bot", sid, false)?.id, q.id);
  const reloaded = new Outbox(home, () => {});
  reloaded.recover("bot", sid, [{ entry: "native", inputId: normal.id }]);
  assert.equal(reloaded.read("bot", sid).items[0].state, "delivery_unknown");
  assert.equal(reloaded.read("bot", sid).items[1].state, "picked_up");
  assert.equal(reloaded.claim("bot", sid, false), undefined);
  reloaded.state("bot", sid, normal.id, "failed", "late failure");
  assert.equal(reloaded.read("bot", sid).items[1].state, "picked_up", "receipt cannot regress");
});

test("physical composer chords freeze IDs, suppress clipboard defaults, expire and ignore IME/repeats", () => {
  const k = new QueueKeys();
  const key = (code: string, extra = {}) => ({ code, key: code, shiftKey: true, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });
  assert.deepEqual(k.key(key("Insert"), ["a"], 0), { consume: true, action: "edit", id: "a" });
  assert.equal(k.key(key("Insert"), [], 0).consume, true);
  assert.equal(k.key(key("Delete"), [], 0).consume, true);
  assert.equal(k.key(key("Backspace"), ["a"], 0).consume, false);
  k.key(key("Insert"), ["a", "b", "c"], 0);
  assert.equal(k.key(key("Digit2"), ["c"], 100).id, "b", "frozen mapping even after settlement");
  k.key(key("Delete"), ["a", "b"], 0);
  assert.equal(k.key(key("Numpad3"), ["a", "b"], 10).consume, true, "invalid selection cannot type a digit");
  k.key(key("Delete"), ["a", "b"], 0);
  assert.equal(k.key(key("Digit1"), ["a"], 801).consume, false);
  assert.equal(k.key(key("Insert", { isComposing: true }), ["a"], 0).consume, false);
  assert.equal(k.key(key("Insert", { repeat: true }), ["a"], 0).action, undefined);
  k.key(key("Insert"), ["a", "b"], 0); k.reset();
  assert.equal(k.key(key("Digit1"), ["a"], 100).consume, false);
  k.key(key("Delete"), ["a", "b"], 0);
  assert.equal(k.key(key("Escape", { key: "Escape" }), [], 10).consume, true);
});

const ccVersion = spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout?.match(/(\d+)\.(\d+)\.(\d+)/);
const ccAvailable = ccVersion && Number(ccVersion[1]) * 1e6 + Number(ccVersion[2]) * 1e3 + Number(ccVersion[3]) >= 2001287;
for (const engine of ["pi", "claude-code"]) {
  test(`${engine}: real mid-turn steer pickup at tool boundary, follow-up FIFO/cap, Stop pause/resume and retry`, { skip: engine === "claude-code" && !ccAvailable ? "Requires Claude Code 2.1.287+" : false }, async () => {
    let wrapper: string | undefined;
    if (engine === "claude-code") {
      process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "myharness-steer-cc-"));
      wrapper = join(mkdtempSync(join(tmpdir(), "myharness-steer-wrapper-")), "claude");
      writeFileSync(wrapper, `#!/bin/sh\nexport HOME=${JSON.stringify(mkdtempSync(join(tmpdir(), "myharness-steer-home-")))} ANTHROPIC_BASE_URL=http://127.0.0.1:${mock.port} ANTHROPIC_API_KEY=mock-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nexec claude "$@"\n`);
      chmodSync(wrapper, 0o755);
    }
    const { home, env } = makeHome(mock, [{ id: "bot", ...(wrapper ? { model: "claude-code/claude-sonnet-5-5" } : {}) }], { claude: wrapper });
    const { d, call } = await startDaemon(home, env);
    try {
      const sid = new SessionStore(home, "bot").create({ title: "test", origin: "person" }).id;
      const path = `/sessions/bot/${sid}`;
      const send = (text: string, mode: "steer" | "followUp" = "steer", id = randomUUID()) => call("POST", `${path}/say`, { text, mode, id });
      assert.equal((await send("idle ignored", "followUp")).item, undefined);
      let tool = false;
      const old = d.procs.onEvent;
      d.procs.onEvent = (bot, s, e) => { if (e.type === "tool_execution_start") tool = true; old(bot, s, e); };
      const first = await send(`MOCK_TOOL ${engine === "pi" ? "bash" : "Bash"} ${JSON.stringify({ command: "sleep 1; echo boundary" })}`);
      await waitUntil(() => tool, 60000);
      const queued = await send("FOLLOW_UP_SENTINEL", "followUp");
      const a = await send("IDENTICAL_STEER");
      const b = await send("IDENTICAL_STEER");
      assert.notEqual(a.item.id, b.item.id);
      assert.notEqual(d.procs.outbox.read("bot", sid).items.find((i) => i.id === a.item.id)?.state, "picked_up", "acceptance is not pickup while tool runs");
      await waitUntil(async () => {
        const v = await call("GET", path);
        return v.outbound.every((i: any) => i.state === "picked_up") && !v.running && v.messages.some((m: any) => m.inputId === queued.item.id);
      }, 60000);
      const view = await call("GET", path);
      assert.equal(view.messages.filter((m: any) => m.inputId === a.item.id).length, 1);
      assert.equal(view.messages.filter((m: any) => m.inputId === b.item.id).length, 1);
      const folded = mock.requests.find((r) => {
        const text = JSON.stringify(r.messages);
        return text.includes("IDENTICAL_STEER") && !text.includes("FOLLOW_UP_SENTINEL");
      });
      assert.ok(folded, "steer folded before queued follow-up reached the model");
      assert.doesNotMatch(JSON.stringify(folded.messages), /myharness-input/, "transport IDs never reach the model");
      tool = false;
      await send(`MOCK_TOOL ${engine === "pi" ? "bash" : "Bash"} ${JSON.stringify({ command: "sleep 2; echo stop pending steer" })}`);
      await waitUntil(() => tool, 60000);
      const stoppedId = randomUUID();
      const stoppedText = `STOP_UNSTARTED_${engine}_${stoppedId}`;
      const agent = d.procs.get("bot", sid)!.agent;
      const nativeSend = agent.send.bind(agent);
      let written = false;
      agent.send = async (item, followUp) => {
        const result = await nativeSend(item, followUp);
        if (item.id === stoppedId && result.ok) written = true;
        return result;
      };
      await send(stoppedText, "steer", stoppedId);
      await waitUntil(() => written, 60000);
      assert.equal(d.procs.outbox.read("bot", sid).items.find((i) => i.id === stoppedId)?.state, "dispatching", "written does not mean picked up");
      await call("POST", `${path}/abort`);
      await waitUntil(() => !d.procs.isRunning("bot", sid), 60000);
      const stopped = (await call("GET", path)).outbound.find((i: any) => i.id === stoppedId);
      assert.equal(stopped.state, "delivery_unknown", "cleared pending steer is an error, not a permanent ghost");
      assert.match(stopped.error, /Retry manually/);
      assert.ok(!(await call("GET", path)).messages.some((m: any) => m.inputId === stoppedId), "no consumed native entry for the stopped pending input");
      await send("ordinary resume must not replay stopped steer");
      await waitUntil(() => !d.procs.isRunning("bot", sid), 60000);
      assert.ok(!mock.requests.some((r) => JSON.stringify(r.messages).includes(stoppedText)), "no automatic native replay after Stop or ordinary resume");
      assert.equal((await call("GET", path)).outbound.find((i: any) => i.id === stoppedId).state, "delivery_unknown");
      await assert.rejects(call("POST", `${path}/outbound/${stoppedId}/retry`, { id: randomUUID() }), /Confirm manual Retry/);
      const manual = randomUUID();
      await call("POST", `${path}/outbound/${stoppedId}/retry`, { id: manual, confirmed: true });
      await waitUntil(() => d.procs.outbox.read("bot", sid).items.find((i) => i.id === manual)?.state === "picked_up", 60000);
      await waitUntil(() => !d.procs.isRunning("bot", sid), 60000);
      assert.equal((await call("GET", path)).outbound.find((i: any) => i.id === stoppedId).state, "cancelled");
      await send("MOCK_SLOW 1000");
      await waitUntil(() => d.procs.isRunning("bot", sid));
      const q1 = await send("one", "followUp"), q2 = await send("two", "followUp"), q3 = await send("three", "followUp");
      await assert.rejects(send("four", "followUp"), /Queue full/);
      await call("POST", `${path}/queue/${q1.item.id}`, { action: "edit", edit: "lease" });
      await call("POST", `${path}/abort`);
      await waitUntil(() => !d.procs.isRunning("bot", sid));
      assert.equal((await call("GET", path)).outbound.find((i: any) => i.id === q2.item.id).state, "queued");
      await call("POST", `${path}/queue/${q1.item.id}`, { action: "save", edit: "lease", text: "one edited" });
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(d.procs.isRunning("bot", sid), false, "save while paused/idle is allowed, but does not send");
      await call("POST", `${path}/queue/${q3.item.id}`, { action: "delete" });
      await send("resume");
      await waitUntil(async () => {
        const v = await call("GET", path);
        return !v.running && v.outbound.find((i: any) => i.id === q2.item.id).state === "picked_up";
      }, 60000);
      await assert.rejects(call("POST", `${path}/queue/${q1.item.id}`, { action: "edit", edit: "new" }), /already sent/);
      await send(first.item.text, "steer", first.item.id);
      assert.equal((await call("GET", path)).messages.filter((m: any) => m.inputId === first.item.id).length, 1);
      await d.procs.stop("bot", sid);
      d.procs.attach("bot", sid, process.pid);
      await assert.rejects(send("disabled"), /terminal-attached/);
      d.procs.detach("bot", sid);
    } finally { await d.stop(); }
  });
}

test("Pi metadata IDs survive native skill expansion without modifying user content", async () => {
  const id = randomUUID();
  const order = new InputOrder();
  order.register(id); order.input("rpc"); assert.equal(order.start()?.id, id); order.finish(id, true);
  const { home, env } = makeHome(mock, [{ id: "skill" }]);
  const dir = join(home, "bots", "skill", "skills", "check"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: check\ndescription: Check things\n---\nSKILL_EXPANDED_SENTINEL\n");
  const { d, call } = await startDaemon(home, env);
  try {
    const sid = new SessionStore(home, "skill").create({ title: "test", origin: "person" }).id;
    await call("POST", `/sessions/skill/${sid}/say`, { id, mode: "steer", text: "/skill:check argument" });
    await waitUntil(() => d.procs.outbox.read("skill", sid).items[0]?.state === "picked_up");
    await waitUntil(() => !d.procs.isRunning("skill", sid));
    const v = await call("GET", `/sessions/skill/${sid}`);
    assert.equal(v.messages.find((m: any) => m.inputId === id)?.role, "user");
    assert.ok(mock.requests.some((r) => JSON.stringify(r.messages).includes("SKILL_EXPANDED_SENTINEL")));
    assert.doesNotMatch(JSON.stringify(mock.requests), /myharness-input/);
  } finally { await d.stop(); }
});

test("startup failure -> atomic Retry; picked-up and ambiguous inputs survive daemon restart without automatic replay", async () => {
  const { home, env } = makeHome(mock, [{ id: "retry" }]);
  let { d, call } = await startDaemon(home, env);
  const sid = new SessionStore(home, "retry").create({ title: "Retry", origin: "person" }).id;
  const path = `/sessions/retry/${sid}`;
  try {
    const pi = d.world.config.pi;
    d.world.config.pi = ["/no/such/myharness-steer-pi"];
    const failed = msg("start failure", "steer");
    await call("POST", `${path}/say`, failed);
    await waitUntil(() => d.procs.outbox.read("retry", sid).items[0]?.state === "failed");
    assert.match(d.procs.outbox.read("retry", sid).items[0].error!, /ENOENT/);
    d.world.config.pi = pi;
    const retryId = randomUUID();
    await call("POST", `${path}/outbound/${failed.id}/retry`, { id: retryId });
    await call("POST", `${path}/outbound/${failed.id}/retry`, { id: retryId });
    await waitUntil(() => d.procs.outbox.read("retry", sid).items.find((i) => i.id === retryId)?.state === "picked_up");
    await waitUntil(() => !d.procs.isRunning("retry", sid));
    assert.equal(d.procs.outbox.read("retry", sid).items.filter((i) => i.id === retryId).length, 1);
    await assert.rejects(call("POST", `${path}/outbound/${failed.id}/retry`, { id: randomUUID() }), /no longer retryable/);
    let tool = false;
    const oldEvent = d.procs.onEvent;
    d.procs.onEvent = (b, s, e) => { if (e.type === "tool_execution_start") tool = true; oldEvent(b, s, e); };
    await call("POST", `${path}/say`, msg(`MOCK_TOOL bash ${JSON.stringify({ command: "sleep 1; echo stopped tool" })}`, "steer"));
    await waitUntil(() => tool);
    const unknown = msg("steer awaiting boundary", "steer");
    await call("POST", `${path}/say`, unknown);
    const queued = await call("POST", `${path}/say`, msg("durable queue"));
    (d.procs.get("retry", sid)!.agent as any).rpc.child.kill("SIGKILL");
    await waitUntil(() => d.procs.outbox.read("retry", sid).items.find((i) => i.id === unknown.id)?.state === "delivery_unknown");
    await d.stop();
    ({ d, call } = await startDaemon(home, env));
    await new Promise((r) => setTimeout(r, 150));
    const restored = await call("GET", path);
    assert.equal(restored.outbound.find((i: any) => i.id === retryId).state, "picked_up");
    assert.equal(restored.outbound.find((i: any) => i.id === unknown.id).state, "delivery_unknown");
    assert.equal(restored.outbound.find((i: any) => i.id === queued.item.id).state, "queued");
    assert.equal(restored.running, false, "restart does not replay ambiguous input or restart paused queue");
    await call("POST", `${path}/say`, unknown);
    assert.equal(d.procs.isRunning("retry", sid), false, "repeated old acceptance ID cannot retry by accident");
    await assert.rejects(call("POST", `${path}/outbound/${unknown.id}/retry`, { id: randomUUID() }), /Confirm manual Retry/);
    const manual = randomUUID();
    await call("POST", `${path}/outbound/${unknown.id}/retry`, { id: manual, confirmed: true });
    await waitUntil(() => d.procs.outbox.read("retry", sid).items.find((i) => i.id === manual)?.state === "picked_up");
    await waitUntil(() => !d.procs.isRunning("retry", sid));
  } finally { await d.stop(); }
});

test("Pi ordered side channel: FIFO per mode, identical inputs/skills need no text matching; sequence breaks fail closed", () => {
  const o = new InputOrder();
  for (const [id, behavior] of [["turn", undefined], ["follow", "followUp"], ["steer1", "steer"], ["steer2", "steer"]] as const) {
    o.register(id); assert.equal(o.input("rpc", behavior), true); o.finish(id, true);
  }
  assert.deepEqual([o.start()?.id, o.start()?.id, o.start()?.id, o.start()?.id], ["turn", "steer1", "steer2", "follow"]);
  assert.equal(o.settle(), false);
  o.register("rejected"); o.input("rpc", "steer"); o.finish("rejected", false);
  o.register("good"); o.input("rpc", "steer"); o.finish("good", true);
  assert.equal(o.start()?.id, "good", "rejected/handled prompts do not shift later identity");
  o.settle();
  o.register("pending"); o.input("rpc", "steer"); o.finish("pending", true);
  assert.equal(o.input("extension", "steer"), false, "untracked source invalidates all outstanding identities");
  assert.equal(o.start(), undefined);
  assert.throws(() => o.register("next"), /sequence is unconfirmed/);
  assert.equal(o.settle(), true);
  o.register("next"); o.input("rpc"); o.finish("next", true); assert.equal(o.start()?.id, "next");
  o.register("overlap"); o.input("rpc");
  assert.throws(() => o.register("must-not-overlap"), /sequence is unconfirmed/);
  o.break(); assert.equal(o.start(), undefined);
});

test("Pi unexpected extension input fails correlation closed; Stop clears native steers before abort, never resumes them later", async () => {
  const { home, env } = makeHome(mock, [{ id: "guard" }]);
  const extension = join(home, "untracked.ts");
  writeFileSync(extension, `export default function(pi) { pi.registerCommand("inject-untracked", { description: "Test", handler: async () => { pi.sendUserMessage("UNTRACKED_EXTENSION_SENTINEL", { deliverAs: "steer" }); } }); }`);
  const botFile = join(home, "bots", "guard", "bot.toml");
  const { readFileSync } = await import("node:fs");
  writeFileSync(botFile, readFileSync(botFile, "utf8") + `extensions = [${JSON.stringify(extension)}]\n`);
  const { d, call } = await startDaemon(home, env);
  try {
    const sid = new SessionStore(home, "guard").create({ title: "Guard", origin: "person" }).id;
    const path = `/sessions/guard/${sid}`;
    let tools = 0;
    const old = d.procs.onEvent;
    d.procs.onEvent = (b, s, e) => { if (e.type === "tool_execution_start") tools++; old(b, s, e); };
    await call("POST", `${path}/say`, msg(`MOCK_TOOL bash ${JSON.stringify({ command: "sleep 1; echo guarded" })}`, "steer"));
    await waitUntil(() => tools === 1);
    const ambiguous = msg("TRACKED_SEQUENCE_SENTINEL", "steer");
    await call("POST", `${path}/say`, ambiguous);
    await (d.procs.get("guard", sid)!.agent as any).rpc.call({ type: "prompt", message: "/inject-untracked" });
    await waitUntil(() => d.procs.outbox.read("guard", sid).items.find((i) => i.id === ambiguous.id)?.state === "delivery_unknown");
    await waitUntil(() => !d.procs.isRunning("guard", sid));
    assert.equal(d.procs.outbox.read("guard", sid).items.find((i) => i.id === ambiguous.id)?.state, "delivery_unknown", "never manufacture a solid ghost after broken ordering");
    await call("POST", `${path}/say`, msg(`MOCK_TOOL bash ${JSON.stringify({ command: "sleep 1; echo stop test" })}`, "steer"));
    await waitUntil(() => tools === 2);
    const dropped = msg("STEER_MUST_NOT_RESUME_AFTER_STOP", "steer");
    await call("POST", `${path}/say`, dropped);
    await call("POST", `${path}/abort`);
    await waitUntil(() => !d.procs.isRunning("guard", sid));
    const resume = msg("resume without native queue", "steer");
    await call("POST", `${path}/say`, resume);
    await waitUntil(() => d.procs.outbox.read("guard", sid).items.find(i=>i.id===resume.id)?.state === "picked_up");
    await waitUntil(() => !d.procs.isRunning("guard", sid));
    assert.ok(!mock.requests.some((r) => JSON.stringify(r.messages).includes(dropped.text)), "clear_queue before abort discards native pending steers");
  } finally { await d.stop(); }
});

test("Pi unexpected native queue clear cannot shift pickup to a later identical steer", async () => {
  const { home, env } = makeHome(mock, [{ id: "clear" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    const sid = new SessionStore(home, "clear").create({ title: "Clear guard", origin: "person" }).id;
    const path = `/sessions/clear/${sid}`;
    let tool = false;
    let nativeSteers = 0;
    const old = d.procs.onEvent;
    d.procs.onEvent = (b, s, e) => { if (e.type === "tool_execution_start") tool = true; if (e.type === "queue_update") nativeSteers = e.steering.length; old(b, s, e); };
    await call("POST", `${path}/say`, msg(`MOCK_TOOL bash ${JSON.stringify({ command: "sleep 1; echo clear guard" })}`, "steer"));
    await waitUntil(() => tool);
    const dropped = msg("identical cleared steer", "steer");
    await call("POST", `${path}/say`, dropped);
    await waitUntil(() => nativeSteers === 1);
    const spoof = msg(`/myharness-input ${JSON.stringify({ id: dropped.id, action: "finish", accepted: false })}`, "steer");
    await call("POST", `${path}/say`, spoof);
    await waitUntil(() => d.procs.outbox.read("clear", sid).items.find((i) => i.id === spoof.id)?.state === "failed");
    assert.match(d.procs.outbox.read("clear", sid).items.find((i) => i.id === spoof.id)!.error!, /Daemon-only/);
    assert.equal(nativeSteers, 1, "typed control command cannot mutate daemon receipt order");
    await (d.procs.get("clear", sid)!.agent as any).rpc.call({ type: "clear_queue" });
    const next = msg(dropped.text, "steer");
    await call("POST", `${path}/say`, next);
    await waitUntil(() => d.procs.outbox.read("clear", sid).items.find((i) => i.id === next.id)?.state === "failed");
    assert.equal(d.procs.outbox.read("clear", sid).items.find((i) => i.id === dropped.id)?.state, "delivery_unknown");
    await waitUntil(() => !d.procs.isRunning("clear", sid));
    assert.equal((await call("GET", path)).session.failed, undefined, "rejected steer does not fail the already-running native turn");
    assert.ok(!(await call("GET", path)).messages.some((m: any) => m.inputId === dropped.id || m.inputId === next.id));
  } finally { await d.stop(); }
});

test("a never-paused person queue dispatches after CLI, bot or routine activity; explicit pause stays paused", async () => {
  const { home, env } = makeHome(mock, [{ id: "initialqueue" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    for (const from of [undefined, "other", "routine:probe"]) {
      const sid = new SessionStore(home, "initialqueue").create({ title: "Initial queue", origin: from ? "bot" : "person" }).id;
      await d.procs.deliver("initialqueue", sid, { text: "legacy activity MOCK_SLOW 300", from });
      const queued = msg(`person after ${from ?? "CLI"}`);
      await call("POST", `/sessions/initialqueue/${sid}/say`, queued);
      assert.equal(d.procs.outbox.read("initialqueue", sid).active, true, "absent ledger means never paused");
      await waitUntil(() => d.procs.outbox.read("initialqueue", sid).items[0]?.state === "picked_up");
      await waitUntil(() => !d.procs.isRunning("initialqueue", sid));
    }
    const sid = new SessionStore(home, "initialqueue").create({ title: "Paused", origin: "person" }).id;
    d.procs.outbox.pause("initialqueue", sid);
    await d.procs.deliver("initialqueue", sid, { text: "paused legacy activity MOCK_SLOW 300", from: "other" });
    await call("POST", `/sessions/initialqueue/${sid}/say`, msg("must remain paused"));
    await waitUntil(() => !d.procs.isRunning("initialqueue", sid));
    assert.equal(d.procs.outbox.read("initialqueue", sid).active, false);
    assert.equal(d.procs.outbox.read("initialqueue", sid).items[0].state, "queued");
  } finally { await d.stop(); }
});

test("queue ID/reservation/state reject replay after dispatch without persistent edit receipts", () => {
  const { outbox: b, sid } = box(); const q = msg("initial"); b.accept("bot", sid, q, true);
  b.queueAction("bot", sid, q.id, "edit", "lease");
  b.queueAction("bot", sid, q.id, "steer", "lease", { text: "submitted edit" });
  assert.throws(() => b.queueAction("bot", sid, q.id, "steer", "lease", { text: "uncertain replay" }), /already sent/);
  assert.equal(b.read("bot", sid).items[0].text, "submitted edit");
  assert.ok(!("mutations" in b.read("bot", sid).items[0]));
});

test("Pi Stop cancels a native prompt still awaiting another extension's async input hook", async () => {
  const { home, env } = makeHome(mock, [{ id: "inflight" }]);
  const extension = join(home, "delay-input.ts"), entered = join(home, "input-entered");
  writeFileSync(extension, `import {writeFileSync} from 'node:fs'; export default function(pi) { pi.on('input', async(e)=>{ if(e.text.includes('INFLIGHT_STOP_SENTINEL')){writeFileSync(${JSON.stringify(entered)},'entered');await new Promise(r=>setTimeout(r,800));} }); }`);
  const { readFileSync, existsSync } = await import("node:fs");
  const botFile = join(home, "bots", "inflight", "bot.toml");
  writeFileSync(botFile, readFileSync(botFile, "utf8") + `extensions = [${JSON.stringify(extension)}]\n`);
  const { d, call } = await startDaemon(home, env);
  try {
    const sid = new SessionStore(home, "inflight").create({ title: "Inflight", origin: "person" }).id, path = `/sessions/inflight/${sid}`;
    let tool = false; const old = d.procs.onEvent;
    d.procs.onEvent = (b,s,e)=>{ if(e.type === "tool_execution_start") tool=true; old(b,s,e); };
    await call("POST", `${path}/say`, msg(`MOCK_TOOL bash ${JSON.stringify({command:"sleep 2; echo inflight"})}`, "steer"));
    await waitUntil(()=>tool);
    const pending = msg("INFLIGHT_STOP_SENTINEL", "steer");
    await call("POST", `${path}/say`, pending); await waitUntil(()=>existsSync(entered));
    await call("POST", `${path}/abort`); await waitUntil(()=>!d.procs.isRunning("inflight",sid));
    await new Promise(r=>setTimeout(r,1000));
    assert.equal(d.procs.outbox.read("inflight",sid).items.find(i=>i.id===pending.id)?.state,"delivery_unknown");
    const resumed = msg("ordinary resume after in-flight Stop", "steer");
    await call("POST", `${path}/say`, resumed);
    await waitUntil(()=>d.procs.outbox.read("inflight",sid).items.find(i=>i.id===resumed.id)?.state === "picked_up");
    await waitUntil(()=>!d.procs.isRunning("inflight",sid));
    assert.ok(!mock.requests.some(r=>JSON.stringify(r.messages).includes(pending.text)));
  } finally { await d.stop(); }
});

test("daemon continuation preserves held FIFO work and queued API IDs across engine changes", async () => {
  const {home,env}=makeHome(mock,[{id:"migration"}]); const {d,call}=await startDaemon(home,env);
  try {
    const store=new SessionStore(home,"migration"), source=store.create({title:"migrate held",origin:"person",engine:"pi"});
    const q=[msg("first"),msg("second")]; for(const item of q) d.procs.outbox.accept("migration",source.id,item,true);
    d.procs.outbox.queueAction("migration",source.id,q[0].id,"edit","lease"); d.procs.outbox.pause("migration",source.id);
    d.world.bot("migration")!.model="claude-code/claude-opus-4-7";
    const next=d.procs.current("migration",source.id);
    assert.notEqual(next,source.id); assert.deepEqual(d.procs.outbox.read("migration",next).items.map(i=>i.id),q.map(i=>i.id));
    assert.equal(d.procs.outbox.read("migration",next).items[0].edit,"lease");
    const saved=await call("POST",`/sessions/migration/${source.id}/queue/${q[0].id}`,{action:"save",edit:"lease",text:"edited across continuation"});
    assert.equal(saved.session,next); assert.equal(saved.item.id,q[0].id);
    assert.equal(d.procs.outbox.read("migration",next).active,false);
    store.update(next,{engine:"claude-code"}); d.world.bot("migration")!.model="mock/mock";
    const latest=d.procs.current("migration",next); store.delete(next);
    const held=await call("POST",`/sessions/migration/${source.id}/queue/${q[0].id}`,{action:"edit",edit:"new-lease"});
    assert.equal(held.session,latest); assert.equal(held.item.text,"edited across continuation");
    assert.equal(d.procs.outbox.read("migration",latest).items[0].edit,"new-lease");
  } finally {await d.stop();}
});

test("migrated non-image attachment stays usable through source deletion and real continued dispatch", {skip:!ccAvailable?"Requires Claude Code 2.1.287+":false}, async () => {
  process.env.CLAUDE_CONFIG_DIR=mkdtempSync(join(tmpdir(),"myharness-attachment-cc-"));
  const wrapper=join(mkdtempSync(join(tmpdir(),"myharness-attachment-wrapper-")),"claude");
  writeFileSync(wrapper,`#!/bin/sh\nexport HOME=${JSON.stringify(mkdtempSync(join(tmpdir(),"myharness-attachment-home-")))} ANTHROPIC_BASE_URL=http://127.0.0.1:${mock.port} ANTHROPIC_API_KEY=mock-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nexec claude "$@"\n`);chmodSync(wrapper,0o755);
  const {home,env}=makeHome(mock,[{id:"attachment"}],{claude:wrapper}); const {d,call}=await startDaemon(home,env);
  try {
    d.world.bot("attachment")!.cwd=join(home,"bots","attachment");
    const store=new SessionStore(home,"attachment"),source=store.create({title:"queued attachment",origin:"person"});
    const path=`/sessions/attachment/${source.id}`;
    let tool=false;const old=d.procs.onEvent;d.procs.onEvent=(b,s,e)=>{if(e.type==="tool_execution_start")tool=true;old(b,s,e);};
    await call("POST",`${path}/say`,msg(`MOCK_TOOL bash ${JSON.stringify({command:"sleep 2"})}`,"steer"));await waitUntil(()=>tool);
    d.procs.outbox.pause("attachment",source.id);
    const contents=`ATTACHMENT_PRESERVED_${randomUUID()}`;
    const upload=await call("POST",`${path}/attachments`,{name:"queued.txt",data:Buffer.from(contents).toString("base64")});
    const queued=await call("POST",`${path}/say`,msg(`MOCK_TOOL Bash ${JSON.stringify({command:`cat "${upload.path}"`})}\n\nAttached files:\n- ${upload.path}`));
    await call("POST",`${path}/queue/${queued.item.id}`,{action:"edit",edit:"attachment-lease"});
    const files=new ClientFiles(home),staleEdit=`person-held edits\n${queued.item.text}`;
    await files.request({scope:`attachment/${source.id}`,action:"edit",item:{scope:`attachment/${source.id}`,id:queued.item.id,token:"attachment-lease",text:staleEdit,files:[],previousText:"previous draft",previousFiles:[]}});
    await d.procs.stop("attachment",source.id);
    d.world.bot("attachment")!.model="claude-code/claude-sonnet-5-5";
    const target=d.procs.current("attachment",source.id);
    const migrated=d.procs.outbox.read("attachment",target).items.find(i=>i.id===queued.item.id)!;
    assert.equal(migrated.edit,"attachment-lease");assert.ok(!migrated.text.includes(upload.path));
    await call("DELETE",path);
    const restored=(await files.request({scope:`attachment/${target}`,action:"read"})).edit;
    assert.ok(restored?.text.includes("person-held edits")); assert.ok(!restored?.text.includes(upload.path));
    await assert.rejects(call("POST",`/sessions/attachment/${target}/queue/${queued.item.id}`,{action:"steer",edit:"attachment-lease",text:staleEdit}),/Session moved/);
    assert.equal(d.procs.outbox.read("attachment",target).items.find(i=>i.id===queued.item.id)?.edit,"attachment-lease");
    const promoted=await call("POST",`/sessions/attachment/${target}/queue/${queued.item.id}`,{action:"steer",edit:"attachment-lease",text:restored.text});
    assert.ok(promoted.item.text.includes("person-held edits")); assert.ok(!promoted.item.text.includes(upload.path));
    await waitUntil(()=>d.procs.outbox.read("attachment",target).items.find(i=>i.id===queued.item.id)?.state==="picked_up",60000);
    await waitUntil(()=>mock.requests.some(r=>r.messages.some(m=>m.role==='user'&&JSON.stringify(m.content).includes(contents))),60000);
    await waitUntil(()=>!d.procs.isRunning("attachment",target),60000);
  } finally {await d.stop();}
});
