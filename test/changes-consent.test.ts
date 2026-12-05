import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {test} from "node:test";

test("Changes consent discloses every path before confirmation, blocks partial/failed reads, reloads and cancels safely",async()=>{
 const result=await promisify(execFile)(process.execPath,["test/support/changes-consent-browser.mjs"],{timeout:60000});
 assert.match(result.stdout,/^PASS:/m);
});
