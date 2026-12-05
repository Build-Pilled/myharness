import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { startDaemon } from "./support/daemon.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

const git = (home: string, ...args: string[]) => execFileSync("git", ["-C", home, ...args], { encoding: "utf8" });
const put = (home: string, rel: string, text = rel) => { mkdirSync(dirname(join(home, rel)), { recursive: true }); writeFileSync(join(home, rel), text); };

async function touched(url: string, token: string, paths: string[]) {
  const r = await fetch(`${url}/touched`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ paths }) });
  return { status: r.status, body: await r.json() as { commit?: string | null; error?: string } };
}

test("/touched commits the normal files of a batch that also names ignored ones (skills/secrets, log, bin, companion), and says nothing is wrong", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, url } = await startDaemon(home, env);
  try {
    const sid = new SessionStore(home, "solo").create({ title: "t", origin: "person" }).id;
    const token = d.procs.issueToken("solo", sid);
    const ignored = ["bots/solo/skills/secrets/b.md", "bots/solo/log/x.md", "bots/solo/bin/run.sh", "bots/solo/companion/c.md"];
    const normal = ["bots/solo/skills/a.md", "bots/solo/notes.md"];
    for (const p of [...ignored, ...normal]) put(home, p);
    const r = await touched(url, token, [...ignored.slice(0, 2), "bots/solo/gone.tmp.md", ...normal, ...ignored.slice(2)]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.commit ?? "", /^[0-9a-f]{40}$/, "the normal files were committed");
    assert.deepEqual(git(home, "show", "--name-only", "--format=", "HEAD").trim().split("\n").sort(), [...normal].sort());
    assert.match(git(home, "log", "-1", "--format=%an"), /^bot:solo/);
    for (const p of ignored) assert.equal(git(home, "ls-files", p), "", `${p} stays out of git`);

    const none = await touched(url, token, ignored);
    assert.deepEqual([none.status, none.body.commit], [200, null]);

    rmSync(join(home, normal[0]));
    const del = await touched(url, token, [ignored[0], normal[0]]);
    assert.match(del.body.commit ?? "", /^[0-9a-f]{40}$/);
    assert.equal(git(home, "ls-files", normal[0]), "");
  } finally { await d.stop(); }
});

test("a git failure reaches the caller and the daemon log: /touched, the files API and the sweep", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, url, call } = await startDaemon(home, env);
  const logged: string[] = [];
  d.history.onError = (what, err) => logged.push(`${what}: ${(err as Error).message}`);
  try {
    const sid = new SessionStore(home, "solo").create({ title: "t", origin: "person" }).id;
    const token = d.procs.issueToken("solo", sid);
    const lock = join(home, ".git", "index.lock");
    writeFileSync(lock, "");
    put(home, "bots/solo/notes.md");

    const r = await touched(url, token, ["bots/solo/notes.md"]);
    assert.equal(r.status, 500);
    assert.match(r.body.error ?? "", /git add .*index\.lock/s, "git's own words");
    assert.match(logged.join("\n"), /solo · t: bots\/solo\/notes\.md: git add .*index\.lock/s);

    await assert.rejects(call("PUT", "/files/bots/solo/other.md", "x"), /500.*index\.lock/s);

    logged.length = 0;
    put(home, "bots/solo/external.md");
    await waitUntil(() => logged.some((l) => l.startsWith("external changes were not committed")), 10000);
    assert.match(logged.join("\n"), /index\.lock/);

    rmSync(lock);
    const ok = await touched(url, token, ["bots/solo/notes.md"]);
    assert.equal(ok.status, 200);
    assert.match(ok.body.commit ?? "", /^[0-9a-f]{40}$/, "once git is free the files are committed");
  } finally { await d.stop(); }
});
