import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { schemas } from "../packages/cli/src/contracts.ts";
import { assemblePrompt } from "../packages/shared/src/prompt.ts";
import { markSvg } from "../packages/shared/src/mark.ts";
import { ownerTokenPath } from "../packages/shared/src/owner-token.ts";
import { addBot, REPO } from "./support/fixture.ts";
const exec = promisify(execFile);
const cli = join(REPO, "packages/cli/bin/myharness.ts");
const guard = join(REPO, "test/support/no-side-effects.ts");
const golden = (name: string) => readFileSync(join(REPO, "test/golden", name), "utf8");
async function run(home: string, args: string[], guarded = false) {
  const opts = { env: { ...process.env, MYHARNESS_HOME: home, HOME: home, TZ: "UTC" }, timeout: 6000 };
  try {
    const out = await exec(process.execPath, [...(guarded ? ["--import", guard] : []), cli, ...args], opts);
    return { ...out, code: 0 };
  } catch (e) { const err = e as any; return { stdout: err.stdout, stderr: err.stderr, code: err.code }; }
}
const TOKEN = "t".repeat(43);
async function fixture(body: (home: string, calls: string[], respond: (f: (path: string, body: any) => unknown) => void) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "myharness-contract-"));
  const calls: string[] = [];
  let response = (_path: string, _body: any): unknown => ({});
  const server = createServer(async (req, res) => {
    calls.push(`${req.method} ${req.url}`);
    let text = ""; for await (const c of req) text += c;
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.statusCode = 401; return void res.end(JSON.stringify({ error: "unauthorized" })); }
    const result = response(req.url!, text ? JSON.parse(text) : undefined);
    if ((result as any)?.error) res.statusCode = 404;
    res.end(JSON.stringify(result));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  mkdirSync(join(home, "log"));
  mkdirSync(join(home, "secrets"), { mode: 0o700 });
  writeFileSync(ownerTokenPath(home), TOKEN + "\n", { mode: 0o600 });
  writeFileSync(join(home, "log/daemon.json"), JSON.stringify({ url: `http://127.0.0.1:${(server.address() as any).port}` }));
  try { await body(home, calls, (f) => { response = f; }); }
  finally { await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
}
const valid: Record<string, string[]> = {
  bot: [], routine: [], "bot new": ["test"], prompt: ["test"], mark: ["test"], pi: ["test"], new: ["test"],
  sessions: ["test"], say: ["test", "hello"], fork: ["test", "abc", "--at", "entry"], connect: ["a", "b"], disconnect: ["a", "b"],
  "routine run": ["test/daily"],
};

test("table-driven contract: all help and malformed inputs are offline and attempt no side effects", async () => {
  await fixture(async (home, calls) => {
    for (const [name, schema] of Object.entries(schemas)) {
      const prefix = name.split(" ");
      const base = [...prefix, ...(valid[name] ?? [])];
      for (const argv of [[...prefix, "--help"], [...base, "--help"]]) {
        const r = await run(home, argv, true);
        assert.equal(r.code, 0, `${argv}: ${r.stderr}`);
        assert.match(r.stdout, new RegExp(`^usage: myharness ${name}`));
        assert.equal(r.stderr, "");
      }
      const invalid = [[...base, "--typo"], [...base, "--toString", "ignored"], [...base, "--constructor=ignored"], [...base, "--help=false"], [...base, "-x"]];
      if (schema.max !== Infinity) invalid.push([...base, ...Array(schema.max + 1).fill("extra")]);
      if (schema.min) invalid.push(prefix);
      for (const [flag, declaration] of Object.entries(schema.flags)) {
        if (declaration.type !== "boolean") invalid.push([...base, `--${flag}`]);
        if (declaration.type === "number") invalid.push([...base, `--${flag}`, "NaN"], [...base, `--${flag}`, "Infinity"], [...base, `--${flag}=false`], [...base, `--${flag}=`]);
        if (declaration.type === "boolean") invalid.push([...base, `--${flag}=false`], [...base, `--${flag}=true`]);
      }
      for (const argv of invalid) {
        const r = await run(home, argv, true);
        assert.equal(r.code, 2, `${argv}: ${r.stderr}`);
        assert.match(r.stderr, /^error: /);
        assert.match(r.stderr, /usage: myharness|help: valid flags:/);
        assert.doesNotMatch(r.stderr, /FORBIDDEN SIDE EFFECT/);
        assert.equal(r.stdout, "", String(argv));
      }
    }
    for (const args of [["fork", "test", "s"], ["fork", "test", "s", "--at="], ["fork", "test", "s", "--before="], ["fork", "test", "s", "--at", ""], ["fork", "test", "s", "--before", ""], ["fork", "test", "s", "--before", "   "], ["fork", "test", "s", "--at", "x", "--before", "y"], ["daemon", "--port", "65536"], ["daemon", "--port", "1.5"], ["tidy", "--days", "0"], ["mark", "test", "--size", "-1"], ["activity", "--since", "yesterday"], ["routine", "run", "test/daily/extra"], ["bot", "new", "../escape"]]) {
      const r = await run(home, args, true);
      assert.equal(r.code, 2, `${args}: ${r.stderr}`);
      assert.doesNotMatch(r.stderr, /FORBIDDEN SIDE EFFECT/);
    }
    assert.deepEqual(calls, [], "not even daemon health/discovery may contact the API");
    assert.equal((await run(home, ["activity", "--help"], true)).stdout, golden("activity-help.txt"));
    assert.equal((await run(home, ["--help"], true)).stdout, golden("top-help.txt"));
  });
});

test("daemon absence is runtime exit 1; help succeeds without a daemon file", async () => {
  const home = mkdtempSync(join(tmpdir(), "myharness-offline-"));
  try {
    const out = await run(home, ["bots"], true);
    assert.equal(out.code, 1); assert.match(out.stderr, /daemon is not running/);
    for (const name of Object.keys(schemas)) assert.equal((await run(home, [...name.split(" "), "--help"], true)).code, 0, name);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("golden wire outputs: bare UUIDs, literal/variadic say text, session column order and scoped empties", async () => {
  await fixture(async (home, _calls, respond) => {
    const id = "01234567-89ab-4cde-8f01-234567890abc";
    let received: any;
    const session = { id, created: "2026-10-02T12:00:00Z", folder: "Work", title: "Task", origin: "bot", unread: true };
    respond((path, body) => {
      if (body) received = body;
      if (path === "/bots") return { bots: [{ id: "test", name: "Test", roster: [], live: [{ session: id, running: true }], unread: 0, problems: [] }], teams: [], problems: [] };
      if (path === "/bots/test/sessions") return body ? { id } : { sessions: [session] };
      if (path.endsWith("/fork")) return { session: { id } };
      if (path.endsWith("/say")) return { session: id };
      if (path === "/bots/test") return {};
      if (path === "/bots/missing" || path === "/bots/missing/sessions") return { error: 'no bot "missing"' };
      return [];
    });
    assert.equal((await run(home, ["new", "test"])).stdout, id + "\n");
    assert.equal((await run(home, ["fork", "test", "s", "--at", "entry"])).stdout, id + "\n");
    assert.equal((await run(home, ["say", "test", "--no-wait", "--", "--help", "literal", "text"])).stdout, id + "\n");
    assert.deepEqual(received, { text: "--help literal text" });
    assert.equal((await run(home, ["say", "test", "--no-wait", "hello", "there"])).stdout, id + "\n");
    assert.deepEqual(received, { text: "hello there" });
    assert.equal((await run(home, ["sessions", "test"])).stdout, "01234567  2026-10-02 12:00  Work         Task  [running,unread,bot]\n");
    assert.equal((await run(home, ["sessions", "test", "--folder", "nope"])).stdout, 'count: 0 sessions (bot test, folder "nope", archived excluded)\n');
    assert.equal((await run(home, ["sessions", "test", "--folder=nope", "--all"])).stdout, 'count: 0 sessions (bot test, folder "nope", archived included)\n');
    for (const command of ["bridges", "routines"]) {
      assert.equal((await run(home, [command, "test"])).stdout, `count: 0 ${command} (bot test)\n`);
      assert.equal((await run(home, [command])).stdout, `count: 0 ${command} (all bots)\n`);
    }
    for (const command of ["sessions", "bridges", "routines"]) {
      const out = await run(home, [command, "missing"]);
      assert.equal(out.code, 1); assert.match(out.stderr, /no bot "missing"/); assert.equal(out.stdout, "");
    }
    respond(() => ({ bots: [], problems: [{ file: "myharness.toml", message: "bad setting" }] }));
    assert.equal((await run(home, ["bots"])).stdout, "count: 0 bots\nproblem: myharness.toml: bad setting\n");
  });
});

test("prompt and SVG retain exact bytes", async () => {
  const home = mkdtempSync(join(tmpdir(), "myharness-exact-"));
  try {
    addBot(home, { id: "test", system: "Exact prompt.\n", model: "mock/mock-1" });
    assert.equal((await run(home, ["prompt", "test"])).stdout, assemblePrompt(home, "test") + "\n");
    assert.equal((await run(home, ["mark", "test"])).stdout, markSvg("test", { theme: "dark", size: 128 }));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("inline status suffixes preserve leading bot/session columns and live flags", async () => {
  await fixture(async (home, calls, respond) => {
    const states = [
      { kind: "attention", detail: "Last run failed (engine exited 1)" },
      { kind: "waiting", detail: "Waiting on teammate" },
      { kind: "attention", detail: "Asked you: Shall I ship?" },
      { kind: "working" }, { kind: "idle" }, { kind: "unread" },
    ];
    const sessions = states.map((state, i) => ({
      id: `0000000${i}-1234-5678-9012-345678901234`, created: "2026-10-02T12:00:00Z",
      title: `Task ${i}`, folder: "Work", origin: "bot", unread: false, state,
    }));
    const bots = states.map((state, i) => ({
      id: `bot${i}`, name: `Bot ${i}`, live: [{ session: sessions[i].id, running: i === 3 }],
      roster: ["crew"], unread: 2, problems: [], state: { ...state, count: i === 0 ? 2 : 1 },
    }));
    respond((path) => path === "/bots" ? { bots, teams: [], problems: [] } : { sessions });
    const list = await run(home, ["sessions", "bot0"]);
    assert.equal(list.stdout, [
      "00000000  2026-10-02 12:00  Work         Task 0  [live,bot]  [failed]",
      "00000001  2026-10-02 12:00  Work         Task 1  [bot]  [waiting]",
      "00000002  2026-10-02 12:00  Work         Task 2  [bot]  [attention]",
      "00000003  2026-10-02 12:00  Work         Task 3  [bot]",
      "00000004  2026-10-02 12:00  Work         Task 4  [bot]",
      "00000005  2026-10-02 12:00  Work         Task 5  [bot]",
    ].join("\n") + "\n");
    const botList = await run(home, ["bots"]);
    const suffixes = [" · 2 attention, failed", " · 1 waiting", " · 1 attention", "", "", ""];
    assert.equal(botList.stdout, bots.map((b, i) => `${b.id.padEnd(16)} ${b.name} · leads crew · 1 live${i === 3 ? ", running" : ""} · 2 unread${suffixes[i]}`).join("\n") + "\n");
    assert.deepEqual(calls, ["GET /health", "GET /bots/bot0/sessions", "GET /health", "GET /bots", "GET /health", "GET /bots"], "status adds no requests");
  });
});
