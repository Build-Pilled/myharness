import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Outbox } from "../packages/daemon/src/outbound.ts";
import { NO_RECEIPT_ERROR } from "../packages/shared/src/outbound.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome } from "./support/fixture.ts";
import { startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start()); after(() => mock.stop());

function warned(outbox: Outbox, bot: string, sid: string, error = NO_RECEIPT_ERROR) {
  const id = randomUUID();
  outbox.accept(bot, sid, { id, text: `steer ${id.slice(0, 4)}`, mode: "steer" }, true);
  outbox.state(bot, sid, id, "delivery_unknown", error);
  return id;
}
const find = (o: Outbox, bot: string, sid: string, id: string) => o.read(bot, sid).items.find((i) => i.id === id)!;

test("dismiss retires every failed or delivery-unknown notice as cancelled, adds nothing and resends nothing", () => {
  const { home } = makeHome(mock, [{ id: "bot" }]);
  const sid = new SessionStore(home, "bot").create({ title: "t", origin: "person" }).id;
  const outbox = new Outbox(home, () => {});
  const notice = warned(outbox, "bot", sid);
  const other = warned(outbox, "bot", sid, "Claude Code refused input. Retry manually; it may already have been picked up.");
  const failed = randomUUID(); outbox.accept("bot", sid, { id: failed, text: "f", mode: "steer" }, true); outbox.state("bot", sid, failed, "failed", "x");
  const before = outbox.read("bot", sid).items.length;
  assert.equal(outbox.dismiss("bot", sid, notice).state, "cancelled");
  assert.equal(find(outbox, "bot", sid, notice).error, undefined);
  assert.equal(outbox.read("bot", sid).items.length, before, "no new attempt");
  assert.equal(outbox.claim("bot", sid, false), undefined, "nothing is dispatched");
  assert.equal(outbox.dismiss("bot", sid, notice).state, "cancelled", "repeating is a no-op");
  for (const id of [other, failed]) {
    assert.doesNotThrow(() => outbox.dismiss("bot", sid, id), "every failed/unknown notice is deletable");
    assert.equal(find(outbox, "bot", sid, id).state, "cancelled");
    assert.equal(find(outbox, "bot", sid, id).error, undefined);
  }
  assert.throws(() => outbox.dismiss("bot", sid, "nope"), /No such input/);
  assert.throws(() => outbox.retry("bot", sid, notice, randomUUID(), true), /no longer retryable/, "a deleted notice cannot be retried");
  const picked = warned(outbox, "bot", sid); outbox.recover("bot", sid, [{ entry: "e1", inputId: picked }]);
  assert.throws(() => outbox.dismiss("bot", sid, picked), /no longer deletable/, "a picked-up input is never touched");
});

test("Retry is unchanged while the notice is visible", () => {
  const { home } = makeHome(mock, [{ id: "bot" }]);
  const sid = new SessionStore(home, "bot").create({ title: "t", origin: "person" }).id;
  const outbox = new Outbox(home, () => {});
  const id = warned(outbox, "bot", sid);
  assert.throws(() => outbox.retry("bot", sid, id, randomUUID(), false), /Confirm manual Retry/);
  assert.equal(outbox.retry("bot", sid, id, randomUUID(), true).state, "accepted");
  assert.equal(find(outbox, "bot", sid, id).state, "cancelled");
});

test("daemon route: delete removes the notice, survives restart, refuses a changed state", async () => {
  const { home, env } = makeHome(mock, [{ id: "del" }]);
  let { d, call } = await startDaemon(home, env);
  const sid = new SessionStore(home, "del").create({ title: "Del", origin: "person" }).id;
  const path = `/sessions/del/${sid}`;
  try {
    const id = warned(d.procs.outbox, "del", sid, "Stopped before Claude Code confirmed pickup. Retry manually; it may already have been picked up.");
    const kept = warned(d.procs.outbox, "del", sid);
    assert.equal((await call("GET", path)).outbound.find((i: any) => i.id === id).state, "delivery_unknown");
    let out: any;
    await assert.doesNotReject(async () => { out = await call("POST", `${path}/outbound/${id}/dismiss`, {}); });
    assert.equal(out.item.state, "cancelled");
    assert.equal((await call("GET", path)).outbound.find((i: any) => i.id === id).state, "cancelled");
    assert.equal(d.procs.isRunning("del", sid), false, "no turn started");
    await call("POST", `${path}/outbound/${id}/dismiss`, {});
    d.procs.outbox.recover("del", sid, [{ entry: "e1", inputId: kept }]);
    await assert.rejects(call("POST", `${path}/outbound/${kept}/dismiss`, {}), /409/);
    await assert.rejects(call("POST", `${path}/outbound/${randomUUID()}/dismiss`, {}), /409/);
    await d.stop();
    ({ d, call } = await startDaemon(home, env));
    assert.equal((await call("GET", path)).outbound.find((i: any) => i.id === id).state, "cancelled", "stays gone after a daemon restart");
  } finally { await d.stop(); }
});
