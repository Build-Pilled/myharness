import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHome } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { ownerAuth, startDaemon } from "./support/daemon.ts";

const FILES = 10_640;

test("Changes survives a commit with over 10k files and an oversized diff", async (t) => {
  const mock = new MockLLM();
  await mock.start();
  const { home, env } = makeHome(mock, [{ id: "solo" }]);
  const dir = join(home, "captures");
  mkdirSync(dir);
  for (let i = 0; i < FILES; i++) {
    writeFileSync(join(dir, `${String(i).padStart(5, "0")}-${"frame".repeat(30)}.txt`), "capture\n");
  }
  writeFileSync(join(dir, "00000-large.txt"), "x".repeat(512 * 1024) + "\n" + "line\n".repeat(5000));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: home, encoding: "utf8" });
  git("add", "captures");
  git("-c", "user.name=user", "-c", "user.email=user@myharness.local", "commit", "-qm", "Huge capture commit");
  const sha = git("rev-parse", "HEAD").trim();
  const { d, url } = await startDaemon(home, env);
  try {
    await t.test("list loads and reports the exact omitted-file count", async () => {
      const r = await fetch(`${url}/changes?limit=100`, { headers: ownerAuth(home) });
      assert.equal(r.status, 200, "huge file lists must not overflow the git output buffer");
      const commits = await r.json();
      const commit = commits.find((c: any) => c.sha === sha);
      assert.ok(commit, "the huge commit is listed");
      assert.equal(commit.files.length, 100);
      assert.equal(commit.filesOmitted, FILES + 1 - 100);
    });
    await t.test("complete consent path pages retain bounds and exact names", async () => {
      const all:string[]=[];let offset=0;
      do {
        const r=await fetch(`${url}/changes/${sha}/files?offset=${offset}`,{headers:ownerAuth(home)});
        assert.equal(r.status,200,"consent must load paths omitted by the preview");
        const page=await r.json();assert.ok(page.files.length<=100);
        all.push(...page.files);
        if(page.next===undefined)break;
        assert.equal(page.next,offset+100);offset=page.next;
      } while(offset<FILES+100);
      assert.equal(all.length,FILES+1);assert.equal(new Set(all).size,FILES+1);
      assert.ok(all.includes("captures/00000-large.txt"));
      assert.ok(all.some(p=>p.startsWith("captures/10639-")),"last omitted path is disclosed too");
      for(const bad of ["-1","1.2","bad","9007199254740992"])assert.equal((await fetch(`${url}/changes/${sha}/files?offset=${bad}`,{headers:ownerAuth(home)})).status,400);
    });
    await t.test("huge diff loads within the byte bound", async () => {
      const r = await fetch(`${url}/changes/${sha}`, { headers: ownerAuth(home) });
      assert.equal(r.status, 200, "an oversized diff must still return a preview");
      const diff = await r.text();
      assert.match(diff, /Huge capture commit/);
      assert.match(diff, /Diff truncated/);
      assert.ok(Buffer.byteLength(diff) <= 256 * 1024 + 200, "diff preview has a byte bound");
    });
  } finally {
    await d.stop();
    await mock.stop();
  }
});
