import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadAll, loadMyharnessConfig, validateText } from "../packages/shared/src/config.ts";
import { startDaemon } from "./support/daemon.ts";
import { makeHome, REPO, waitUntil } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

const homeWith = (line: string) => {
  const h = makeHome(mock, [{ id: "alpha" }, { id: "beta" }]);
  if (line) appendFileSync(join(h.home, "myharness.toml"), line + "\n");
  return h;
};
const messages = (home: string) => loadAll(home).problems.map((p) => p.message);

test("unset: no digit hotkeys and no problem", () => {
  const { home } = homeWith("");
  assert.deepEqual(loadMyharnessConfig(home).bot_hotkeys, {});
  assert.deepEqual(loadAll(home).problems, []);
});

test("a one-line inline table maps digit keys to bot ids", () => {
  const { home } = homeWith('bot_hotkeys = { 1 = "alpha", 2 = "beta", 9 = "alpha" }');
  assert.deepEqual(loadAll(home).problems, []);
  assert.deepEqual(loadMyharnessConfig(home).bot_hotkeys, { 1: "alpha", 2: "beta", 9: "alpha" });
  const { home: quoted } = homeWith('bot_hotkeys = { "3" = "beta" }');
  assert.deepEqual(loadMyharnessConfig(quoted).bot_hotkeys, { 3: "beta" }, "a quoted key is the same key");
});

test("a key outside 1-9 is a problem and is left out", () => {
  const { home } = homeWith('bot_hotkeys = { 0 = "alpha", 10 = "alpha", a = "alpha", 1 = "beta" }');
  assert.deepEqual(messages(home).sort(), [
    '"bot_hotkeys" key "0" must be a digit from 1 to 9',
    '"bot_hotkeys" key "10" must be a digit from 1 to 9',
    '"bot_hotkeys" key "a" must be a digit from 1 to 9',
  ]);
  assert.deepEqual(loadMyharnessConfig(home).bot_hotkeys, { 1: "beta" });
});

test("a non-string value is a problem and is left out", () => {
  const { home } = homeWith('bot_hotkeys = { 1 = 5, 2 = true, 3 = ["alpha"], 4 = "beta" }');
  assert.deepEqual(messages(home), [
    '"bot_hotkeys" value for "1" must be a bot id string',
    '"bot_hotkeys" value for "2" must be a bot id string',
    '"bot_hotkeys" value for "3" must be a bot id string',
  ]);
  assert.deepEqual(loadMyharnessConfig(home).bot_hotkeys, { 4: "beta" });
});

test("an unknown bot id is a problem on myharness.toml, found once the bots are loaded", () => {
  const { home } = homeWith('bot_hotkeys = { 1 = "alpha", 2 = "ghost" }');
  const problems = loadAll(home).problems;
  assert.deepEqual(problems.map((p) => p.message), ['"bot_hotkeys" key "2": no bot "ghost"']);
  assert.equal(problems[0].file, join(home, "myharness.toml"));
  const typed = validateText(home, "myharness.toml", readFileSync(join(home, "myharness.toml"), "utf8").replace("ghost", "beta"));
  assert.deepEqual(typed, []);
  assert.deepEqual(validateText(home, "myharness.toml", readFileSync(join(home, "myharness.toml"), "utf8")).map((p) => p.message), ['"bot_hotkeys" key "2": no bot "ghost"']);
});

test("something other than a table is a problem", () => {
  for (const value of ['"alpha"', "3", '["alpha"]']) {
    const { home } = homeWith(`bot_hotkeys = ${value}`);
    assert.deepEqual(messages(home), ['"bot_hotkeys" must be a table of digit keys to bot ids, like { 1 = "firstmate" }'], value);
    assert.deepEqual(loadMyharnessConfig(home).bot_hotkeys, {});
  }
});

test("myharness validate reports it and passes a good mapping", () => {
  const run = (home: string, env: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), "validate"], { env: { ...env, MYHARNESS_HOME: home }, encoding: "utf8" });
  const good = homeWith('bot_hotkeys = { 1 = "alpha" }');
  const ok = run(good.home, good.env);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const bad = homeWith('bot_hotkeys = { 1 = "ghost", 12 = "alpha", 2 = 3 }');
  const out = run(bad.home, bad.env);
  assert.equal(out.status, 1);
  assert.match(out.stdout, /myharness\.toml: "bot_hotkeys" key "1": no bot "ghost"/);
  assert.match(out.stdout, /myharness\.toml: "bot_hotkeys" key "12" must be a digit from 1 to 9/);
  assert.match(out.stdout, /myharness\.toml: "bot_hotkeys" value for "2" must be a bot id string/);
});

test("GET /bots carries the mapping, and an edit of myharness.toml reaches it without a restart", async () => {
  const { home, env } = homeWith('bot_hotkeys = { 1 = "beta" }');
  const { d, call } = await startDaemon(home, env);
  try {
    assert.deepEqual((await call("GET", "/bots")).hotkeys, { 1: "beta" });
    const text = readFileSync(join(home, "myharness.toml"), "utf8").replace('{ 1 = "beta" }', '{ 1 = "alpha", 2 = "beta" }');
    await call("PUT", "/files/myharness.toml", text);
    await waitUntil(async () => JSON.stringify((await call("GET", "/bots")).hotkeys) === JSON.stringify({ 1: "alpha", 2: "beta" }), 10000, 100);
    writeFileSync(join(home, "myharness.toml"), text.replace(/bot_hotkeys.*\n/, ""));
    await waitUntil(async () => Object.keys((await call("GET", "/bots")).hotkeys).length === 0, 10000, 100);
  } finally {
    await d.stop();
  }
});
