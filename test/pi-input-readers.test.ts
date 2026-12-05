import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil, PI_BIN } from "./support/fixture.ts";
import { startDaemon } from "./support/daemon.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { RpcClient } from "../packages/shared/src/rpc.ts";
import { readEntries, activeBranch, messagesOf } from "../packages/shared/src/transcript.ts";
import { piEngine } from "../packages/shared/src/engines/pi.ts";
import { asTyped } from "../packages/shared/src/display-text.ts";
import { findMatches } from "../packages/app/src/thread-find.ts";
import { ThreadSearchIndex } from "../packages/daemon/src/thread-search-index.ts";
import { archiveMessages, conversationHTML } from "../packages/app/src/conversation-export.ts";
import { PI_INPUT_START, PI_INPUT_RECEIPT } from "../packages/shared/src/outbound.ts";
// @ts-ignore native Pi presentation component has no exported types
import { UserMessageComponent } from "../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/user-message.js";
// @ts-ignore native Pi presentation component has no exported types
import { initTheme } from "../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
const mock = new MockLLM(); before(() => mock.start()); after(() => mock.stop());
const installed = join(userInfo().homedir, ".local/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const versions = [
  { name: "pinned Pi 0.99.1", command: PI_BIN, args: [] as string[], skip: false },
  { name: "locally installed Pi", command: process.execPath, args: [installed], skip: !existsSync(installed) ? "Pi is not installed locally" : false },
];
for (const version of versions) {
  test(`${version.name}: every user-entry reader and plain native resume preserve clean content; UUIDs live only in out-of-context metadata`, { skip: version.skip }, async () => {
    const { home, env } = makeHome(mock, [{ id: "reader" }]);
    const configFile = join(home, "myharness.toml");
    writeFileSync(configFile, readFileSync(configFile, "utf8").replace(/^pi = .*/m, `pi = ${JSON.stringify([version.command, ...version.args])}`));
    const { d, call } = await startDaemon(home, env);
    let plain: RpcClient | undefined;
    try {
      const sid = new SessionStore(home, "reader").create({ title: "Reader matrix", origin: "person" }).id;
      const ids = [randomUUID(), randomUUID()];
      for (let n = 0; n < ids.length; n++) {
        await call("POST", `/sessions/reader/${sid}/say`, { id: ids[n], mode: "steer", text: `MATRIX_${n}` });
        await waitUntil(() => d.procs.outbox.read("reader", sid).items.find((i) => i.id === ids[n])?.state === "picked_up");
        await waitUntil(() => !d.procs.isRunning("reader", sid));
      }
      const secret = (d.procs.get("reader", sid)!.agent as any).inputSecret;
      assert.ok(secret && !readFileSync(join(new SessionStore(home, "reader").dir, `${sid}.rpc.log`), "utf8").includes(secret), "receipt capability is not leaked into RPC logs");
      const view = await call("GET", `/sessions/reader/${sid}`);
      const users = view.messages.filter((m: any) => m.role === "user");
      assert.deepEqual(users.map((m: any) => m.text), ["MATRIX_0", "MATRIX_1"], "transcript render");
      assert.deepEqual(users.map((m: any) => m.inputId), ids);
      assert.equal(findMatches(users[1].text, "myharness-input").length, 0, "Cmd+F");
      assert.equal(findMatches(users[1].text, ids[1]).length, 0);
      const search = new ThreadSearchIndex(home);
      assert.equal(search.search(d.world.allBots(), "myharness-input").total, 0, "all-sessions search");
      assert.equal(search.search(d.world.allBots(), ids[1]).total, 0);
      assert.equal(search.search(d.world.allBots(), "MATRIX_1").total, 1);
      assert.equal(asTyped(users[1].text), "MATRIX_1", "copy message");
      const archive = await archiveMessages(view.messages, async () => { throw new Error("No image"); });
      const html = conversationHTML({ title: "Reader matrix", bot: "Reader", date: "2026-10-04", filename: "matrix", messages: archive }, readFileSync(new URL("../packages/app/src/styles.css", import.meta.url), "utf8"));
      assert.ok(!html.includes("myharness-input"), "HTML export");
      for (const m of archive) for (const id of ids) assert.ok(!m.text.includes(id), "Markdown save concatenates only ArchiveMessage.text");
      const fork = await call("POST", `/sessions/reader/${sid}/fork`, { entry: users[1].entry, position: "before" });
      assert.equal(fork.text, "MATRIX_1", "edit-and-fork composer draft is clean");
      const forkView = await call("GET", `/sessions/reader/${fork.session.id}`);
      assert.deepEqual(forkView.messages.filter((m: any) => m.role === "user").map((m: any) => m.text), ["MATRIX_0"]);
      const duplicated = await call("POST", `/sessions/reader/${sid}/fork`, { entry: view.messages.filter((m: any) => m.role === "assistant").at(-1).entry, position: "at" });
      const duplicateView = await call("GET", `/sessions/reader/${duplicated.session.id}`);
      assert.deepEqual(duplicateView.messages.filter((m: any) => m.role === "user").map((m: any) => m.text), ["MATRIX_0", "MATRIX_1"]);
      assert.ok(duplicateView.messages.every((m: any) => !m.inputId), "fork history cannot confirm a fresh outbound ID in the fork's scope");
      const store = new SessionStore(home, "reader");
      const next = store.continueAs(store.get(fork.session.id)!);
      assert.ok(!next.file, "cross-engine continuation links metadata, not native content");
      assert.deepEqual(piEngine.messages(store, next), []);
      const terminal = piEngine.terminal({ home, config: d.world.config, bot: d.world.bot("reader")!, store, meta: store.get(sid)! });
      assert.ok(terminal.args.includes("--no-extensions") && terminal.args.includes("-e"), "Myharness terminal has explicit extension isolation");
      initTheme("dark", false);
      const nativeRendering = new UserMessageComponent(users[1].text).render(160).join("\n");
      assert.ok(nativeRendering.includes("MATRIX_1"));
      assert.ok(!nativeRendering.includes("myharness-input") && !nativeRendering.includes(ids[1]), "native terminal user rendering");
      const file = store.piFile(sid)!;
      const { entries, leafId } = readEntries(file);
      const rawUsers = activeBranch(entries, leafId).filter((e) => e.type === "message" && e.message?.role === "user");
      assert.deepEqual(rawUsers.map((e) => e.message.content[0].text), ["MATRIX_0", "MATRIX_1"], "native persisted content is exactly the person's text");
      assert.ok(!JSON.stringify(entries).includes(secret), "receipt capability never persists in native entries");
      assert.ok(entries.some((e) => e.type === "custom" && e.customType === PI_INPUT_START));
      assert.ok(entries.some((e) => e.type === "custom" && e.customType === PI_INPUT_RECEIPT && e.data.entry === users[1].entry));
      await d.stop();
      const requestCount = mock.requests.length;
      plain = new RpcClient({ command: version.command, args: [...version.args, "--mode", "rpc", "--session", file, "--model", "mock/mock-1", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-approve"], cwd: home, env });
      await plain.call({ type: "get_state" });
      await plain.call({ type: "prompt", message: "PLAIN_PI_RESUME_SENTINEL" });
      await waitUntil(() => mock.requests.length > requestCount);
      const request = mock.requests.at(-1)!;
      assert.ok(JSON.stringify(request.messages).includes("MATRIX_1"), "history reached the plain-pi model");
      assert.ok(!JSON.stringify(request.messages).includes("myharness-input"), "custom receipt entries never enter plain-pi model context");
      for (const id of ids) assert.ok(!JSON.stringify(request.messages).includes(id));
    } finally { await plain?.close(); await d.stop(); }
  });
}

test("Pi metadata reader fails closed rather than assigning a receipt across another native message", () => {
  const entries: any[] = [
    { type: "custom", id: "s", customType: PI_INPUT_START, data: { id: "tracked" } },
    { type: "custom_message", id: "replacement", content: "replaced" },
    { type: "message", id: "u", message: { role: "user", content: "untracked" } },
  ];
  assert.equal(messagesOf(entries)[0].inputId, undefined);
  entries.push({ type: "custom", id: "r", customType: PI_INPUT_RECEIPT, data: { id: "exact", entry: "u" } });
  assert.equal(messagesOf(entries)[0].inputId, "exact", "explicit native entry mapping wins");
});

test("Pi start metadata cannot cross a fork scope or attach an orphan start to a later native input", () => {
  const start = { type: "custom", id: "s", customType: PI_INPUT_START, data: { id: "tracked", session: "source", userTimestamp: 123 } };
  const user = { type: "message", id: "u", message: { role: "user", content: "same", timestamp: 123 } };
  assert.equal(messagesOf([start, user] as any, "source")[0].inputId, "tracked");
  assert.equal(messagesOf([start, user] as any, "fork")[0].inputId, undefined);
  assert.equal(messagesOf([start, { ...user, message: { ...user.message, timestamp: 124 } }] as any, "source")[0].inputId, undefined);
});

test("Pi reader does not strip literal markup the person actually typed", () => {
  const text = 'literal\n<myharness-input id="12345678-1234-1234-1234-123456789abc"/>';
  assert.equal(messagesOf([{ type: "message", id: "u", parentId: null, message: { role: "user", content: text } }])[0].text, text);
});
