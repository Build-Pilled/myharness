import assert from "node:assert/strict";
import { test } from "node:test";
import { markdown, archiveMarkdown } from "../packages/app/src/markdown.ts";
import { archiveMessages } from "../packages/app/src/conversation-export.ts";

test("five alert types render with labels, case-insensitively, preserving body Markdown", () => {
  for (const type of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
    for (const label of [type, type.toLowerCase()]) {
      const html = markdown(`> [!${label}]\n> **Body** and [reference][ref].\n>\n> - One\n> - Two\n\n[ref]: https://example.com`);
      assert.match(html, new RegExp(`class="callout callout-${type.toLowerCase()}"`));
      assert.ok(html.includes(`<div class="callout-label">${type}</div>`));
      assert.match(html, /<strong>Body<\/strong>/);
      assert.match(html, /href="https:\/\/example.com"/);
      assert.match(html, /<li>Two<\/li>/);
      assert.ok(!html.includes(`[!${label}]`));
    }
  }
});

test("only a recognized marker occupying the first line becomes a callout", () => {
  for (const source of ["> Plain quote", "> [!UNKNOWN]\n> Body", "> [!NOTE] not a marker line", "> first\n> [!TIP]", "[!NOTE]\nBody", "```\n> [!NOTE]\n```", "> \\[!NOTE]\n> literal"]) {
    assert.ok(!markdown(source).includes('class="callout'), source);
  }
  assert.equal(markdown("> Plain quote"), "<blockquote>\n<p>Plain quote</p>\n</blockquote>\n");
  assert.match(markdown("> [!UNKNOWN]\n> Body"), /\[!UNKNOWN\]/);
});

test("empty, multi-paragraph and nested callouts remain well-formed and escape HTML", () => {
  assert.equal(markdown("> [!NOTE]"), '<blockquote class="callout callout-note"><div class="callout-label">NOTE</div>\n</blockquote>\n');
  const source = "> [!IMPORTANT]\n>\n> Decision <script>alert(1)</script>\n>\n> > [!TIP]\n> > Nested **body**\n\nOutside";
  const once = markdown(source);
  assert.match(once, /&lt;script&gt;/);
  assert.match(once, /callout-tip/);
  assert.match(once, /<strong>body<\/strong>/);
  assert.match(once, /<\/blockquote>\n<p>Outside<\/p>/);
  assert.equal(markdown(source), once, "repeated rendering must not mutate source or tokens");
});

test("archive shares app callout markup while retaining original source for Markdown export and copying", async () => {
  for (const type of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
    const source = `> [!${type}]\n> A **decision**`;
    const html = archiveMarkdown(source);
    assert.equal(html, markdown(source));
    assert.ok(!html.includes(`[!${type}]`));
    assert.match(html, /<strong>decision<\/strong>/);
    assert.match(html, new RegExp(`class="callout callout-${type.toLowerCase()}"`));
    const messages = await archiveMessages([{ role: "assistant", entry: "reply", text: source, toolCalls: [] }], async () => "");
    assert.equal(messages[0].text, source);
    assert.equal(messages[0].html, html);
  }
});


test("archive shares app link and Markdown markup except deliberate offline safety policies", () => {
  for (const source of [
    "https://example.com/path", "[https://example.com/](https://example.com)", "[Label **bold**](https://example.com)",
    "[person@example.com](mailto:person@example.com)", "> Plain quote", "> [!UNKNOWN]\n> Kept literal",
    "> [!IMPORTANT]\n> Body <script>no()</script>\n>\n> > [!TIP]\n> > Nested **body**",
    "| A | B |\n| - | - |\n| 1 | 2 |", "```ts\nconst x = 1;\n```", "- [x] Done\n- [ ] Pending",
  ]) assert.equal(archiveMarkdown(source), markdown(source), source);
  assert.match(archiveMarkdown("https://example.com"), /class="url"/);
  assert.ok(!archiveMarkdown("[file](file:///private/secret)").includes("href="), "file URLs stay inert offline");
  assert.ok(!archiveMarkdown("[bad](javascript:alert%281%29)").includes("href="), "unsafe URLs stay inert offline");
  assert.equal(archiveMarkdown("![remote](https://example.com/image.png)"), "<p>[image not included]</p>\n");
});
