import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesEveryWord, modelMatches, queryWords } from "../packages/app/src/model-search.ts";

const OPUS_OR = { id: "openrouter/anthropic/claude-opus-4.1", name: "Anthropic: Claude Opus 4.1", provider: "openrouter" };
const GPT_OR = { id: "openrouter/openai/gpt-5", name: "OpenAI: GPT-5", provider: "openrouter" };
const OPUS_SUB = { id: "claude-code/opus", name: "Opus", provider: "claude-code" };
const OPUS_API = { id: "anthropic/claude-opus-4-1", name: "Claude Opus 4.1", provider: "anthropic" };
const match = (m: typeof OPUS_OR, q: string) => modelMatches(m, m.provider === "claude-code" ? "Anthropic · Subscription" : m.provider === "anthropic" ? "Anthropic · API" : m.provider, q);

test("queryWords lowercases, splits on any run of whitespace and drops empty words", () => {
  assert.deepEqual(queryWords("Opus  Open\tRouter\n"), ["opus", "open", "router"]);
  assert.deepEqual(queryWords("   "), []);
  assert.deepEqual(queryWords(""), []);
});

test("every word must occur; words may sit inside a longer word", () => {
  assert.equal(matchesEveryWord("openrouter/anthropic/claude-opus", "opus open router"), true);
  assert.equal(matchesEveryWord("openrouter/anthropic/claude-opus", "opus open router mini"), false);
  assert.equal(matchesEveryWord("openrouter/anthropic/claude-opus", "sonnet"), false);
});

test("an empty or blank query matches everything", () => {
  assert.equal(matchesEveryWord("anything", ""), true);
  assert.equal(matchesEveryWord("anything", "  \t "), true);
  assert.equal(match(GPT_OR, ""), true);
});

test("OpenRouter's Opus is found whatever the word order, case or spacing", () => {
  for (const q of ["opus open router", "router opus", "OPUS openrouter", "Open Router OPUS", "  opus   open  router  "]) {
    assert.equal(match(OPUS_OR, q), true, q);
    assert.equal(match(GPT_OR, q), false, `${q}: GPT-5 has no "opus"`);
    assert.equal(match(OPUS_SUB, q), false, `${q}: the subscription Opus is not on OpenRouter`);
    assert.equal(match(OPUS_API, q), false, `${q}: the API Opus is not on OpenRouter`);
  }
});

test("the searched text covers name, id, group heading and raw provider id", () => {
  assert.equal(match(OPUS_OR, "anthropic: claude"), true, "the name");
  assert.equal(match(OPUS_OR, "opus-4.1"), true, "the id");
  assert.equal(match(OPUS_SUB, "subscription opus"), true, "the group heading");
  assert.equal(match(OPUS_SUB, "claude-code opus"), true, "the raw provider id the heading renames");
  assert.equal(match(OPUS_API, "api opus"), true);
  assert.equal(match(OPUS_API, "subscription opus"), false);
});
