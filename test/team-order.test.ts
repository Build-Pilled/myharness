import assert from "node:assert/strict";
import { browserSkip } from "./support/browser-runtime.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { moveSection, reconcile, sameOrder, shown } from "../packages/app/src/team-order.ts";

const ids = (...teams: string[]) => [...teams.map((t) => `team:${t}`), "bots", "threads"];

test("a first run stores the daemon's order: teams (by file name), then Bots, then Bot threads", () => {
  assert.deepEqual(reconcile([], ids("a", "b")), ["team:a", "team:b", "bots", "threads"]);
  assert.deepEqual(reconcile([], ids()), ["bots", "threads"]);
});

test("a new team is appended at the end: right-most column, bottom-most section", () => {
  assert.deepEqual(reconcile(["team:b", "team:c", "bots", "threads"], ids("a", "b", "c")), ["team:b", "team:c", "bots", "threads", "team:a"]);
  assert.deepEqual(reconcile(["bots", "team:b", "threads", "team:c"], ids("a", "b", "c")), ["bots", "team:b", "threads", "team:c", "team:a"]);
  assert.deepEqual(reconcile(["team:z", "bots", "threads"], ids("a", "b", "z")), ["team:z", "bots", "threads", "team:a", "team:b"]);
  const stored = ["threads", "team:b", "bots", "team:a"];
  assert.equal(sameOrder(reconcile(stored, ids("a", "b")), stored), true);
});

test("a team that is gone stays stored but is not shown; back again, it keeps its place", () => {
  const stored = ["team:a", "team:b", "team:c", "bots", "threads"];
  const now = ids("a", "c");
  assert.deepEqual(reconcile(stored, now), stored, "nothing is dropped or reordered");
  assert.deepEqual(shown(stored, now), ["team:a", "team:c", "bots", "threads"]);
  const withD = reconcile(stored, ids("a", "c", "d"));
  assert.deepEqual(shown(withD, ids("a", "c", "d")), ["team:a", "team:c", "bots", "threads", "team:d"]);
  assert.deepEqual(shown(withD, ids("a", "b", "c", "d")), ["team:a", "team:b", "team:c", "bots", "threads", "team:d"]);
});

test("a renamed team keeps its place (the name is not the id); a renamed file is a new team, last", () => {
  const stored = ["team:a", "team:b", "bots", "threads"];
  assert.deepEqual(shown(reconcile(stored, ids("a", "b")), ids("a", "b")), stored);
  const renamed = ids("a2", "b");
  assert.deepEqual(shown(reconcile(stored, renamed), renamed), ["team:b", "bots", "threads", "team:a2"]);
});

test("moving a section puts it before or after its target; one list serves both views", () => {
  const stored = ["team:a", "team:b", "bots", "team:c", "threads"];
  assert.deepEqual(moveSection(stored, "team:c", "team:a"), ["team:c", "team:a", "team:b", "bots", "threads"]);
  assert.deepEqual(moveSection(stored, "team:a", "team:c", true), ["team:b", "bots", "team:c", "team:a", "threads"]);
  assert.deepEqual(moveSection(stored, "bots", "team:a"), ["bots", "team:a", "team:b", "team:c", "threads"]);
  assert.deepEqual(moveSection(stored, "team:a", "bots", true), ["team:b", "bots", "team:a", "team:c", "threads"]);
  assert.deepEqual(moveSection(stored, "threads", "team:a"), ["threads", "team:a", "team:b", "bots", "team:c"]);
  const columnsOf = (o: string[]) => o.filter((x) => x !== "threads");
  assert.deepEqual(columnsOf(moveSection(stored, "threads", "team:a")), ["team:a", "team:b", "bots", "team:c"]);
  assert.equal(moveSection(stored, "team:a", "team:a"), stored);
  assert.equal(moveSection(stored, "team:x", "team:a"), stored);
  assert.equal(moveSection(stored, "team:a", "team:x"), stored);
  assert.ok(sameOrder(moveSection(stored, "team:a", "team:b"), stored), "a before its right neighbour is where it is");
});

test("real renderer: lead-less team renders; column drag (teams and Bots) reorders the map and sidebar, member drag unchanged, new team last, restart", { skip: browserSkip() }, async () => {
  await promisify(execFile)(process.execPath, ["test/support/team-order-browser.mjs"], { timeout: 60000 });
});
