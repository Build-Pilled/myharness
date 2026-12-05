import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DESCRIPTION_LIMIT } from "../packages/shared/src/constants.ts";
import { truncate, myharnessBlock } from "../packages/shared/src/prompt.ts";

test("the roster description limit is 200, defined once, and the docs say so", () => {
  assert.equal(DESCRIPTION_LIMIT, 200);
  const prompt = readFileSync(new URL("../packages/shared/src/prompt.ts", import.meta.url), "utf8");
  assert.ok(!/const DESCRIPTION_LIMIT/.test(prompt), "prompt.ts imports the constant instead of defining it");
  for (const doc of ["layout.md", "prompt-contract.md"]) {
    assert.match(readFileSync(new URL(`../docs/${doc}`, import.meta.url), "utf8"), /truncated at 200 characters/);
  }
  assert.match(readFileSync(new URL("../docs/layout.md", import.meta.url), "utf8"), /200-character counter/);
});

test("truncate keeps 200 characters, and cuts a longer description to 199 plus an ellipsis", () => {
  const exact = "a".repeat(200);
  assert.equal(truncate(exact), exact);
  assert.equal(truncate(exact + "b"), "a".repeat(199) + "…");
});

test("a lead's roster line carries up to 200 characters of the description", () => {
  const block = myharnessBlock({ id: "lead", name: "Lead", botDir: "/b", system: "", skills: [], roster: [{ id: "m", description: "x".repeat(230) }] });
  assert.ok(block.includes(`- m: ${"x".repeat(199)}…`));
  assert.ok(!block.includes("x".repeat(200)));
});
