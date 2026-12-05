import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { activity, parseSince, shq } from "../packages/cli/src/activity.ts";
import { Bridges } from "../packages/daemon/src/bridges.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { addBot, REPO } from "./support/fixture.ts";

process.env.TZ = "UTC";
const run = promisify(execFile);
const NOW = new Date("2026-10-02T08:00:00Z");

function incidentHome() {
  const home = join(mkdtempSync(join(tmpdir(), "myharness-activity-")), "home");
  mkdirSync(join(home, "bridges"), { recursive: true });
  for (const id of ["firstmate", "keeper", "reviewer"]) addBot(home, { id });
  const s = (bot: string, title: string) => new SessionStore(home, bot).create({ title, origin: "bot" }).id;
  const fm = s("firstmate", "Main");
  const owner = s("keeper", "T1 scroll fix");
  const dupA = s("keeper", "from firstmate");
  const revIntro = s("reviewer", "from firstmate");
  const dupB = s("keeper", "from reviewer");
  const shadow = s("firstmate", "from keeper");
  const b = new Bridges(home);
  let n = 0;
  const msg = (ts: string, from: [string, string], to: [string, string], text: string, extra: object = { delivered: ts }) =>
    b.append({ id: `m_${++n}`, ts, from: { bot: from[0], session: from[1] }, to: { bot: to[0], session: to[1] }, kind: "message", text, delivered: null, ...extra });
  msg("2026-10-01T07:00:00Z", ["firstmate", fm], ["keeper", owner], `[from firstmate · "Main"]\nyesterday's unrelated task`);
  msg("2026-10-02T07:37:13Z", ["firstmate", fm], ["keeper", owner], `[from firstmate · "Main"]\nT1 ship: fix the scroll.\nDetails follow.`);
  b.append({ id: "m_intro", ts: "2026-10-02T07:37:15Z", from: { bot: "firstmate", session: fm }, to: { bot: "keeper", session: dupA }, kind: "introduction", text: "[introduction · firstmate]\nYou can now message reviewer. T1 review.", delivered: "2026-10-02T07:37:15Z" });
  msg("2026-10-02T07:37:28Z", ["reviewer", revIntro], ["keeper", dupB], `[from reviewer · "from firstmate"]\nT1: ready to review when you push.`);
  msg("2026-10-02T07:37:51Z", ["keeper", dupB], ["firstmate", shadow], `[from keeper · "from reviewer"]\nT1 implementing now.`);
  msg("2026-10-02T07:38:00Z", ["keeper", owner], ["reviewer", revIntro], `[from keeper · "T1 scroll fix"]\nunrelated ping`, { delivered: "2026-10-02T07:38:01Z", error: "could not start\nstack" });
  msg("2026-10-02T07:39:00Z", ["keeper", owner], ["firstmate", fm], `[from keeper · "T1 scroll fix"]\nqueued status`, { delivered: null });
  return { home, ids: { fm, owner, dupA, dupB, revIntro, shadow } };
}

const rows = (out: string[]) => out.filter((l) => /^\d\d:\d\d:\d\d/.test(l));

test("one timeline across every bridge: count line, session ids in rows, framing stripped, default window 24h", () => {
  const { home, ids } = incidentHome();
  const out = activity(home, {}, NOW);
  assert.equal(out[0], "count: 6 messages (since 24h)");
  assert.equal(out[1], "-- 2026-10-02");
  const r = rows(out);
  assert.equal(r.length, 6, "yesterday's message is outside 24h");
  assert.equal(r[0], `07:37:13  firstmate ${ids.fm.slice(0, 8)} -> keeper ${ids.owner.slice(0, 8)}  T1 ship: fix the scroll. Details follow.`);
  assert.match(r[1], /\[introduction\] You can now message reviewer/);
  assert.match(r[4], /  unrelated ping  \[not delivered: could not start\]$/);
  assert.match(r[5], /\[queued\]$/);
  assert.ok(!out.some((l) => l.includes("[from ")), "framing lines are stripped");
  assert.ok(!r.some((l) => l.includes('"')), "titles are not repeated on rows");
  assert.ok(!out.includes("help:"), "no hints when nothing is hidden or truncated");
});

test("the footer gives each title once and exposes several sessions of one bot on one task, even past --limit", () => {
  const { home, ids } = incidentHome();
  const out = activity(home, { grep: "t1", limit: 1 }, NOW);
  assert.equal(out[0], 'count: 1 of 6 messages (since 24h, grep "t1")');
  const footer = out.slice(out.indexOf("sessions (across all 6 matching messages):"));
  assert.ok(footer.length > 1, out.join("\n"));
  assert.ok(footer.includes("  keeper: 3 sessions"));
  assert.ok(footer.includes("  firstmate: 2 sessions"));
  assert.ok(footer.includes(`    ${ids.dupB.slice(0, 8)}  "from reviewer"  2 msgs`));
  for (const sid of [ids.owner, ids.dupA, ids.dupB]) assert.ok(footer.some((l) => l.startsWith(`    ${sid.slice(0, 8)}  `)));
  assert.ok(out.includes("  Run `myharness activity --grep t1 --limit 6` to see all 6"));
});

test("filters: --bot, --grep on text, titles and ids, --since, --full", () => {
  const { home, ids } = incidentHome();
  const n = (o: object) => rows(activity(home, o, NOW)).length;
  assert.equal(n({ bot: "reviewer" }), 2);
  assert.equal(n({ grep: "SCROLL FIX" }), 3, "matches a session title, case-insensitively");
  assert.equal(n({ grep: ids.dupB.slice(0, 8) }), 2, "matches a session id");
  assert.equal(n({ since: "1d" }), 6);
  assert.equal(n({ since: "2026-10-01" }), 7);
  assert.equal(n({ since: "21m" }), 1);
  const full = activity(home, { grep: "ship", full: true }, NOW);
  assert.deepEqual(full.slice(2, 5), [`07:37:13  firstmate ${ids.fm.slice(0, 8)} -> keeper ${ids.owner.slice(0, 8)}`, "    T1 ship: fix the scroll.", "    Details follow."]);
  assert.deepEqual(activity(home, { bot: "nobody", grep: "T12" }, NOW), ['count: 0 messages between bots (since 24h, bot nobody, grep "T12")', "help:", "  Run `myharness activity --since 7d --bot nobody --grep T12` to widen the window"]);
  assert.deepEqual(activity(home, { since: "2026-09-01", bot: "nobody" }, NOW), ["count: 0 messages between bots (since 2026-09-01, bot nobody)"], "no widening hint when 30d is not wider");
  assert.equal(n({ since: "2026-10-02T07:37:20Z" }), 4);
  for (const bad of ["yesterday", "30", "10", "2026-10-02 13:00", "1w", "2026-02-30", "2026-13-01", "2026-10-02T24:00", "2026-10-02T12:60"]) assert.throws(() => parseSince(bad, NOW), /--since/, bad);
});

test("long messages are truncated with a size hint; titles with brackets; bot ids containing --", () => {
  const home = join(mkdtempSync(join(tmpdir(), "myharness-activity-")), "home");
  for (const id of ["code--reviewer", "keeper"]) addBot(home, { id });
  const a = new SessionStore(home, "code--reviewer").create({ title: "T1 [review]", origin: "bot" }).id;
  const b = new SessionStore(home, "keeper").create({ title: "T1", origin: "bot" }).id;
  const dir = join(home, "bridges", "code--reviewer--keeper");
  mkdirSync(dir, { recursive: true });
  const text = `[from code--reviewer · "T1 [review]"]\n${"x".repeat(150)}`;
  appendFileSync(join(dir, "log.jsonl"), JSON.stringify({ id: "m1", ts: "2026-10-02T07:50:00Z", from: { bot: "code--reviewer", session: a }, to: { bot: "keeper", session: b }, kind: "message", text, delivered: null }) + "\n");
  appendFileSync(join(dir, "log.jsonl"), JSON.stringify({ id: "m1", delivered: "2026-10-02T07:50:01Z" }) + "\n");
  appendFileSync(join(dir, "log.jsonl"), "{torn\n");
  const out = activity(home, {}, NOW);
  const r = rows(out);
  assert.equal(r.length, 1);
  assert.equal(r[0], `07:50:00  code--reviewer ${a.slice(0, 8)} -> keeper ${b.slice(0, 8)}  ${"x".repeat(100)}… (+50 chars)`, "delivery merged, framing gone despite ] in the title");
  assert.ok(out.includes(`    ${a.slice(0, 8)}  "T1 [review]"  1 msg`));
  assert.ok(out.includes("  Run `myharness activity --grep <session id> --full` to read one session's messages in full"));
  const wide = activity(home, { since: "30d", bot: "keeper" }, NOW);
  assert.ok(wide.includes("  Run `myharness activity --since 30d --bot keeper --grep <session id> --full` to read one session's messages in full"), "the window is kept");
});

test("suggested commands are shell-quoted so they search the same literal text", async () => {
  const { home } = incidentHome();
  for (const needle of ["$HOME", "it's", "$(id)", "a b", "`x`"]) {
    const hint = activity(home, { grep: needle, since: "7d" }, NOW).at(-1)!;
    assert.equal(hint, `  Run \`myharness activity --since 30d --grep ${shq(needle)}\` to widen the window`);
    assert.equal((await run("sh", ["-c", `printf %s ${shq(needle)}`])).stdout, needle);
  }
  assert.equal(shq("T12"), "T12");

  const hint = activity(home, { grep: "--full", limit: 1 }, NOW).at(-1)!;
  assert.equal(hint, "  Run `myharness activity --since 7d --grep=--full` to widen the window");
  const cmd = /`myharness activity (.*)`/.exec(hint)![1];
  const myharness = join(REPO, "packages/cli/bin/myharness.ts");
  const res = await run("sh", ["-c", `node ${shq(myharness)} activity ${cmd}`], { env: { ...process.env, MYHARNESS_HOME: home, TZ: "UTC" } });
  assert.match(res.stdout, /^count: 0 messages between bots \(since 7d, grep "--full"\)/);
});

test("the CLI works without a daemon, prints help, and fails loud on unknown or incomplete flags", async () => {
  const { home } = incidentHome();
  const myharness = (...args: string[]) => run("node", [join(REPO, "packages/cli/bin/myharness.ts"), "activity", ...args], { env: { ...process.env, MYHARNESS_HOME: home, TZ: "UTC" } });
  const out = (await myharness("--since", "2026-10-01T00:00:00Z", "--bot", "keeper", "--full")).stdout;
  assert.match(out, /^count: 7 messages \(since 2026-10-01T00:00:00Z, bot keeper\)\n-- 2026-10-01\n07:00:00  firstmate \w{8} -> keeper \w{8}\n    yesterday's unrelated task\n-- 2026-10-02\n/);
  assert.match((await myharness("--help")).stdout, /^usage: myharness activity .*\n[\s\S]*examples:/);
  const fails = async (args: string[], re: RegExp) => {
    const err: any = await myharness(...args).then(() => assert.fail(`${args.join(" ")} should fail`), (e) => e);
    assert.equal(err.code, 2, args.join(" "));
    assert.match(err.stderr, re);
  };
  await fails(["--bots", "keeper"], /unknown flag --bots for `activity`\nhelp: valid flags: --since, --bot, --grep, --limit, --full, --help/);
  await fails(["--bot"], /--bot needs a value/);
  await fails(["--limit", "0"], /--limit/);
  await fails(["--since", "30"], /--since "30"/);
  await fails(["stray"], /unexpected argument "stray"/);
});

test("an old auto-reply entry (written before behavior) is listed with the frame stripped and its fact lines and text kept", () => {
  const { home, ids } = incidentHome();
  const text = '[auto-reply · keeper · "T1 scroll fix"]\nFurther auto-replies from this session are dropped until 08:37.\nReport ready.';
  new Bridges(home).append({ id: "m_auto", ts: NOW.toISOString(), from: { bot: "keeper", session: ids.owner }, to: { bot: "firstmate", session: ids.fm }, kind: "auto-reply", text, delivered: NOW.toISOString() });
  const out = activity(home, { grep: "Report ready", full: true }, NOW);
  assert.ok(!out.some((line) => line.includes("[auto-reply")));
  assert.ok(out.includes("    Further auto-replies from this session are dropped until 08:37."));
  assert.ok(out.includes("    Report ready."));
  const preview = rows(activity(home, { grep: "Report ready" }, NOW))[0];
  assert.ok(preview.includes("Further auto-replies"));
  assert.ok(preview.includes("Report ready."));
});
