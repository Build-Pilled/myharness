import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { Bridges, type LogEntry } from "../packages/daemon/src/bridges.ts";
import { makeHome } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { ownerAuth, startDaemon } from "./support/daemon.ts";

test("recent activity HTTP: newest-first pages, stable boundary during inserts, receipts are not messages", async () => {
  const mock = new MockLLM();
  const { home, env } = makeHome(mock, [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }]);
  const bridges = new Bridges(home);
  for (let i = 0; i < 205; i++) {
    const entry: LogEntry = { id: `m_${String(i).padStart(4, "0")}`, ts: new Date(Date.UTC(2026, 9, 26, 0, 0, Math.floor(i / 3))).toISOString(), from: { bot: "alpha", session: "a" }, to: { bot: i % 2 ? "beta" : "gamma", session: "b" }, kind: i === 0 ? "introduction" : i === 1 ? "auto-reply" : "message", text: `Message ${i}`, delivered: null };
    bridges.append(entry);
    bridges.markDelivered(entry, i === 204 ? "delivery failed" : undefined);
  }
  appendFileSync(join(bridges.dir("alpha", "beta"), "log.jsonl"), '{"id":"receipt-only","delivered":"2026-10-26T00:00:00.000Z"}\n{broken\n');
  const { d, call } = await startDaemon(home, env);
  try {
    const first = await call("GET", "/bridge-messages");
    assert.equal(first.items.length, 100);
    assert.equal(first.total, 205);
    assert.deepEqual(first.items.map((e: any) => e.id), Array.from({ length: 100 }, (_, i) => `m_${String(204 - i).padStart(4, "0")}`));
    assert.equal(first.items[0].error, "delivery failed");
    assert.ok(first.items.every((e: any) => e.delivered && e.text));
    bridges.append({ id: "m_new", ts: "2026-10-27T00:00:00.000Z", from: { bot: "alpha", session: "a" }, to: { bot: "beta", session: "b" }, kind: "message", text: "New arrival", delivered: null });
    const second = await call("GET", `/bridge-messages?before=${encodeURIComponent(first.next)}`);
    const third = await call("GET", `/bridge-messages?before=${encodeURIComponent(second.next)}`);
    assert.equal(second.items.length, 100);
    assert.equal(third.items.length, 5);
    assert.equal(third.next, null);
    const ids = [...first.items, ...second.items, ...third.items].map((e: any) => e.id);
    assert.equal(new Set(ids).size, 205);
    assert.equal(ids.at(-1), "m_0000");
    assert.equal((await call("GET", "/bridge-messages")).items[0].id, "m_new");
    await assert.rejects(call("GET", "/bridge-messages?before=invalid"), /400/);
  } finally { await d.stop(); }
});

