import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const playwright = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE!).href);
const servers = new Set<any>();
const stop = () => { for (const server of servers) server.process()?.kill("SIGTERM"); };
process.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stop(); process.exit(1); });
let appServer: Server | undefined;
const dir = await mkdtemp(join(tmpdir(), "myharness-archive-browser-"));
try {
  const module = join(dir, "export.mjs");
  await build({ entryPoints: [resolve("packages/app/src/conversation-export.ts")], outfile: module, bundle: true, minify: true, format: "esm", platform: "browser", target: "es2022" });
  const { archiveMessages, conversationHTML } = await import(pathToFileURL(module).href);
  const source = '> [!TIP]\n> A **saved tip**\n\nhttps://example.com/bare\n\n**Keep me**\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nconsole.log("safe")\n```\n\n- [x] Done\n- [ ] Pending\n\n</script><script>window.pwned=1</script>\n\n[bad](javascript:alert%281%29)\n\n[<img src=x onerror=window.pwned=2>](https://example.com)\n\n[<img src=x onerror=window.pwned=3>](javascript:alert%281%29)';
  const svg = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" onload="window.pwned=4"><script>window.pwned=5; window.top.pwned=6</script><rect width="30" height="30" fill="red"/><image href="https://should-not-load.test/x.png" width="10" height="10"/></svg>').toString("base64");
  const messages = await archiveMessages([
    { entry: "1", role: "user", text: "DROP ME", toolCalls: [] },
    { entry: "2", role: "assistant", text: "TOOL NOTE", toolCalls: [{ id: "x", name: "bash", arguments: { command: "SECRET" } }] },
    { entry: "3", role: "toolResult", text: "SECRET RESULT", toolCalls: [] },
    { entry: "4", role: "assistant", text: source + "\n\n![SVG](https://example.test/badge.svg)\n\n![missing](https://example.test/missing.png)", timestamp: "2026-10-03T12:00:00Z", model: "anthropic/opus", toolCalls: [] },
    { entry: "5", role: "user", text: 'Attached picture\n\n<annotations>\nThe user annotated text shown in this chat.\n1. In your reply at 9:01 PM starting "Keep":\nSelected:\n"Keep me"\n\nComment:\nA real comment\n</annotations>', images: [{ mimeType: "image/png" }, { mimeType: "image/svg+xml" }, { mimeType: "image/png" }], toolCalls: [] },
  ], async (_: unknown, i: number) => {
    if (i === 2) throw new Error("Unreadable attachment");
    return i === 1 ? svg : "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  }, async (url: string) => {
    if (url.endsWith("badge.svg")) return svg;
    throw new Error("Unreadable inline image");
  }, { modelName: () => "Opus 5.5" });
  const fontData = new Map<string, string>();
  const css = await readFile("packages/app/src/styles.css", "utf8");
  for (const match of css.matchAll(/url\(["']?([^"')]+)["']?\)/g)) fontData.set(match[1], (await readFile(join("packages/app/assets", match[1]))).toString("base64"));
  const fontCSS = (await readFile("packages/app/src/styles.css", "utf8")).replace(/url\(["']?([^"')]+)["']?\)/g, (_all, url) => `url("data:font/woff2;base64,${fontData.get(url)}")`);
  const fixture = join(dir, "chat.html");
  await writeFile(fixture, conversationHTML({ title: "Saved chat", bot: "Bot", date: "2026-10-03", filename: "Bot-chat-2026-10-03", messages }, fontCSS));
  await build({ stdin: { contents: `import {render} from 'preact'; import {SaveConversation} from './packages/app/src/save-conversation.tsx'; render(<SaveConversation bot="bot" name="Bot" session="fixture"/>,document.getElementById('root'));`, resolveDir: resolve("."), loader: "tsx" }, outfile: join(dir, "app.js"), bundle: true, minify: true, format: "esm", jsx: "automatic", jsxImportSource: "preact" });
  const assetRequests: string[] = [];
  appServer = createServer(async (req, res) => {
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    const path = req.url ?? "/";
    try {
      if (path === "/") { res.setHeader("content-type", "text/html"); res.end(await readFile("packages/app/src/index.html")); }
      else if (path === "/app/app.js") { res.setHeader("content-type", "text/javascript"); res.end(await readFile(join(dir, "app.js"))); }
      else if (path === "/app/styles.css") { assetRequests.push(path); res.setHeader("content-type", "text/css"); res.end(css); }
      else if (/^\/app\/fonts\/[\w.-]+$/.test(path)) { assetRequests.push(path); res.end(await readFile(join("packages/app/assets", path.slice(5)))); }
      else if (path === "/sessions/bot/fixture") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ session: { id: "fixture", title: "Saved chat" }, messages: [{ entry: "one", role: "assistant", text: "> [!TIP]\n> A saved tip", model: "anthropic/opus", timestamp: "2026-10-03T12:00:00Z", toolCalls: [] }] }));
      } else if (path === "/models") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify([{ id: "anthropic/opus", name: "Opus 5.5" }])); }
      else { assetRequests.push(path); res.writeHead(404).end(); }
    } catch (e) { res.writeHead(500).end(String(e)); }
  });
  await new Promise<void>((resolve) => appServer!.listen(0, "127.0.0.1", resolve));
  const address = appServer.address() as { port: number };
  for (const engine of ["chromium", "webkit", "firefox"]) {
    const server = await playwright[engine].launchServer(engine === "chromium" ? {
      args: ["--use-mock-keychain", "--password-store=basic"],
      ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
    } : {});
    servers.add(server);
    const browser = await playwright[engine].connect(server.wsEndpoint());
    try {
      const context = await browser.newContext({ acceptDownloads: true });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${address.port}`);
      const [saved] = await Promise.all([
        page.waitForEvent("download", { timeout: 5000 }),
        page.getByRole("button", { name: "Save", exact: true }).click(),
      ]);
      const savedFromApp = join(dir, `${engine}-saved-from-app.html`);
      await saved.saveAs(savedFromApp);
      await page.goto(pathToFileURL(savedFromApp).href);
      assert.equal(await page.locator("html").getAttribute("class"), "light");
      assert.match(await page.locator("article.bot label").innerText(), /Opus 5.5/);
      assert.equal(await page.locator(".callout-tip .callout-label").innerText(), "TIP");
      assert.ok(assetRequests.includes("/app/styles.css"));
      assert.ok(assetRequests.some((path) => path.startsWith("/app/fonts/")));
      assert.ok(!assetRequests.some((path) => path === "/styles.css" || path.startsWith("/fonts/")));
      const errors: string[] = [], network: string[] = [];
      page.on("pageerror", (e: Error) => errors.push(e.message));
      page.on("request", (r: { url(): string }) => { if (/^https?:/.test(r.url())) network.push(r.url()); });
      await page.goto(pathToFileURL(fixture).href);
      assert.equal(await page.locator("article").count(), 3);
      assert.equal(await page.locator("html").getAttribute("class"), "light");
      assert.match(await page.locator("article.bot label").innerText(), /^\s*Bot • Opus 5.5 • 3rd Oct 2026, /);
      assert.ok(await page.locator(".annotation-scaffold").count() > 0);
      assert.equal(await page.locator(".annotation-selected").innerText(), '"Keep me"');
      const colours = await page.locator(".msg.user .bubble").last().evaluate((bubble: HTMLElement) => ({
        ink: getComputedStyle(bubble).color,
        faint: getComputedStyle(bubble.querySelector(".annotation-scaffold")!).color,
        selected: getComputedStyle(bubble.querySelector(".annotation-selected")!).color,
        radius: getComputedStyle(bubble).borderRadius,
      }));
      assert.equal(colours.selected, colours.ink); assert.notEqual(colours.faint, colours.ink); assert.equal(colours.radius, "4px");
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(244, 244, 242)");
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => document.fonts.check('15px "Literata"')), true);
      assert.equal(await page.locator(".callout-tip .callout-label").innerText(), "TIP");
      assert.ok(!(await page.locator(".callout-tip").innerText()).includes("[!TIP]"));
      const callout = await page.locator(".callout-tip").evaluate((el: HTMLElement) => ({
        bg: getComputedStyle(el).backgroundColor, ink: getComputedStyle(el).color,
        label: getComputedStyle(el.querySelector(".callout-label")!).color,
      }));
      assert.notEqual(callout.bg, "rgba(0, 0, 0, 0)"); assert.notEqual(callout.label, callout.ink);
      assert.ok((await page.locator("a.url").evaluate((el: HTMLElement) => getComputedStyle(el).fontFamily)).includes("Recursive Mono Linear"));
      assert.equal(await page.locator("table").count(), 1);
      assert.equal(await page.locator("img").count(), 3);
      await page.locator('img[src^="data:image/svg"]').first().evaluate((img: HTMLImageElement) => img.decode());
      assert.equal(await page.locator("svg,object,iframe").count(), 0);
      assert.equal((await page.locator("main").innerText()).split("[image not included]").length - 1, 2);
      assert.equal(await page.evaluate(() => (window as any).pwned), undefined);
      assert.equal(await page.locator('a[href^="javascript:"]').count(), 0);
      assert.equal(await page.locator("input:disabled:checked").count(), 1);
      await page.locator("#select-none").click();
      assert.equal(await page.locator("input:disabled:checked").count(), 1);
      assert.equal(await page.locator(".dimmed").count(), 3);
      await page.locator("#select-all").click();
      assert.equal(await page.locator("input:disabled:checked").count(), 1);
      assert.equal(await page.locator("input:disabled:not(:checked)").count(), 1);
      await page.locator("#keep-0").uncheck();
      assert.equal(await page.locator(".dimmed").count(), 1);
      let downloaded = page.waitForEvent("download");
      await page.locator("#save-markdown").click();
      const markdownPath = join(dir, `${engine}.md`);
      await (await downloaded).saveAs(markdownPath);
      const md = await readFile(markdownPath, "utf8");
      assert.match(md, /## Bot • Opus 5.5 • 3rd Oct 2026, /);
      assert.match(md, /## You •|## You\n/);
      assert.ok(md.includes(source)); assert.ok(!md.includes("DROP ME")); assert.ok(!md.includes("SECRET"));
      assert.equal(md.split("[image not included]").length - 1, 2);
      downloaded = page.waitForEvent("download");
      await page.locator("#save-html").click();
      const trimmed = join(dir, `${engine}-trimmed.html`);
      await (await downloaded).saveAs(trimmed);
      assert.ok(!(await readFile(trimmed, "utf8")).includes("DROP ME"));
      await page.goto(pathToFileURL(trimmed).href);
      assert.equal(await page.locator("article").count(), 2);
      assert.equal(await page.locator("html").getAttribute("class"), "light");
      assert.match(await page.locator("article.bot label").innerText(), /^\s*Bot • Opus 5.5 • 3rd Oct 2026, /);
      assert.equal(await page.locator("input.message-selection:checked").count(), 2);
      await page.locator("#keep-1").uncheck();
      downloaded = page.waitForEvent("download");
      await page.locator("#save-html").click();
      const twice = join(dir, `${engine}-twice.html`);
      await (await downloaded).saveAs(twice);
      await page.goto(pathToFileURL(twice).href);
      assert.equal(await page.locator("article").count(), 1);
      assert.equal(await page.locator(".callout-tip").count(), 1);
      assert.equal(await page.locator("a.url").count(), 1);
      downloaded = page.waitForEvent("download");
      await page.locator("#save-markdown").click();
      await (await downloaded).saveAs(markdownPath);
      assert.ok((await readFile(markdownPath, "utf8")).includes(source));
      assert.equal(await page.evaluate(() => (window as any).pwned), undefined);
      assert.deepEqual(errors, []); assert.deepEqual(network, []);
      console.log(`${engine}: file:// render, selection, Markdown, recursive HTML, security and offline passed`);
      if (process.env.ARCHIVE_SCREENSHOT) await page.screenshot({ path: `${process.env.ARCHIVE_SCREENSHOT}-${engine}.png`, fullPage: true });
    } finally { await browser.close(); await server.close(); servers.delete(server); }
  }
} finally { if (appServer) await new Promise<void>((resolve) => appServer!.close(() => resolve())); await rm(dir, { recursive: true, force: true }); }
