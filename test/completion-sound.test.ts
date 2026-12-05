import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { completionSound } from "../packages/app/src/completion-sound.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { ownerAuth, settled, startDaemon } from "./support/daemon.ts";

const transition = (to = "unread", session = "s") => ({ type: "session_state", event: "agent_settled", bot: "solo", session, completionSound: true, transition: { from: "working", to } });

test("one immediate sound per completion burst, with a 1-second quiet gap", () => {
  let clock = 0, plays = 0;
  const receive = completionSound(async () => { plays++; }, () => clock);
  receive(transition());
  assert.equal(plays, 1);
  clock = 500; receive(transition("unread", "other"));
  clock = 1200; receive(transition("unread", "third"));
  assert.equal(plays, 1, "a continuing burst extends the suppression window");
  clock = 2200; receive(transition());
  assert.equal(plays, 2, "a later turn in the same session sounds again");
});

test("snapshots, raw unread, starts, thread changes and other dot states are silent", () => {
  let plays = 0;
  const receive = completionSound(async () => { plays++; });
  for (const event of [
    { type: "unread", bot: "solo", session: "s" },
    { type: "session_updated", bot: "solo", session: "s" },
    { type: "myharness_hello", running: false },
    { type: "session_state", event: "agent_start", running: true },
    { type: "session_state", event: "agent_settled", running: false },
    { type: "snapshot", sessions: [{ state: { kind: "unread" } }] },
    ...["attention", "waiting", "working", "idle"].map((kind) => transition(kind)),
    { ...transition(), transition: { from: "unread", to: "unread" } },
    { ...transition(), completionSound: false },
    { ...transition(), completionSound: undefined },
  ]) receive(event);
  assert.equal(plays, 0);
});

test("renderer gates sound behind the Electron bridge; shell allows unattended playback", () => {
  const renderer = readFileSync(new URL("../packages/app/src/main.tsx", import.meta.url), "utf8");
  assert.match(renderer, /if \(!\(window as any\)\.myharness\) return;\s+const audio = new Audio\(`data:audio\/mpeg;base64,\$\{doneSoundBase64\}`\)/);
  assert.match(renderer, /onDaemonEvent\(completionSound/);
  const shell = readFileSync(new URL("../packages/app/electron/host-main.ts", import.meta.url), "utf8");
  assert.match(shell, /autoplayPolicy: "no-user-gesture-required"/);
});

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

test("real settled events match green-dot state once per turn, never replay on reconnect", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call, url } = await startDaemon(home, env);
  const events: any[] = [];
  let plays = 0, clock = 0;
  const receive = completionSound(async () => { plays++; }, () => clock);
  const original = d.broadcast.bind(d);
  d.broadcast = (event) => { events.push(event); receive(event); original(event); };
  const transitions = (sid: string) => events.filter((e) => e.session === sid && e.transition);
  try {
    const { session } = await call("POST", "/sessions/solo/latest/say", { text: "done MOCK_SLOW 200" });
    await settled(call, "solo", session, 1);
    await waitUntil(() => transitions(session).length === 1);
    assert.deepEqual(transitions(session)[0].transition, { from: "working", to: "unread" });
    assert.equal(plays, 1);

    for (let i = 0; i < 2; i++) {
      const abort = new AbortController();
      const response = await fetch(url + "/events", { headers: { ...ownerAuth(home), "Last-Event-ID": "old" }, signal: abort.signal });
      const reader = response.body!.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      assert.equal(first, ": myharness\n\n");
      abort.abort();
      await reader.cancel().catch(() => {});
    }
    await call("GET", "/bots");
    await call("GET", `/sessions/solo/${session}`);
    assert.equal(plays, 1, "loading unread state does not broadcast a transition");

    clock = 2000;
    await call("POST", `/sessions/solo/${session}/say`, { text: "done again" });
    await settled(call, "solo", session, 2);
    await waitUntil(() => transitions(session).length === 2);
    assert.equal(plays, 2, "a second working→unread transition sounds even if metadata was already unread");

    clock = 4000;
    const q = await call("POST", "/bots/solo/sessions");
    await call("POST", `/sessions/solo/${q.id}/say`, { text: "Proceed?" });
    await settled(call, "solo", q.id, 1);
    await waitUntil(() => transitions(q.id).length === 1);
    assert.equal(transitions(q.id)[0].transition.to, "attention");
    assert.equal(plays, 2, "unread metadata under a red question dot is not completion");

    const failed = await call("POST", "/bots/solo/sessions");
    await call("POST", `/sessions/solo/${failed.id}/say`, { text: "MOCK_FAIL" });
    await waitUntil(() => transitions(failed.id).length === 1, 30000);
    assert.equal(transitions(failed.id)[0].transition.to, "attention");
    assert.equal(plays, 2);

    const viewed = await call("POST", "/bots/solo/sessions");
    const abort = new AbortController();
    const view = await fetch(url + `/sessions/solo/${viewed.id}/events`, { headers: ownerAuth(home), signal: abort.signal });
    try {
      await call("POST", `/sessions/solo/${viewed.id}/say`, { text: "viewed" });
      await settled(call, "solo", viewed.id, 1);
      await waitUntil(() => transitions(viewed.id).length === 1);
      assert.equal(transitions(viewed.id)[0].transition.to, "idle");
      assert.equal(plays, 2, "finishing in the viewed thread has no green dot or sound");
    } finally { abort.abort(); await view.body?.cancel().catch(() => {}); }

    const routine = await call("POST", "/bots/solo/sessions");
    new SessionStore(home, "solo").update(routine.id, { routine: "background" });
    await call("POST", `/sessions/solo/${routine.id}/say`, { text: "routine done" });
    await settled(call, "solo", routine.id, 1);
    await waitUntil(() => transitions(routine.id).length === 1);
    assert.equal(transitions(routine.id)[0].transition.to, "idle");
    assert.equal(plays, 2, "background routines have no green dot or sound");

    const queued = await call("POST", "/bots/solo/sessions");
    await call("POST", `/sessions/solo/${queued.id}/say`, { text: "first MOCK_SLOW 400" });
    await call("POST", `/sessions/solo/${queued.id}/say`, { text: "second" });
    await settled(call, "solo", queued.id, 2);
    await waitUntil(() => transitions(queued.id).length === 2);
    assert.deepEqual(transitions(queued.id).map((e) => e.transition.to), ["working", "unread"]);
    assert.equal(plays, 3, "queued follow-ups stay working until the last turn finishes");
  } finally { await d.stop(); }
});

test("recorded initiating source: delegated crewmate silent, reply-woken lead and directly messaged crewmate sound", async () => {
  const { home, env } = makeHome(mock, [{ id: "commander" }, { id: "keeper" }], {
    teams: { crew: { lead: "commander", members: ["keeper"] } },
  });
  const { d, call } = await startDaemon(home, env);
  const events: any[] = [];
  const sounded: any[] = [];
  let clock = 0, current: any;
  const receive = completionSound(async () => { sounded.push(current); }, () => clock += 2000);
  const original = d.broadcast.bind(d);
  d.broadcast = (event) => { current = event; events.push(event); receive(event); original(event); };
  const transitions = (sid: string) => events.filter((e) => e.session === sid && e.transition);
  try {
    const lead = new SessionStore(home, "commander").create({ title: "Captain", origin: "person" });
    const { session: child } = await d.switchboard.send("commander", lead.id, { to: "keeper", text: "delegated", new_session: "Task" });
    await settled(call, "keeper", child.id, 1);
    await waitUntil(() => transitions(child.id).length === 1);
    assert.equal(transitions(child.id)[0].transition.to, "unread");
    assert.equal(transitions(child.id)[0].completionSound, false, "recorded bot source suppresses delegated work");
    assert.equal(sounded.length, 0, "the daemon sends nothing for the crewmate, so the lead is not woken");
    await d.procs.deliver("keeper", child.id, { text: `MOCK_TOOL send_message ${JSON.stringify({ to: "commander", text: "done" })}`, from: "commander" });
    await settled(call, "commander", lead.id, 1);
    await waitUntil(() => transitions(lead.id).length === 1);
    assert.equal(transitions(lead.id)[0].completionSound, true, "lead woken by the crewmate's message is eligible");
    assert.deepEqual(sounded.map((e) => e.bot), ["commander"]);

    await call("POST", `/sessions/keeper/${child.id}/say`, { text: "[from commander · typed by person]\nperson request" });
    await settled(call, "keeper", child.id, 3);
    await waitUntil(() => transitions(child.id).length === 3);
    assert.equal(transitions(child.id)[1].completionSound, false, "the crewmate's answering run was bot-sourced");
    assert.equal(transitions(child.id)[2].completionSound, true);
    assert.deepEqual(sounded.map((e) => e.bot), ["commander", "keeper"]);

    for (const from of ["auto-reply:commander",
      "incident:commander", "routine:background"]) {
      const sid = new SessionStore(home, "keeper").create({ title: from, origin: "person" }).id;
      await d.procs.deliver("keeper", sid, { text: "ordinary unframed text", from });
      await settled(call, "keeper", sid, 1);
      await waitUntil(() => transitions(sid).length === 1);
      assert.equal(transitions(sid)[0].completionSound, false, `${from} is not a person trigger`);
    }
    assert.equal(sounded.length, 2);

    const first = new SessionStore(home, "keeper").create({ title: "mixed queue", origin: "person" }).id;
    await call("POST", `/sessions/keeper/${first}/say`, { text: "person MOCK_SLOW 400" });
    await d.procs.deliver("keeper", first, { text: "bot final", from: "commander" });
    await settled(call, "keeper", first, 2);
    await waitUntil(() => transitions(first).length === 2);
    assert.deepEqual(transitions(first).map((e) => [e.transition.to, e.completionSound]), [["working", false], ["unread", false]]);
    assert.equal(sounded.length, 2);

    const second = new SessionStore(home, "keeper").create({ title: "mixed queue reversed", origin: "person" }).id;
    await d.procs.deliver("keeper", second, { text: "bot MOCK_SLOW 400", from: "commander" });
    await call("POST", `/sessions/keeper/${second}/say`, { text: "person final" });
    await settled(call, "keeper", second, 2);
    await waitUntil(() => transitions(second).length === 2);
    assert.deepEqual(transitions(second).map((e) => [e.transition.to, e.completionSound]), [["working", false], ["unread", true]]);
    assert.equal(sounded.length, 3);
  } finally { await d.stop(); }
});

test("Claude daemon follow-ups qualify per run; no-input background runs are unknown", async () => {
  const bin = join(mkdtempSync(join(tmpdir(), "myharness-sound-claude-")), "claude.mjs");
  writeFileSync(bin, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const out = e => process.stdout.write(JSON.stringify(e) + "\\n");
const answer = text => {
  out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
  out({ type: "result", is_error: false });
};
createInterface({ input: process.stdin }).on("line", line => {
  const e = JSON.parse(line);
  if (e.type !== "user") return;
  out({ type: "system", subtype: "init" });
  const text = e.message.content;
  setTimeout(() => {
    answer(text);
    if (text === "background") setTimeout(() => { out({ type: "system", subtype: "init" }); answer("background result"); }, 50);
  }, text.startsWith("slow") ? 200 : 5);
});
`);
  chmodSync(bin, 0o755);
  const { home, env } = makeHome(mock, [{ id: "cc", model: "claude-code/claude-sonnet-5-5" }], { claude: bin });
  const { d } = await startDaemon(home, env);
  const events: any[] = [];
  const original = d.broadcast.bind(d);
  d.broadcast = (event) => { events.push(event); original(event); };
  const transitions = (sid: string) => events.filter((e) => e.session === sid && e.transition);
  try {
    for (const [first, followup, audible] of [["bot", undefined, true], [undefined, "bot", false], ["bot", "other", false]] as const) {
      const sid = new SessionStore(home, "cc").create({ title: "follow-ups", origin: "person" }).id;
      await d.procs.deliver("cc", sid, { text: "slow first", from: first });
      await d.procs.deliver("cc", sid, { text: "follow-up", from: followup });
      await waitUntil(() => transitions(sid).length === 2);
      assert.equal(transitions(sid)[0].completionSound, false, "queued run is still working");
      assert.equal(transitions(sid)[1].completionSound, audible);
    }
    const sid = new SessionStore(home, "cc").create({ title: "background", origin: "person" }).id;
    await d.procs.deliver("cc", sid, { text: "background" });
    await waitUntil(() => transitions(sid).length === 2);
    assert.deepEqual(transitions(sid).map((e) => e.completionSound), [true, false]);
  } finally { await d.stop(); }
});
