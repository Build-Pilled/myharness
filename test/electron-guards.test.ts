import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyLink, isAppSender, onOrigin, openTarget } from "../packages/app/electron/guards.ts";

test("links: every scheme goes to the system's handler, normalised; javascript: and file: are not external", () => {
  for (const [url, href] of [["https://example.com/a b?c=1", "https://example.com/a%20b?c=1"], ["HTTPS://EXAMPLE.COM/", "https://example.com/"], ["mailto:a@b.c", "mailto:a@b.c"],
    ["vscode://file/Users/x/a.ts:3", "vscode://file/Users/x/a.ts:3"], ["vscode-remote://ssh-remote+host/home/f", "vscode-remote://ssh-remote+host/home/f"], ["slack://channel?team=T", "slack://channel?team=T"],
    ["obsidian://open?vault=v", "obsidian://open?vault=v"], ["x-apple.systempreferences:com.apple.preference.security", "x-apple.systempreferences:com.apple.preference.security"], ["smb://h/s", "smb://h/s"], ["ftp://x/", "ftp://x/"]]) {
    assert.deepEqual(classifyLink(url), { kind: "external", url: href }, url);
  }
  for (const bad of ["javascript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "JaVaScRiPt:alert(1)", "\njavascript:alert(1)", "about:blank", "//example.com/", "example.com", "", undefined, null, 5, {}]) {
    assert.equal(classifyLink(bad), undefined, JSON.stringify(bad));
  }
});

test("links: file: is a path on this Mac, decoded; another host or an encoded slash is nothing", () => {
  assert.deepEqual(classifyLink("file:///Users/x/My%20Notes.md"), { kind: "file", path: "/Users/x/My Notes.md" });
  assert.deepEqual(classifyLink("file://localhost/etc/hosts"), { kind: "file", path: "/etc/hosts" });
  assert.deepEqual(classifyLink("FILE:///etc/hosts?x=1#y"), { kind: "file", path: "/etc/hosts" });
  for (const bad of ["file://evil.example/etc/hosts", "file:///a%2Fb"]) assert.equal(classifyLink(bad), undefined, bad);
});

test("navigation: only the daemon's own origin", () => {
  assert.equal(onOrigin("http://127.0.0.1:7797/#x", "http://127.0.0.1:7797"), true);
  for (const off of ["http://127.0.0.1:7778/", "https://127.0.0.1:7797/", "http://127.0.0.1.evil.test:7797/", "http://127.0.0.1:7797@evil.test/", "file:///etc/hosts", "javascript:alert(1)", "data:text/html,x", "not a url", ""]) {
    assert.equal(onOrigin(off, "http://127.0.0.1:7797"), false, off);
  }
  assert.equal(onOrigin("http://127.0.0.1:7797/", undefined), false);
});

test("senders: the app window's main frame on the daemon's origin, and nothing else", () => {
  const main = { url: "http://d:1/" }, wc = { mainFrame: main }, win = { webContents: wc };
  assert.equal(isAppSender({ sender: wc, senderFrame: main }, win, "http://d:1"), true);
  assert.equal(isAppSender({ sender: {}, senderFrame: main }, win, "http://d:1"), false, "another window");
  assert.equal(isAppSender({ sender: wc, senderFrame: { url: "http://d:1/" } }, win, "http://d:1"), false, "a subframe");
  assert.equal(isAppSender({ sender: wc, senderFrame: { url: "http://e:1/" } as typeof main }, { webContents: { mainFrame: { url: "http://e:1/" } } } as never, "http://d:1"), false, "the wrong origin");
  assert.equal(isAppSender({ sender: wc, senderFrame: null }, win, "http://d:1"), false, "a frame that is gone");
  assert.equal(isAppSender({ sender: wc, senderFrame: main }, undefined, "http://d:1"), false, "no window");
  assert.equal(isAppSender({ sender: wc, senderFrame: main }, win, undefined), false, "no daemon origin yet");
});

test("open targets: any path opens, relative ones from the home; a program is revealed; the resolved path is judged", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "myharness-open-target-")));
  const home = join(root, "home"), out = join(root, "out");
  mkdirSync(join(home, "skills"), { recursive: true }); mkdirSync(join(out, "Fake.app"), { recursive: true });
  const file = (name: string, mode = 0o644) => { writeFileSync(join(out, name), ""); chmodSync(join(out, name), mode); };
  file("n.txt"); file("run", 0o755); file("x.COMMAND"); file("s.sh"); file("w.webloc"); file("i.pkg"); file("m.mobileconfig"); file("a.jar");
  symlinkSync(join(out, "Fake.app"), join(out, "link.txt")); symlinkSync(join(out, "n.txt"), join(out, "app.app.link")); symlinkSync(join(root, "nowhere"), join(out, "dangling.txt"));
  const open = (p: string) => ({ action: "open", path: p }), reveal = (p: string) => ({ action: "reveal", path: p });
  assert.deepEqual(openTarget(home, "skills"), open(join(home, "skills")));
  assert.deepEqual(openTarget(home, "../out/n.txt"), open(join(out, "n.txt")), "relative paths may leave the home");
  assert.deepEqual(openTarget(home, join(out, "n.txt")), open(join(out, "n.txt")));
  assert.deepEqual(openTarget(home, `file://${join(out, "n.txt")}`), open(join(out, "n.txt")));
  assert.deepEqual(openTarget(home, join(out, "new", "x.md")), open(join(out, "new", "x.md")), "missing: the system says so");
  assert.deepEqual(openTarget(home, join(out, "app.app.link")), open(join(out, "n.txt")), "a link is judged by what it points at");
  assert.deepEqual(openTarget(home, out), open(out), "a folder");
  for (const name of ["Fake.app", "Fake.app/", "run", "x.COMMAND", "s.sh", "w.webloc", "i.pkg", "m.mobileconfig", "a.jar", "Nope.app", "link.txt", "dangling.txt"]) {
    const r = openTarget(home, join(out, name));
    assert.equal(r.action, "reveal", name);
  }
  assert.equal(openTarget(home, join(out, "link.txt")).path, join(out, "Fake.app"));
  assert.equal(openTarget(home, "/bin/ls").action, "reveal");
  assert.equal(openTarget(home, "/etc/hosts").action, "open");
  for (const bad of ["", "a\0b", "file:///a%00b", "file://evil.example/x", 5, null, undefined, {}, ["skills"]]) assert.throws(() => openTarget(home, bad), /Not a path/, JSON.stringify(bad));
});

test("open targets: Finder's alias files and a volume that ignores case (APFS)", { skip: process.platform !== "darwin" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "myharness-open-alias-")));
  writeFileSync(join(root, "plain"), "");
  writeFileSync(join(root, "alias"), "");
  execFileSync("/usr/bin/xattr", ["-wx", "com.apple.FinderInfo", "61 6c 69 73 4d 41 43 53 80 00" + " 00".repeat(22), join(root, "alias")]);
  writeFileSync(join(root, "flagged"), "");
  execFileSync("/usr/bin/xattr", ["-wx", "com.apple.FinderInfo", "00 00 00 00 00 00 00 00 80 00" + " 00".repeat(22), join(root, "flagged")]);
  assert.equal(openTarget(root, "plain").action, "open");
  assert.equal(openTarget(root, "alias").action, "reveal", "type alis");
  assert.equal(openTarget(root, "flagged").action, "reveal", "alias flag");
  mkdirSync(join(root, "Fake.app"));
  if (existsSync(join(root, "FAKE.APP"))) {
    assert.deepEqual(openTarget(root, "FAKE.APP"), { action: "reveal", path: join(root, "Fake.app") }, "the case on disk");
    assert.deepEqual(openTarget(join(root, "PLAIN", ".."), "plain"), { action: "open", path: join(root, "plain") }, "a home written in another case");
  }
});
