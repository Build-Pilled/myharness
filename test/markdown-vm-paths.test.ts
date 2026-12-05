import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveMarkdown, markdown } from "../packages/app/src/markdown.ts";

test("Host links an entire inline-code VM path with spaces", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { myharness: { openVmPath() {} } } });
    for (const prefix of ["/home/myharness-user/", "~/"]) {
      const path = prefix + ".myharness-home/factory/context-packs/Creative Agent Skills Sources - Context Pack.md";
      const href = "file:///home/myharness-user/.myharness-home/factory/context-packs/Creative%20Agent%20Skills%20Sources%20-%20Context%20Pack.md";
      assert.equal(markdown("`" + path + "`"), `<p><code><a href="${href}" target="_blank" rel="noopener noreferrer">${path}</a></code></p>\n`);
      assert.equal(markdown("`  " + path + "  `"), `<p><code> <a href="${href}" target="_blank" rel="noopener noreferrer">${path}</a> </code></p>\n`, "trim only for path detection, preserving displayed code whitespace");
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete (globalThis as any).window;
  }
});

test("Host chat auto-links VM paths in prose and inline code, without changing authored links, code blocks or exports", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { myharness: { openVmPath() {} } } });
    const source = "See /home/myharness-user/.myharness-home/projects/readme.md. Also (`~/.myharness-home/skills/guide.md`), /home/myharness-user/.myharness-home/a(b).txt).\n\n"
      + "[**/home/myharness-user/custom** and `~/label`](https://example.com)\n\n"
      + "```\n/home/myharness-user/not-a-link\n~/also-not-a-link\n```";
    const html = markdown(source);
    assert.match(html, /href="file:\/\/\/home\/myharness-user\/\.myharness-home\/projects\/readme.md"[^>]*>\/home\/myharness-user\/\.myharness-home\/projects\/readme.md<\/a>\./);
    assert.match(html, /<code><a href="file:\/\/\/home\/myharness-user\/\.myharness-home\/skills\/guide.md"[^>]*>~\/\.myharness-home\/skills\/guide.md<\/a><\/code>/);
    assert.match(html, /href="file:\/\/\/home\/myharness-user\/\.myharness-home\/a\(b\).txt"[^>]*>\/home\/myharness-user\/\.myharness-home\/a\(b\).txt<\/a>\)\./);
    assert.match(html, /<strong>\/home\/myharness-user\/custom<\/strong> and <code>~\/label<\/code><\/a>/);
    assert.equal((html.match(/href="file:/g) ?? []).length, 3);
    assert.match(html, /<pre><code>\/home\/myharness-user\/not-a-link\n~\/also-not-a-link<\/code><\/pre>/);
    assert.ok(!archiveMarkdown(source + "\n\n[explicit](file:///home/myharness-user/file.md)").includes('href="file:'), "exports never contain file links");
    assert.match(markdown("/home/myharness-user/.myharness-home/notes.md and https://example.com"), /href="file:\/\/\/home\/myharness-user\/\.myharness-home\/notes.md" class="url"/);
    assert.doesNotMatch(markdown("`~/.myharness-home/skills/guide.md`"), /class="url"/, "inline code inherits mono without bare-URL styling");
    assert.equal((markdown("/home/myharness-user/.myharness-home/a?b#c&d.txt, ~/.myharness-home/two.md!").match(/href="file:/g) ?? []).length, 2);
    assert.match(markdown("`/home/myharness-user/.myharness-home/a?b#c&d.txt`"), /href="file:\/\/\/home\/myharness-user\/\.myharness-home\/a%3Fb%23c%26d.txt"/);
    assert.ok(!markdown("/etc/hosts /home/myharness-user-other/file prefix/home/myharness-user/file").includes('href="file:'));
    Object.defineProperty(globalThis, "window", { configurable: true, value: { myharness: { openInEditor() {} } } });
    assert.ok(!markdown(source).includes('href="file:'), "Myharness.app does not auto-link VM paths");
    delete (globalThis as any).window;
    assert.ok(!markdown(source).includes('href="file:'), "a browser or server without Host stays unchanged");
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete (globalThis as any).window;
  }
});

test("Host auto-links absolute and tilde paths across VM user home only when their file target passes the open guards", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { myharness: { openVmPath() {} } } });
    for (const [source, href] of [
      ["/home/myharness-user/projects/Plan.md", "file:///home/myharness-user/projects/Plan.md"],
      ["~/projects/Plan.md", "file:///home/myharness-user/projects/Plan.md"],
      ["`~/projects/Plan notes #?.md`", "file:///home/myharness-user/projects/Plan%20notes%20%23%3F.md"],
    ]) assert.ok(markdown(source).includes(`href="${href}"`), `link the VM-user-home path ${source}`);
    for (const path of [
      "/etc/hosts", "/home/myharness-user-other/projects/x.md",
      "/home/myharness-user/../../etc/hosts", "~/../../etc/hosts",
      "~/bad\\name.md", "~/a\0b", "~/a\x7fb",
      "~/" + "x".repeat(4100), "~/" + "é".repeat(1000),
    ]) assert.ok(!markdown("`" + path + "`").includes('href="file:'), `do not link a refused file target ${JSON.stringify(path).slice(0, 90)}`);
    const text = "/home/myharness-user/projects/Plan.md and ~/projects/Plan.md";
    assert.ok(!archiveMarkdown(text).includes('href="file:'), "display-only links never enter an archive");
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete (globalThis as any).window;
  }
});
