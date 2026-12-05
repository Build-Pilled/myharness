import { Marked, Renderer, type RendererObject } from "marked";

import { VM_USER_HOME } from "../../shared/src/constants.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function localImageURL(href: string): string | undefined {
  let path = href.startsWith("/") && !href.startsWith("//") ? href : undefined;
  if (/^file:/i.test(href)) {
    try {
      const url = new URL(href);
      if (!url.hostname || url.hostname === "localhost") path = decodeURIComponent(url.pathname);
    } catch {   }
  }
  return path === undefined ? undefined : `/images/local?path=${encodeURIComponent(path)}`;
}

const md = new Marked({ gfm: true, breaks: false });
const renderer: RendererObject = {
  html({ text }) { return esc(text); },
  image({ href, text, title }) {
    const src = localImageURL(href);
    if (src === undefined) return `<span class="remote-image">${esc(text)} <span class="url">${esc(href)}</span></span>`;
    return `<img src="${src}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ""}>`;
  },
  blockquote({ text, tokens }) {
    const marker = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i.exec(text);
    const first = tokens[0];
    if (!marker || first?.type !== "paragraph" || !first.tokens) return `<blockquote>\n${this.parser.parse(tokens)}</blockquote>\n`;
    let remaining = marker[0].length;
    const inline = first.tokens.flatMap((token) => {
      if (!remaining) return [token];
      if (remaining >= token.raw.length) { remaining -= token.raw.length; return []; }
      const cut = remaining; remaining = 0;
      return [{ ...token, raw: token.raw.slice(cut), text: (token as { text: string }).text.slice(cut) }];
    });
    const body = [...(inline.length ? [{ ...first, text: first.text.slice(marker[0].length), tokens: inline }] : []), ...tokens.slice(1)];
    const type = marker[1].toLowerCase();
    return `<blockquote class="callout callout-${type}"><div class="callout-label">${marker[1].toUpperCase()}</div>\n${this.parser.parse(body)}</blockquote>\n`;
  },
  link({ href, text, tokens }) {
    const bare = !/^mailto:/i.test(href) && text.replace(/\/$/, "") === href.replace(/\/$/, "");
    const content = this.parser.parseInline(tokens);
    return content.split(/(<span class="remote-image"[^>]*>[\s\S]*?<\/span>)/g).map((part) =>
      !part || part.startsWith('<span class="remote-image"') ? part
        : `<a href="${esc(href)}"${bare ? ' class="url"' : ""} target="_blank" rel="noopener noreferrer">${part}</a>`).join("");
  },
  code({ text, lang }) {
    const lines = text.split("\n").length;
    return `<div class="code"><div class="code-bar"><span>${esc(lang || "text")}</span><span class="faint">${lines} line${lines === 1 ? "" : "s"}</span><span class="spacer"></span>`
      + `<button class="icon-btn" data-copy title="Copy code">Copy</button></div><pre><code>${esc(text)}</code></pre></div>`;
  },
};
md.use({ renderer });

const plain = new Renderer();
function vmPathLink(path: string, escape: (text: string) => string, bare = true): string {
  const abs = path.startsWith("~/") ? VM_USER_HOME + path.slice(1) : path;
  const home = VM_USER_HOME;
  if (abs !== home && !abs.startsWith(home + "/")) return escape(path);
  let href: string;
  try { href = "file://" + abs.split("/").map(encodeURIComponent).join("/"); }
  catch { return escape(path); }
  const pathname = new URL(href).pathname;
  if (href.length > 4096 || /%(2f|5c|00)/i.test(pathname)) return escape(path);
  const normalized = decodeURIComponent(pathname);
  // Apply the file-URL branch's lexical open boundary before showing a link.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(normalized) || normalized.split("/").includes("..")) return escape(path);
  if (normalized !== home && !normalized.startsWith(home + "/")) return escape(path);
  return `<a href="${esc(href)}"${bare ? ' class="url"' : ""} target="_blank" rel="noopener noreferrer">${escape(path)}</a>`;
}
function linkVmPaths(text: string, escape: (text: string) => string, bare = true): string {
  const paths = /(?<![\w/~])(?:\/home\/myharness-user\/|~\/)[^\s<>"'`]+/g;
  let end = 0, html = "";
  for (const match of text.matchAll(paths)) {
    let path = match[0];
    while (path) {
      const last = path.at(-1)!;
      const open = ({ ")": "(", "]": "[", "}": "{" } as Record<string, string>)[last];
      if (/[.,;:!?]/.test(last) || (open && path.split(last).length > path.split(open).length)) path = path.slice(0, -1);
      else break;
    }
    if (!path || path === "~/") continue;
    html += escape(text.slice(end, match.index)) + vmPathLink(path, escape, bare);
    end = match.index + path.length;
  }
  return html + escape(text.slice(end));
}
const hostMd = new Marked({ gfm: true, breaks: false });
let inAuthoredLink = false;
hostMd.use({ renderer: {
  ...renderer,
  link(token) {
    inAuthoredLink = true;
    try { return renderer.link!.call(this, token); }
    finally { inAuthoredLink = false; }
  },
  text(token) {
    if (inAuthoredLink || ("tokens" in token && token.tokens)) return false;
    return linkVmPaths(token.text, (text) => plain.text({ type: "text", raw: text, text }));
  },
  codespan({ text }) {
    if (inAuthoredLink) return false;
    const path = text.trim();
    if (/^(?:\/home\/myharness-user\/|~\/).+/s.test(path)) {
      const start = text.indexOf(path);
      return `<code>${esc(text.slice(0, start))}${vmPathLink(path, esc, false)}${esc(text.slice(start + path.length))}</code>`;
    }
    return `<code>${linkVmPaths(text, esc, false)}</code>`;
  },
} });

export function markdown(text: string): string {
  const host = typeof window !== "undefined" && !!(window as any).myharness?.openVmPath;
  return (host ? hostMd : md).parse(text, { async: false }) as string;
}

export function onCodeCopy(e: MouseEvent): void {
  const b = (e.target as HTMLElement).closest("[data-copy]");
  if (!b) return;
  const code = b.closest(".code")?.querySelector("code")?.textContent ?? "";
  void navigator.clipboard.writeText(code).then(() => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1200); });
}

export function onFileLink(e: MouseEvent): void {
  const native = (window as any).myharness;
  const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!native?.openVmPath || !a || !/^file:/i.test(a.getAttribute("href") ?? "")) return;
  e.preventDefault();
  void Promise.resolve(native.openVmPath(a.href)).catch(() => {});
}

export function archiveImageSources(text: string): string[] {
  const sources: string[] = [];
  md.walkTokens(md.lexer(text), (token) => { if (token.type === "image") sources.push(token.href); });
  return sources;
}

export const isImageDataURI = (url: string) => /^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i.test(url);

export function archiveMarkdown(text: string, images: Map<string, string | null> = new Map()): string {
  const archive = new Marked({ gfm: true, breaks: false });
  archive.use({ renderer: {
    ...renderer,
    link(token) {
      return /^(https?:|mailto:)/i.test(token.href)
        ? renderer.link!.call(this, token) : this.parser.parseInline(token.tokens);
    },
    image({ href, text }) {
      if (images.has(href) && images.get(href) === null) return "[image not included]";
      href = images.get(href) ?? href;
      return isImageDataURI(href)
        ? `<img src="${esc(href)}" alt="${esc(text)}">` : "[image not included]";
    },
  } });
  return archive.parse(text, { async: false }) as string;
}
