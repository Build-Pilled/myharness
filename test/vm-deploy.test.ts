import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("supplied deploy builds the desktop artifact before restart and reports its digest", () => {
  const recipe = readFileSync(new URL("../vm/myharness-vm.yaml", import.meta.url), "utf8");
  const deploy = recipe.split("  path: /usr/local/sbin/myharness-deploy\n")[1].split("- mode: system\n")[0]
    .split("  content: |\n")[1].split("\n").map(line => line.slice(4)).join("\n");
  const body = deploy.slice(deploy.indexOf('echo "step: build"'));
  const root = mkdtempSync(join(tmpdir(), "myharness-deploy-proof-"));
  try {
    const bin = join(root, "bin"), home = join(root, "home"), trace = join(root, "trace");
    mkdirSync(bin); mkdirSync(home);
    const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts }));
    const npm = join(bin, "npm");
    writeFileSync(npm, `#!${process.execPath}\nconst fs=require('node:fs');
const args=process.argv.slice(2); fs.appendFileSync(process.env.TRACE,'npm:'+args.join(' ')+'\\n');
if(args.join(' ')==='ci --ignore-scripts')process.exit(0);
const scripts=JSON.parse(fs.readFileSync('package.json')).scripts;
if(args[0]==='run' && args.length===2 && Object.hasOwn(scripts,args[1])){
  if(args[1]==='build:mac-app'){
    fs.mkdirSync(process.env.MYHARNESS_APP_OUT,{recursive:true});
    fs.writeFileSync(process.env.MYHARNESS_APP_OUT+'/myharness.app.tar.gz','fixture');
    fs.writeFileSync(process.env.MYHARNESS_APP_OUT+'/myharness.app.tar.gz.sha256','abc123  myharness.app.tar.gz\\n');
  }
  process.exit(0);
}
console.error('Missing script: '+args.join(' '));process.exit(1);
`);
    chmodSync(npm, 0o755);
    // Run the real post-stop body with no privileged commands or live services.
    // npm validates the actual package commands, but never installs or builds.
    const prelude = `set -uo pipefail
SRC="$PROOF_ROOT"; OUT="$PROOF_ROOT/desktop-output"; ADMIN=proof; BOT=proof; commit=1234
admin() { "$@"; }
fail() { echo "reason: $*" >&2; exit 1; }
find() { :; }
systemctl() { printf 'service:%s\\n' "$*" >> "$TRACE"; }
runuser() { return 0; }
seq() { printf '1\\n'; }
`;
    execFileSync("bash", ["-n"], { input: deploy });
    const result = spawnSync("bash", ["-c", prelude + body], {
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, PROOF_ROOT: root, TRACE: trace },
      encoding: "utf8", timeout: 10_000,
    });
    assert.equal(result.status, 0, `supplied build/restart must complete: ${result.stderr}`);
    assert.equal(result.stdout, "step: build\nstep: start\ndeployed: 1234\napp sha256: abc123\n");
    assert.deepEqual(readFileSync(trace, "utf8").trim().split("\n"), [
      "npm:ci --ignore-scripts", "npm:run build", "npm:run build:mac-app",
      "service:enable -q myharness-daemon.service", "service:start myharness-daemon.service",
    ]);
    const sums = readFileSync(new URL("../vm/SHA256SUMS", import.meta.url), "utf8");
    const expected = sums.split("\n").find(line => line.endsWith("  myharness-vm.yaml"))!.split(" ")[0];
    assert.equal(createHash("sha256").update(recipe).digest("hex"), expected, "recipe checksum is refreshed");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
