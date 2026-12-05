import { sha256Base64 } from "./sha256.ts";
import { asTyped, splitAttached, FRAME, frameView, blocksOf, type Msg } from "../../shared/src/display-text.ts";
import { annotationHTML } from "./annotation-text.ts";
import { archiveImageSources, archiveMarkdown, isImageDataURI, localImageURL } from "./markdown.ts";

export type ArchiveMessage = { role: "user" | "assistant"; text: string; timestamp?: string; displayTimestamp?: string; model?: string; modelName?: string; images: Array<string | null>; missingInlineImages?: number; html?: string; botSide: boolean; displayText?: string; files?: string[]; speaker?: string };
export type ConversationArchive = { title: string; bot: string; date: string; displayDate?: string; filename: string; messages: ArchiveMessage[] };
const escapeHTML = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const safeJSON = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

export function archiveFilename(bot: string, title: string, date: string): string {
  const clean = (s: string) => {
    const normalized = s.normalize("NFKC").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
    let part = "";
    for (const char of normalized) {
      if (part.length + char.length > 60 || new TextEncoder().encode(part + char).length > 70) break;
      part += char;
    }
    return part || "conversation";
  };
  return `${clean(bot)}-${clean(title)}-${clean(date.slice(0, 10))}`;
}

export async function archiveMessages(messages: Msg[], image: (message: Msg, index: number) => Promise<string>, inlineImage?: (url: string) => Promise<string>, labels: { modelName?: (id: string) => string; nameOf?: (id: string) => string | undefined } = {}): Promise<ArchiveMessage[]> {
  const visible = blocksOf(messages).filter((b) => b.kind === "person" || b.kind === "framed" || b.kind === "reply");
  return Promise.all(visible.map(async (b) => {
    if (!("m" in b)) throw new Error("Unexpected archive block");
    const m = b.m;
    const botSide = b.kind !== "person";
    const body = b.kind === "framed" ? m.text.replace(FRAME, "") : m.text;
    const inline = new Map<string, string | null>();
    let missingInlineImages = 0;
    if (botSide) for (const url of archiveImageSources(body)) {
      if (inline.has(url)) { if (inline.get(url) === null) missingInlineImages++; continue; }
      if (isImageDataURI(url) && !inlineImage) continue;
      let embedded: string | null = null;
      const local = localImageURL(url);
      if (inlineImage && (local !== undefined || isImageDataURI(url))) {
        try { embedded = await inlineImage(local ?? url); } catch {   }
      }
      inline.set(url, embedded);
      if (embedded === null) missingInlineImages++;
    }
    const attached = splitAttached(m.text);
    return { role: m.role as "user" | "assistant", text: m.text, timestamp: m.timestamp, botSide,
      ...(b.kind === "reply" && m.model ? { model: m.model, modelName: labels.modelName?.(m.model) ?? m.model } : {}),
      images: await Promise.all((m.images ?? []).map(async (_, i) => {
        try { return await image(m, i); } catch { return null; }
      })), missingInlineImages,
      ...(botSide ? { html: archiveMarkdown(body, inline), speaker: b.kind === "framed" ? frameView(m.text, labels.nameOf ?? (() => undefined))?.label : undefined } : { html: annotationHTML(asTyped(attached.body)), displayText: asTyped(attached.body), files: attached.files.map((f) => f.split("/").pop() ?? f) }),
    };
  }));
}

function archiveRuntime() {
  const dataElement = document.getElementById("conversation-data")!;
  const data = JSON.parse(dataElement.textContent!) as ConversationArchive;
  const list = document.getElementById("messages")!;
  const selected = () => data.messages.filter((_, i) => (document.getElementById(`keep-${i}`) as HTMLInputElement).checked);
  const download = (body: string, type: string, extension: string) => {
    const url = URL.createObjectURL(new Blob([body], { type }));
    const a = document.createElement("a");
    a.href = url; a.download = `${data.filename}.${extension}`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  const heading = (m: ArchiveMessage) => [m.speaker ?? (m.botSide ? data.bot : "You"),
    ...(m.role === "assistant" && m.model ? [m.modelName ?? m.model] : []),
    ...(m.displayTimestamp ? [m.displayTimestamp] : [])].join(" • ");
  data.messages.forEach((m, i) => {
    const row = document.createElement("article");
    row.className = `msg ${m.botSide ? "bot" : "user"}`;
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox"; box.checked = true; box.id = `keep-${i}`; box.className = "message-selection";
    box.addEventListener("change", () => row.classList.toggle("dimmed", !box.checked));
    label.append(box, ` ${heading(m)}`);
    row.append(label);
    for (const src of m.images) {
      if (src === null) {
        const missing = document.createElement("p"); missing.textContent = "[image not included]"; row.append(missing); continue;
      }
      const img = document.createElement("img"); img.src = src; img.alt = "Attached image"; row.append(img);
    }
    if (m.files?.length) {
      const files = document.createElement("div"); files.className = "meta"; files.textContent = m.files.join(" · "); row.append(files);
    }
    const bubble = document.createElement("div");
    bubble.className = `bubble${m.botSide ? " md" : ""}`;
    if (m.html !== undefined) bubble.innerHTML = m.html;
    else bubble.textContent = m.displayText ?? m.text;
    row.append(bubble); list.append(row);
  });
  for (const [id, checked] of [["select-all", true], ["select-none", false]] as const) {
    document.getElementById(id)!.addEventListener("click", () => {
      list.querySelectorAll<HTMLInputElement>("input.message-selection").forEach((box) => {
        box.checked = checked; box.dispatchEvent(new Event("change"));
      });
    });
  }
  document.getElementById("save-markdown")!.addEventListener("click", () => {
    const title = data.title.replace(/[\r\n]/g, " ");
    const bot = data.bot.replace(/[\r\n]/g, " ");
    const parts = [`# ${title}\n\nBot: ${bot}\nDate: ${data.displayDate}\n`];
    selected().forEach((m) => parts.push(`## ${heading(m).replace(/[\r\n]/g, " ")}\n\n${m.text}\n${m.images.map((src) => src === null ? "\n[image not included]\n" : `\n![Attached image](${src})\n`).join("")}${"\n[image not included]\n".repeat(m.missingInlineImages ?? 0)}`));
    download(parts.join("\n"), "text/markdown;charset=utf-8", "md");
  });
  document.getElementById("save-html")!.addEventListener("click", () => {
    const copy = document.documentElement.cloneNode(true) as HTMLElement;
    copy.querySelector("#messages")!.replaceChildren();
    copy.querySelector("#conversation-data")!.textContent = JSON.stringify({ ...data, messages: selected() })
      .replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    download(`<!doctype html>\n${copy.outerHTML}`, "text/html;charset=utf-8", "html");
  });
  list.addEventListener("click", (e) => {
    const button = (e.target as HTMLElement).closest("[data-copy]");
    if (!button) return;
    const code = button.closest(".code")?.querySelector("code")?.textContent ?? "";
    const fallback = () => {
      const area = document.createElement("textarea"); area.value = code; document.body.append(area);
      area.select(); document.execCommand("copy"); area.remove();
    };
    if (navigator.clipboard) void navigator.clipboard.writeText(code).catch(fallback); else fallback();
  });
}

const archiveCSS = `
html,body{height:auto}body{margin:0}
header{position:sticky;top:0;z-index:1;background:var(--chassis);padding:7px 16px;border-bottom:1px solid var(--line-strong);display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px}.heading{flex:1 1 200px;min-width:0}h1{margin:0;font-size:14px;font-weight:600;line-height:18px}h1,header .meta{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}header .meta{font-size:11px;line-height:14px}.meta,label{color:var(--muted);font-family:var(--label-mono);font-size:12px}nav{display:flex;flex-wrap:wrap;gap:6px;margin-left:auto;min-width:0}
nav button{font-family:var(--label-mono);font-size:12px;line-height:16px;padding:3px 10px;white-space:nowrap}input{accent-color:var(--accent)}label{cursor:pointer;margin-bottom:5px}main{max-width:1000px;margin:auto;padding:20px 0}.dimmed{opacity:.35}
.bubble{max-width:min(100%,672px)}img{max-width:min(100%,480px);max-height:480px;object-fit:contain;margin:6px 0;border-radius:4px}
`;

export function archiveTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const day = date.getDate(), last = day % 100;
  const ordinal = last >= 11 && last <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th";
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  const hour = date.getHours();
  return `${day}${ordinal} ${month} ${date.getFullYear()}, ${hour % 12 || 12}:${String(date.getMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

export async function archiveStylesheet(css: string, embed: (url: string) => Promise<string>): Promise<string> {
  const urls = [...new Set([...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((m) => m[1]))];
  for (const url of urls) css = css.split(url).join(await embed(url));
  return css;
}

export function conversationHTML(data: ConversationArchive, stylesheet: string): string {
  data = { ...data, displayDate: archiveTimestamp(data.date), messages: data.messages.map((m) => ({ ...m,
    displayTimestamp: m.timestamp ? archiveTimestamp(m.timestamp) : undefined,
  })) };
  const runtime = `(${archiveRuntime.toString()})();`;
  const digest = sha256Base64(runtime);
  return `<!doctype html>
<html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'sha256-${digest}'; base-uri 'none'; form-action 'none'">
<title>${escapeHTML(data.title)}</title><style>${stylesheet}\n${archiveCSS}</style></head><body>
<header><div class="heading"><h1 title="${escapeHTML(data.title)}">${escapeHTML(data.title)}</h1><div class="meta">${escapeHTML(data.bot)} · ${escapeHTML(data.displayDate!)}</div></div>
<nav><button class="btn small" id="save-markdown">Save as Markdown</button><button class="btn small" id="save-html">Save as HTML</button><button class="btn small" id="select-all">Select all</button><button class="btn small" id="select-none">Select none</button></nav></header>
<main id="messages"></main><script id="conversation-data" type="application/json">${safeJSON(data)}</script>
<script>${runtime}</script></body></html>`;
}

export function downloadArchive(html: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = `${filename}.html`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
