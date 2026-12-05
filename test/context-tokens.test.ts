import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { activeBranch, messagesOf, readEntries } from "../packages/shared/src/transcript.ts";
import { claudeCodeEngine } from "../packages/shared/src/engines/claude-code.ts";
import { blocksOf } from "../packages/shared/src/display-text.ts";
import { deltaLabel, replyDeltas, tokenLabel } from "../packages/app/src/message-model.ts";

const dir = mkdtempSync(join(tmpdir(), "ctxtokens-"));
const jsonl = (name: string, lines: unknown[]) => { const f = join(dir, name); writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); return f; };

test("Pi: an assistant message carries input + cacheRead + cacheWrite as its context; person rows, unrecorded and all-zero usage carry none", () => {
  const at = (n: number) => `2026-10-12T10:0${n}:00.000Z`;
  const file = jsonl("pi.jsonl", [
    { type: "session", id: "s", version: 3, timestamp: at(0), cwd: "/x" },
    { type: "message", id: "1", parentId: null, timestamp: at(1), message: { role: "user", content: "hi", timestamp: 1 } },
    { type: "message", id: "2", parentId: "1", timestamp: at(2), message: { role: "assistant", provider: "anthropic", model: "claude-opus-5-5", content: [{ type: "text", text: "one" }], stopReason: "stop", usage: { input: 313, output: 47, cacheRead: 179712, cacheWrite: 0, reasoning: 0, totalTokens: 180072 } } },
    { type: "message", id: "3", parentId: "2", timestamp: at(3), message: { role: "assistant", provider: "anthropic", model: "claude-opus-5-5", content: [{ type: "text", text: "old" }], stopReason: "stop" } },
    { type: "message", id: "4", parentId: "3", timestamp: at(4), message: { role: "assistant", provider: "anthropic", model: "claude-opus-5-5", content: [{ type: "text", text: "zero" }], stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } } },
  ]);
  const { entries, leafId } = readEntries(file);
  const messages = messagesOf(activeBranch(entries, leafId));
  assert.deepEqual(messages.map((m) => m.contextTokens), [undefined, 180025, undefined, undefined]);
});

const cc = (uuid: string, parentUuid: string | null, type: string, message: any, extra: any = {}) => ({ uuid, parentUuid, type, timestamp: "2026-10-12T11:00:00.000Z", message, ...extra });

test("Claude Code: one API response's repeated usage entries count once — the folded message keeps the last entry's value, never a sum", () => {
  const file = jsonl("cc.jsonl", [
    cc("u1", null, "user", { role: "user", content: "hi" }),
    cc("a1", "u1", "assistant", { id: "m1", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "looking" }], usage: { input_tokens: 900, cache_read_input_tokens: 1000, cache_creation_input_tokens: 1900, output_tokens: 50 } }),
    cc("a2", "a1", "assistant", { id: "m1", role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id: "tu", name: "Read", input: {} }], usage: { input_tokens: 900, cache_read_input_tokens: 1000, cache_creation_input_tokens: 2000, output_tokens: 60 } }),
    cc("r1", "a2", "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "tu", content: "ok" }] }),
    cc("a3", "r1", "assistant", { id: "m2", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "done" }], usage: { input_tokens: 4000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 6000, output_tokens: 70 } }),
    cc("a4", "a3", "assistant", { id: "m3", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "API Error: 529" }] }, { isApiErrorMessage: true }),
  ]);
  const messages = claudeCodeEngine.messages(undefined as any, { id: "cc", file } as any);
  assert.deepEqual(messages.map((m) => [m.role, m.contextTokens]), [
    ["user", undefined],
    ["assistant", 3900],
    ["toolResult", undefined],
    ["assistant", 15000],
    ["assistant", undefined],
  ]);
});

const reply = (entry: string, context?: number, extra: any = {}) =>
  ({ entry, role: "assistant", text: `reply ${entry}`, toolCalls: [], ...(context !== undefined ? { contextTokens: context } : {}), ...extra });
const person = (entry: string) => ({ entry, role: "user", text: "hi", toolCalls: [] });
const deltasOf = (messages: any[]) => { const deltas = replyDeltas(blocksOf(messages)); return [...deltas.entries()].map(([m, d]) => [m.entry, d]); };

test("the change since the previous reply that has a value: none on the first, positive while growing, negative across a compaction", () => {
  assert.deepEqual(deltasOf([
    person("p1"),
    reply("a", 87000),
    person("p2"),
    reply("b", 99000),
    reply("gap"),
    reply("c", 12000),
    reply("failed", 1000, { error: "boom" }),
    person("p3"),
    reply("d", 13000),
  ]), [["b", 12000], ["c", -87000], ["d", 1000]]);
});

test("the first reply with a value shows no change, and one alone shows none", () => {
  assert.deepEqual(deltasOf([person("p"), reply("a", 87000)]), []);
  assert.deepEqual(deltasOf([reply("a", 87000), reply("b", 87000)]), [["b", 0]]);
});

test("token counts and changes as the footer prints them", () => {
  assert.equal(tokenLabel(87342), "87k");
  assert.equal(tokenLabel(10000), "10k");
  assert.equal(tokenLabel(9999), "10.0k");
  assert.equal(tokenLabel(8400), "8.4k");
  assert.equal(tokenLabel(999), "1.0k");
  assert.equal(deltaLabel(12000), "+12k");
  assert.equal(deltaLabel(0), "+0.0k");
  assert.equal(deltaLabel(-120000), "−120k");
});
