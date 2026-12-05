import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { REPO } from "./support/fixture.ts";

function runGuarded(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "myharness-home-guard-"));
  try {
    const file = join(dir, "fixture.test.mjs");
    writeFileSync(file, `import { test } from "node:test";\nimport { writeFileSync } from "node:fs";\nimport { homedir } from "node:os";\nimport { join } from "node:path";\ntest("fixture", () => { ${body} });\n`);
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    return spawnSync(process.execPath, [join(REPO, "test/support/run-tests.ts"), file], { cwd: REPO, env, encoding: "utf8", timeout: 60000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("npm test fails, naming the path, when a passing test writes into HOME", () => {
  const r = runGuarded(`writeFileSync(join(homedir(), "leak.txt"), "x");`);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^ℹ pass 1$/m, "the fixture itself passed");
  assert.match(r.stderr, /the tests wrote into HOME[\s\S]*~\/leak\.txt/);
});

test("npm test passes a run that leaves HOME untouched", () => {
  const r = runGuarded(`void writeFileSync, homedir, join;`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ℹ pass 1$/m, "the fixture ran");
});
