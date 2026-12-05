import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadAll } from "../packages/shared/src/config.ts";
import { makeHome } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";

const mock = new MockLLM();
before(() => mock.start());
after(() => mock.stop());

test('`theme = "dark"` in myharness.toml is an unknown field', () => {
  const { home } = makeHome(mock, [{ id: "alpha" }]);
  appendFileSync(join(home, "myharness.toml"), 'theme = "dark"\n');
  assert.deepEqual(loadAll(home).problems.map((p) => p.message), ['unknown field "theme"']);
});
