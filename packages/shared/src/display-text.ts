import { botBatchItems } from "./bot-delivery.ts";
import type { CompactionView } from "./compaction.ts";

const ATTACHED = /\n*Attached files:\n((?:- .+\n?)+)$/;
export function splitAttached(text: string): { body: string; files: string[] } {
  const m = ATTACHED.exec(text);
  return m ? { body: text.slice(0, m.index), files: m[1].trim().split("\n").map((l) => l.replace(/^- /, "").trim()) } : { body: text, files: [] };
}
const SKILL = /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/;
export function asTyped(text: string): string {
  const m = SKILL.exec(text);
  if (m) return `/skill:${m[1]}${m[2] ? ` ${m[2].trim()}` : ""}`;
  const head = /^<skill name="([^"]+)"/.exec(text);
  return head ? `/skill:${head[1]}` : text;
}

export type Link = { id: string; ts: string; from: { bot: string; session: string }; to: { bot: string; session: string }; text: string; error?: string };
export type Msg = { compaction?: CompactionView; forkable?: boolean; inputId?: string; entry: string; role: string; text: string; toolCalls: Array<{ id: string; name: string; arguments: any }>; toolName?: string; isError?: boolean; error?: string; timestamp?: string; model?: string; contextTokens?: number; images?: Array<{ mimeType: string }> };

export const FRAME = /^\[(from|introduction|routine) ([^\]]+)\]\n?/;

export type Step = { name: string; args: any; result?: string; isError?: boolean; note?: string; link?: Link };
export type Block =
  | { kind: "compaction"; m: Msg }
  | { kind: "divider"; text: string }
  | { kind: "person"; m: Msg }
  | { kind: "framed"; m: Msg; link?: Link }
  | { kind: "steps"; steps: Step[]; from?: string; to?: string; open?: boolean }
  | { kind: "reply"; m: Msg }
  | { kind: "error"; m: Msg };

export const bodyOf = (framed: string) => framed.replace(/^[^\n]*\n?/, "").trim();

export function frameView(text: string, nameOf: (id: string) => string | undefined): { kind: string; who: string; label: string; body: string; visible: string } | undefined {
  const m = FRAME.exec(text);
  if (!m) return;
  const kind = m[1];
  const rest = m[2];
  const who = rest.replace(/^·\s*/, "").split(" · ")[0];
  const shown = nameOf(who) ?? who;
  const label = kind === "from"
    ? `${shown}${rest.includes(" · ") ? ` · ${rest.split(" · ").slice(1).join(" · ")}` : ""}`
    : kind === "introduction" ? `Introduction by ${shown}` : `Routine ${rest}`;
  const body = text.slice(m[0].length);
  return { kind, who, label, body, visible: body ? `${label}\n${body}` : label };
}

export function blocksOf(messages: Msg[], links: Link[] = [], me?: { bot: string; sid: string }): Block[] {
  const sent = links.filter((l) => l.from.bot === me?.bot && l.from.session === me?.sid);
  const came = links.filter((l) => l.to.bot === me?.bot && l.to.session === me?.sid);
  const take = (pool: Link[], ok: (l: Link) => boolean) => { const i = pool.findIndex(ok); return i < 0 ? undefined : pool.splice(i, 1)[0]; };
  const expanded: Array<Msg & { bridgeId?: string }> = messages.flatMap((m) => {
    const batch = m.role === "user" ? botBatchItems(m.text) : undefined;
    return batch ? batch.map((i) => ({ ...m, text: i.text, bridgeId: i.id })) : [m];
  });
  messages = expanded;
  const out: Block[] = [];
  let start: string | undefined;
  let steps: Step[] = [];
  let last: string | undefined;
  const flush = () => { if (steps.length) out.push({ kind: "steps", steps, from: start, to: last }); steps = []; };
  const latest = messages.findLast((m) => m.role === "compaction");
  const latestIndex = latest ? messages.indexOf(latest) : -1;
  const keptIndex = latest?.compaction?.keptEntry ? messages.findIndex((m) => m.entry === latest.compaction!.keptEntry) : -1;
  let keptTurn = keptIndex;
  if (keptIndex >= 0 && messages[keptIndex].role !== "user") {
    while (keptTurn > 0 && !["user", "compaction"].includes(messages[keptTurn].role)) keptTurn--;
  }
  for (const [index, m] of expanded.entries()) {
    if (latest && index === 0 && latestIndex > 0) out.push({ kind: "divider", text: `Not in the model's context since ${latest.timestamp ?? "the latest compaction"} (compacted)` });
    if (index === keptTurn && keptIndex >= 0) {
      flush(); out.push({ kind: "divider", text: keptTurn === keptIndex ? "Kept in context from here" : "Kept in context from partway through this turn" });
    }
    if (m.role === "compaction") {
      flush();
      if (m.compaction?.missingHistory) out.push({ kind: "divider", text: "Earlier history is not in this file" });
      out.push({ kind: "compaction", m });
    } else if (m.role === "user") {
      flush();
      start = m.timestamp;
      if (FRAME.test(m.text)) out.push({ kind: "framed", m, link: m.text.startsWith("[from ") ? take(came, (l) => m.bridgeId ? l.id === m.bridgeId : bodyOf(l.text) === bodyOf(m.text)) : undefined });
      else out.push({ kind: "person", m });
    } else if (m.role === "toolResult") {
      const s = steps.find((x) => x.result === undefined && x.name === m.toolName) ?? steps.find((x) => x.result === undefined);
      if (s) { s.result = m.text; s.isError = m.isError; } else steps.push({ name: m.toolName ?? "tool", args: undefined, result: m.text, isError: m.isError });
      last = m.timestamp;
    } else if (m.role === "assistant") {
      last = m.timestamp;
      if (m.error) { flush(); out.push({ kind: "error", m }); }
      else if (m.toolCalls.length) {
        if (m.text.trim()) steps.push({ name: "", args: undefined, note: m.text });
        for (const t of m.toolCalls) {
          const link = t.name === "send_message" ? take(sent, (l) => l.to.bot === t.arguments?.to && bodyOf(l.text) === String(t.arguments?.text ?? "").trim()) : undefined;
          steps.push({ name: t.name, args: t.arguments, link });
        }
      } else if (m.text) { flush(); out.push({ kind: "reply", m }); }
    }
  }
  flush();
  return out;
}

