import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { after, before, test } from "node:test";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { blocksOf } from "../packages/shared/src/display-text.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, PI_BIN, waitUntil } from "./support/fixture.ts";
import { startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start()); after(() => mock.stop());
const installedPi = "/Users/person/.local/bin/pi";
const claude = "/Users/person/.local/share/claude/versions/2.1.307";
const variants = [
  { name: "Pi 0.99.1", command: PI_BIN, version: "0.99.1", cc: false },
  { name: "Pi 1.4.0", command: installedPi, version: "1.4.0", cc: false },
  { name: "Claude 2.1.307", command: claude, version: "2.1.307", cc: true },
];

for (const variant of variants) {
  test(`${variant.name}: busy bot FIFO batches preserve sender frames in raw model input, consume native pickup once; Stop/restart/replay are safe`, {
    skip: !existsSync(variant.command) ? `Requires ${variant.name}` : false,
  }, async () => {
    const scratch = mkdtempSync(join(tmpdir(), "bot-steering-"));
    process.env.CLAUDE_CONFIG_DIR = join(scratch, "claude");
    assert.match(execFileSync(variant.command, ["--version"], { encoding: "utf8" }), new RegExp(variant.version.replaceAll(".", "\\.")));
    const wrapper = join(scratch, "claude-mock");
    writeFileSync(wrapper, `#!/bin/sh\nexport HOME=${JSON.stringify(join(scratch, "engine-home"))} ANTHROPIC_BASE_URL=http://127.0.0.1:${mock.port} ANTHROPIC_API_KEY=mock-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nexec ${JSON.stringify(claude)} "$@"\n`);
    chmodSync(wrapper, 0o755);
    const { home, env } = makeHome(mock, [{ id: "sender" }, { id: "recipient", ...(variant.cc ? { model: "claude-code/claude-sonnet-5-5" } : {}) }], {
      teams: { crew: { lead: "sender", members: ["recipient"] } }, claude: wrapper,
    });
    const config = join(home, "myharness.toml");
    if (!variant.cc) writeFileSync(config, readFileSync(config, "utf8").replace(JSON.stringify(PI_BIN), JSON.stringify(variant.command)));
    let { d, call } = await startDaemon(home, env);
    try {
      const sender = new SessionStore(home, "sender").create({ title: "Sender", origin: "person" });
      const store = new SessionStore(home, "recipient");
      const recipient = store.create({ title: "Recipient", origin: "bot", reply_to: { bot: "sender", session: sender.id } });
      const sid = recipient.id, path = `/sessions/recipient/${sid}`;
      let tools = 0, settlements = 0;
      const observe = () => {
        const previous = d.procs.onEvent;
        d.procs.onEvent = (bot, session, e) => {
          if (bot === "recipient" && session === sid) {
            if (e.type === "tool_execution_start") tools++;
            if (e.type === "agent_settled") settlements++;
          }
          previous(bot, session, e);
        };
      };
      observe();
      const say = async (text: string) => {
        const id = randomUUID();
        await call("POST", `${path}/say`, { text, mode: "steer", id });
        return id;
      };
      const settleSay = async (text: string) => {
        const id = await say(text);
        await waitUntil(() => d.procs.outbox.read("recipient", sid).items.find((i) => i.id === id)?.state === "picked_up" && !d.procs.isRunning("recipient", sid), 60000);
      };
      const tool = () => say(`MOCK_TOOL ${variant.cc ? "Bash" : "bash"} ${JSON.stringify({ command: "sleep 3; echo bot_boundary" })}`);
      const send = (text: string) => d.switchboard.send("sender", sender.id, { to: "recipient", session: sid, text });
      await tool(); await waitUntil(() => tools === 1, 60000);
      const token = randomUUID(), a = `BOT_A_${token}`, b = `BOT_B_${token}`;
      await Promise.all([send(a), send(b)]);
      const busy = await call("GET", path);
      assert.equal(busy.pending.length, 0, "busy bot messages leave the settlement-time queue immediately");
      assert.equal(busy.incoming.length, 2);
      assert.ok(busy.incoming.every((i: any) => i.state === "dispatching"), "transport write is not pickup during a long tool");
      assert.equal(new Set(busy.incoming.map((i: any) => i.inputId)).size, 1, "one native envelope for the FIFO snapshot");
      await d.procs.deliver("recipient", sid, { text: `ROUTINE_${token}`, from: "routine:probe" });
      await waitUntil(() => mock.requests.some((r) => JSON.stringify(r.rawMessages ?? r.messages).includes(a)), 60000);
      const first = mock.requests.find((r) => JSON.stringify(r.rawMessages ?? r.messages).includes(a))!;
      const inputs = first.rawMessages ?? first.messages;
      assert.ok(JSON.stringify(inputs).includes(b), "both bot messages enter the same model request");
      const botInput = inputs.findIndex((m) => ["user", "system"].includes(m.role) && JSON.stringify(m.content).includes(a));
      assert.ok(botInput >= 0);
      assert.ok(JSON.stringify(inputs[botInput].content).includes(b), "batch is one native input on both engines (Claude may use a system reminder)");
      const content = inputs[botInput].content;
      const rawText = typeof content === "string" ? content : (content as Array<{ text?: string }>).map((p) => p.text ?? "").join("\n");
      const rawBatchLine = rawText.split("[bot-message batch v1]\n")[1]?.split("\n")[0];
      assert.ok(rawBatchLine, "raw model input retains the native bot batch envelope");
      const rawBatch = JSON.parse(rawBatchLine);
      assert.deepEqual(rawBatch, busy.incoming.map(({ id, text }: { id: string; text: string }) => ({ id, text })), "raw model input preserves stable IDs and original sender-labelled text verbatim");
      assert.ok(rawBatch.every((i: { text: string }) => i.text.startsWith('[from sender · "Sender"]\n')), "raw engine request keeps [from <bot> · <session>], never an unframed captain instruction");
      assert.ok(!JSON.stringify(inputs).includes(`ROUTINE_${token}`), "routine traffic still waits for whole-run settlement");
      assert.ok(!inputs.slice(1, botInput).some((m) => m.role === "assistant" && !("tool_calls" in m && m.tool_calls) && !JSON.stringify(m.content).includes('"tool_use"')), "bot correction precedes the original run's final answer");
      await waitUntil(async () => {
        const v = await call("GET", path);
        return !v.running && v.pending.length === 0 && v.incoming.every((i: any) => i.state === "picked_up") && v.messages.some((m: any) => m.text.includes(`ROUTINE_${token}`));
      }, 60000);
      assert.equal(settlements, 2, "only original bot-steered run + unchanged routine turn, no extra bot turn");
      const view = await call("GET", path);
      const framed = blocksOf(view.messages, view.links, { bot: "recipient", sid }).filter((v) => v.kind === "framed" && v.link);
      assert.deepEqual(framed.map((v: any) => v.link.id), view.incoming.map((i: any) => i.id), "batch display preserves each original bridge link");
      assert.ok(framed.every((v: any) => v.m.text.startsWith('[from sender · "Sender"]\n')));

      await tool(); await waitUntil(() => tools === 2, 60000);
      const stoppedText = `BOT_STOP_${token}`;
      await send(stoppedText);
      const stoppedId = (await call("GET", path)).incoming.find((i: any) => i.text.includes(stoppedText)).id;
      await call("POST", `${path}/abort`);
      await waitUntil(() => !d.procs.isRunning("recipient", sid), 60000);
      assert.equal((await call("GET", path)).incoming.find((i: any) => i.id === stoppedId).state, "delivery_unknown");
      await settleSay("ordinary resume, no bot replay");
      await waitUntil(() => !d.procs.isRunning("recipient", sid), 60000);
      assert.ok(!mock.requests.some((r) => JSON.stringify(r.rawMessages ?? r.messages).includes(stoppedText)), "Stop clears native automation as well as human steers");

      await d.stop();
      const inboxFile = join(store.dir, `${sid}.incoming.json`);
      const receipts = JSON.parse(readFileSync(inboxFile, "utf8"));
      for (const i of receipts.filter((i: any) => i.state === "picked_up")) { i.state = "dispatching"; delete i.entry; }
      writeFileSync(inboxFile, JSON.stringify(receipts));
      ({ d, call } = await startDaemon(home, env));
      const restored = await call("GET", path);
      assert.ok(restored.incoming.filter((i: any) => i.id !== stoppedId).every((i: any) => i.state === "picked_up"));
      assert.equal(restored.incoming.find((i: any) => i.id === stoppedId).state, "delivery_unknown");
      const entries = d.switchboard.bridges.log("sender", "recipient");
      for (const e of entries) d.switchboard.bridges.append({ ...e, delivered: null });
      await d.switchboard.replay();
      assert.equal(d.procs.isRunning("recipient", sid), false);
      assert.equal((await call("GET", path)).incoming.length, 3);
      await settleSay("resume after recovered receipts");
      await waitUntil(() => !d.procs.isRunning("recipient", sid), 60000);
      assert.ok(!mock.requests.some((r) => JSON.stringify(r.rawMessages ?? r.messages).includes(stoppedText)));

      tools = 0; observe();
      await tool(); await waitUntil(() => tools === 1, 60000);
      const humanId = randomUUID();
      d.procs.personSend("recipient", sid, { id: humanId, text: `HUMAN_${token}`, mode: "steer" });
      await send(`LATER_BATCH_${token}`);
      const later = (await call("GET", path)).incoming.at(-1);
      assert.notEqual(later.inputId, restored.incoming[0].inputId);
      await waitUntil(async () => {
        const v = await call("GET", path);
        return !v.running && v.incoming.at(-1).state === "picked_up";
      }, 60000);
      const prioritized = (await call("GET", path)).messages;
      assert.ok(prioritized.findIndex((m: any) => m.inputId === humanId) < prioritized.findIndex((m: any) => m.inputId === later.inputId), "person-steer priority at dispatch is preserved");

      tools = 0;
      await tool(); await waitUntil(() => tools === 1, 60000);
      const crashedText = `BOT_CRASH_${token}`;
      await send(crashedText);
      const crashedId = (await call("GET", path)).incoming.at(-1).id;
      const agent: any = d.procs.get("recipient", sid)!.agent;
      (variant.cc ? agent.child : agent.rpc.child).kill("SIGKILL");
      await waitUntil(async () => (await call("GET", path)).incoming.at(-1).state === "delivery_unknown", 60000);
      const cancelled = await call("POST", `${path}/incoming/${crashedId}/dismiss`);
      assert.equal(cancelled.item.state, "cancelled");
      assert.equal(cancelled.item.cancellation.from, "delivery_unknown");
      assert.equal(cancelled.item.cancellation.by, "person");
      const repeated = await call("POST", `${path}/incoming/${crashedId}/dismiss`);
      assert.deepEqual(repeated.item, cancelled.item, "deletion is idempotent and retains its original audit receipt");
      await settleSay("resume after engine crash, no unknown replay");
      await waitUntil(() => !d.procs.isRunning("recipient", sid), 60000);
      assert.equal((await call("GET", path)).incoming.find((i: any) => i.id === crashedId).state, "cancelled");
      assert.ok(!mock.requests.some((r) => JSON.stringify(r.rawMessages ?? r.messages).includes(crashedText)));

      await d.procs.stop("recipient", sid);
      const commandKey = variant.cc ? "claude" : "pi";
      const command = d.world.config[commandKey];
      d.world.config[commandKey] = ["/no/such/bot-steering-engine"];
      const unsentText = `BOT_UNSENT_${token}`;
      await assert.rejects(send(unsentText), /Delivery error/);
      const unsent = (await call("GET", path)).incoming.at(-1);
      assert.equal(unsent.state, "pending");
      assert.match(unsent.error, /ENOENT/);
      d.world.config[commandKey] = command;
      await d.procs.pump("recipient", sid);
      await waitUntil(async () => (await call("GET", path)).incoming.at(-1).state === "picked_up", 60000);
      await waitUntil(() => !d.procs.isRunning("recipient", sid), 60000);

      await d.procs.stop("recipient", sid);
      d.procs.attach("recipient", sid, process.pid);
      await send(`TERMINAL_${token}`);
      const mail = await d.procs.mailbox("recipient", sid, 0);
      assert.equal(mail.length, 1, "attached terminal retains its original mailbox path");
      assert.equal(mail[0].text, `[from sender · "Sender"]\nTERMINAL_${token}`);
      d.procs.detach("recipient", sid);
    } finally { await d.stop(); }
  });
}

test("retained-unsent bot notices do not imply working or block idle; owner trash audits cancellation without replay", async () => {
  const { home, env } = makeHome(mock, [{ id: "sender" }, { id: "recipient" }], { teams: { crew: { lead: "sender", members: ["recipient"] } } });
  let { d, call } = await startDaemon(home, env);
  try {
    const from = new SessionStore(home, "sender").create({ title: "Sender", origin: "person" });
    const recipient = new SessionStore(home, "recipient").create({ title: "Retained", origin: "bot", reply_to: { bot: "sender", session: from.id } });
    const path = `/sessions/recipient/${recipient.id}`, command = d.world.config.pi, token = randomUUID();
    d.world.config.pi = ["/no/such/retained-bot-engine"];
    const send = (text: string) => d.switchboard.send("sender", from.id, { to: "recipient", session: recipient.id, text });
    await assert.rejects(send(`KEEP_${token}`));
    await assert.rejects(send(`DELETE_${token}`));
    const retained = await call("GET", path);
    assert.ok(retained.incoming?.length === 2, "both definitely-unsent messages remain in the durable bot ledger");
    assert.ok(retained.incoming.every((i: any) => i.state === "pending" && i.error));
    assert.equal(retained.pending.length, 0, "errored bot work is not part of the busy/Thinking projection");
    const state = (await call("GET", "/bots/recipient/sessions")).sessions.find((s: any) => s.id === recipient.id).state;
    assert.notEqual(state.kind, "working");
    await call("PATCH", path, { idle: true });
    const [keep, discard] = retained.incoming;
    const dismissPath = `${path}/incoming/${discard.id}/dismiss`;
    assert.equal((await fetch(d.world.url + dismissPath, { method: "POST" })).status, 401);
    const botToken = d.procs.issueToken("recipient", recipient.id);
    assert.equal((await fetch(d.world.url + dismissPath, { method: "POST", headers: { authorization: `Bearer ${botToken}` } })).status, 401, "bot tokens cannot delete owner notices");
    const cancelled = (await call("POST", dismissPath)).item;
    assert.equal(cancelled.state, "cancelled");
    assert.deepEqual({ by: cancelled.cancellation.by, from: cancelled.cancellation.from }, { by: "person", from: "pending" });
    assert.ok(!Number.isNaN(Date.parse(cancelled.cancellation.at)));
    assert.equal(cancelled.text, discard.text, "deletion never rewrites the original message text");
    assert.deepEqual((await call("POST", dismissPath)).item, cancelled);
    d.world.config.pi = command;
    await d.procs.pump("recipient", recipient.id);
    await waitUntil(async () => {
      const v = await call("GET", path);
      return !v.running && v.incoming.find((i: any) => i.id === keep.id).state === "picked_up";
    });
    assert.ok(mock.requests.some((r) => JSON.stringify(r.messages).includes(`KEEP_${token}`)), "Mark idle did not cancel retained work; repair/pump delivered it");
    assert.ok(!mock.requests.some((r) => JSON.stringify(r.messages).includes(`DELETE_${token}`)));
    await assert.rejects(call("POST", `${path}/incoming/${keep.id}/dismiss`), /picked up|changed state/);
    await d.stop();
    ({ d, call } = await startDaemon(home, env));
    for (const entry of d.switchboard.bridges.log("sender", "recipient")) d.switchboard.bridges.append({ ...entry, delivered: null });
    await d.switchboard.replay();
    const restored = (await call("GET", path)).incoming.find((i: any) => i.id === discard.id);
    assert.deepEqual(restored, cancelled, "audit receipt/text and cancellation survive restart and bridge replay");
    assert.equal(d.procs.isRunning("recipient", recipient.id), false);
    const bridge = d.switchboard.bridges.log("sender", "recipient").find((e) => e.id === discard.id)!;
    assert.equal(bridge.text, discard.text, "original bridge history remains intact");
  } finally { await d.stop(); }
});
