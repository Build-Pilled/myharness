import assert from "node:assert/strict";
import { test } from "node:test";
import { fitMenu } from "../packages/app/src/menu-position.ts";

test("finder menu keeps its anchor away from edges", () => {
  assert.deepEqual(fitMenu(400, 150, 190, 140, 800, 600), { x: 400, y: 150 });
  assert.deepEqual(fitMenu(790, 590, 190, 140, 800, 600), { x: 602, y: 452 });
  assert.deepEqual(fitMenu(-10, -20, 190, 140, 800, 600), { x: 8, y: 8 });
});

test("position uses actual content size: copy ID, folders, constrained oversized menus", () => {
  assert.deepEqual(fitMenu(790, 590, 300, 182, 800, 600), { x: 492, y: 410 });
  assert.deepEqual(fitMenu(790, 590, 784, 584, 800, 600), { x: 8, y: 8 });
  assert.deepEqual(fitMenu(790, 590, 190, 182, 400, 300), { x: 202, y: 110 });
});
