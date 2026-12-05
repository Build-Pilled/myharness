import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

// The builder is a top-level download/sign command, not an importable library.
// Exercise its actual two copy statements against a relocatable fixture without
// fetching tools or signing. Do not duplicate the copy options in this test.
const source = readFileSync(new URL("../packages/app/build-mac.ts", import.meta.url), "utf8");
const bundleCopy = source.split("\n").find(line => line.trimStart().startsWith("const bundle="))!;
const resourceCopy = source.split("\n").find(line => line.trimStart().startsWith('for(const dir of ["dist-electron","icon"])'))!;

for (const kind of ["framework", "resources"]) {
  test(`desktop ${kind} copy preserves relative symlink bytes and survives source removal`, () => {
    const root = mkdtempSync(join(tmpdir(), "myharness-bundle-copy-"));
    try {
      const unpack = join(root, "unpack"), stage = join(root, "stage"), app = join(root, "app");
      mkdirSync(stage); mkdirSync(app);
      const input = kind === "framework" ? join(unpack, "Electron.app") : join(root, "packages/app/dist-electron");
      mkdirSync(join(input, "Versions/A"), { recursive: true });
      writeFileSync(join(input, "Versions/A/Library"), "fixture");
      symlinkSync("A", join(input, "Versions/Current"));
      symlinkSync("Versions/Current/Library", join(input, "Library"));
      if (kind === "resources") mkdirSync(join(root, "packages/app/icon"));
      assert.ok(bundleCopy && resourceCopy, "builder copy statements must remain covered");
      runInNewContext(kind === "framework" ? bundleCopy : resourceCopy, { cpSync, join, unpack, stage, root, app });
      const output = kind === "framework" ? join(stage, "myharness.app") : join(app, "packages/app/dist-electron");
      assert.equal(readlinkSync(join(output, "Versions/Current")), "A", "version link target must stay byte-identical");
      assert.equal(readlinkSync(join(output, "Library")), "Versions/Current/Library", "library link target must stay byte-identical");
      rmSync(kind === "framework" ? unpack : join(root, "packages"), { recursive: true });
      assert.equal(readFileSync(join(output, "Library"), "utf8"), "fixture", "copy must not depend on the extracted source");
      assert.equal(relative(output, realpathSync(join(output, "Library"))), "Versions/A/Library");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
