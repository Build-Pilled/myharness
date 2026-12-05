import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installMessaging } from "../packages/pi-extension/src/messaging.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Pi mailbox retries transport loss at registration but stops on an explicit refusal", async () => {
  const home = mkdtempSync(join(tmpdir(), "myharness-mailbox-"));
  const before = { api: process.env.MYHARNESS_API, token: process.env.MYHARNESS_TOKEN, fetch: globalThis.fetch };
  const handlers = new Map<string, (...args: any[]) => any>();
  let registrations = 0, reads = 0, refuse = false;
  const notices: string[] = [];
  const log = console.error;
  process.env.MYHARNESS_API = "http://127.0.0.1:1";
  process.env.MYHARNESS_TOKEN = "isolated-test-token";
  console.error = (...args) => { notices.push(args.join(" ")); };
  globalThis.fetch = (async (input: any) => {
    const path = new URL(String(input)).pathname;
    if (path === "/attach") {
      registrations++;
      if (registrations === 1) throw new TypeError("fetch failed");
      return new Response(JSON.stringify(refuse ? { error: "ownership refused" } : {}), { status: refuse ? 409 : 200 });
    }
    if (path === "/mailbox") {
      reads++;
      refuse = true;
      return new Response(JSON.stringify({ error: "not attached" }), { status: 409 });
    }
    return new Response("{}");
  }) as typeof fetch;
  try {
    installMessaging({ on: (name: string, fn: any) => handlers.set(name, fn), getActiveTools: () => [] }, {
      home, botId: "plain", getState: () => ({ teams: [] }),
    });
    handlers.get("session_start")!({}, { mode: "interactive" });
    const until = Date.now() + 6000;
    while (!reads && Date.now() < until) await pause(50);
    assert.ok(reads > 0, "a transient registration fetch failure must not permanently end mailbox listening");
    await pause(2200);
    assert.equal(registrations, 3, "explicit refused re-registration must not retry");
    assert.equal(reads, 1);
    assert.ok(notices.some((s) => s.includes("ownership refused")), "refusal stays visible");
  } finally {
    await handlers.get("session_shutdown")?.();
    globalThis.fetch = before.fetch; console.error = log;
    for (const [key, value] of [["MYHARNESS_API", before.api], ["MYHARNESS_TOKEN", before.token]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
    rmSync(home, { recursive: true, force: true });
  }
});
