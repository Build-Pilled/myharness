import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Daemon } from "../packages/daemon/src/daemon.ts";
import { ownerAuth } from "./support/daemon.ts";
import { ThreadSearchIndex } from "../packages/daemon/src/thread-search-index.ts";
import { loadAll } from "../packages/shared/src/config.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { asTyped, splitAttached, type Msg } from "../packages/shared/src/display-text.ts";
import { matchThread, rankThreads, searchTranscriptTexts, searchSnippet, searchTerms, searchText } from "../packages/shared/src/thread-search.ts";

const msg = (role: string, text: string, extra: Partial<Msg> = {}): Msg => ({ entry: role, role, text, toolCalls: [], ...extra });

const thread = { bot: "one", session: "a", title: "Build Notes", at: "2026-01-01T00:00:00Z" };
const match = (query: string, title: string, messages: string[] = []) => matchThread({ ...thread, title }, messages.map(searchText), searchTerms(query));

test("thread matching: case-insensitive literal keywords, AND across title and messages, empty query", () => {
  assert.deepEqual(searchTerms("  BUILD  notes build\n"), ["build", "notes"]);
  assert.ok(match("BuILd notes", "BUILD Notes"));
  assert.ok(match("build shipping", "Build notes", ["Ready for SHIPPING"]));
  assert.ok(match("blue green", "Notes", ["blue", "GREEN"]));
  assert.equal(match("blue green missing", "Notes", ["blue", "green"]), undefined);
  assert.equal(match("", "Notes", ["anything"]), undefined);
  assert.ok(match("[x].*", "literal [x].*"));
  assert.equal(match("[x].*", "x marks the spot"), undefined);
});

test("snippets surround a content hit, collapse whitespace and stay short", () => {
  const message = searchText("a ".repeat(300) + "TARGET\n details " + "b ".repeat(300));
  const snippet = searchSnippet(message, ["target"]);
  assert.ok(snippet.includes("TARGET details"));
  assert.ok(snippet.startsWith("…") && snippet.endsWith("…"));
  assert.ok(snippet.length <= 162);
  assert.equal(searchSnippet(message, ["absent"]), "");
  assert.equal(match("build shipping", "Build", ["build only", "shipping now"])?.snippet, "shipping now");
});

test("framed messages search the visible speaker and body, not the storage wrapper", () => {
  const names = new Map([["qa", "Quality"]]);
  const from = searchTranscriptTexts([msg("user", `[from qa · "Build Notes"]\nPlease review the patch`)], names);
  assert.deepEqual(from.map((m) => m.text), [`Quality · "Build Notes" Please review the patch`]);
  assert.equal(matchThread(thread, from, searchTerms("from")), undefined);
  assert.equal(matchThread(thread, from, searchTerms("qa")), undefined);
  assert.equal(matchThread(thread, from, searchTerms("review"))?.snippet, `Quality · "Build Notes" Please review the patch`);
  const bodyFrom = searchTranscriptTexts([msg("user", `[from qa · "Build Notes"]\nfrom the author`)], names);
  assert.equal(matchThread(thread, bodyFrom, searchTerms("from"))?.snippet, `Quality · "Build Notes" from the author`);
  assert.equal(bodyFrom[0].text.includes("[from"), false);
  const unnamed = searchTranscriptTexts([msg("user", `[from qa · "Build Notes"]\nPlease review the patch`)]);
  assert.equal(unnamed[0].text, `qa · "Build Notes" Please review the patch`);
  const intro = searchTranscriptTexts([msg("user", `[introduction · qa]\nYou can now message reviewer.`)], names);
  assert.equal(intro[0].text, "Introduction by Quality You can now message reviewer.");
  assert.equal(matchThread(thread, intro, searchTerms("[introduction")), undefined);
  assert.ok(matchThread(thread, intro, searchTerms("Quality")));
  const routine = searchTranscriptTexts([msg("user", `[routine heartbeat · 2026-09-30 06:06 +05:30]\ncheck the inbox`)]);
  assert.equal(routine[0].text, "Routine heartbeat · 2026-09-30 06:06 +05:30 check the inbox");
  assert.equal(matchThread(thread, routine, searchTerms("[routine")), undefined);
  assert.ok(matchThread(thread, routine, searchTerms("heartbeat inbox")));
  const reply = searchTranscriptTexts([msg("assistant", `[from qa · "Build Notes"]\nPlease review the patch`)], names);
  assert.equal(reply[0].text, `[from qa · "Build Notes"] Please review the patch`);
  assert.ok(matchThread(thread, reply, searchTerms("from qa")));
  assert.equal(matchThread(thread, reply, searchTerms("Quality")), undefined);
});

test("snippet window stays on the original text when case folding changes length", () => {
  const message = searchText(`${"İ".repeat(80)}NEEDLE${"x".repeat(200)}`);
  const snippet = searchSnippet(message, ["needle"]);
  assert.ok(snippet.includes("NEEDLE"), snippet);
  assert.ok(snippet.includes("İ"));
  assert.equal(snippet.includes("i\u0307"), false);
  assert.ok(snippet.startsWith("…") && snippet.endsWith("…"));
  assert.ok(snippet.length <= 162);
  assert.equal(searchSnippet(message, ["absent"]), "");
});

test("shared display helpers preserve attachment splitting, skill args and truncated previews", () => {
  const expanded = '<skill name="build" location="/skill">\ninstructions\n</skill>\n\n  release  ';
  assert.equal(asTyped(expanded), "/skill:build release");
  assert.equal(asTyped('<skill name="build" location="'), "/skill:build");
  assert.equal(asTyped("plain text"), "plain text");
  assert.deepEqual(splitAttached("body\n\nAttached files:\n- /tmp/a.txt\n- /tmp/b.txt\n"), { body: "body", files: ["/tmp/a.txt", "/tmp/b.txt"] });
  assert.deepEqual(splitAttached("plain text"), { body: "plain text", files: [] });
});

test("search projects visible skill commands, attachment names and assistant errors", () => {
  const expanded = '<skill name="build" location="/hidden/path">\nsecret skill instructions\n</skill>\n\nrelease';
  const texts = searchTranscriptTexts([msg("user", expanded + '\n\nAttached files:\n- /hidden/directory/notes.txt\n')]);
  assert.deepEqual(texts.map((m) => m.text), ["/skill:build release notes.txt"]);
  assert.ok(matchThread(thread, texts, searchTerms("/skill:build release")));
  assert.equal(matchThread(thread, texts, searchTerms("secret")), undefined);
  assert.equal(matchThread(thread, texts, searchTerms("hidden")), undefined);
  assert.deepEqual(searchTranscriptTexts([msg("assistant", "Discarded partial reply", { error: "Quota exhausted" })]).map((m) => m.text), ["Quota exhausted"]);
  assert.equal(searchTranscriptTexts([msg("assistant", expanded)])[0].text.includes("secret"), true, "assistant text is not a user skill invocation");
});

test("sent-message body is searchable only when Worked details display it; arbitrary tool arguments are not", () => {
  const calls = [
    { id: "read-1", name: "read", arguments: { path: "privateargument", text: "not a sent body" } },
    { id: "send-1", name: "send_message", arguments: { to: "peer", text: "unique sentkeyword" } },
  ];
  const assistant = msg("assistant", "", { toolCalls: calls });
  const pending = searchTranscriptTexts([assistant]);
  assert.equal(matchThread(thread, pending, ["sentkeyword"]), undefined);
  const displayed = searchTranscriptTexts([assistant, msg("toolResult", "read output", { toolName: "read" }), msg("toolResult", "Delivered to peer", { toolName: "send_message" })]);
  assert.equal(matchThread(thread, displayed, ["sentkeyword"])?.snippet, "unique sentkeyword");
  assert.equal(matchThread(thread, displayed, ["privateargument"]), undefined);
  assert.equal(matchThread(thread, displayed, ["not a sent body"]), undefined);
  const failed = searchTranscriptTexts([msg("assistant", "discardedreply", { toolCalls: calls, error: "Displayed error" }), msg("toolResult", "Delivered", { toolName: "send_message" })]);
  assert.equal(matchThread(thread, failed, ["discardedreply"]), undefined);
  assert.equal(matchThread(thread, failed, ["sentkeyword"]), undefined);
  assert.ok(matchThread(thread, failed, ["displayed"]));
});

test("ranking: all-title, partial-title, content; real recency and stable ties", () => {
  const content = matchThread({ ...thread, session: "content", title: "Other", at: "2026-12-01T00:00:00Z" }, [searchText("build notes")], ["build", "notes"])!;
  const partial = { ...match("build notes", "Build", ["notes"])!, session: "partial" };
  const old = { ...match("build notes", "Build notes")!, session: "old" };
  const recent = { ...old, session: "recent", at: "2025-12-31T23:00:00-02:00" };
  assert.deepEqual([content, old, partial, recent].sort(rankThreads).map((x) => x.session), ["recent", "old", "partial", "content"]);
  assert.ok(rankThreads({ ...old, session: "a" }, { ...old, session: "b" }) < 0);
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "myharness-search-"));
  mkdirSync(join(home, "bots", "one"), { recursive: true });
  mkdirSync(join(home, "bots", "two"), { recursive: true });
  writeFileSync(join(home, "myharness.toml"), 'listen = "127.0.0.1:0"\ntz = "UTC"\n');
  for (const id of ["one", "two"]) writeFileSync(join(home, "bots", id, "bot.toml"), `name = "${id}"\ndescription = "Search fixture"\nmodel = "mock/mock-1"\n`);
  const bots = [...loadAll(home).bots.values()];
  return { home, bots, one: new SessionStore(home, "one"), two: new SessionStore(home, "two") };
}
const piEntry = (id: string, parentId: string | null, text: string) => JSON.stringify({ type: "message", id, parentId, message: { role: "user", content: [{ type: "text", text }] } }) + "\n";

test("index: archived threads across bots, active Pi branch, append/rewrite/title/delete invalidation", () => {
  const { home, bots, one, two } = fixture();
  try {
    const a = one.create({ title: "Research", origin: "person", file: "run.jsonl" });
    const b = two.create({ title: "needle archive", origin: "person" });
    two.update(b.id, { archived: true });
    const file = join(one.dir, "run.jsonl");
    writeFileSync(file, piEntry("root", null, "hello") + piEntry("abandoned", "root", "discarded") + piEntry("leaf", "root", "NEEDLE"));
    const index = new ThreadSearchIndex(home);
    assert.equal(index.search(bots, "discarded").total, 0, "inactive branch is not visible in chat");
    assert.equal(index.search(bots, "needle").total, 2);
    appendFileSync(file, piEntry("next", "leaf", "freshword"));
    assert.equal(index.search(bots, "freshword").threads[0].session, a.id);
    writeFileSync(file, piEntry("root", null, "rewritten"));
    assert.equal(index.search(bots, "needle").total, 1);
    assert.equal(index.search(bots, "rewritten").total, 1);
    one.update(a.id, { title: "renamed" });
    assert.equal(index.search(bots, "renamed").total, 1);
    one.delete(a.id);
    assert.equal(index.search(bots, "renamed").total, 0);
    assert.equal(index.search(bots, "rewritten").total, 0);
    assert.equal(new ThreadSearchIndex(home, 0).search(bots, "needle").total, 1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("search discovers Pi transcripts read-only and indexes visible skill/error text", () => {
  const { home, bots, one } = fixture();
  const update = SessionStore.prototype.update;
  try {
    const meta = one.create({ title: "Already named", origin: "person" });
    const path = join(one.dir, `${meta.id}.json`);
    const before = readFileSync(path, "utf8");
    const file = join(one.dir, `2026-01-01_${meta.id}.jsonl`);
    writeFileSync(file, piEntry("skill", null, '<skill name="build" location="/hidden/skill">\nprivateinstructions\n</skill>\n\nrelease') + JSON.stringify({ type: "message", id: "error", parentId: "skill", message: { role: "assistant", content: [{ type: "text", text: "discardedreply" }], stopReason: "error", errorMessage: "Quota exhausted" } }) + "\n");
    const files = readdirSync(one.dir);
    SessionStore.prototype.update = () => { throw new Error("Search must never write session metadata"); };
    const index = new ThreadSearchIndex(home);
    const command = index.search(bots, "/skill:build");
    assert.equal(command.unreadable, 0);
    assert.equal(command.threads[0].snippet, "/skill:build release");
    assert.equal(index.search(bots, "privateinstructions").total, 0);
    assert.equal(index.search(bots, "quota exhausted").threads[0].snippet, "Quota exhausted");
    assert.equal(index.search(bots, "discardedreply").total, 0);
    appendFileSync(file, JSON.stringify({ type: "message", id: "send", parentId: "error", message: { role: "assistant", content: [{ type: "toolCall", id: "call", name: "send_message", arguments: { to: "two", text: "uniquesentword" } }] } }) + "\n" + JSON.stringify({ type: "message", id: "result", parentId: "send", message: { role: "toolResult", toolName: "send_message", content: "Delivered to two" } }) + "\n");
    assert.equal(index.search(bots, "uniquesentword").threads[0].snippet, "uniquesentword");
    assert.equal(readFileSync(path, "utf8"), before);
    assert.equal(one.get(meta.id)?.file, null);
    assert.deepEqual(readdirSync(one.dir), files);
  } finally { SessionStore.prototype.update = update; rmSync(home, { recursive: true, force: true }); }
});

test("index reads Claude Code and not-yet-run forks; source edits invalidate cache", () => {
  const { home, bots, two } = fixture();
  try {
    const file = join(home, "claude.jsonl");
    const src = two.create({ title: "Subscription", origin: "person", engine: "claude-code", file });
    const fork = two.create({ title: "Fork", origin: "fork", engine: "claude-code", fork_at: "entry", forked_from: { session: src.id, entry: "entry" } });
    const entry = (text: string) => JSON.stringify({ type: "user", uuid: "entry", parentUuid: null, message: { role: "user", content: text } }) + "\n";
    writeFileSync(file, entry("subscription needle"));
    const index = new ThreadSearchIndex(home);
    assert.deepEqual(new Set(index.search(bots, "needle").threads.map((x) => x.session)), new Set([src.id, fork.id]));
    writeFileSync(file, entry("updated subscription"));
    assert.equal(index.search(bots, "needle").total, 0);
    assert.equal(index.search(bots, "updated").total, 2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("index searches framed transcripts by display name on Pi and Claude Code", () => {
  const { home, bots, one, two } = fixture();
  try {
    const qa = bots.find((b) => b.id === "one")!;
    qa.name = "Quality";
    const pi = two.create({ title: "Inbox", origin: "person", file: "framed.jsonl" });
    writeFileSync(join(two.dir, "framed.jsonl"), piEntry("m", null, `[from one · "Build Notes"]\nPlease review the patch`));
    const file = join(home, "claude.jsonl");
    const cc = one.create({ title: "Intro", origin: "person", engine: "claude-code", file });
    writeFileSync(file, JSON.stringify({ type: "user", uuid: "entry", parentUuid: null, message: { role: "user", content: `[introduction · one]\nYou can now message reviewer.` } }) + "\n");
    const index = new ThreadSearchIndex(home);
    assert.equal(index.search(bots, "patch").threads[0].snippet, `Quality · "Build Notes" Please review the patch`);
    assert.equal(index.search(bots, "now").threads[0].snippet, "Introduction by Quality You can now message reviewer.");
    assert.equal(index.search(bots, "from").total, 0);
    assert.equal(index.search(bots, "one").total, 0);
    assert.equal(index.search(bots, "[introduction").total, 0);
    assert.equal(index.search(bots, "Quality").total, 2);
    qa.name = "Ada";
    assert.equal(index.search(bots, "Quality").total, 0);
    assert.deepEqual(index.search(bots, "Ada").threads.map((t) => t.session).sort(), [pi.id, cc.id].sort());
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("HTTP worker search: pagination, empty/invalid queries, title-only and content hits", async () => {
  const { home, one, two } = fixture();
  const d = new Daemon({ home, port: 0, noScheduler: true, quiet: true });
  try {
    for (let i = 0; i < 105; i++) one.create({ title: `needle ${i}`, origin: "person" });
    const meta = two.create({ title: "Content", origin: "person", file: "content.jsonl" });
    writeFileSync(join(two.dir, "content.jsonl"), piEntry("entry", null, "content needle"));
    const broken = two.create({ title: "Unreadable", origin: "person", file: "directory.jsonl" });
    mkdirSync(join(two.dir, "directory.jsonl"));
    const discovered = one.create({ title: "Terminal session", origin: "person" });
    writeFileSync(join(one.dir, `2026-01-01_${discovered.id}.jsonl`), piEntry("terminal", null, "terminalword"));
    const before = readFileSync(join(one.dir, `${discovered.id}.json`), "utf8");
    const url = await d.start();
    const get = async (query: string) => { const res = await fetch(`${url}/threads/search${query}`, { headers: ownerAuth(home) }); return { status: res.status, data: await res.json() as any }; };
    const first = (await get("?q=NEEDLE")).data;
    assert.equal(first.total, 106);
    assert.equal(first.threads.length, 100);
    const second = (await get("?q=needle&offset=100")).data;
    assert.equal(second.threads.length, 6);
    assert.equal(new Set([...first.threads, ...second.threads].map((x: any) => x.session)).size, 106);
    assert.equal(second.threads.at(-1).session, meta.id, "title matches precede content matches");
    assert.equal(second.threads.at(-1).snippet, "content needle");
    const badTranscript = (await get("?q=unreadable")).data;
    assert.equal(badTranscript.threads[0].session, broken.id);
    assert.equal(badTranscript.unreadable, 1);
    assert.equal((await get("?q=terminalword")).data.threads[0].session, discovered.id);
    assert.equal(readFileSync(join(one.dir, `${discovered.id}.json`), "utf8"), before, "worker search does not write discovered transcript filename");
    assert.equal((await get("?q=%20")).data.total, 0);
    assert.equal((await get("?q=needle&offset=-1")).status, 400);
    assert.equal((await get("?q=needle&offset=1.2")).status, 400);
    assert.equal((await get(`?q=${"x".repeat(501)}`)).status, 400);
  } finally { await d.stop(); rmSync(home, { recursive: true, force: true }); }
});
