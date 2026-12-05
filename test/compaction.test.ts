import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { startDaemon, settled } from "./support/daemon.ts";
import { blocksOf } from "../packages/shared/src/display-text.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { getEngine } from "../packages/shared/src/engines/index.ts";
import { searchTranscriptTexts } from "../packages/shared/src/thread-search.ts";
import { convertToLlm } from "@earendil-works/pi-coding-agent";

const mock = new MockLLM();
let wrapper: string;
before(async () => {
  await mock.start();
  const root = mkdtempSync(join(tmpdir(), "myharness-compact-"));
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
  const claudeHome = join(root, "home");
  mkdirSync(claudeHome);
  wrapper = join(root, "claude-wrapper");
  writeFileSync(wrapper, `#!/bin/sh\nexport HOME=${JSON.stringify(claudeHome)} ANTHROPIC_BASE_URL=http://127.0.0.1:${mock.port} ANTHROPIC_API_KEY=mock-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nunset CLAUDE_CODE_OAUTH_TOKEN\nexec claude "$@"\n`);
  chmodSync(wrapper, 0o755);
});
after(() => mock.stop());

for (const engine of ["pi", "claude-code"] as const) {
  test(`${engine}: compact control, transparent native records, busy/queue guards and Stop`, { timeout: 180000 }, async () => {
    const { home, env, agentDir } = makeHome(mock, [{ id: "compact", model: engine === "pi" ? "mock/mock-1" : "claude-code/claude-sonnet-5-5", extra: 'tools = []' }], { claude: wrapper });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { enabled: true, reserveTokens: 2000, keepRecentTokens: 100 } }));
    const { d, call } = await startDaemon(home, env);
    try {
      const path = (sid: string) => `/sessions/compact/${sid}`;
      const empty = new SessionStore(home, "compact").create({ title: "Empty", origin: "person" });
      await assert.rejects(call("POST", path(empty.id) + "/say", { text: "/compact" }), engine === "pi" ? /Nothing to compact \(session too small\)/ : /Error: No messages to compact/);
      assert.deepEqual((await call("GET", path(empty.id))).messages, [], "native refusal is non-durable, with no fabricated marker");
      const { session: sid } = await call("POST", "/sessions/compact/latest/say", { text: "Old context EMBER. " + "Context words. ".repeat(300) });
      let view = await settled(call, "compact", sid, 1, 60000);
      const original = view.messages.map((m: any) => m.entry);
      await call("POST", path(sid) + "/say", { text: "Kept second turn. " + "Recent words. ".repeat(80) });
      view = await settled(call, "compact", sid, 2, 60000);
      const oldTitle = view.session.title;
      const oldTurn = view.session.last_turn;
      const result = await call("POST", path(sid) + "/say", { id: randomUUID(), mode: "steer", text: `${engine === "pi" ? " \n" : ""}/compact Preserve EMBER.\nKeep the marker.` });
      if (engine === "claude-code") {
        await waitUntil(async () => {
          const file = new SessionStore(home, "compact").get(sid)?.file;
          view = await call("GET", path(sid));
          return !!file && readFileSync(file, "utf8").includes('"compact_boundary"') && !view.running;
        }, 60000);
        assert.ok(original.every((id: string) => view.messages.some((m: any) => m.entry === id)), "Claude display preserves history across the native boundary");
      }
      assert.equal(result.compact?.ok, true, "compact is an engine control, not a person prompt");
      view = await call("GET", path(sid));
      assert.equal(view.session.title, oldTitle);
      assert.equal(view.session.last_turn, oldTurn, "compaction is not a conversational turn");
      assert.deepEqual(view.outbound, [], "no ghost or durable input");
      assert.ok(original.every((id: string) => view.messages.some((m: any) => m.entry === id)), "pre-compaction history stays on the active displayed branch");
      const marker = view.messages.find((m: any) => m.role === "compaction");
      assert.ok(marker);
      assert.match(marker.text, /Instructions: Preserve EMBER\.\nKeep the marker\./);
      assert.match(marker.text, /Trigger: manual/);
      assert.match(marker.text, /Model reading order:/);
      assert.match(marker.text, engine === "pi" ? /\[Compaction Request \(Not exposed by Pi\)\]/ : /\[Compaction Request \(Not exposed by Claude Code\)\]/);
      assert.ok(blocksOf(view.messages).some((b) => b.kind === "compaction"));
      assert.ok(blocksOf(view.messages).some((b) => b.kind === "divider" && b.text.startsWith("Not in the model")));
      assert.ok(searchTranscriptTexts(view.messages).some((m) => m.text.includes("Model reading order")));
      const store = new SessionStore(home, "compact");
      const meta = store.get(sid)!;
      const native = readFileSync(engine === "pi" ? store.piFile(sid)! : meta.file!, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      if (engine === "pi") {
        const entry = native.find((e) => e.type === "compaction");
        const records = native.filter((e) => e.customType === "myharness-compaction");
        assert.equal(records.length, 1);
        assert.equal(records[0].data.compactionEntryId, entry.id);
        const llm = convertToLlm([{ role: "compactionSummary", summary: entry.summary, tokensBefore: entry.tokensBefore, timestamp: 0 }]);
        assert.ok(marker.text.includes((llm[0].content as any[])[0].text), "Pi's public converter supplies the exact wrapper");
        assert.equal(records[0].data.tokensAfter.value, result.compact.after);
      } else {
        const summary = native.find((e) => e.isCompactSummary);
        const text = typeof summary.message.content === "string" ? summary.message.content : summary.message.content.map((b: any) => b.text).join("");
        assert.ok(marker.text.includes(text), "entire native continuation summary, unchanged");
        assert.match(marker.text, /<local-command-caveat>/);
        assert.match(marker.text, /<command-name>\/compact<\/command-name>/);
        assert.match(marker.text, /<local-command-stdout>/);
        assert.ok(view.messages.filter((m: any) => m.role === "user").every((m: any) => !m.text.startsWith("This session is being continued") && !m.text.startsWith("<command-")));
        assert.equal(view.messages.find((m: any) => m.entry === original[1]).forkable, false, "V2 fallback");
      }
      assert.doesNotMatch(getEngine(engine).lastMessage(store, meta)!.text, /compacted|local-command|This session is being continued/i);
      await assert.rejects(call("POST", path(sid) + "/say", { text: "/compact", images: [{ mimeType: "image/png", data: "x" }] }), /400/);
      await assert.rejects(call("POST", path(sid) + "/say", { text: "/compact", annotations: [{}] }), /400/);
      await call("POST", path(sid) + "/say", { text: "MOCK_SLOW 1500\nThird turn " + "Words to summarize. ".repeat(100) });
      await assert.rejects(call("POST", path(sid) + "/say", { text: "/compact" }), /409.*busy/);
      const id = randomUUID();
      await call("POST", path(sid) + "/say", { id, mode: "followUp", text: "Draft remains" });
      await assert.rejects(call("POST", path(sid) + `/queue/${id}`, { action: "save", text: "/compact queue" }), /400/);
      const queued = (await call("GET", path(sid))).outbound.find((i: any) => i.id === id);
      assert.equal(queued.text, "Draft remains");
      await call("POST", path(sid) + "/abort");
      await waitUntil(async () => !(await call("GET", path(sid))).running, 60000);
      const repeat = await call("POST", path(sid) + "/say", { text: "/compact Second checkpoint" });
      assert.equal(repeat.compact.ok, true);
      view = await call("GET", path(sid));
      assert.equal(view.messages.filter((m: any) => m.role === "compaction").length, 2);
      assert.equal(blocksOf(view.messages).filter((b) => b.kind === "divider" && b.text.startsWith("Not in the model")).length, 1);
      assert.equal(view.outbound.find((i: any) => i.id === id).state, "queued");
      assert.equal(d.procs.outbox.read("compact", sid).active, false);
      await call("POST", path(sid) + `/queue/${id}`, { action: "delete" });
      await call("POST", path(sid) + "/say", { text: "/compactness is not a command" });
      await settled(call, "compact", sid, 3, 60000);
      view = await call("GET", path(sid));
      assert.ok(view.messages.some((m: any) => m.role === "user" && m.text === "/compactness is not a command"));
      await call("POST", path(sid) + "/say", { id: randomUUID(), mode: "steer", text: "Before cancelled checkpoint. " + "Some older context. ".repeat(150) });
      await waitUntil(async () => !(await call("GET", path(sid))).running, 60000);
      const successRequests = mock.requests.length;
      const checkpoint = call("POST", path(sid) + "/say", { text: "/compact MOCK_SLOW 1500" }).catch((e) => ({ error: e.message }));
      await waitUntil(() => mock.requests.length > successRequests, 60000);
      const followId = randomUUID();
      const follow = await call("POST", path(sid) + "/say", { id: followId, mode: "steer", text: "COMPACTQ_FOLLOWUP_ONLY" });
      assert.equal(follow.item.state, "queued", "Send during compaction is an ordinary editable follow-up, not accepted steering");
      assert.equal(follow.item.mode, "followUp");
      const insertId = randomUUID();
      const insert = await call("POST", path(sid) + "/say", { id: insertId, mode: "followUp", text: "COMPACTQ_INSERT_ONLY" });
      assert.equal(insert.item.state, "queued");
      await call("POST", path(sid) + `/queue/${followId}`, { action: "edit", edit: "compact-edit" });
      await call("POST", path(sid) + `/queue/${followId}`, { action: "save", edit: "compact-edit", text: "COMPACTQ_EDITED_ONLY" });
      assert.equal(mock.requests.length, successRequests + 1, "queued cards never reach the summarizer");
      assert.doesNotMatch(JSON.stringify(mock.requests.at(-1)), /COMPACTQ_(FOLLOWUP|INSERT|EDITED)_ONLY/);
      assert.equal((await checkpoint).compact.ok, true);
      await waitUntil(async () => {
        view = await call("GET", path(sid));
        return !view.running && [followId, insertId].every((id) => view.outbound.find((i: any) => i.id === id)?.state === "picked_up");
      }, 60000);
      await call("POST", path(sid) + "/say", { text: "Context before Stop. " + "More context. ".repeat(100) });
      await waitUntil(async () => !(await call("GET", path(sid))).running, 60000);
      const requests = mock.requests.length;
      const cancel = call("POST", path(sid) + "/say", { text: "/compact MOCK_SLOW 2500" }).then(() => "success", (e) => e.message);
      await waitUntil(() => mock.requests.length > requests, 60000);
      view = await call("GET", path(sid));
      assert.equal(view.compacting, true, "a reloaded session view identifies compaction, not a normal turn");
      assert.equal(view.running, true);
      await assert.rejects(call("POST", path(sid) + "/say", { text: "/compact again" }), /409.*busy/);
      await d.procs.deliver("compact", sid, { from: "probe", text: "[from probe · compaction]\nWaiting during compaction" });
      assert.equal(mock.requests.length, requests + 1, "no incoming message dispatched into the compacting engine");
      const stopId = randomUUID();
      await call("POST", path(sid) + "/say", { id: stopId, mode: "steer", text: "COMPACTQ_STOP_KEPT" });
      await call("POST", path(sid) + "/abort");
      assert.match(await cancel, engine === "pi" ? /Compaction cancelled/i : /API Error: Request was aborted\./);
      await waitUntil(async () => { view = await call("GET", path(sid)); return !view.running && view.pending.length === 0 && view.messages.some((m: any) => m.text.includes("Waiting during compaction")); }, 60000);
      assert.equal(view.compacting, false, "the compaction flag clears before waiting work starts");
      assert.equal(view.outbound.find((i: any) => i.id === stopId).state, "queued", "Stop keeps the follow-up card");
      assert.equal(d.procs.outbox.read("compact", sid).active, false, "Stop pauses follow-ups");
      assert.equal(view.messages.filter((m: any) => m.role === "compaction").length, 3, "cancelled checkpoint writes no boundary");
      assert.ok(view.messages.filter((m: any) => m.role === "compaction").every((m: any) => !m.text.includes("Instructions: MOCK_SLOW 2500")), "cancelled command does not overwrite an earlier marker’s instructions");
    } finally { await d.stop(); }
  });
}

test("Pi process loss during compaction has an unknown status, not a retryable failed checkpoint", { timeout: 60000 }, async () => {
  const { home, env, agentDir } = makeHome(mock, [{ id: "loss", extra: 'tools = []' }]);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { enabled: true, reserveTokens: 2000, keepRecentTokens: 100 } }));
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/loss/latest/say", { text: "Old context. " + "Context words. ".repeat(200) });
    await settled(call, "loss", session, 1);
    await call("POST", `/sessions/loss/${session}/say`, { text: "Recent turn. " + "More context. ".repeat(80) });
    await settled(call, "loss", session, 2);
    const before = mock.requests.length;
    const pending = call("POST", `/sessions/loss/${session}/say`, { text: "/compact MOCK_SLOW 1500" }).then(() => "success", (e) => e.message);
    await waitUntil(() => mock.requests.length > before);
    (d.procs.get("loss", session)!.agent as any).rpc.terminate("SIGTERM");
    assert.match(await pending, /Compaction status unknown; reload the thread before retrying/);
    assert.equal(mock.requests.length, before + 1, "no automatic resubmission");
  } finally { await d.stop(); }
});

test("Claude fork → /compact → another turn retains one block at the compaction point", { timeout: 180000 }, async () => {
  const { home, env } = makeHome(mock, [{ id: "fork", model: "claude-code/claude-sonnet-5-5", extra: 'tools = []' }], { claude: wrapper });
  const { d, call } = await startDaemon(home, env);
  try {
    const path = (sid: string) => `/sessions/fork/${sid}`;
    const { session: source } = await call("POST", "/sessions/fork/latest/say", { text: "Source context EMBER. " + "Context words. ".repeat(300) });
    await settled(call, "fork", source, 1, 60000);
    const sourceView = await call("GET", path(source));
    const point = sourceView.messages.findLast((m: any) => m.role === "assistant").entry;
    const { session: fork } = await call("POST", path(source) + "/fork", { entry: point });
    const sid = fork.id;

    assert.equal((await call("POST", path(sid) + "/say", { text: "/compact Preserve EMBER." })).compact.ok, true);
    const after = "Fork turn AFTER checkpoint";
    await call("POST", path(sid) + "/say", { text: after });
    let view = await settled(call, "fork", sid, 2, 60000);
    const generated = readFileSync(view.session.file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const compactBoundary = generated.find((e) => e.subtype === "compact_boundary");
    const caveat = generated.find((e) => typeof e.message?.content === "string" && e.message.content.startsWith("<local-command-caveat>"));
    assert.ok(caveat);
    caveat.parentUuid = compactBoundary.logicalParentUuid;
    writeFileSync(view.session.file, generated.map((e) => JSON.stringify(e)).join("\n") + "\n");
    view = await call("GET", path(sid));
    const markers = view.messages.filter((m: any) => m.role === "compaction");
    assert.equal(markers.length, 1, "recover the orphan boundary exactly once");
    const native = readFileSync(view.session.file, "utf8");
    const records = native.trim().split("\n").map((l) => JSON.parse(l));
    const boundary = records.find((e) => e.subtype === "compact_boundary");
    const index = view.messages.findIndex((m: any) => m.role === "compaction");
    assert.equal(view.messages[index - 1].entry, boundary.logicalParentUuid);
    assert.equal(view.messages[index - 1].forkable, true, "a recovered display marker does not move the native Fork cutoff");
    const { session: preMarkerFork } = await call("POST", path(sid) + "/fork", { entry: boundary.logicalParentUuid });
    assert.equal(preMarkerFork.fork_at, boundary.logicalParentUuid, "POST /fork still accepts the original native-chain point");
    assert.equal(view.messages[index + 1].text, after);
    assert.match(markers[0].text, /Instructions: Preserve EMBER\./);
    for (const label of ["<local-command-caveat>", "<command-name>/compact</command-name>", "<local-command-stdout>"]) assert.ok(markers[0].text.includes(label));
    const summary = records.find((e) => e.isCompactSummary && e.parentUuid === boundary.uuid);
    const summaryText = typeof summary.message.content === "string" ? summary.message.content : summary.message.content.map((b: any) => b.text).join("");
    assert.ok(markers[0].text.includes(summaryText), "show the native summary even though it is off the walked chain");
    const blocks = blocksOf(view.messages);
    const blockIndex = blocks.findIndex((b) => b.kind === "compaction");
    assert.equal(blocks.filter((b) => b.kind === "compaction").length, 1);
    assert.equal(blocks[blockIndex - 1].kind, "reply");
    assert.equal(blocks[blockIndex + 1].kind, "person");
    assert.equal(blocks.filter((b) => b.kind === "divider" && b.text === "Compacted").length, 0);
    const reloaded = await call("GET", path(sid));
    assert.deepEqual(reloaded.messages, view.messages);
    assert.equal(readFileSync(view.session.file, "utf8"), native, "recovery is display-only, never a transcript rewrite");
  } finally { await d.stop(); }
});
