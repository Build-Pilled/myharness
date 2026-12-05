import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveFilename, archiveMessages, conversationHTML as buildConversationHTML, safeJSON } from "../packages/app/src/conversation-export.ts";
import { archiveMarkdown, markdown } from "../packages/app/src/markdown.ts";
import { writeConversation } from "../packages/app/electron/save-conversation.ts";
import type { Msg } from "../packages/shared/src/display-text.ts";

const stylesheet = await readFile(new URL("../packages/app/src/styles.css", import.meta.url), "utf8");
const conversationHTML = (data: Parameters<typeof buildConversationHTML>[0]) => buildConversationHTML(data, stylesheet);

const msg = (role: string, text: string, extra: Partial<Msg> = {}): Msg => ({ entry: "entry", role, text, toolCalls: [], ...extra });
const image = "data:image/png;base64,aGVsbG8=";

test("archives only chat messages, preserving original source, order, roles, dates and images", async () => {
  const source = "**Original**\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```ts\nlet x = 1;\n```";
  const messages = await archiveMessages([
    msg("system", "SYSTEM SECRET"), msg("user", "hello", { timestamp: "2026-10-03", images: [{ mimeType: "image/png" }] }),
    msg("assistant", "ACTIVITY NOTE", { toolCalls: [{ id: "t", name: "bash", arguments: { command: "TOOL SECRET" } }] }),
    msg("toolResult", "TOOL RESULT", { toolName: "bash" }), msg("assistant", source),
    msg("user", "[from other · thread]\nAn incoming message"),
  ], async () => image);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(messages[0].timestamp, "2026-10-03");
  assert.deepEqual(messages[0].images, [image]);
  assert.equal(messages[1].text, source);
  assert.match(messages[1].html!, /<table>/);
  assert.match(messages[1].html!, /data-copy/);
  assert.equal(messages[2].botSide, true);
  const html = conversationHTML({ title: "A chat", bot: "Helper", date: "2026-10-03", filename: "chat", messages });
  for (const excluded of ["SYSTEM SECRET", "ACTIVITY NOTE", "TOOL SECRET", "TOOL RESULT", "Worked for"]) assert.ok(!html.includes(excluded));
  assert.match(html, /Save as Markdown/); assert.match(html, /Save as HTML/);
});

test("raw HTML, JSON script breakout and unsafe URL schemes cannot activate", async () => {
  const evil = '</script><script>globalThis.pwned=1</script>\n\n<img src=x onerror="alert(1)">\n\n[run](javascript:alert%281%29)\n\n![bad](https://example.com/image.png)';
  const messages = await archiveMessages([msg("user", evil), msg("assistant", evil)], async () => image);
  assert.match(messages[1].html!, /&lt;script&gt;/);
  assert.ok(!messages[1].html!.includes('href="javascript:'));
  assert.ok(!messages[1].html!.includes('<img src="https://'));
  const data = { title: evil, bot: evil, date: "now", filename: "chat", messages };
  const html = conversationHTML(data);
  assert.equal((html.match(/<script\b/g) ?? []).length, 2);
  assert.deepEqual(JSON.parse(/type="application\/json">(.*?)<\/script>/s.exec(html)![1]), JSON.parse(JSON.stringify({ ...data, displayDate: "now", messages: data.messages.map((m) => ({ ...m, displayTimestamp: undefined })) })));
  assert.ok(!safeJSON(evil).includes("</script>"));
  assert.equal(JSON.parse(safeJSON("\u2028\u2029")), "\u2028\u2029");
});

test("inline Markdown images remain inert without requesting their remote source", async () => {
  const text = "![diagram](https://example.com/image.png)";let requests=0;
  const messages = await archiveMessages([msg("assistant",text)],async()=>image,async()=>{requests++;return image;});
  assert.equal(requests,0,"remote images must never be requested while saving");
  assert.equal(messages[0].text,text);assert.equal(messages[0].missingInlineImages,1);
  assert.match(messages[0].html!,/\[image not included\]/);
  const local=await archiveMessages([msg("assistant","![diagram](/image/bots/test/diagram.png)")],async()=>image,async()=>image);
  assert.match(local[0].html!,/src="data:image\/png;base64,/);
  const attachment=await archiveMessages([msg("user","Image",{images:[{mimeType:"image/svg+xml"}]})],async()=>{throw new Error("gone");});
  assert.deepEqual(attachment[0].images,[null]);
});

test("filenames are path-safe and bounded; writer never overwrites files or symlinks even concurrently", async () => {
  const name = archiveFilename("../Bot 💬", "../../A title / :", "2026-10-03T12:00:00Z");
  assert.equal(name, "Bot-A-title-2026-10-03");
  assert.ok(archiveFilename("b".repeat(500), "s".repeat(500), "2026-10-03").length <= 132);
  assert.ok(Buffer.byteLength(archiveFilename("漢".repeat(500), "漢".repeat(500), "2026-10-03")) < 200);
  const dir = await mkdtemp(join(tmpdir(), "myharness-export-"));
  try {
    const paths = await Promise.all(Array.from({ length: 5 }, (_, i) => writeConversation(dir, name, `<!doctype html>${i}`)));
    assert.equal(new Set(paths).size, 5);
    assert.equal((await readdir(dir)).length, 5);
    assert.equal(new Set(await Promise.all(paths.map((p) => readFile(p, "utf8")))).size, 5);
    await symlink(paths[0], join(dir, "link.html"));
    assert.equal(await writeConversation(dir, "link", "<!doctype html>safe"), join(dir, "link-1.html"));
    await assert.rejects(writeConversation(dir, "../escape", "<!doctype html>bad"), /filename/);
    await assert.rejects(writeConversation(dir, "okay", "bad"), /export/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Markdown link child tokens preserve formatting but escape nested raw HTML on allowed and rejected hrefs", () => {
  const payload = '<img src=x onerror=alert(1)>';
  for (const source of [`[${payload}](https://example.com)`, `[${payload}](javascript:alert%281%29)`]) {
    assert.ok(!archiveMarkdown(source).includes("<img"));
    assert.match(archiveMarkdown(source), /&lt;img/);
    assert.ok(!markdown(source).includes("<img"));
  }
  assert.match(archiveMarkdown("[**bold** and `code`](https://example.com)"), /<strong>bold<\/strong> and <code>code<\/code>/);
});

test("SVG and other image formats are embedded only as escaped image resources", async () => {
  const svg = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>');
  const messages = await archiveMessages([msg("assistant", `![SVG](${svg})`)], async () => image, async () => svg);
  assert.match(messages[0].html!, /<img src="data:image\/svg\+xml,/);
  assert.ok(!messages[0].html!.includes("<svg"));
  assert.ok(!messages[0].html!.includes("<script"));
  assert.equal(messages[0].missingInlineImages, 0);
  for (const type of ["bmp", "avif", "x-icon", "apng"]) assert.match(archiveMarkdown(`![image](data:image/${type};base64,aGVsbG8=)`), /<img src="data:image/);
  const missing = await archiveMessages([msg("assistant", "![a](https://missing.test/x) ![b](https://missing.test/x)")], async () => image, async () => { throw new Error("missing"); });
  assert.equal(missing[0].missingInlineImages, 2);
  assert.equal((missing[0].html!.match(/\[image not included\]/g) ?? []).length, 2);
});

test("header is one thin sticky row: truncating title and meta on the left, the four controls on the right", () => {
  const title = 'A "long" <title> & more';
  const html = conversationHTML({ title, bot: "Helper", date: new Date(2026, 9, 4, 21, 1).toISOString(), filename: "chat", messages: [] });
  const header = /<header>(.*?)<\/header>/s.exec(html)![1];
  assert.equal((html.match(/<header>/g) ?? []).length, 1);
  const escaped = "A &quot;long&quot; &lt;title&gt; &amp; more";
  assert.equal(header.replace(/\n/g, ""), `<div class="heading"><h1 title="${escaped}">${escaped}</h1><div class="meta">Helper · 4th Oct 2026, 9:01 PM</div></div>`
    + '<nav><button class="btn small" id="save-markdown">Save as Markdown</button><button class="btn small" id="save-html">Save as HTML</button><button class="btn small" id="select-all">Select all</button><button class="btn small" id="select-none">Select none</button></nav>');
  const css = /<style>(.*?)<\/style>/s.exec(html)![1];
  const rule = (selector: string) => new RegExp(`(?:^|[}\\s])${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  for (const decl of ["position:sticky", "top:0", "display:flex", "flex-wrap:wrap", "align-items:center", "padding:7px 16px"]) assert.ok(rule("header").includes(decl), decl);
  assert.ok(rule(".heading").includes("min-width:0"));
  for (const decl of ["overflow:hidden", "text-overflow:ellipsis", "white-space:nowrap"]) assert.ok(rule("h1,header .meta").includes(decl), decl);
  assert.ok(rule("h1").includes("font-size:14px"));
  for (const decl of ["flex-wrap:wrap", "margin-left:auto"]) assert.ok(rule("nav").includes(decl), decl);
  for (const decl of ["font-size:12px", "padding:3px 10px", "white-space:nowrap"]) assert.ok(rule("nav button").includes(decl), decl);
});


test("archive formatter freezes local ordinal dates and 12-hour edges in the document and JSON", () => {
  for (const [day, ordinal] of [[1, "1st"], [2, "2nd"], [3, "3rd"], [4, "4th"], [11, "11th"], [12, "12th"], [13, "13th"], [21, "21st"], [22, "22nd"], [23, "23rd"]] as const) {
    for (const [hour, clock] of [[0, "12:00 AM"], [12, "12:00 PM"], [21, "9:00 PM"]] as const) {
      const date = new Date(2026, 9, day, hour, 0).toISOString();
      const expected = `${ordinal} Oct 2026, ${clock}`;
      const html = conversationHTML({ title: "Dates", bot: "Bot", date, filename: "dates", messages: [{ role: "assistant", text: "reply", images: [], botSide: true, timestamp: date }] });
      assert.ok(html.includes(`Bot · ${expected}</div>`), expected);
      const data = JSON.parse(/type="application\/json">(.*?)<\/script>/s.exec(html)![1]);
      assert.equal(data.displayDate, expected);
      assert.equal(data.messages[0].displayTimestamp, expected);
      assert.equal(data.messages[0].timestamp, date);
    }
  }
});

test("light archives share app chat styles and annotation scaffolding without altering source", async () => {
  const text = '<annotations>\nThe user annotated text shown in this chat.\n1. In your reply at 9:01 PM starting "Hello":\nSelected:\n"<selected>"\n\nComment:\nKeep <comment> full contrast\n</annotations>';
  const messages = await archiveMessages([msg("user", text)], async () => image);
  assert.equal(messages[0].text, text);
  assert.match(messages[0].html!, /class="annotation-scaffold"/);
  assert.match(messages[0].html!, /class="annotation-selected">&quot;&lt;selected&gt;&quot;<\/span>/);
  assert.match(messages[0].html!, /<\/span>Keep &lt;comment&gt; full contrast<span/);
  assert.ok(!messages[0].html!.includes("<selected>"));
  const html = conversationHTML({ title: "Light", bot: "Bot", date: "now", filename: "light", messages });
  assert.match(html, /<html lang="en" class="light">/);
  assert.ok(html.includes(stylesheet));
  assert.ok(!html.includes("color-scheme:dark;--mono"));
});


test("reply model IDs and display names travel per message; missing models are never inferred", async () => {
  const messages = await archiveMessages([
    msg("assistant", "one", { model: "anthropic/opus" }), msg("assistant", "two", { model: "anthropic/opus" }),
    msg("assistant", "changed", { model: "openai/other" }), msg("assistant", "legacy"),
    msg("user", "[from firstmate · a thread]\nInbound"), msg("user", "hello", { model: "not-a-user-model" }),
  ], async () => image, undefined, { modelName: (id) => id === "anthropic/opus" ? "Opus 5.5" : "Other model", nameOf: (id) => id === "firstmate" ? "Firstmate" : undefined });
  assert.deepEqual(messages.map((m) => m.model), ["anthropic/opus", "anthropic/opus", "openai/other", undefined, undefined, undefined]);
  assert.deepEqual(messages.map((m) => m.modelName), ["Opus 5.5", "Opus 5.5", "Other model", undefined, undefined, undefined]);
  assert.equal(messages[4].speaker, "Firstmate · a thread");
  const html = conversationHTML({ title: "Models", bot: "Bot", date: "now", filename: "models", messages });
  const data = JSON.parse(/type="application\/json">(.*?)<\/script>/s.exec(html)![1]);
  assert.equal(data.messages[1].modelName, "Opus 5.5");
});
