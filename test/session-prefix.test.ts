import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO } from "./support/fixture.ts";
import { settled, startDaemon } from "./support/daemon.ts";

const exec = promisify(execFile);
const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

test("ambiguous session prefix explains the collision; every displayed id resolves even with hidden siblings", async () => {
  const { home, env, root } = makeHome(mock, [{ id: "dev" }]);
  const store = new SessionStore(home, "dev");
  const ids = ["01a1366a-0000-7000-8000-000000000001", "01a1366a-0000-7000-8000-000000000002", "01a1366a-0000-7000-8000-000000000003", "abcd1234-0000-4000-8000-000000000001"];
  for (const [i, id] of ids.entries()) store.create({ id, title: "Same title (fork)", origin: "fork", folder: i === 1 ? "Hidden" : "Work" });
  store.update(ids[2], { archived: true });
  const { d, call } = await startDaemon(home, env);
  const cli = async (...args: string[]) => {
    try {
      const out = await exec(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), ...args], {
        cwd: REPO, env: { ...env, HOME: join(root, "user") }, timeout: 15000,
      });
      return { ...out, code: 0 };
    } catch (e) { const err = e as any; return { stdout: err.stdout as string, stderr: err.stderr as string, code: err.code }; }
  };
  try {
    const ambiguous = await cli("say", "dev", "--session", "01a1366a", "--no-wait", "must not send");
    assert.equal(ambiguous.code, 1);
    assert.match(ambiguous.stderr, /ambiguous session prefix "01a1366a".*matches 3 sessions.*dev/);
    assert.match(ambiguous.stderr, /longer.*id.*myharness sessions dev --all/);
    assert.doesNotMatch(ambiguous.stderr, /no session/);
    await assert.rejects(call("GET", "/sessions/dev/01a1366a"), /400.*ambiguous session prefix/);
    assert.equal(store.list().length, 4, "ambiguity must not create a session");
    assert.ok(store.list().every((s) => s.file === null), "ambiguity must not launch a turn");
    const missing = await cli("say", "dev", "--session", "not-an-id", "--no-wait", "no send");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no session "not-an-id" for dev/);

    for (const args of [[], ["--folder", "Work"], ["--all"]]) {
      const list = await cli("sessions", "dev", ...args);
      assert.equal(list.code, 0, list.stderr);
      const refs = list.stdout.trim().split("\n").map((row) => row.split(/\s+/)[0]);
      assert.equal(new Set(refs).size, refs.length);
      for (const ref of refs) {
        const hits = ids.filter((id) => id.startsWith(ref));
        assert.equal(hits.length, 1, `displayed ${ref} is unique across hidden and visible sessions`);
        assert.equal((await call("GET", `/sessions/dev/${ref}`)).session.id, hits[0]);
        if (hits[0] === ids[3]) assert.equal(ref, "abcd1234", "uncontested prefixes remain eight characters");
      }
    }
    const list = await cli("sessions", "dev", "--folder", "Work");
    const ref = list.stdout.split("\n").find((row) => row.startsWith("01a1366a"))!.split(/\s+/)[0];
    const send = await cli("say", "dev", "--session", ref, "--no-wait", "only selected fork");
    assert.equal(send.code, 0, send.stderr);
    assert.equal(send.stdout.trim(), ids[0]);
    const view = await settled(call, "dev", ids[0], 1);
    assert.ok(view.messages.some((m: any) => m.text === "echo: only selected fork"));
    assert.equal(store.get(ids[1])!.file, null, "sibling untouched");
    assert.equal(store.get(ids[2])!.file, null, "archived sibling untouched");
    assert.equal((await call("GET", `/sessions/dev/${ids[0]}`)).session.id, ids[0], "full ids still resolve");
  } finally { await d.stop(); }
});
