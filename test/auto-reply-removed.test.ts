import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { assemblePrompt, CONTRACT_VERSION } from "../packages/shared/src/prompt.ts";
import { SEND_DESCRIPTION } from "../packages/shared/src/roster.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { layout } from "../packages/shared/src/home.ts";
import { Bridges, type LogEntry } from "../packages/daemon/src/bridges.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";
import { MockLLM } from "./support/mock-llm.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());
const crew = () => makeHome(mock, [{ id: "lead" }, { id: "keeper" }, { id: "reviewer" }], { teams: { crew: { lead: "lead", members: ["keeper", "reviewer"] } } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function logLines(home: string): string[] {
  const root = layout(home).bridges;
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((name) => {
    const file = join(root, name, "log.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  });
}

const oldAutoReply = (from: string, fromSid: string, to: string, toSid: string, over: Partial<LogEntry> = {}): LogEntry => ({
  id: `m_${randomUUID()}`, ts: new Date().toISOString(), from: { bot: from, session: fromSid }, to: { bot: to, session: toSid },
  kind: "auto-reply", text: `[auto-reply · ${from} · "Review"]\nold report`, delivered: null, ...over,
});

test("T1: a bot run that ends in plain text, after an abort or in error sends nothing to its parent", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const parent = new SessionStore(home, "keeper").create({ title: "Task", origin: "person" });
    const child = new SessionStore(home, "reviewer").create({ title: "Review", origin: "bot", reply_to: { bot: "keeper", session: parent.id } });
    await d.procs.deliver("reviewer", child.id, { text: "[from keeper · Task]\nplease review", from: "keeper" });
    await settled(call, "reviewer", child.id, 1);
    await d.procs.deliver("reviewer", child.id, { text: '[incident · other · "x"]\nfailed', from: "incident:other" });
    await settled(call, "reviewer", child.id, 2);
    await d.procs.deliver("reviewer", child.id, { text: "[from keeper · Task]\nMOCK_SLOW 3000", from: "keeper" });
    await waitUntil(() => d.procs.isRunning("reviewer", child.id));
    await call("POST", `/sessions/reviewer/${child.id}/abort`);
    await waitUntil(() => !d.procs.isRunning("reviewer", child.id));
    await sleep(500);
    const view = await call("GET", `/sessions/keeper/${parent.id}`);
    assert.equal(view.messages.length, 0, "nothing reached the parent");
    assert.equal(view.pending.length, 0);
    assert.deepEqual(logLines(home), [], "no bridge-log line was written");
    assert.equal(d.switchboard.bridges.list().length, 0, "no bridge was created either");
  } finally { await d.stop(); }
});

test("T2: auto-reply entries already in a bridge log are never delivered or rewritten; message entries replay once", async () => {
  const { home, env } = crew();
  const parent = new SessionStore(home, "keeper").create({ title: "Task", origin: "person" });
  const child = new SessionStore(home, "reviewer").create({ title: "Review", origin: "bot", reply_to: { bot: "keeper", session: parent.id } });
  const bridges = new Bridges(home);
  bridges.connect("keeper", "reviewer", "keeper", "first-message");
  const undelivered = oldAutoReply("reviewer", child.id, "keeper", parent.id);
  const dropped = oldAutoReply("reviewer", child.id, "keeper", parent.id, { delivered: new Date().toISOString(), error: "Auto-reply dropped: hourly session limit reached." });
  bridges.append(undelivered);
  bridges.append(dropped);
  const before = logLines(home);
  const message: LogEntry = { id: `m_${randomUUID()}`, ts: new Date().toISOString(), from: { bot: "reviewer", session: child.id }, to: { bot: "keeper", session: parent.id }, kind: "message", text: "[from reviewer · Review]\nreal message", delivered: null };
  bridges.append(message);
  const { d, call } = await startDaemon(home, env);
  try {
    const view = await settled(call, "keeper", parent.id, 1);
    await waitUntil(() => new Bridges(home).undelivered().every((e) => e.kind === "auto-reply"));
    const users = view.messages.filter((m: any) => m.role === "user").map((m: any) => m.text);
    assert.equal(users.filter((t: string) => t === message.text).length, 1, "the message entry is delivered once");
    assert.equal(users.some((t: string) => t.includes("auto-reply") || t.includes("old report")), false, "neither auto-reply entry is delivered");
    const after = logLines(home);
    assert.deepEqual(after.slice(0, before.length), before, "the auto-reply lines are unchanged");
    assert.equal(after.length, before.length + 2, "only the message entry and its delivery record were added");
    assert.equal(new Bridges(home).undelivered().filter((e) => e.kind === "auto-reply").length, 1, "the undelivered entry stays undelivered");
    await d.switchboard.replay();
    await sleep(300);
    assert.equal(logLines(home).length, after.length);
    const again = await call("GET", `/sessions/keeper/${parent.id}`);
    assert.equal(again.messages.filter((m: any) => m.role === "user" && m.text === message.text).length, 1);
  } finally { await d.stop(); }
});

test("T3: POST /messages ignores a leftover auto_reply flag of any value or type", async () => {
  const { home, env } = crew();
  const { d, url, call } = await startDaemon(home, env);
  try {
    const lead = new SessionStore(home, "lead").create({ title: "Captain", origin: "person" });
    const token = d.procs.issueToken("lead", lead.id);
    const post = async (body: object) => {
      const r = await fetch(url + "/messages", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    const results = [];
    for (const [i, flag] of [[0, false], [1, true], [2, "no"], [3, undefined]] as const) {
      const res = await post({ to: "keeper", text: `hello ${i}`, new_session: "Same title", ...(flag === undefined ? {} : { auto_reply: flag }) });
      assert.equal(res.status, 200);
      results.push(res.body.title);
      await settled(call, "keeper", res.body.session, 1);
    }
    assert.deepEqual(results, ["Same title", "Same title", "Same title", "Same title"], "the same result with or without the flag");
    const entries = new Bridges(home).log("lead", "keeper");
    assert.equal(entries.length, 4);
    for (const e of entries) {
      assert.equal(e.kind, "message");
      assert.equal("auto_reply" in e, false, "no new entry carries the field");
      assert.ok(e.delivered && !e.error);
    }
  } finally { await d.stop(); }
});

test("T4: queued items that carry auto_reply or an auto-reply: sender are delivered in order as ordinary input", async () => {
  const { home, env } = crew();
  const store = new SessionStore(home, "keeper");
  const sid = store.create({ title: "Task", origin: "person" }).id;
  const at = new Date().toISOString();
  writeFileSync(join(store.dir, `${sid}.pending.json`), JSON.stringify([
    { text: "[from lead · Captain]\nfirst", from: "lead", auto_reply: false, at },
    { text: "[from reviewer · Review]\nsecond", from: "auto-reply:reviewer", at },
  ]));
  const { d, call } = await startDaemon(home, env);
  try {
    const view = await settled(call, "keeper", sid, 2);
    const users = view.messages.filter((m: any) => m.role === "user").map((m: any) => m.text);
    assert.deepEqual(users, ["[from lead · Captain]\nfirst", "[from reviewer · Review]\nsecond"]);
    assert.equal(view.pending.length, 0);
  } finally { await d.stop(); }
});

test("T6: the Myharness block and both tool descriptions say nothing about auto-replies; contract is v24", () => {
  assert.equal(CONTRACT_VERSION, 24);
  const { home } = crew();
  const prompt = assemblePrompt(home, "keeper");
  assert.doesNotMatch(prompt, /auto[-_ ]?repl/i);
  assert.doesNotMatch(prompt, /\[incident · <bot> · <session>\]/);
  assert.match(assemblePrompt(home, "lead"), /\[incident · <bot> · <session>\]/);
  for (const bot of ["keeper", "lead"]) {
    const framing = assemblePrompt(home, bot);
    assert.match(framing, /\[from <bot> · <session>\]/);
    assert.match(framing, /\[routine <name> · <time>\]/);
  }
  assert.ok(prompt.includes("Your plain text reaches only your own transcript; another bot hears from you only through send_message."), "the captain's v19 sentence (open item 2)");
  assert.doesNotMatch(SEND_DESCRIPTION, /auto[-_ ]?repl/i);
});
