import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { log } from "../packages/shared/src/git.ts";
import { loadAll } from "../packages/shared/src/config.ts";
import { assemblePrompt } from "../packages/shared/src/prompt.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { Bridges } from "../packages/daemon/src/bridges.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO, waitUntil } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

const tool = (name: string, args: object) => `MOCK_TOOL ${name} ${JSON.stringify(args)}`;
const crew = () => makeHome(mock, [
  { id: "firstmate", description: "Talks to the captain." },
  { id: "dev", description: "Owns the repository." },
  { id: "research", description: "Reads sources." },
  { id: "loner", description: "In no team." },
], { teams: { crew: { lead: "firstmate", members: ["dev", "research"] } } });

async function sessionTexts(call: any, bot: string, sid: string): Promise<string[]> {
  const v = await call("GET", `/sessions/${bot}/${sid}`);
  return v.messages.filter((m: any) => m.text).map((m: any) => `${m.role}: ${m.text}`);
}

test("walkthrough: hand-off in a new session, reply routed back, bridge recorded", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const reply = tool("send_message", { to: "firstmate", text: "T12 done. Report ready." });
    const handoff = tool("send_message", { to: "dev", text: `T12 scout: investigate the flaky test.\n${reply}`, new_session: "T12 flaky login test" });
    const { session: fmMain } = await call("POST", "/sessions/firstmate/latest/say", { text: `Investigate the flaky login test.\n${handoff}` });

    let devSession: any;
    await waitUntil(() => !!(devSession = new SessionStore(home, "dev").list().find((s) => s.title === "T12 flaky login test")));
    assert.deepEqual(devSession.reply_to, { bot: "firstmate", session: fmMain });
    const devView = await settled(call, "dev", devSession.id, 1);
    assert.match(devView.messages[0].text, /^\[from firstmate · "Investigate the flaky login test\."\]\nT12 scout/);

    await waitUntil(async () => (await sessionTexts(call, "firstmate", fmMain)).some((t) => t.startsWith('user: [from dev · "T12 flaky login test"]')), 30000);

    const bridge = await call("GET", "/bridges/dev/firstmate");
    assert.equal(bridge.link.kind, "first-message");
    assert.equal(bridge.link.by, "firstmate");
    assert.equal(bridge.log.length, 2);
    assert.ok(bridge.log.every((e: any) => e.delivered));
    assert.ok(log(home, 10).some((c) => c.author === "bot:firstmate" && c.files.includes("bridges/dev--firstmate/link.toml")));

    const [out, back] = bridge.log;
    const fmLinks = (await call("GET", `/sessions/firstmate/${fmMain}`)).links.map((e: any) => e.id);
    const devLinks = (await call("GET", `/sessions/dev/${devSession.id}`)).links.map((e: any) => e.id);
    assert.deepEqual(fmLinks, [out.id, back.id]);
    assert.deepEqual(devLinks, [out.id, back.id]);
    assert.deepEqual([out.from.session, out.to.session, back.from.session, back.to.session], [fmMain, devSession.id, devSession.id, fmMain]);

    assert.doesNotMatch(assemblePrompt(home, "dev"), /\bfirstmate\b|\bresearch\b/);
    assert.match(assemblePrompt(home, "firstmate"), /- dev: Owns the repository\.\n- research: Reads sources\./);
  } finally {
    await d.stop();
  }
});

test("a member cannot message a bot outside its team that it has no bridge with", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const attempt = tool("send_message", { to: "loner", text: "hello?" });
    await call("POST", "/sessions/firstmate/latest/say", { text: tool("send_message", { to: "dev", text: `Try this.\n${attempt}`, new_session: "Try" }) });
    let sid = "";
    await waitUntil(() => !!(sid = new SessionStore(home, "dev").list().find((m) => m.title === "Try")?.id ?? ""));
    const view = await settled(call, "dev", sid, 1);
    const last = view.messages.filter((m: any) => m.role === "assistant").at(-1).text;
    assert.match(last, /You cannot message "loner"\. You can message: firstmate, research\./);
    assert.equal(existsSync(join(home, "bridges", "dev--loner")), false);
  } finally {
    await d.stop();
  }
});

test("teammates message each other directly, with no introduction", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const ask = tool("send_message", { to: "research", text: "Which events does Pi emit?", new_session: "T14 event list" });
    await call("POST", "/sessions/firstmate/latest/say", { text: tool("send_message", { to: "dev", text: `T14: research can give you the event list.\n${ask}`, new_session: "T14" }) });

    const rs = new SessionStore(home, "research");
    let target: any;
    await waitUntil(() => !!(target = rs.list().find((s) => s.title === "T14 event list")), 30000);
    const view = await settled(call, "research", target.id, 1);
    assert.match(view.messages[0].text, /^\[from dev · "T14"\]\nWhich events does Pi emit\?/);
    assert.equal(target.reply_to.bot, "dev");
    assert.equal(rs.list().length, 1);

    const link = (await call("GET", "/bridges/dev/research")).link;
    assert.equal(link.kind, "first-message");
    assert.equal(link.by, "dev");

    assert.doesNotMatch(assemblePrompt(home, "research"), /\bdev\b|\bfirstmate\b/);
    await assert.rejects(call("POST", "/introductions", { a: "dev", b: "research", note: "x" }));
  } finally {
    await d.stop();
  }
});

test("tools: solo bots get none, everyone in a team gets send_message, nobody gets introduce", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const { session: s1 } = await call("POST", "/sessions/loner/latest/say", { text: "hi" });
    await settled(call, "loner", s1, 1);
    assert.ok(!mock.requests.at(-1)!.tools.includes("send_message"));

    const { session: s2 } = await call("POST", "/sessions/firstmate/latest/say", { text: "hi" });
    await settled(call, "firstmate", s2, 1);
    assert.ok(mock.requests.at(-1)!.tools.includes("send_message"));
    assert.ok(!mock.requests.at(-1)!.tools.includes("introduce"));

    const { session: s3 } = await call("POST", "/sessions/dev/latest/say", { text: "hi" });
    await settled(call, "dev", s3, 1);
    assert.ok(mock.requests.at(-1)!.tools.includes("send_message"), "a member can message its team from the start");
    assert.ok(!mock.requests.at(-1)!.tools.includes("introduce"));

    await call("POST", "/bridges", { a: "loner", b: "dev", note: "connected by the person" });
    await call("POST", `/sessions/loner/${s1}/say`, { text: "again" });
    await settled(call, "loner", s1, 2);
    assert.ok(mock.requests.at(-1)!.tools.includes("send_message"), "a bridge gives a teamless bot the tool");
  } finally {
    await d.stop();
  }
});

test("routing up the chain: a helper's session answers the bot that started the work, not a new session there", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const report = tool("send_message", { to: "firstmate", text: "T20: research found it." });
    const ask = tool("send_message", { to: "research", text: `T20: find the version.\n${report}`, new_session: "T20 lookup" });
    const { session: fmMain } = await call("POST", "/sessions/firstmate/latest/say", { text: tool("send_message", { to: "dev", text: `T20 ship.\n${ask}`, new_session: "T20" }) });
    await waitUntil(async () => (await sessionTexts(call, "firstmate", fmMain)).some((t) => t.startsWith('user: [from research · "T20 lookup"]')), 30000);
    assert.equal(new SessionStore(home, "firstmate").list().length, 1, "no hidden firstmate session");
  } finally {
    await d.stop();
  }
});

test("routing down: a message without `session` reaches the one session that answers the sender; several must be named", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const fm = new SessionStore(home, "firstmate").create({ title: "Main", origin: "person" }).id;
    const dev = new SessionStore(home, "dev");
    const say = async (text: string, _n: number) => {
      await call("POST", `/sessions/firstmate/${fm}/say`, { text });
      let view: any;
      await waitUntil(async () => {
        view = await call("GET", `/sessions/firstmate/${fm}`);
        const start = view.messages.findLastIndex((m: any) => m.role === "user" && m.text === text);
        const next = view.messages.findIndex((m: any, i: number) => i > start && m.role === "user");
        const turn = view.messages.slice(start + 1, next < 0 ? undefined : next);
        if (start < 0 || !turn.some((m: any) => m.role === "assistant" && m.text)) return false;
        view = { ...view, messages: turn };
        return true;
      }, 30000);
      return view;
    };

    await say(tool("send_message", { to: "dev", text: "T21 ship: start.", new_session: "T21" }), 1);
    await say(tool("send_message", { to: "dev", text: "T21: one more thing." }), 2);
    const t21 = dev.list().find((m) => m.title === "T21")!;
    await waitUntil(async () => (await sessionTexts(call, "dev", t21.id)).filter((t) => t.startsWith("user:")).length === 2, 30000);
    assert.equal(dev.list().length, 1, "the follow-up joined T21; no other session opened");

    await say(tool("send_message", { to: "dev", text: "T22 ship: start.", new_session: "T22" }), 3);
    const view = await say(tool("send_message", { to: "dev", text: "which task is this?" }), 4);
    const last = view.messages.filter((m: any) => m.role === "assistant").at(-1).text;
    assert.match(last, /Not sent: several sessions of dev answer this session \(.*"T21".*"T22"|Not sent: several sessions of dev answer this session \(.*"T22".*"T21"/);
    assert.equal(dev.list().length, 2, "nothing opened");
    assert.ok(!(await call("GET", "/bridges/dev/firstmate")).log.some((e: any) => e.text.includes("which task is this?")), "nothing logged or sent");

    await say(tool("send_message", { to: "dev", text: "T21: ok.", session: t21.id.slice(0, 8) }), 5);
    await waitUntil(async () => (await sessionTexts(call, "dev", t21.id)).filter((t) => t.startsWith("user:")).length === 3, 30000);
  } finally {
    await d.stop();
  }
});

test("several receiver sessions list full, usable ids even when their short prefixes and titles collide", async () => {
  const { home, env } = crew();
  const fm = new SessionStore(home, "firstmate").create({ title: "Main", origin: "person" });
  const dev = new SessionStore(home, "dev");
  const ids = ["01a1366a-0000-7000-8000-000000000001", "01a1366a-0000-7000-8000-000000000002"];
  for (const id of ids) dev.create({ id, title: "Same task", origin: "bot", reply_to: { bot: "firstmate", session: fm.id } });
  const { d, call } = await startDaemon(home, env);
  try {
    await call("POST", `/sessions/firstmate/${fm.id}/say`, { text: tool("send_message", { to: "dev", text: "must not send" }) });
    const view = await settled(call, "firstmate", fm.id, 1);
    const error = view.messages.filter((m: any) => m.role === "assistant").at(-1).text;
    assert.match(error, /Not sent: several sessions of dev answer this session/);
    for (const id of ids) assert.ok(error.includes(`${id} "Same task"`), `error shows full ${id}`);
    assert.equal(dev.list().length, 2);
    assert.ok(dev.list().every((m) => m.file === null), "ambiguous default must not deliver");
    assert.equal((await call("GET", "/bridges/dev/firstmate")).log.length, 0);
    const shown = error.match(/[0-9a-f-]{36}/g)!;
    assert.equal(new Set(shown).size, 2);
    await call("POST", `/sessions/firstmate/${fm.id}/say`, { text: tool("send_message", { to: "dev", text: "chosen task only", session: shown[0] }) });
    const target = await settled(call, "dev", shown[0], 1);
    assert.ok(target.messages.some((m: any) => m.text.endsWith("chosen task only")));
    assert.equal(dev.get(shown[1])!.file, null, "other receiver remains untouched");
    assert.equal((await call("GET", "/bridges/dev/firstmate")).log[0].to.session, shown[0]);
  } finally { await d.stop(); }
});

test("no thread to continue: nothing is sent and the sender is told to start one; a reply_to cycle ends the walk", async () => {
  const { home, env } = crew();
  const fmStore = new SessionStore(home, "firstmate"), devStore = new SessionStore(home, "dev");
  const f1 = fmStore.create({ title: "F", origin: "bot" });
  const d1 = devStore.create({ title: "D", origin: "bot", reply_to: { bot: "firstmate", session: f1.id } });
  fmStore.update(f1.id, { reply_to: { bot: "dev", session: d1.id } });
  const { d, call } = await startDaemon(home, env);
  try {
    await call("POST", `/sessions/firstmate/${f1.id}/say`, { text: tool("send_message", { to: "research", text: "hello" }) });
    const view = await settled(call, "firstmate", f1.id, 1);
    const last = view.messages.filter((m: any) => m.role === "assistant").at(-1).text;
    assert.match(last, /Not sent: this session has no thread with research yet\. Start one with `new_session`/);
    assert.equal(new SessionStore(home, "research").list().length, 0, "no session was opened");
    assert.equal(existsSync(join(home, "bridges", "firstmate--research")), false, "no bridge, no log");
  } finally {
    await d.stop();
  }
});

test("continuations: the line survives a deleted middle run; a retired run whose continuation is gone is never resumed", async () => {
  const { home, env } = crew();
  const dev = new SessionStore(home, "dev");
  const f0 = dev.create({ title: "T30", origin: "bot", engine: "pi", reply_to: { bot: "firstmate", session: "x" } });
  const f1 = dev.update(dev.continueAs(f0).id, { engine: "claude-code" });
  const f2 = dev.update(dev.continueAs(f1).id, { engine: "pi" });
  assert.deepEqual(f2.continues, [f0.id, f1.id]);
  dev.delete(f1.id);
  assert.equal(dev.latestOf(f0.id)?.id, f2.id, "F0 still leads to F2");
  assert.deepEqual([...dev.lineage(f2.id)].sort(), [f0.id, f1.id, f2.id].sort());

  const g0 = dev.create({ title: "T31", origin: "bot", engine: "pi", reply_to: { bot: "firstmate", session: "x" } });
  const g1 = dev.continueAs(g0);
  dev.delete(g1.id);
  assert.equal(dev.latestOf(g0.id), undefined, "no live continuation");
  assert.match(dev.retiredReason(dev.get(g0.id)!), /no longer exists; start a new one/);

  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/firstmate/latest/say", { text: tool("send_message", { to: "dev", text: "T30: carry on", session: f0.id }) });
    await settled(call, "firstmate", session, 1);
    await settled(call, "dev", f2.id, 1);
    assert.equal(dev.list().filter((m) => m.title === "T30").length, 2, "delivered to F2; nothing new");

    await call("POST", `/sessions/firstmate/${session}/say`, { text: tool("send_message", { to: "dev", text: "T31: carry on", session: g0.id }) });
    const view = await settled(call, "firstmate", session, 2);
    assert.match(view.messages.filter((m: any) => m.role === "assistant").at(-1).text, /Not delivered: .*continued in another session, which no longer exists/);
    assert.equal(dev.list().filter((m) => m.title === "T31").length, 1, "the retired run was not resumed or continued again");
    assert.equal(existsSync(join(home, "bots", "dev", "sessions", `${g0.id}.pending.json`)), false, "nothing left queued");
    const entry = (await call("GET", "/bridges/dev/firstmate")).log.find((e: any) => e.text.includes("T31: carry on"));
    assert.match(entry.error, /continued in another session/, "the bridge log records why it was not delivered");
    await assert.rejects(call("POST", `/sessions/dev/${g0.id}/token`), /continued on another engine/);
    const v0 = await call("GET", `/sessions/dev/${f0.id}`);
    assert.equal(v0.continuedIn, f2.id);
    assert.match(v0.readOnly, new RegExp(`continued in "T30" \\(${f2.id.slice(0, 8)}\\)`));
    const said = await promisify(execFile)("node", [join(REPO, "packages/cli/bin/myharness.ts"), "say", "dev", "--session", f0.id, "hello", "there"], { env: { ...env, MYHARNESS_HOME: home }, timeout: 20000 });
    assert.equal(said.stdout.trim(), "echo: hello there");
    assert.equal(dev.list().filter((m) => m.title === "T30").length, 2, "still only F0 (retired) and F2");

    const h0 = dev.create({ title: "T34", origin: "bot", engine: "pi", reply_to: { bot: "firstmate", session: "x" } });
    dev.update(dev.continueAs(h0).id, { engine: "claude-code" });
    const said2 = await promisify(execFile)("node", [join(REPO, "packages/cli/bin/myharness.ts"), "say", "dev", "--session", h0.id, "hi", "again"], { env: { ...env, MYHARNESS_HOME: home }, timeout: 20000 });
    assert.equal(said2.stdout.trim(), "echo: hi again");
    assert.equal(dev.list().filter((m) => m.title === "T34").length, 3, "H0, H1 (Claude Code), and H2 that answered");
    await assert.rejects(call("POST", `/sessions/dev/${g0.id}/say`, { text: "hello?" }), /no longer exists/);
    const cli = (...args: string[]) => promisify(execFile)("node", [join(REPO, "packages/cli/bin/myharness.ts"), ...args], { env: { ...env, MYHARNESS_HOME: home }, timeout: 20000 });
    for (const extra of [[], ["--no-wait"]]) {
      const err: any = await cli("say", "dev", "--session", g0.id, ...extra, "hello?").then(() => assert.fail("should fail"), (e) => e);
      assert.ok(!err.killed, "did not hang");
      assert.match(err.stderr, /no longer exists/);
    }
  } finally {
    await d.stop();
  }
});

test("a bot can reply into a session that wrote to it, such as a fork made by the person", async () => {
  const { home, env } = crew();
  const fm = new SessionStore(home, "firstmate");
  const original = fm.create({ title: "Main", origin: "person" });
  const fork = fm.create({ title: "Main (fork)", origin: "fork" });
  const task = new SessionStore(home, "dev").create({ title: "T32", origin: "bot", reply_to: { bot: "firstmate", session: original.id } });
  const { d, call } = await startDaemon(home, env);
  try {
    const reply = tool("send_message", { to: "firstmate", text: "T32 verdict.", session: fork.id });
    await call("POST", `/sessions/firstmate/${fork.id}/say`, { text: tool("send_message", { to: "dev", text: `T32: review again.\n${reply}`, session: task.id }) });
    await waitUntil(async () => (await sessionTexts(call, "firstmate", fork.id)).some((t) => t.startsWith('user: [from dev · "T32"]\nT32 verdict.')), 30000);
    assert.equal(fm.list().length, 2, "no other firstmate session");
  } finally {
    await d.stop();
  }
});

test("a reply to a fork still works after the fork continued on another engine, and after long traffic", async () => {
  const { home, env } = crew();
  const fm = new SessionStore(home, "firstmate");
  const original = fm.create({ title: "Main", origin: "person" });
  const f0 = fm.create({ title: "Main (fork)", origin: "fork", engine: "claude-code" });
  const task = new SessionStore(home, "dev").create({ title: "T33", origin: "bot", reply_to: { bot: "firstmate", session: original.id } });
  const b = new Bridges(home);
  b.connect("firstmate", "dev", "firstmate", "first-message");
  const entry = (n: number, from: [string, string], to: [string, string]) => ({ id: `m_${n}`, ts: new Date(Date.now() - 1e6 + n).toISOString(), from: { bot: from[0], session: from[1] }, to: { bot: to[0], session: to[1] }, kind: "message" as const, text: "x", delivered: new Date().toISOString() });
  b.append(entry(0, ["firstmate", f0.id], ["dev", task.id]));
  for (let n = 1; n <= 600; n++) b.append(entry(n, ["firstmate", original.id], ["dev", task.id]));
  const f1 = fm.continueAs(f0);
  const { d, call } = await startDaemon(home, env);
  try {
    await call("POST", `/sessions/dev/${task.id}/say`, { text: tool("send_message", { to: "firstmate", text: "T33 verdict.", session: "Main (fork)" }) });
    await waitUntil(async () => (await sessionTexts(call, "firstmate", f1.id)).some((t) => t.startsWith('user: [from dev · "T33"]\nT33 verdict.')), 30000);
  } finally {
    await d.stop();
  }
});

test("messages logged but not delivered are delivered at the next daemon start", async () => {
  const { home, env } = crew();
  const store = new SessionStore(home, "dev");
  const target = store.create({ title: "T3", origin: "bot" });
  mkdirSync(join(home, "bridges", "dev--firstmate"), { recursive: true });
  appendFileSync(join(home, "bridges", "dev--firstmate", "link.toml"), 'created = "x"\nby = "firstmate"\nkind = "first-message"\nnote = ""\n');
  appendFileSync(join(home, "bridges", "dev--firstmate", "log.jsonl"), JSON.stringify({
    id: "m_lost", ts: new Date().toISOString(), from: { bot: "firstmate", session: "s" }, to: { bot: "dev", session: target.id },
    kind: "message", text: "[from firstmate · main]\nsent just before a crash", delivered: null,
  }) + "\n");
  const { d, call } = await startDaemon(home, env);
  try {
    const view = await settled(call, "dev", target.id, 1);
    assert.match(view.messages[0].text, /sent just before a crash/);
    assert.ok((await call("GET", "/bridges/dev/firstmate")).log[0].delivered);
  } finally {
    await d.stop();
  }
});

test("a bot belongs to one team: a second team naming it is a problem and does not get it", async () => {
  const { home } = makeHome(mock, [{ id: "lead1" }, { id: "lead2" }, { id: "shared" }], {
    teams: { alpha: { lead: "lead1", members: ["shared"] }, beta: { lead: "lead2", members: ["shared"] } },
  });
  const all = loadAll(home);
  assert.ok(all.problems.some((p) => p.file.endsWith("beta.toml") && /"shared" is already in team "alpha"; a bot belongs to one team/.test(p.message)));
  assert.deepEqual(all.teams.find((t) => t.id === "beta")!.members, []);
  assert.deepEqual(all.teams.find((t) => t.id === "alpha")!.members, ["shared"]);
});

test("a bot that cannot start on a message: the sender is told, definitely unsent work stays pending", async () => {
  const { home, env } = makeHome(mock, [
    { id: "lead", description: "Leads." },
    { id: "broken", description: "Has a model Pi does not know.", model: "nowhere/no-such-model" },
  ], { teams: { crew: { lead: "lead", members: ["broken"] } } });
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/lead/latest/say", { text: tool("send_message", { to: "broken", text: "T1: do a thing", new_session: "T1" }) });
    const view = await settled(call, "lead", session, 1);
    const result = view.messages.find((m: any) => m.role === "toolResult");
    assert.ok(result.isError, "the tool call failed");
    assert.match(result.text, /^Delivery error for broken/);
    const t1 = new SessionStore(home, "broken").list().find((s) => s.title === "T1")!;
    const recipient = await call("GET", `/sessions/broken/${t1.id}`);
    assert.equal(recipient.pending.length, 0, "errored retained work does not make the session look busy");
    assert.equal(recipient.incoming[0].state, "pending");
    assert.ok((await call("GET", "/bridges/broken/lead")).log.at(-1).error, "the bridge log records the failure");
    assert.ok(!new SessionStore(home, "lead").list().some((s) => s.title === "Team incidents"), "the lead was the sender and was told already");
  } finally {
    await d.stop();
  }
});

test("a message to a session that ran on another engine continues in a new session of the same title", async () => {
  const { home, env } = crew();
  const old = new SessionStore(home, "dev").create({ title: "T7 build", origin: "bot", engine: "claude-code", reply_to: { bot: "firstmate", session: "x" } });
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/firstmate/latest/say", { text: tool("send_message", { to: "dev", text: "T7: carry on", session: "T7 build" }) });
    await settled(call, "firstmate", session, 1);
    const fresh = new SessionStore(home, "dev").list().find((s) => s.title === "T7 build" && s.id !== old.id)!;
    assert.ok(fresh, "a continuation with the same title");
    assert.deepEqual(fresh.reply_to, old.reply_to);
    const view = await settled(call, "dev", fresh.id, 1);
    assert.match(view.messages[0].text, /\nT7: carry on$/);
    assert.equal((await call("GET", `/sessions/dev/${old.id}`)).pending.length, 0);

    assert.equal(new SessionStore(home, "dev").get(old.id)!.continued_as, fresh.id);
    await call("POST", `/sessions/firstmate/${session}/say`, { text: tool("send_message", { to: "dev", text: "T7: and again", session: old.id }) });
    await settled(call, "firstmate", session, 2);
    await settled(call, "dev", fresh.id, 2);
    assert.equal(new SessionStore(home, "dev").list().filter((s) => s.title === "T7 build").length, 2);
  } finally {
    await d.stop();
  }
});

test("bots can run the myharness CLI from bash, however the daemon was started", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const { session } = await call("POST", "/sessions/dev/latest/say", { text: tool("bash", { command: "command -v myharness && myharness bots >/dev/null && echo cli-ok" }) });
    const view = await settled(call, "dev", session, 1);
    const result = view.messages.find((m: any) => m.role === "toolResult");
    assert.match(result.text, /log\/bin\/myharness\ncli-ok/);
  } finally {
    await d.stop();
  }
});

test("incidents: a teammate's failed turn reaches the lead where it waits; a routine's failure reaches its Team incidents", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const { session: fm } = await call("POST", "/sessions/firstmate/latest/say", { text: tool("send_message", { to: "dev", text: "T9: please MOCK_FAIL", new_session: "T9 probe" }) });
    await waitUntil(async () => (await sessionTexts(call, "firstmate", fm)).some((t) => t.startsWith('user: [incident · dev · "T9 probe"]')), 30000);
    const notice = (await sessionTexts(call, "firstmate", fm)).find((t) => t.startsWith("user: [incident"))!;
    assert.match(notice, /Run failed \(dev, session "T9 probe"\): turn returned an error\.\nError detail: [^\n]*mock failure/);
    assert.match(notice, /Request: "T9: please MOCK_FAIL"/);
    assert.ok(!new SessionStore(home, "firstmate").list().some((s) => s.title === "Team incidents"), "told once, where it waits");

    mkdirSync(join(home, "bots", "research", "routines"), { recursive: true });
    writeFileSync(join(home, "bots", "research", "routines", "digest.md"), "---\nschedule: \"0 9 * * *\"\nenabled: false\n---\nMOCK_FAIL the digest\n");
    d.world.reload();
    await call("POST", "/routines/research/digest/run");
    let inbox: any;
    await waitUntil(() => !!(inbox = new SessionStore(home, "firstmate").list().find((s) => s.title === "Team incidents")), 30000);
    await waitUntil(async () => (await sessionTexts(call, "firstmate", inbox.id)).some((t) => t.startsWith('user: [incident · research · "digest"]')), 30000);
  } finally {
    await d.stop();
  }
});

test("incidents: a member waiting on a failed teammate gets nothing; only the lead inbox hears", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const { session: dev } = await call("POST", "/sessions/dev/latest/say", {
      text: tool("send_message", { to: "research", text: "MOCK_FAIL the lookup", new_session: "Failed lookup" }),
    });
    await settled(call, "dev", dev, 1);
    let inbox: any;
    await waitUntil(() => !!(inbox = new SessionStore(home, "firstmate").list().find((s) => s.title === "Team incidents")), 30000);
    await waitUntil(async () => (await sessionTexts(call, "firstmate", inbox.id)).some((t) => t.startsWith('user: [incident · research · "Failed lookup"]')), 30000);
    assert.ok(!(await sessionTexts(call, "dev", dev)).some((t) => t.includes("[incident")), "the waiting crewmate is not notified");
    const failed = new SessionStore(home, "research").list().find((s) => s.title === "Failed lookup")!;
    assert.equal(failed.reply_to?.bot, "dev");
    assert.match(failed.failed!, /^failed: .*mock failure/);
  } finally {
    await d.stop();
  }
});

test("incidents: a lead's own failure goes to nobody, even when a member is waiting", async () => {
  const { home, env } = crew();
  const { d, call } = await startDaemon(home, env);
  try {
    const { session: member } = await call("POST", "/sessions/dev/latest/say", {
      text: tool("send_message", { to: "firstmate", text: "MOCK_FAIL the lead", new_session: "Failed lead" }),
    });
    await settled(call, "dev", member, 1);
    let failed: any;
    await waitUntil(() => !!(failed = new SessionStore(home, "firstmate").list().find((s) => s.title === "Failed lead")?.failed), 30000);
    assert.match(failed, /^failed: .*mock failure/);
    await new Promise((r) => setTimeout(r, 500));
    for (const b of ["firstmate", "dev", "research"]) {
      for (const s of new SessionStore(home, b).list()) {
        assert.ok(!(await sessionTexts(call, b, s.id)).some((t) => t.includes("[incident")), `no incident anywhere (${b})`);
      }
    }
  } finally {
    await d.stop();
  }
});

