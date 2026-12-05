import assert from "node:assert/strict";
import { test } from "node:test";
import { canOpenThreadFind, findMatches, stepMatch } from "../packages/app/src/thread-find.ts";

test("thread find is literal, case-insensitive, non-overlapping, and keeps original offsets", () => {
  assert.deepEqual(findMatches("Find FIND find", "find"), [{ start: 0, end: 4 }, { start: 5, end: 9 }, { start: 10, end: 14 }]);
  assert.deepEqual(findMatches(".* [x] .*", ".*"), [{ start: 0, end: 2 }, { start: 7, end: 9 }]);
  assert.deepEqual(findMatches("[x]", "[x]"), [{ start: 0, end: 3 }]);
  assert.deepEqual(findMatches("aaaaa", "aa"), [{ start: 0, end: 2 }, { start: 2, end: 4 }]);
  assert.deepEqual(findMatches("İ 😀 FIND", "find"), [{ start: 5, end: 9 }]);
  assert.deepEqual(findMatches("😀 😀", "😀"), [{ start: 0, end: 2 }, { start: 3, end: 5 }]);
  assert.deepEqual(findMatches("", "x"), []);
  assert.deepEqual(findMatches("abc", ""), []);
  assert.deepEqual(findMatches("abc", "missing"), []);
});

test("next/previous wrap, handle zero results, and recover a missing/stale selection", () => {
  assert.equal(stepMatch(-1, 3, 1), 0);
  assert.equal(stepMatch(-1, 3, -1), 2);
  assert.equal(stepMatch(0, 3, -1), 2);
  assert.equal(stepMatch(2, 3, 1), 0);
  assert.equal(stepMatch(0, 3, 1), 1);
  assert.equal(stepMatch(2, 3, -1), 1);
  assert.equal(stepMatch(0, 1, 1), 0);
  assert.equal(stepMatch(0, 1, -1), 0);
  assert.equal(stepMatch(12, 2, 1), 0);
  assert.equal(stepMatch(12, 2, -1), 1);
  assert.equal(stepMatch(0, 0, 1), -1);
  assert.equal(stepMatch(0, 0, -1), -1);
});

test("long text finds matches at both ends without a rendered-window limit", () => {
  const text = "needle " + "message\n".repeat(10_000) + "NEEDLE";
  const matches = findMatches(text, "needle");
  assert.equal(matches.length, 2);
  assert.deepEqual(matches[1], { start: text.length - 6, end: text.length });
});

test("editing fields keep their find shortcut except the composer and the find bar", () => {
  const target = (field: boolean, threadField: boolean) => ({
    closest: (selector: string) => selector.includes("contenteditable") ? (field ? {} : null) : (threadField ? {} : null),
  }) as unknown as Element;
  assert.equal(canOpenThreadFind(null), true);
  assert.equal(canOpenThreadFind(target(false, false)), true);
  assert.equal(canOpenThreadFind(target(true, false)), false);
  assert.equal(canOpenThreadFind(target(true, true)), true);
});
