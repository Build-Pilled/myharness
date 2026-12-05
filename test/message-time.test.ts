import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { messageTime } from "../packages/app/src/message-time.ts";

test("local message time uses a 12-hour clock, unpadded hour, padded minutes and uppercase period", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 9, 3, 12).getTime() });
  for (const [hour, minute, expected] of [[0, 0, "12:00 AM"], [8, 8, "8:08 AM"], [10, 35, "10:35 AM"], [12, 0, "12:00 PM"], [20, 8, "8:08 PM"], [23, 59, "11:59 PM"]] as const) {
    assert.equal(messageTime(new Date(2026, 9, 3, hour, minute, 42).toISOString()), expected);
  }
  for (const [date, expected] of [
    [new Date(2026, 9, 2, 15, 42), "Oct 02, 3:42 PM"],
    [new Date(2025, 9, 3, 0, 0), "Oct 03, 12:00 AM"],
    [new Date(2025, 9, 2, 23, 59), "Oct 02 2025, 11:59 PM"],
    [new Date(2026, 9, 4, 15, 42), "Oct 04, 3:42 PM"],
  ] as const) assert.equal(messageTime(date.toISOString()), expected);
  t.mock.timers.setTime(new Date(2028, 1, 29, 12).getTime());
  assert.equal(messageTime(new Date(2027, 1, 28, 15, 42).toISOString()), "Feb 28 2027, 3:42 PM");
  assert.equal(messageTime(new Date(2027, 2, 1, 15, 42).toISOString()), "Mar 01, 3:42 PM");
  assert.equal(messageTime(undefined), undefined);
  assert.equal(messageTime(""), undefined);
  assert.equal(messageTime("bad timestamp"), undefined);
});

test("stored timestamps convert to the viewer's local timezone, including daylight saving", () => {
  const module = new URL("../packages/app/src/message-time.ts", import.meta.url).href;
  const script = `import { mock } from 'node:test'; import { messageTime } from ${JSON.stringify(module)}; mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 4, 12).getTime() }); console.log(JSON.stringify([messageTime('2026-10-04T03:08:00Z'), messageTime('2026-01-04T03:08:00Z')]));`;
  for (const [TZ, expected] of [["America/Los_Angeles", ["Oct 03, 8:08 PM", "Jan 03, 7:08 PM"]], ["Asia/Kolkata", ["8:38 AM", "Jan 04, 8:38 AM"]], ["UTC", ["3:08 AM", "Jan 04, 3:08 AM"]]] as const) {
    assert.deepEqual(JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, TZ }, encoding: "utf8" })), expected);
  }
});
