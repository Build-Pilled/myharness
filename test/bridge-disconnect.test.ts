import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {test} from "node:test";

test("Disconnect keeps in-flight confirmation open on Escape and exposes failure before retry",async()=>{
 const result=await promisify(execFile)(process.execPath,["test/support/bridge-disconnect-browser.mjs"],{timeout:60000});
 assert.match(result.stdout,/^PASS:/m);
});
