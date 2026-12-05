import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { incidentText } from "../packages/daemon/src/incidents.ts";
import { asksPerson, botState, sessionState, transcriptState } from "../packages/daemon/src/states.ts";
import type { Msg } from "../packages/shared/src/engine.ts";
import type { SessionMeta } from "../packages/shared/src/sessions.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { ownerAuth, settled, startDaemon } from "./support/daemon.ts";

const msg = (role: string, text: string, extra: Partial<Msg> = {}): Msg => ({ entry: String(Math.random()), role, text, toolCalls: [], images: [], ...extra });
const M = "2026-10-05T12:00:00.000Z";
const meta = (extra: Partial<SessionMeta> = {}) => ({ id: "s", title: "t", reply_to: null, unread: false, ...extra }) as SessionMeta;

test("a question to the person: the last line of prose ends with a question mark", () => {
  assert.equal(asksPerson("Here is the plan.\n\nShall I go ahead?"), true);
  assert.equal(asksPerson("**Want me to open the PR?**"), true);
  assert.equal(asksPerson("Done. Is that right? I checked it twice."), false);
  assert.equal(asksPerson("Merged."), false);
});

test("waiting on a teammate until that teammate's message or an incident about it comes back", () => {
  const sent = msg("assistant", "", { toolCalls: [{ id: "1", name: "send_message", arguments: { to: "research", text: "T1" } }] });
  const ok = msg("toolResult", "Delivered", { toolName: "send_message" });
  assert.equal(transcriptState(meta(), [msg("user", "go"), sent, ok, msg("assistant", "Handed to Research.")]).waitingOn, "research");
  assert.equal(transcriptState(meta(), [sent, ok, msg("user", '[from research · "T1"]\nDone.')]).waitingOn, undefined);
  assert.equal(transcriptState(meta(), [sent, ok, msg("user", '[incident · research · "T1"]\nfailed')]).waitingOn, undefined);
  assert.equal(transcriptState(meta(), [sent, ok, msg("user", '[auto-reply · research · "T1"]\nDone.'), msg("assistant", "Accepted.")]).waitingOn, undefined, "an old auto-reply (written before behavior) still discharges the waiting state");
  assert.equal(transcriptState(meta(), [sent, msg("toolResult", "Not delivered", { toolName: "send_message", isError: true })]).waitingOn, undefined, "a failed send waits on nobody");
  assert.equal(transcriptState(meta({ routine: "daily" }), [msg("user", "[routine daily]"), sent, ok, msg("assistant", "Filed.")]).waitingOn, undefined, "a routine's message is a delivery, not a hand-off");
  const back = msg("assistant", "", { toolCalls: [{ id: "2", name: "send_message", arguments: { to: "lead", text: "T1 done" } }] });
  assert.equal(transcriptState(meta({ reply_to: { bot: "lead", session: "x" } }), [msg("user", '[from lead · "T1"]\nGo'), back, ok, msg("assistant", "T1 is finished.")]).waitingOn, undefined, "answering the bot that asked is not waiting on it");
  assert.equal(transcriptState(meta({ reply_to: { bot: "lead", session: "x" } }), [msg("assistant", "Which one?")]).question, undefined, "questions in bot-to-bot sessions are for the other bot");
});

test("precedence: needs attention, working, unread, waiting, idle; a bot shows its most urgent session", () => {
  const t = (x = {}) => () => x;
  assert.equal(sessionState(meta({ failed: "x" }), { running: true, queued: false, transcript: t() }).kind, "working");
  assert.equal(sessionState(meta({ failed: "failed: boom" }), { running: false, queued: false, transcript: t() }).kind, "attention");
  assert.equal(sessionState(meta({ unread: true }), { running: false, queued: false, transcript: t({ question: "Ok?" }) }).kind, "attention");
  assert.equal(sessionState(meta({ unread: true }), { running: false, queued: false, transcript: t({ waitingOn: "r" }) }).kind, "unread");
  assert.equal(sessionState(meta(), { running: false, queued: false, transcript: t({ waitingOn: "r" }) }).kind, "waiting");
  assert.equal(sessionState(meta(), { running: false, queued: false, transcript: t() }).kind, "idle");
  const b = botState([{ kind: "waiting", session: "a" }, { kind: "unread", session: "b" }, { kind: "unread", session: "c" }]);
  assert.equal(b.kind, "unread");
  assert.equal(b.count, 2);
});

test("a person's \"Mark as idle\" clears attention and waiting, never working; Mark as unread on top shows green", () => {
  const t = (x = {}) => () => x;
  const idle = { running: false, queued: false };
  assert.equal(sessionState(meta({ marked_idle: M, failed: "failed: boom" }), { ...idle, transcript: t() }).kind, "idle");
  assert.equal(sessionState(meta({ marked_idle: M }), { ...idle, transcript: t({ question: "Ok?" }) }).kind, "idle");
  assert.equal(sessionState(meta({ marked_idle: M }), { ...idle, transcript: t({ waitingOn: "r" }) }).kind, "idle");
  assert.equal(sessionState(meta({ marked_idle: M, unread: true, failed: "failed: boom" }), { ...idle, transcript: t() }).kind, "unread", "Mark as unread on top shows green");
  assert.equal(sessionState(meta({ marked_idle: M }), { running: true, queued: false, transcript: t() }).kind, "working");
  assert.equal(sessionState(meta({ marked_idle: M }), { running: false, queued: true, transcript: t() }).kind, "working");
  assert.equal(sessionState(meta({ marked_idle: null }), { ...idle, transcript: t({ waitingOn: "r" }) }).kind, "waiting");
  assert.equal(sessionState(meta({ unread: false }), { ...idle, transcript: t({ waitingOn: "r" }) }).kind, "waiting", "clearing unread alone would uncover a wait");
  assert.equal(sessionState(meta({ unread: false, marked_idle: M }), { ...idle, transcript: t({ waitingOn: "r" }) }).kind, "idle", "so green's Mark as idle sets the mark too");
});

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

test("live: working, then unread, then waiting on a teammate, then needs attention after a failure", async () => {
  const { home, env } = makeHome(mock, [{ id: "lead" }, { id: "dev" }], { teams: { crew: { lead: "lead", members: ["dev"] } } });
  const { d, call } = await startDaemon(home, env);
  const stateOf = async (bot: string) => (await call("GET", "/bots")).bots.find((b: any) => b.id === bot).state;
  const answer = async (title: string, text: string) => {
    const child = new SessionStore(home, "dev").list().find((s) => s.title === title)!;
    await settled(call, "dev", child.id, 1);
    await call("POST", `/sessions/dev/${child.id}/say`, { text: `MOCK_TOOL send_message ${JSON.stringify({ to: "lead", text })}` });
  };
  try {
    const { session } = await call("POST", "/sessions/dev/latest/say", { text: "hello MOCK_SLOW 800" });
    await waitUntil(async () => (await stateOf("dev")).kind === "working", 10000);
    await settled(call, "dev", session, 1);
    assert.equal((await stateOf("dev")).kind, "unread", "a reply nobody has opened");

    const handoff = `MOCK_TOOL send_message ${JSON.stringify({ to: "dev", text: "T2 task", new_session: "T2" })}`;
    const { session: ls } = await call("POST", "/sessions/lead/latest/say", { text: handoff });
    await settled(call, "lead", ls, 1);
    await call("PATCH", `/sessions/lead/${ls}`, { unread: false });
    assert.deepEqual(await stateOf("lead"), { kind: "waiting", detail: "Waiting on dev", session: ls, count: 1 });
    const lead = (await call("GET", "/bots")).bots.find((b: any) => b.id === "lead");
    assert.deepEqual(lead.active, [{ kind: "waiting", detail: "Waiting on dev", session: ls }], "a waiting session is active");

    await answer("T2", "T2 done");
    await settled(call, "lead", ls, 2);
    await call("PATCH", `/sessions/lead/${ls}`, { unread: false });
    assert.equal((await stateOf("lead")).kind, "idle");

    const { session: fs } = await call("POST", "/sessions/dev/latest/say", { text: "MOCK_FAIL now" });
    await waitUntil(async () => { const v = await call("GET", `/sessions/dev/${fs}`); return !v.running && v.messages.some((m: any) => m.error); }, 20000);
    await waitUntil(async () => (await stateOf("dev")).kind === "attention", 10000);
    const st = await stateOf("dev");
    assert.match(st.detail, /^Last run failed \(failed: /);
  } finally {
    await d.stop();
  }
});

test("live: Mark as idle and Mark as unread persist across a restart until the next real event", async () => {
  const { home, env } = makeHome(mock, [{ id: "lead" }, { id: "dev" }, { id: "solo" }], { teams: { crew: { lead: "lead", members: ["dev"] } } });
  let { d, call, url } = await startDaemon(home, env);
  const stateIn = async (bot: string, sid: string) => (await call("GET", `/bots/${bot}/sessions`)).sessions.find((s: any) => s.id === sid).state.kind;
  const metaOf = (bot: string, sid: string) => new SessionStore(home, bot).get(sid)!;
  try {
    const handoff = `MOCK_TOOL send_message ${JSON.stringify({ to: "dev", text: "T3 task", new_session: "T3" })}`;
    const { session: ls } = await call("POST", "/sessions/lead/latest/say", { text: handoff });
    await settled(call, "lead", ls, 1);
    await call("PATCH", `/sessions/lead/${ls}`, { unread: false });
    assert.equal(await stateIn("lead", ls), "waiting");
    await call("PATCH", `/sessions/lead/${ls}`, { idle: true });
    assert.equal(await stateIn("lead", ls), "idle");
    assert.ok(Date.parse(metaOf("lead", ls).marked_idle!) > Date.now() - 60000, "the mark holds the time of marking");
    const child = new SessionStore(home, "dev").list().find((s) => s.title === "T3")!;
    await settled(call, "dev", child.id, 1);
    await call("POST", `/sessions/dev/${child.id}/say`, { text: `MOCK_TOOL send_message ${JSON.stringify({ to: "lead", text: "T3 done" })}` });
    await settled(call, "lead", ls, 2);
    assert.equal(metaOf("lead", ls).marked_idle, null, "the next turn lifts the mark");
    assert.equal(await stateIn("lead", ls), "unread", "the teammate's reply colours it again");
    await call("PATCH", `/sessions/lead/${ls}`, { idle: true });
    assert.deepEqual([await stateIn("lead", ls), metaOf("lead", ls).unread], ["idle", false]);

    const fresh = async () => (await call("POST", "/bots/solo/sessions", {})).id as string;
    const ws = await fresh();
    await call("POST", `/sessions/solo/${ws}/say`, { text: "hello MOCK_SLOW 1500" });
    await waitUntil(async () => (await stateIn("solo", ws)) === "working", 10000);
    await assert.rejects(call("PATCH", `/sessions/solo/${ws}`, { idle: true }), /409/);
    await settled(call, "solo", ws, 1);
    assert.equal(metaOf("solo", ws).marked_idle, undefined);

    const fs = await fresh();
    await call("POST", `/sessions/solo/${fs}/say`, { text: "MOCK_FAIL now" });
    await waitUntil(async () => (await stateIn("solo", fs)) === "attention", 20000);
    await call("PATCH", `/sessions/solo/${fs}`, { idle: true });
    assert.equal(await stateIn("solo", fs), "idle");
    assert.equal(metaOf("solo", fs).failed?.startsWith("failed: "), true, "the failure record is untouched");
    const is = await fresh();
    await call("POST", `/sessions/solo/${is}/say`, { text: "hello" });
    await settled(call, "solo", is, 1);
    await call("PATCH", `/sessions/solo/${is}`, { unread: false });
    assert.equal(await stateIn("solo", is), "idle");
    await call("PATCH", `/sessions/solo/${is}`, { unread: true });
    assert.equal(await stateIn("solo", is), "unread");
    await call("PATCH", `/sessions/solo/${fs}`, { unread: true });
    assert.deepEqual([!!metaOf("solo", fs).marked_idle, await stateIn("solo", fs)], [true, "unread"]);

    await d.stop();
    ({ d, call, url } = await startDaemon(home, env));
    assert.equal(await stateIn("solo", is), "unread");
    assert.equal(await stateIn("solo", fs), "unread");

    for (const [sid, after] of [[is, "idle"], [fs, "idle"]]) {
      const ac = new AbortController();
      try {
        await fetch(`${url}/sessions/solo/${sid}/events`, { headers: ownerAuth(home), signal: ac.signal });
        await waitUntil(async () => (await stateIn("solo", sid)) === after, 10000);
      } finally { ac.abort(); }
    }

    await d.incidents.raise({ bot: "solo", session: fs, kind: "could-not-start", detail: "no model" });
    assert.equal(metaOf("solo", fs).marked_idle, null);
    assert.equal(await stateIn("solo", fs), "attention");
  } finally {
    await d.stop();
  }
});


test("live: native bot reply envelopes clear waiting state and give incidents the last original request", async () => {
  const { home, env } = makeHome(mock, [{ id: "lead" }, { id: "dev" }], { teams: { crew: { lead: "lead", members: ["dev"] } } });
  const { d, call } = await startDaemon(home, env);
  try {
    const store = new SessionStore(home, "lead"), parent = store.create({ title: "Envelope reply", origin: "person" });
    let sleeping = false;
    const original = d.procs.onEvent;
    d.procs.onEvent = (bot, sid, e) => { if (bot === "lead" && e.type === "tool_execution_start" && e.toolName === "bash") sleeping = true; original(bot, sid, e); };
    await call("POST", `/sessions/lead/${parent.id}/say`, { text: [
      `MOCK_TOOL send_message ${JSON.stringify({ to: "dev", text: "Investigate", new_session: "Envelope child" })}`,
      `MOCK_TOOL bash ${JSON.stringify({ command: "sleep 3; echo waiting_boundary" })}`,
    ].join("\n") });
    await waitUntil(() => sleeping);
    const child = new SessionStore(home, "dev").list().find((s) => s.title === "Envelope child")!;
    await d.switchboard.send("dev", child.id, { to: "lead", text: "The original reply body." });
    let view: any;
    await waitUntil(async () => {
      view = await call("GET", `/sessions/lead/${parent.id}`);
      return !view.running && view.messages.some((m: Msg) => m.role === "user" && m.text.includes("The original reply body."));
    });
    assert.ok(view.messages.some((m: Msg) => m.role === "user" && m.text.startsWith("[bot-message batch v1]\n")), "the reply really folded through native steering, rather than arriving as a later standalone turn");
    const incident = incidentText({ bot: "lead", session: parent.id, kind: "failed" }, parent.title, view.messages, 1);
    assert.deepEqual({ waitingOn: transcriptState(store.get(parent.id)!, view.messages).waitingOn, request: incident.split("\n").find((l) => l.startsWith("Request:")) }, {
      waitingOn: undefined, request: 'Request: "The original reply body."',
    }, "both state and incident consumers read the original sender-framed message inside the native envelope");
    await call("PATCH", `/sessions/lead/${parent.id}`, { unread: false });
    const sessions = await call("GET", "/bots/lead/sessions");
    assert.equal(sessions.sessions.find((s: any) => s.id === parent.id).state.kind, "idle", "the public state no longer waits on a bot that already replied");
  } finally { await d.stop(); }
});
