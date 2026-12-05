import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { log } from "../packages/shared/src/git.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

test("a Claude Code process that ignores SIGTERM does not keep the daemon from stopping", { timeout: 40000 }, async () => {
  const stub = join(mkdtempSync(join(tmpdir(), "myharness-stubborn-")), "claude");
  writeFileSync(stub, "#!/bin/sh\ntrap '' TERM\nexec sleep 600\n");
  chmodSync(stub, 0o755);
  const { home, env } = makeHome(mock, [{ id: "cc", model: "claude-code/claude-sonnet-5-5" }], { claude: stub });
  const { d, call } = await startDaemon(home, env);
  try {
    await call("POST", "/sessions/cc/latest/say", { text: "hello" });
    await waitUntil(async () => (await call("GET", "/bots")).bots.find((b: any) => b.id === "cc").live.length === 1);
    const t0 = Date.now();
    await d.stop();
    const took = Date.now() - t0;
    assert.ok(took < 15000, `stopped in ${took} ms`);
  } finally {
    await d.stop();
  }
});

test("History commits again after a git was killed and left index.lock behind", { timeout: 40000 }, async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const lock = join(home, ".git", "index.lock");
  writeFileSync(lock, "");
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(lock, longAgo, longAgo);
  const { d } = await startDaemon(home, env);
  try {
    writeFileSync(join(home, "notes.md"), "written while the lock was stale\n");
    await waitUntil(() => log(home, 5).some((c) => c.files.includes("notes.md")), 15000, 100);
  } finally {
    await d.stop();
  }
});
