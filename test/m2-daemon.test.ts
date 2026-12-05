import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { log } from "../packages/shared/src/git.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

const texts = (view: any) => view.messages.filter((m: any) => m.text).map((m: any) => `${m.role}: ${m.text}`);

test("sessions: latest, new, folders, continue across a daemon restart", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  let { d, call } = await startDaemon(home, env);
  try {
    const { session: mainId } = await call("POST", "/sessions/solo/latest/say", { text: "first words" });
    assert.equal((await call("GET", "/sessions/solo/latest")).session.id, mainId, "latest is the most recent session");
    let view = await settled(call, "solo", mainId, 1);
    assert.deepEqual(texts(view), ["user: first words", "assistant: echo: first words"]);
    assert.equal(view.session.title, "first words", "a new session is titled from its first message");
    assert.deepEqual(view.messages.map((m: any) => [m.role, m.model]), [["user", undefined], ["assistant", "mock/mock-1"]], "real Pi records each reply's model (behavior)");
    assert.ok(view.session.last_turn);
    assert.equal(view.session.unread, true, "nobody was watching");

    const fresh = await call("POST", "/bots/solo/sessions", { folder: "Research" });
    assert.equal(fresh.title, "New session");
    await call("POST", `/sessions/solo/${fresh.id}/say`, { text: "a separate context window" });
    view = await settled(call, "solo", fresh.id, 1);
    assert.equal(view.session.title, "a separate context window", "titled from the first message");
    assert.equal(view.session.folder, "Research");
    assert.deepEqual(texts(view), ["user: a separate context window", "assistant: echo: a separate context window"]);
    let { index } = await call("GET", "/bots/solo/sessions");
    assert.equal(index.main, undefined, "there is no main session");
    assert.deepEqual(index.folders, ["Research"]);

    ({ folders: index.folders } = await call("POST", "/bots/solo/folders/rename", { from: "Research", to: "Reading" }));
    assert.deepEqual(index.folders, ["Reading"]);
    assert.equal((await call("GET", `/sessions/solo/${fresh.id}`)).session.folder, "Reading");
    await call("DELETE", "/bots/solo/folders/Reading");
    assert.deepEqual((await call("GET", "/bots/solo/sessions")).index.folders, []);
    assert.equal((await call("GET", `/sessions/solo/${fresh.id}`)).session.folder, null, "the session survives, unfiled");

    await d.stop();
    ({ d, call } = await startDaemon(home, env));
    await call("POST", `/sessions/solo/${mainId}/say`, { text: "after restart" });
    view = await settled(call, "solo", mainId, 2);
    assert.deepEqual(texts(view), ["user: first words", "assistant: echo: first words", "user: after restart", "assistant: echo: after restart"]);
    const history = mock.requests.at(-1)!.messages.map((m: any) => m.role);
    assert.deepEqual(history, ["user", "assistant", "user"], "Pi resumed the whole conversation");
  } finally {
    await d.stop();
  }
});

test("messages sent during a turn queue behind it", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/solo/latest/say", { text: "slow one MOCK_SLOW 800" });
    await call("POST", `/sessions/solo/${session}/say`, { text: "second" });
    await call("POST", `/sessions/solo/${session}/say`, { text: "third" });
    const view = await settled(call, "solo", session, 3);
    assert.deepEqual(texts(view).filter((t: string) => t.startsWith("user")), ["user: slow one MOCK_SLOW 800", "user: second", "user: third"]);
  } finally {
    await d.stop();
  }
});

test("fork: from a reply, edit and fork, last reply; the source is untouched", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session: src } = await call("POST", "/sessions/solo/latest/say", { text: "one" });
    await settled(call, "solo", src, 1);
    await call("POST", `/sessions/solo/${src}/say`, { text: "two" });
    const view = await settled(call, "solo", src, 2);
    const [firstReply] = view.messages.filter((m: any) => m.role === "assistant");
    const [, secondAsk] = view.messages.filter((m: any) => m.role === "user");

    const at = await call("POST", `/sessions/solo/${src}/fork`, { entry: firstReply.entry, position: "at" });
    const atView = await call("GET", `/sessions/solo/${at.session.id}`);
    assert.deepEqual(texts(atView), ["user: one", "assistant: echo: one"]);
    assert.equal(at.session.origin, "fork");
    assert.deepEqual(at.session.forked_from, { session: src, entry: firstReply.entry });

    const edit = await call("POST", `/sessions/solo/${src}/fork`, { entry: secondAsk.entry, position: "before" });
    assert.equal(edit.text, "two", "the message comes back for editing");
    assert.deepEqual(texts(await call("GET", `/sessions/solo/${edit.session.id}`)), ["user: one", "assistant: echo: one"]);

    const dup = await call("POST", `/sessions/solo/${src}/fork`, { entry: view.messages.filter((m: any) => m.role === "assistant").at(-1).entry, position: "at" });
    assert.equal(texts(await call("GET", `/sessions/solo/${dup.session.id}`)).length, 4);

    await call("POST", `/sessions/solo/${at.session.id}/say`, { text: "only in the fork" });
    await settled(call, "solo", at.session.id, 2);
    assert.deepEqual(texts(await call("GET", `/sessions/solo/${src}`)), texts(view));
  } finally {
    await d.stop();
  }
});

test("git records who changed what: user, bot, external", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo", system: "Old prompt.\n" }, { id: "maker" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    await call("PUT", "/files/bots/solo/SYSTEM.md", "New prompt.\n");
    assert.equal(log(home, 1)[0].author, "user");
    const { session } = await call("POST", "/sessions/solo/latest/say", { text: "hi" });
    await settled(call, "solo", session, 1);
    assert.match(mock.lastSystem(), /^New prompt\./);

    const path = join(home, "bots", "made", "bot.toml");
    const args = JSON.stringify({ path, content: 'name = "Made"\ndescription = "Made by a bot."\nmodel = "mock/mock-1"\n' });
    const r = await call("POST", "/sessions/maker/latest/say", { text: `MOCK_TOOL write ${args}` });
    await settled(call, "maker", r.session, 1);
    await waitUntil(() => log(home, 5).some((c) => c.author === "bot:maker" && c.files.includes("bots/made/bot.toml")));
    const bots = (await call("GET", "/bots")).bots.map((b: any) => b.id);
    assert.ok(bots.includes("made"), "the new bot exists without a restart");

    writeFileSync(join(home, "bots", "solo", "SYSTEM.md"), "Edited in an editor.\n");
    await waitUntil(() => log(home, 5).some((c) => c.author === "external" && c.files.includes("bots/solo/SYSTEM.md")), 10000);

    const target = log(home, 5).find((c) => c.author === "external")!;
    await call("POST", `/changes/${target.sha}/revert`);
    assert.equal((await call("GET", "/files/bots/solo/SYSTEM.md")), "New prompt.\n");
  } finally {
    await d.stop();
  }
});

test("idle processes exit; sessions stay; delete removes files", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/solo/latest/say", { text: "hello" });
    await settled(call, "solo", session, 1);
    assert.ok(d.procs.get("solo", session), "live after a turn");
    await waitUntil(() => !d.procs.get("solo", session), 10000);
    const view = await call("GET", `/sessions/solo/${session}`);
    assert.equal(view.messages.length, 2);
    const file = view.session.file;
    await call("DELETE", `/sessions/solo/${session}`);
    assert.equal(existsSync(join(home, "bots", "solo", "sessions", file)), false);
  } finally {
    await d.stop();
  }
});

test("live message completion exposes persisted entry timestamps immediately", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call } = await startDaemon(home, env);
  const ended: any[] = [];
  const original = d.procs.onEvent;
  d.procs.onEvent = (bot, sid, event) => {
    if (event.type === "message_end") {
      ended.push({ role: event.message?.role, view: d.sessionView(bot, d.session(bot, sid)) });
    }
    original(bot, sid, event);
  };
  try {
    const { session: sid } = await call("POST", "/sessions/solo/latest/say", { text: "timestamp verification" });
    await settled(call, "solo", sid, 1);
    for (const role of ["user", "assistant"]) {
      const snapshot = ended.find((e) => e.role === role);
      assert.ok(snapshot, `${role} message_end was observed`);
      const message = snapshot.view.messages.find((m: any) => m.role === role);
      assert.ok(message, `${role} entry already persisted when message_end arrives`);
      assert.ok(message.timestamp && Number.isFinite(Date.parse(message.timestamp)), `${role} stored timestamp already available`);
      const entries = d.store("solo").piFile(sid);
      assert.ok(entries);
      const entry = readFileSync(entries, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((e) => e.id === message.entry);
      assert.equal(message.timestamp, entry.timestamp, "view uses the actual persisted entry time");
    }
  } finally {
    await d.stop();
  }
});
