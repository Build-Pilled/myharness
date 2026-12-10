import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { Daemon } from "../packages/daemon/src/daemon.ts";
import { commitAll } from "../packages/shared/src/git.ts";
import { GITIGNORE } from "../packages/shared/src/home.ts";
import { ownerTokenPath } from "../packages/shared/src/owner-token.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO } from "./support/fixture.ts";
import { ownerAuth, startDaemon } from "./support/daemon.ts";

const run = promisify(execFile);
const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

const cli = join(REPO, "packages/cli/bin/myharness.ts");
const tokenOf = (home: string) => readFileSync(ownerTokenPath(home), "utf8").trim();
const modeOf = (path: string) => statSync(path).mode & 0o777;
async function raw(url: string, method: string, path: string, headers: Record<string, string> = {}, body?: string) {
  const r = await fetch(url + path, { method, headers, body });
  return { status: r.status, text: await r.text() };
}

test("the daemon makes the token before it listens: 0600 in a 0700 folder, ignored by git, 256 bits, kept across restarts", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  writeFileSync(join(home, ".gitignore"), GITIGNORE.replace("secrets/\n", ""));
  assert.equal(existsSync(join(home, "secrets")), false);
  let { d } = await startDaemon(home, env);
  try {
    const file = ownerTokenPath(home);
    assert.equal(modeOf(file), 0o600);
    assert.equal(modeOf(join(home, "secrets")), 0o700);
    const token = tokenOf(home);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.match(readFileSync(join(home, ".gitignore"), "utf8"), /^secrets\/$/m);
    assert.equal(execFileSync("git", ["-C", home, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }).includes("secrets"), false, "git does not even see it");
    commitAll(home, { kind: "user" }, "sweep");
    assert.equal(execFileSync("git", ["-C", home, "ls-files", "secrets"], { encoding: "utf8" }), "");
    assert.equal(readdirSync(join(home, "secrets")).join(), "owner-token", "no temporary file is left behind");

    await d.stop();
    ({ d } = await startDaemon(home, env));
    assert.equal(tokenOf(home), token, "a restart keeps the token: rotation is deleting the file");
  } finally { await d.stop(); }
});

test("every request without the owner token gets 401, whatever the method, path or place the token is put", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, url, call } = await startDaemon(home, env);
  try {
    const token = tokenOf(home);
    const { id: sid } = await call("POST", "/bots/solo/sessions");
    const wrong = "w".repeat(43);
    const routes: Array<[string, string, string?]> = [
      ["GET", "/health"], ["GET", "/"], ["GET", "/app.js"], ["GET", "/bots"], ["GET", "/events"], ["GET", `/sessions/solo/${sid}/events`],
      ["GET", "/files/myharness.toml"], ["PUT", "/files/notes.txt", "x"], ["DELETE", "/files/notes.txt"], ["GET", "/list/skills"], ["POST", "/bots/solo/sessions", "{}"],
      ["POST", `/sessions/solo/${sid}/token`], ["POST", `/sessions/solo/${sid}/say`, "{}"], ["GET", "/companion"], ["POST", "/app-outbox", "{}"], ["GET", "/no/such/route"],
      ["OPTIONS", "/bots"], ["GET", "/messages"], ["POST", "/touched", "{}"], ["GET", "/mailbox"], ["GET", "/reachable"],
    ];
    for (const [method, path, body] of routes) {
      const attempts: Array<[string, Record<string, string>, string]> = [
        ["no credential", {}, path],
        ["a wrong token", { authorization: `Bearer ${wrong}` }, path],
        ["the owner token as Basic", { authorization: `Basic ${token}` }, path],
        ["the owner token bare", { authorization: token }, path],
        ["the owner token in the query", {}, `${path}${path.includes("?") ? "&" : "?"}token=${token}`],
        ["the owner token in a cookie", { cookie: `token=${token}; owner-token=${token}` }, path],
        ["the owner token in a header of another name", { "x-myharness-token": token, "x-api-key": token }, path],
      ];
      for (const [what, headers, p] of attempts) {
        const r = await raw(url, method, p, body ? { ...headers, "content-type": "application/json" } : headers, body);
        assert.equal(r.status, 401, `${method} ${path} with ${what}: ${r.status} ${r.text.slice(0, 80)}`);
        assert.ok(!r.text.includes(token) && !r.text.includes(wrong), "the 401 body never echoes a token");
      }
    }
    assert.equal((await raw(url, "GET", "/health", ownerAuth(home))).status, 200);
    assert.match((await raw(url, "GET", "/", ownerAuth(home))).text, /app is not built|<html/i);
    assert.deepEqual(JSON.parse((await raw(url, "GET", "/bots", ownerAuth(home))).text).bots.map((b: any) => b.id), ["solo"]);
    const ac = new AbortController();
    try { assert.equal((await fetch(`${url}/events`, { headers: ownerAuth(home), signal: ac.signal })).status, 200, "SSE takes the header"); } finally { ac.abort(); }
    assert.equal((await raw(url, "GET", "/bots", { authorization: `bearer   ${token}` })).status, 200, "the scheme is case-insensitive, as the bot routes' always was");
  } finally { await d.stop(); }
});

test("the two credentials never stand in for each other: bot routes take a session token, all others the owner token", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, url } = await startDaemon(home, env);
  try {
    const sid = new SessionStore(home, "solo").create({ title: "t", origin: "person" }).id;
    const session = { authorization: `Bearer ${d.procs.issueToken("solo", sid)}` };
    assert.equal((await raw(url, "GET", "/reachable", session)).status, 200, "a session token reaches a bot route");
    assert.equal((await raw(url, "GET", "/reachable", ownerAuth(home))).status, 401, "the owner token does not");
    assert.equal((await raw(url, "GET", "/reachable")).status, 401);
    for (const [method, path] of [["GET", "/bots"], ["GET", "/health"], ["GET", "/"], ["POST", `/sessions/solo/${sid}/token`], ["GET", `/files/bots/solo/bot.toml`]]) {
      assert.equal((await raw(url, method, path, session)).status, 401, `a session token on ${method} ${path}`);
    }
    assert.equal((await raw(url, "POST", `/sessions/solo/${sid}/token`, ownerAuth(home))).status, 200, "only the owner token hands out session tokens");
  } finally { await d.stop(); }
});

test("the files API cannot read, write, delete or list secrets/, in any letter case", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, url } = await startDaemon(home, env);
  try {
    const before = readFileSync(ownerTokenPath(home), "utf8");
    for (const dir of ["secrets", "Secrets", "SECRETS"]) {
      for (const [method, path] of [["GET", `/files/${dir}/owner-token`], ["PUT", `/files/${dir}/owner-token`], ["DELETE", `/files/${dir}/owner-token`], ["PUT", `/files/${dir}/other`], ["DELETE", `/files/${dir}`], ["GET", `/list/${dir}`]]) {
        const r = await raw(url, method, path, ownerAuth(home), method === "PUT" ? "x" : undefined);
        assert.equal(r.status, 400, `${method} ${path}: ${r.status} ${r.text}`);
        assert.match(r.text, /belongs to the daemon/);
        assert.ok(!r.text.includes(before.trim()));
      }
    }
    assert.equal(readFileSync(ownerTokenPath(home), "utf8"), before);
    assert.equal(existsSync(join(home, "secrets", "other")), false);
  } finally { await d.stop(); }
});

test("the files API refuses every daemon-owned path in any letter case, and .git", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, url } = await startDaemon(home, env);
  try {
    const owned = ["log/myharnessd.log", "log/daemon.json", "companion/devices.json", "bin/Myharness Tidy.sh", "bots/solo/sessions/x.json", "bridges/a--b/log.jsonl", "secrets/owner-token", ".git/config"];
    for (const path of owned) {
      for (const variant of [path, path.toUpperCase(), path.replace(/^./, (c) => c.toUpperCase()), path.replace(/\/(.)/, (_m, c) => "/" + c.toUpperCase())]) {
        for (const method of ["GET", "PUT", "DELETE"]) {
          const r = await raw(url, method, `/files/${variant.split("/").map(encodeURIComponent).join("/")}`, ownerAuth(home), method === "PUT" ? "x" : undefined);
          assert.equal(r.status, 400, `${method} /files/${variant}: ${r.status} ${r.text.slice(0, 80)}`);
        }
      }
    }
    for (const long of ["\u017fecrets/owner-token", "bots/solo/\u017fessions/x.json", "bridge\u017f/a--b/log.jsonl"]) {
      for (const method of ["GET", "PUT", "DELETE"]) {
        const r = await raw(url, method, `/files/${long.split("/").map(encodeURIComponent).join("/")}`, ownerAuth(home), method === "PUT" ? "x" : undefined);
        assert.equal(r.status, 400, `${method} /files/${long}: ${r.status} ${r.text.slice(0, 80)}`);
      }
    }
    mkdirSync(join(home, "notes"), { recursive: true });
    symlinkSync(join(home, "secrets"), join(home, "notes", "link"));
    mkdirSync(join(home, "companion"), { recursive: true });
    symlinkSync(join(home, "companion"), join(home, "notes", "other"));
    for (const method of ["GET", "PUT", "DELETE"]) {
      assert.equal((await raw(url, method, "/files/notes/link/owner-token", ownerAuth(home), method === "PUT" ? "x" : undefined)).status, 400, `${method} through a symlink to secrets/`);
      assert.equal((await raw(url, method, "/files/notes/other/devices.json", ownerAuth(home), method === "PUT" ? "x" : undefined)).status, 400, `${method} through a symlink to companion/ (a file that does not exist yet)`);
    }
    for (const dir of ["companion", "COMPANION", "secrets", "Secrets"]) assert.equal((await raw(url, "GET", `/list/${dir}`, ownerAuth(home))).status, 400, `/list/${dir}`);
    assert.equal((await raw(url, "PUT", "/files/notes/ok.md", ownerAuth(home), "fine")).status, 200, "a path of the person's still writes");
  } finally { await d.stop(); }
});

test("a token file that is not exactly right stops the daemon from starting, and nothing is repaired", async () => {
  const good = "g".repeat(43);
  const cases: Array<[string, (file: string, home: string) => void, RegExp]> = [
    ["mode 0644", (f) => { writeFileSync(f, good + "\n", { mode: 0o644 }); chmodSync(f, 0o644); }, /mode 644.*chmod 600/],
    ["mode 0640", (f) => { writeFileSync(f, good + "\n"); chmodSync(f, 0o640); }, /mode 640/],
    ["mode 0700", (f) => { writeFileSync(f, good + "\n"); chmodSync(f, 0o700); }, /mode 700/],
    ["empty", (f) => writeFileSync(f, "", { mode: 0o600 }), /is empty/],
    ["not a token", (f) => writeFileSync(f, "hello there\n", { mode: 0o600 }), /not a valid token/],
    ["too short", (f) => writeFileSync(f, "abc\n", { mode: 0o600 }), /not a valid token/],
    ["two lines", (f) => writeFileSync(f, good + "\n" + good + "\n", { mode: 0o600 }), /not a valid token/],
    ["a symlink to a good token", (f, home) => { writeFileSync(join(home, "elsewhere"), good + "\n", { mode: 0o600 }); symlinkSync(join(home, "elsewhere"), f); }, /not a regular file/],
    ["a directory", (f) => mkdirSync(f), /not a regular file/],
  ];
  for (const [name, make, message] of cases) {
    const { home } = makeHome(mock, [{ id: "solo" }]);
    mkdirSync(join(home, "secrets"), { mode: 0o700 });
    const file = ownerTokenPath(home);
    make(file, home);
    const lstat = () => { const s = statSync(file, { throwIfNoEntry: false }); return s && [s.mode, s.size, s.ino].join(); };
    const before = lstat();
    const d = new Daemon({ home, port: 0, quiet: true });
    try {
      await assert.rejects(() => d.start(), (err: Error) => {
        assert.match(err.message, message, name);
        assert.ok(err.message.includes(file), `${name}: the message names the file`);
        return true;
      });
      assert.equal(d.url, "", `${name}: no listener was bound`);
      assert.equal(existsSync(join(home, "log", "daemon.json")), false, name);
      assert.equal(lstat(), before, `${name}: the file is left as it was`);
    } finally { await d.stop(); }
  }
});

test("two daemons starting on one home at once end up with the one token the first made", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const children: ChildProcess[] = [];
  try {
    const urls = await Promise.all([0, 1, 2].map((i) => new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "daemon"], { env: { ...env, MYHARNESS_HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
      children.push(child);
      let out = "", err = "";
      child.stdout!.on("data", (c) => { out += c; const m = /listening on (\S+)/.exec(out); if (m) resolve(m[1]); });
      child.stderr!.on("data", (c) => { err += c; });
      child.once("exit", (code) => reject(new Error(`daemon ${i} exited ${code}: ${err}${out}`)));
    })));
    const token = tokenOf(home);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    for (const url of urls) assert.equal((await raw(url, "GET", "/health", { authorization: `Bearer ${token}` })).status, 200, url);
    assert.equal(readdirSync(join(home, "secrets")).join(), "owner-token", "no half-made file or temporary file is left");
    assert.equal(modeOf(ownerTokenPath(home)), 0o600);
  } finally {
    for (const c of children) { c.removeAllListeners("exit"); c.kill("SIGTERM"); }
    await Promise.all(children.map((c) => new Promise((r) => (c.exitCode !== null || c.signalCode ? r(0) : c.once("exit", r)))));
  }
});

test("the CLI sends the token; a refused token is `daemon running, token rejected` (exit 1) and a missing file says to restart", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d, url } = await startDaemon(home, env);
  const myharness = async (...args: string[]) => {
    try { return { code: 0, ...(await run(process.execPath, [cli, ...args], { env: { ...env, MYHARNESS_HOME: home } })) }; }
    catch (e) { const err = e as any; return { code: err.code as number, stdout: err.stdout as string, stderr: err.stderr as string }; }
  };
  try {
    const file = ownerTokenPath(home);
    const good = readFileSync(file, "utf8");
    const ok = await myharness("bots");
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /^solo\s+Solo/m);

    writeFileSync(file, "x".repeat(43) + "\n", { mode: 0o600 });
    const rejected = await myharness("bots");
    assert.equal(rejected.code, 1);
    assert.match(rejected.stderr, /daemon is running but rejected the owner token/);
    assert.ok(rejected.stderr.includes(file), "names the token file");
    assert.doesNotMatch(rejected.stderr, /not running/);
    assert.equal(rejected.stdout, "");
    assert.equal((await myharness("say", "solo", "--no-wait", "hi")).code, 1);
    assert.equal((await myharness("pi", "solo")).code, 1, "`myharness pi` does not quietly run without the daemon");

    rmSync(file);
    const missing = await myharness("bots");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no usable owner token.*no owner token at .*restart/s);
    assert.ok(missing.stderr.includes(file));
    assert.equal((await raw(url, "GET", "/health", { authorization: `Bearer ${good.trim()}` })).status, 200, "the running daemon still honours the token it was started with");
    assert.equal(existsSync(file), false, "nothing recreates the file but a daemon start");

    writeFileSync(file, good, { mode: 0o600 });
    assert.equal((await myharness("bots")).code, 0);
  } finally { await d.stop(); }
});

test("a stopped daemon is still `not running`, not a token problem", async () => {
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const { d } = await startDaemon(home, env);
  await d.stop();
  const r = await run(process.execPath, [cli, "bots"], { env: { ...env, MYHARNESS_HOME: home } }).then(() => undefined, (e) => e as any);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /daemon is not running/);
});
