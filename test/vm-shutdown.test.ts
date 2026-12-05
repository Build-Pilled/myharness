import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";
import { HOST_SHUTDOWN_SCRIPT, checkShutdownScript, runShutdownScript, type ShutdownLine } from "../packages/app/electron/host-shutdown.ts";
import { readOutcome, shutdownResultText } from "../packages/app/src/vm-shutdown.ts";

const root = mkdtempSync(join(tmpdir(), "myharness-vm-shutdown-"));
const argsLog = join(root, "args.log");
const stub = join(root, "shutdown.cjs");
writeFileSync(stub, `const {appendFileSync} = require('node:fs');
appendFileSync(${JSON.stringify(argsLog)}, process.argv.slice(2).join(' ')+'\\n');
(async()=>{
 console.log('host is Running.');
 await new Promise(r=>setTimeout(r,50)); console.error('a warning line');
 await new Promise(r=>setTimeout(r,50));
 if(process.argv.includes('--force')) {console.log('forced run');return;}
 switch(process.env.MYHARNESS_TEST_EXIT){
 case 'refuse':console.error('busy: first-bot/sess-one');console.error('busy: keeper/b2f9.2');process.exitCode=3;break;
 case 'fail':console.error('reason: cannot read the VM status.');process.exitCode=1;break;
 case 'usage':process.exitCode=2;break;
 case 'already':console.log('result: already-stopped');break;
 default:console.log('host is Stopped (the stop took 3 s).');
 }
})();`);
chmodSync(stub, 0o755);
test.after(() => rmSync(root, { recursive: true, force: true }));

const argv = () => readFileSync(argsLog, "utf8").split("\n").filter((l) => l.length);

const runStub = (mode: string, opts: { force?: boolean } = {}) => {
  const lines: ShutdownLine[] = [];
  const prev = process.env.MYHARNESS_TEST_EXIT;
  process.env.MYHARNESS_TEST_EXIT = mode;
  const done = runShutdownScript({ force: opts.force, script: stub, onLine: (l) => lines.push(l) });
  if (prev === undefined) delete process.env.MYHARNESS_TEST_EXIT; else process.env.MYHARNESS_TEST_EXIT = prev;
  return { done, lines };
};

test("the default script is the bundled clean-stop program", () => {
  assert.match(HOST_SHUTDOWN_SCRIPT, /packages\/app\/electron\/clean-stop\.cjs$/);
});

test("runner: streams stdout and stderr lines in arrival order and resolves the exit code", async () => {
  const { done, lines } = runStub("");
  assert.deepEqual(await done, { code: 0 });
  assert.deepEqual(lines, [
    { stream: "out", text: "host is Running." },
    { stream: "err", text: "a warning line" },
    { stream: "out", text: "host is Stopped (the stop took 3 s)." },
  ]);
});

test("runner: passes --force only when asked, never on a plain run", async () => {
  await runStub("").done;
  assert.deepEqual(argv(), []);
  await runStub("", { force: true }).done;
  assert.deepEqual(argv(), ["--force"]);
});

test("runner: exit 3, 1 and 2 come back as their codes", async () => {
  assert.deepEqual(await (await runStub("refuse")).done, { code: 3 });
  assert.deepEqual(await (await runStub("fail")).done, { code: 1 });
  assert.deepEqual(await (await runStub("usage")).done, { code: 2 });
});

test("runner: a missing or not-executable script is a clear error before anything runs", async () => {
  await assert.rejects(runShutdownScript({ script: join(root, "not-there.sh"), onLine: () => {} }), /missing or not executable/);
  const quiet = join(root, "quiet.sh");
  writeFileSync(quiet, "#!/bin/bash\ntrue\n");
  assert.equal(checkShutdownScript(quiet).ok, false);
  await assert.rejects(runShutdownScript({ script: quiet, onLine: () => {} }), /missing or not executable/);
  rmSync(quiet, { force: true });
});

test("outcome: exit 0 maps to Stopped or Already stopped from the script's own words", async () => {
  const stopped = runStub("");
  await stopped.done;
  assert.deepEqual(readOutcome(0, stopped.lines), { kind: "stopped" });
  assert.equal(shutdownResultText(readOutcome(0, stopped.lines)), "Stopped.");
  const already = runStub("already");
  await already.done;
  assert.deepEqual(readOutcome(0, already.lines), { kind: "already" });
  assert.equal(shutdownResultText(readOutcome(0, already.lines)), "Already stopped.");
});

test("outcome: exit 3 lists the busy bot turns the script printed", async () => {
  const refused = runStub("refuse");
  await refused.done;
  const outcome = readOutcome(3, refused.lines);
  assert.deepEqual(outcome, { kind: "refused", busy: ["first-bot/sess-one", "keeper/b2f9.2"] });
  assert.ok(shutdownResultText(outcome).startsWith("Refused"));
});

test("outcome: exit 1 carries the script's reason; exit 2 and spawn failures are clear errors", async () => {
  const failed = runStub("fail");
  await failed.done;
  assert.deepEqual(readOutcome(1, failed.lines), { kind: "failed", reason: "cannot read the VM status." });
  assert.equal(shutdownResultText(readOutcome(1, failed.lines)), "Failed — cannot read the VM status.");
  assert.match(shutdownResultText(readOutcome(2, [])), /Myharness bug/);
  assert.match(shutdownResultText(readOutcome(null, [], { error: "spawn EACCES" })), /spawn EACCES/);
  assert.deepEqual(readOutcome(3, [{ stream: "err", text: "refused with no list" }]), { kind: "refused", busy: ["the daemon reported running turns; see the output"] });
});

const electronSuite = await electronSkip();
test("real Electron: Shutdown VM runs the script only on a press, streams output, refuses with the busy turns, and only Stop anyway forces", { skip: electronSuite }, async () => {
  const runEl = await promisify(execFile)(process.execPath, ["test/support/vm-shutdown-electron.mjs"], { timeout: 180000 })
    .catch((e) => { throw new Error(`Electron suite failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(runEl.stdout, /^PASS: /m);
});

test("real Electron: the Host shell serves the same Shutdown VM section — its own bridge and trust guard, one run at a time, a mid-run connect held until the run settles — and only ever runs the stub", { skip: electronSuite }, async () => {
  const runEl = await promisify(execFile)(process.execPath, ["test/support/vm-shutdown-host-electron.mjs"], { timeout: 240000 })
    .catch((e) => { throw new Error(`Electron suite failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(runEl.stdout, /^PASS: /m);
});
