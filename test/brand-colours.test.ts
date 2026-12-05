import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BRAND } from "../packages/shared/src/brand.ts";

const css = readFileSync(new URL("../packages/app/src/styles.css", import.meta.url), "utf8");
const cssBrands = ["blue", "mint", "apricot", "yellow", "rose"] as const;

function assertBrandMirrors(source: string): void {
  const mirrors = [...source.matchAll(/--brand-([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]);
  assert.equal(mirrors.length, cssBrands.length, "exactly the used brand shades, with no theme overrides or duplicates");
  assert.deepEqual(Object.fromEntries(mirrors), Object.fromEntries(cssBrands.map(name => [name, BRAND[name]])));
}

test("the app CSS brand mirrors match the shared source of truth", () => {
  assertBrandMirrors(css);
});

test("the drift guard rejects a diverged value for every CSS brand mirror", () => {
  for (const name of cssBrands) {
    const diverged = css.replace(`--brand-${name}: ${BRAND[name]};`, `--brand-${name}: #000000;`);
    assert.notEqual(diverged, css, `changed ${name} in the real stylesheet`);
    assert.throws(() => assertBrandMirrors(diverged), assert.AssertionError, name);
  }
});

test("callouts inherit the named brand mirrors in both palettes", () => {
  const mapping = {
    "callout-note": "blue", "callout-tip": "mint", "callout-important": "apricot",
    "callout-warning": "yellow", "callout-caution": "rose",
  };
  for (const [token, brand] of Object.entries(mapping)) {
    const values = [...css.matchAll(new RegExp(`--${token}:\\s*([^;]+);`, "g"))].map(([, value]) => value.trim());
    assert.deepEqual(values, [`var(--brand-${brand})`], token);
  }
});
