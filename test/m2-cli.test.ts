import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Bridges } from "../packages/daemon/src/bridges.ts";
import { join } from "node:path";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO } from "./support/fixture.ts";
import { startDaemon } from "./support/daemon.ts";

const run = promisify(execFile);
const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

test("myharness say, sessions, new, fork, bots", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call } = await startDaemon(home, env);
  const myharness = (...args: string[]) => run("node", [join(REPO, "packages/cli/bin/myharness.ts"), ...args], { env: { ...env, MYHARNESS_HOME: home } });
  try {
    const said = await myharness("say", "solo", "hello", "from", "the", "terminal");
    assert.equal(said.stdout.trim(), "echo: hello from the terminal");

    const created = (await myharness("new", "solo", "--folder", "Notes", "--title", "Scratch")).stdout.trim();
    assert.match(created, /^[0-9a-f-]{36}$/);
    const noWait = await myharness("say", "solo", "--session", created, "--no-wait", "no wait");
    assert.equal(noWait.stdout, created + "\n");
    await myharness("say", "solo", "--session", created, "in scratch");

    const listing = (await myharness("sessions", "solo")).stdout;
    assert.match(listing, /hello from the terminal/);
    assert.doesNotMatch(listing, /\[main/);
    assert.match(listing, /Notes\s+Scratch/);

    const view = await call("GET", `/sessions/solo/${created}`);
    const lastReply = view.messages.filter((m: any) => m.role === "assistant").at(-1).entry;
    const forked = (await myharness("fork", "solo", created, "--at", lastReply)).stdout.trim().split("\n")[0];
    assert.match(forked, /^[0-9a-f-]{36}$/);
    assert.match((await myharness("sessions", "solo")).stdout, /Scratch \(fork\).*\[fork\]/);

    assert.match((await myharness("bots")).stdout, /^solo\s+Solo/m);
  } finally {
    await d.stop();
  }
});

test("connect retries preserve link metadata; explicit notes update only the note", async () => {
  const { home, env } = makeHome(mock, [{ id: "a" }, { id: "b" }]);
  const bridges = new Bridges(home);
  const original = bridges.connect("a", "b", "a", "first-message", "keep this reason");
  const file = join(bridges.dir("a", "b"), "link.toml");
  const { d, call } = await startDaemon(home, env);
  const myharness = (...args: string[]) => run(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), ...args], { env });
  try {
    const bytes = readFileSync(file, "utf8");
    const mtime = statSync(file).mtimeMs;
    const head = () => execFileSync("git", ["-C", home, "rev-parse", "HEAD"], { encoding: "utf8" });
    const before = head();
    assert.equal((await myharness("connect", "a", "b")).stdout, "Already connected a and b; note unchanged.\n");
    assert.deepEqual(bridges.link("a", "b"), original);
    assert.equal(readFileSync(file, "utf8"), bytes);
    assert.equal(statSync(file).mtimeMs, mtime);
    assert.equal(head(), before, "no history commit for no-op");
    await myharness("connect", "b", "a", "--note", "new reason");
    assert.deepEqual(bridges.link("a", "b"), { ...original, note: "new reason" });
    await myharness("connect", "a", "b", "--note=");
    assert.deepEqual(bridges.link("a", "b"), { ...original, note: "" });
    const cleared = statSync(file).mtimeMs;
    await myharness("connect", "a", "b", "--note=");
    assert.equal(statSync(file).mtimeMs, cleared);
  } finally { await d.stop(); }
});


test("waiting say reports model failure for default and explicit sessions", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, call } = await startDaemon(home, env);
  const myharness = (...args: string[]) => run(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), ...args], { env, timeout: 20000 });
  try {
    const explicit = (await myharness("new", "solo", "--title", "Explicit failure")).stdout.trim();
    const failures = [];
    for (const sessionArgs of [[], ["--session", explicit]]) {
      try {
        await myharness("say", "solo", ...sessionArgs, "MOCK_FAIL");
        failures.push({ code: 0, stderr: "" });
      } catch (e) {
        const err = e as { code: number; stderr: string };
        failures.push({ code: err.code, stderr: err.stderr });
      }
    }
    for (const failure of failures) {
      assert.equal(failure.code, 1);
      assert.match(failure.stderr, /^myharness: 400: .*mock failure: the model refused this request/m);
    }
  } finally { await d.stop(); }
});
