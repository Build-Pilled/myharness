import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeCodeEngine } from "../packages/shared/src/engines/claude-code.ts";

const dir = mkdtempSync(join(tmpdir(), "myharness-dup-branch-"));
const at = (n: number) => `2026-10-24T1${n}:00:00.000Z`;
const user = (uuid: string, parentUuid: string | null, text: string) =>
  ({ uuid, parentUuid, type: "user", timestamp: at(1), message: { role: "user", content: text } });
const assistant = (uuid: string, parentUuid: string | null, text: string) =>
  ({ uuid, parentUuid, type: "assistant", timestamp: at(2), message: { id: `m-${uuid}`, role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text }] } });
const boundary = (uuid: string, logicalParentUuid: string, timestamp: string) =>
  ({ uuid, parentUuid: null, logicalParentUuid, type: "system", subtype: "compact_boundary", timestamp,
    compactMetadata: { trigger: "manual", preTokens: 100, postTokens: 10, durationMs: 1000 } });
const summary = (uuid: string, parentUuid: string, timestamp: string) =>
  ({ uuid, parentUuid, type: "user", isCompactSummary: true, timestamp: at(3), message: { role: "user", content: "Summary of what came before." } });

const earliest: any[] = [user("A1", null, "earliest turn"), assistant("A2", "A1", "earliest reply"), assistant("P1", "A2", "preserved reply")];
const segmentB: any[] = [user("B1u", "S1", "middle turn one"), assistant("B1a", "B1u", "middle reply one"), user("B2u", "B1a", "middle turn two"), assistant("B2a", "B2u", "middle reply two")];
const segmentC = [user("C1u", "S2", "latest turn"), assistant("C1a", "C1u", "latest reply")];
const continuation = [user("D1u", "S3", "after the third compaction"), assistant("D1a", "D1u", "final reply")];

const reemitted: any[] = [
  boundary("B1", "P1", at(0)),
  summary("S1", "B1", at(3)),
  assistant("P1", "S1", "preserved reply"),
  ...segmentB.map((e, i) => ({ ...e, parentUuid: i === 0 ? "P1" : segmentB[i - 1].uuid })),
];

const fixture = [
  ...earliest,
  boundary("B1", "P1", at(0)),
  summary("S1", "B1", at(3)),
  ...segmentB,
  boundary("B2", "B2a", at(4)),
  summary("S2", "B2", at(3)),
  ...segmentC,
  { type: "queue-operation", timestamp: at(5) },
  ...reemitted,
  boundary("B3", "C1a", at(6)),
  summary("S3", "B3", at(3)),
  ...continuation,
];
const jsonl = (name: string, lines: unknown[]) => { const f = join(dir, name); writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n"); return f; };

test("a transcript with a re-emitted duplicate branch renders each boundary once, keeps the earliest segment and the original order", () => {
  const polluted = claudeCodeEngine.messages(undefined as any, { id: "dup", file: jsonl("polluted.jsonl", fixture) } as any);

  const chips = polluted.filter((m: any) => m.role === "compaction");
  assert.equal(chips.length, 3, "each compact boundary renders exactly once");
  assert.deepEqual(chips.map((m: any) => m.entry), ["B1", "B2", "B3"], "the re-emitted boundary does not add a chip");

  assert.deepEqual(polluted.map((m: any) => [m.role, m.text]), [
    ["user", "earliest turn"],
    ["assistant", "earliest reply"],
    ["assistant", "preserved reply"],
    ["compaction", chips[0].text],
    ["user", "middle turn one"],
    ["assistant", "middle reply one"],
    ["user", "middle turn two"],
    ["assistant", "middle reply two"],
    ["compaction", chips[1].text],
    ["user", "latest turn"],
    ["assistant", "latest reply"],
    ["compaction", chips[2].text],
    ["user", "after the third compaction"],
    ["assistant", "final reply"],
  ], "the earliest segment stays, the re-emitted middle segment renders once, and the original order holds");
});

test("a clean transcript without the re-emitted block renders the same messages", () => {
  const clean = claudeCodeEngine.messages(undefined as any, { id: "clean", file: jsonl("clean.jsonl", fixture.filter((e) => !reemitted.includes(e))) } as any);
  const polluted = claudeCodeEngine.messages(undefined as any, { id: "dup2", file: jsonl("polluted2.jsonl", fixture) } as any);
  assert.deepEqual(clean, polluted, "dropping the duplicate uuids changes nothing the reader sees");
});
