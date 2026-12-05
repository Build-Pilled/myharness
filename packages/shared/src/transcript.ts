import { convertToLlm } from "@earendil-works/pi-coding-agent";
import type { Msg } from "./engine.ts";
import { PI_COMPACTION, compactionText } from "./compaction.ts";
import { PI_INPUT_START, PI_INPUT_RECEIPT, PI_INPUT_WARNING, userText } from "./outbound.ts";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";

export type Entry = { type: string; id: string; parentId: string | null; timestamp?: string; [key: string]: any };

export function readEntries(file: string): { entries: Entry[]; leafId: string | null } {
  if (!existsSync(file)) return { entries: [], leafId: null };
  const entries: Entry[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e.type !== "session" && typeof e.id === "string") entries.push(e);
    } catch {   }
  }
  return { entries, leafId: entries.at(-1)?.id ?? null };
}

export function activeBranch(entries: Entry[], leafId: string | null): Entry[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const path: Entry[] = [];
  let cur = leafId ? byId.get(leafId) : undefined;
  while (cur) {
    path.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return path.reverse();
}

export function textOf(content: unknown): string {
  return userText(content);
}

export function piInputEntries(branch: Entry[], receiptSession?: string): Map<string, string> {
  const ids = new Map<string, string>();
  let start: { id: string; timestamp: number } | undefined;
  for (const e of branch) {
    if (e.type === "custom" && e.customType === PI_INPUT_START) {
      start = typeof e.data?.id === "string" && typeof e.data?.userTimestamp === "number" && (!receiptSession || e.data.session === receiptSession)
        ? { id: e.data.id, timestamp: e.data.userTimestamp } : undefined;
    } else if (e.type === "custom" && e.customType === PI_INPUT_WARNING) start = undefined;
    else if (e.type === "message" || e.type === "custom_message" || e.type === "bash_execution") {
      if (start && e.type === "message" && e.message?.role === "user" && e.message.timestamp === start.timestamp) ids.set(e.id, start.id);
      start = undefined;
    }
    if (e.type === "custom" && e.customType === PI_INPUT_RECEIPT && typeof e.data?.entry === "string" && typeof e.data?.id === "string" && (!receiptSession || e.data.session === receiptSession)) ids.set(e.data.entry, e.data.id);
  }
  return ids;
}
function modelOfMessage(m: any): string | undefined {
  if (m?.role !== "assistant" || typeof m.model !== "string" || typeof m.provider !== "string") return undefined;
  if (!m.model || !m.provider || m.model === "<synthetic>" || m.provider === "<synthetic>") return undefined;
  return `${m.provider}/${m.model}`;
}

function contextOfUsage(u: any): number | undefined {
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  if (!u || typeof u !== "object") return undefined;
  const n = num(u.input) + num(u.cacheRead) + num(u.cacheWrite);
  return n > 0 ? n : undefined;
}

export function messagesOf(branch: Entry[], receiptSession?: string) {
  const inputIds = piInputEntries(branch, receiptSession);
  return branch
    .filter((e) => e.type === "compaction" || (e.type === "message" && e.message?.role !== "system"))
    .map((e): Msg => {
      if (e.type === "compaction") {
        const data = branch.find((x) => x.type === "custom" && x.customType === PI_COMPACTION && x.data?.compactionEntryId === e.id)?.data;
        const summary = textOf(convertToLlm([{ role: "compactionSummary", summary: e.summary, tokensBefore: e.tokensBefore, timestamp: Date.parse(e.timestamp ?? "") }])[0]?.content);
        return { entry: e.id, role: "compaction", text: compactionText({ engine: "Pi",
          summary, instructions: data?.instructions, reason: data?.reason, before: e.tokensBefore, after: data?.tokensAfter?.value }),
          compaction: { engine: "pi", keptEntry: e.firstKeptEntryId }, toolCalls: [], images: [], timestamp: e.timestamp };
      }
      return ({
      entry: e.id,
      inputId: e.message.role === "user" ? inputIds.get(e.id) : undefined,
      role: e.message.role as string,
      text: textOf(e.message.content),
      toolCalls: Array.isArray(e.message.content)
        ? e.message.content.filter((p: any) => p?.type === "toolCall").map((p: any) => ({ id: p.id, name: p.name, arguments: p.arguments }))
        : [],
      images: Array.isArray(e.message.content) ? e.message.content.filter((p: any) => p?.type === "image").map((p: any) => ({ mimeType: String(p.mimeType ?? "image/png") })) : [],
      toolName: e.message.toolName as string | undefined,
      isError: e.message.isError as boolean | undefined,
      error: e.message.stopReason === "error" ? String(e.message.errorMessage ?? "The model returned an error.") : undefined,
      model: modelOfMessage(e.message),
      contextTokens: contextOfUsage(e.message.usage),
      timestamp: e.timestamp,
    });
    });
}

export function lastMessage(file: string, tailBytes = 64 * 1024): { role: string; text: string; at: string | undefined } | null {
  if (!existsSync(file)) return null;
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const e = JSON.parse(lines[i]);
        const role = e?.message?.role;
        if (e.type !== "message" || (role !== "user" && role !== "assistant")) continue;
        const text = textOf(e.message.content).trim();
        if (text) return { role, text, at: e.timestamp };
      } catch {   }
    }
    return null;
  } finally {
    closeSync(fd);
  }
}
