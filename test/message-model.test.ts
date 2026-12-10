import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { activeBranch, messagesOf, readEntries } from "../packages/shared/src/transcript.ts";
import { claudeCodeEngine } from "../packages/shared/src/engines/claude-code.ts";
import { blocksOf } from "../packages/shared/src/display-text.ts";
import { replyModels } from "../packages/app/src/message-model.ts";

const dir = mkdtempSync(join(tmpdir(), "msgmodel-"));
const jsonl = (name: string, lines: unknown[]) => { const f = join(dir, name); writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); return f; };

test("Pi: an assistant message carries provider/model; person, tool result, unrecorded and synthetic ones carry none", () => {
  const at = (n: number) => `2026-10-06T10:0${n}:00.000Z`;
  const file = jsonl("pi.jsonl", [
    { type: "session", id: "s", version: 3, timestamp: at(0), cwd: "/x" },
    { type: "message", id: "1", parentId: null, timestamp: at(1), message: { role: "user", content: "hi", timestamp: 1 } },
    { type: "message", id: "2", parentId: "1", timestamp: at(2), message: { role: "assistant", provider: "anthropic", model: "claude-sonnet-4-5", content: [{ type: "text", text: "one" }, { type: "toolCall", id: "t", name: "read", arguments: {} }], stopReason: "toolUse" } },
    { type: "message", id: "3", parentId: "2", timestamp: at(3), message: { role: "toolResult", toolCallId: "t", toolName: "read", content: [{ type: "text", text: "ok" }], isError: false, model: "ignored/model" } },
    { type: "message", id: "4", parentId: "3", timestamp: at(4), message: { role: "assistant", provider: "openai", model: "gpt-5", content: [{ type: "text", text: "two" }], stopReason: "stop" } },
    { type: "message", id: "5", parentId: "4", timestamp: at(5), message: { role: "assistant", content: [{ type: "text", text: "old entry" }], stopReason: "stop" } },
    { type: "message", id: "6", parentId: "5", timestamp: at(6), message: { role: "assistant", provider: "anthropic", content: [{ type: "text", text: "no model" }], stopReason: "stop" } },
    { type: "message", id: "7", parentId: "6", timestamp: at(7), message: { role: "assistant", provider: "<synthetic>", model: "<synthetic>", content: [{ type: "text", text: "synthetic" }], stopReason: "stop" } },
  ]);
  const { entries, leafId } = readEntries(file);
  const messages = messagesOf(activeBranch(entries, leafId));
  assert.deepEqual(messages.map((m) => [m.entry, m.model]), [
    ["1", undefined], ["2", "anthropic/claude-sonnet-4-5"], ["3", undefined], ["4", "openai/gpt-5"], ["5", undefined], ["6", undefined], ["7", undefined],
  ]);
});

const cc = (uuid: string, parentUuid: string | null, type: string, message: any, extra: any = {}) => ({ uuid, parentUuid, type, timestamp: "2026-10-06T11:00:00.000Z", message, ...extra });

test("Claude Code: an assistant message carries claude-code/<model>; <synthetic> error entries, person and tool-result rows carry none", () => {
  const file = jsonl("cc.jsonl", [
    cc("u1", null, "user", { role: "user", content: "hi" }),
    cc("a1", "u1", "assistant", { id: "m1", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: "looking" }] }),
    cc("a2", "a1", "assistant", { id: "m1", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "tool_use", id: "tu", name: "Read", input: {} }] }),
    cc("r1", "a2", "user", { role: "user", content: [{ type: "tool_result", tool_use_id: "tu", content: "ok" }] }),
    cc("a3", "r1", "assistant", { id: "m2", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "done" }] }),
    cc("a4", "a3", "assistant", { id: "m3", role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "API Error: 529" }] }, { isApiErrorMessage: true }),
    cc("a5", "a4", "assistant", { id: "m4", role: "assistant", content: [{ type: "text", text: "no model recorded" }] }),
  ]);
  const messages = claudeCodeEngine.messages(undefined as any, { id: "cc", file } as any);
  assert.deepEqual(messages.map((m) => [m.role, m.model]), [
    ["user", undefined], ["assistant", "claude-code/claude-sonnet-5-5"], ["toolResult", undefined], ["assistant", "claude-code/claude-opus-5-5"], ["assistant", undefined], ["assistant", undefined],
  ]);
  assert.equal(messages[4].error, "API Error: 529");
});

const reply = (entry: string, model?: string, extra: any = {}) => ({ entry, role: "assistant", text: `reply ${entry}`, toolCalls: [], ...(model ? { model } : {}), ...extra });
const person = (entry: string) => ({ entry, role: "user", text: "hi", toolCalls: [] });
const shownIn = (messages: any[]) => [...replyModels(blocksOf(messages))].map((m) => m.entry);

test("the label shows on the first bot reply and on each reply whose model differs from the previous reply's", () => {
  assert.deepEqual(shownIn([person("p1"), reply("a", "x/one"), person("p2"), reply("b", "x/one"), reply("c", "x/two"), reply("d", "x/two"), reply("e", "x/one")]), ["a", "c", "e"]);
  assert.deepEqual(shownIn([person("p"), reply("only", "x/one")]), ["only"]);
  assert.deepEqual(shownIn([]), []);
});

test("replies with no model are skipped: no label, and they never trigger or hide a change", () => {
  assert.deepEqual(shownIn([reply("a", "x/one"), reply("gap"), reply("b", "x/one"), reply("gap2"), reply("c", "x/two")]), ["a", "c"]);
  assert.deepEqual(shownIn([reply("gap"), reply("a", "x/one"), reply("b", "x/one")]), ["a"]);
});

test("person rows, tool results, tool-step messages and error rows never get a label or move the comparison", () => {
  const steps = { text: "", toolCalls: [{ id: "t", name: "read", arguments: {} }] };
  const result = { entry: "res", role: "toolResult", text: "ok", toolCalls: [], toolName: "read", model: "x/two" };
  const failed = { entry: "err", role: "assistant", text: "", toolCalls: [], error: "boom", model: "x/two" };
  assert.deepEqual(shownIn([person("p"), reply("a", "x/one"), reply("s", "x/two", steps), result, failed, reply("b", "x/one")]), ["a"]);
});
