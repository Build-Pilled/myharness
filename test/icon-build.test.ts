import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const sourceIcon = join(root, "packages/app/icon");
const signature = Buffer.from("89504e470d0a1a0a", "hex");
function dimensions(png: Buffer) {
  assert.deepEqual(png.subarray(0, 8), signature);
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

test("Linux icon build produces the complete PNG and ICNS artwork without Mac tools", { skip: process.platform !== "linux" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "icon-build-test-"));
  try {
    const icon = join(dir, "packages/app/icon");
    mkdirSync(icon, { recursive: true });
    for (const name of ["build.ts", "raster.cjs"]) cpSync(join(sourceIcon, name), join(icon, name));
    writeFileSync(join(dir, "package.json"), '{"type":"module"}');
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const home = join(dir, "home"); mkdirSync(home);
    const result = spawnSync(process.execPath, [join(icon, "build.ts")], {
      cwd: dir, env: { ...process.env, HOME: home, TMPDIR: dir }, encoding: "utf8", timeout: 90_000,
    });
    assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
    for (const [name, size] of [["myharness.png", 1024], ["host.png", 1024], ["tray.png", 16], ["tray@2x.png", 32], ["host-tray.png", 16], ["host-tray@2x.png", 32]] as const) {
      assert.deepEqual(dimensions(readFileSync(join(icon, name))), [size, size], name);
    }
    const sizes = new Map<string, number>([["icp4", 16], ["ic11", 32], ["icp5", 32], ["ic12", 64], ["ic07", 128], ["ic13", 256], ["ic08", 256], ["ic14", 512], ["ic09", 512], ["ic10", 1024]]);
    for (const name of ["myharness", "host"]) {
      const data = readFileSync(join(icon, `${name}.icns`));
      assert.equal(data.toString("ascii", 0, 4), "icns");
      assert.equal(data.readUInt32BE(4), data.length);
      const seen = new Set();
      let offset = 8;
      while (offset < data.length) {
        const type = data.toString("ascii", offset, offset + 4);
        const length = data.readUInt32BE(offset + 4);
        assert.ok(length > 8 && offset + length <= data.length);
        assert.ok(sizes.has(type) && !seen.has(type), type);
        assert.deepEqual(dimensions(data.subarray(offset + 8, offset + length)), [sizes.get(type), sizes.get(type)], type);
        seen.add(type); offset += length;
      }
      assert.equal(offset, data.length);
      assert.deepEqual(seen, new Set(sizes.keys()));
    }
    for (const name of ["myharness.svg", "host.svg", "logo.svg", "logo-light.svg", "favicon.svg"]) assert.match(readFileSync(join(icon, name), "utf8"), /<svg /);
    assert.notDeepEqual(readFileSync(join(icon, "host.png")), readFileSync(join(icon, "myharness.png")), "paired artwork remains distinct");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
