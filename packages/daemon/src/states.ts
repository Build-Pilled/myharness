import { botBatchItems } from "../../shared/src/bot-delivery.ts";
import type { Msg } from "../../shared/src/engine.ts";
import type { SessionMeta } from "../../shared/src/sessions.ts";

export type StateKind = "working" | "attention" | "unread" | "waiting" | "idle";
export type State = { kind: StateKind; detail?: string };
export const STATE_ORDER: StateKind[] = ["attention", "working", "unread", "waiting", "idle"];

const FRAME = /^\[(from|incident ·|auto-reply ·) ([^\s·\]]+)/;

export function asksPerson(reply: string): boolean {
  const lines = reply.trim().split("\n").map((l) => l.replace(/[*_`>]+/g, "").trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  return /\?\s*[)"'”’]*\s*$/.test(last);
}

export function transcriptState(meta: SessionMeta, messages: Msg[]): { question?: string; waitingOn?: string } {
  const out: { question?: string; waitingOn?: string } = {};
  const last = messages.findLast((m) => m.role !== "compaction");
  if (!meta.reply_to && last?.role === "assistant" && last.text && !last.error && asksPerson(last.text)) out.question = last.text.trim().split("\n").filter(Boolean).at(-1);
  if (meta.routine) return out;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    const call = [...m.toolCalls].reverse().find((t) => t.name === "send_message" && t.arguments?.to);
    if (!call) continue;
    const result = messages.slice(i + 1).find((r) => r.role === "toolResult" && r.toolName === "send_message");
    if (result?.isError) break;
    const to = String(call.arguments.to);
    if (to === meta.reply_to?.bot) break;
    const answered = messages.slice(i + 1).some((r) => r.role === "user" && (botBatchItems(r.text) ?? [{ text: r.text }]).some((item) => FRAME.exec(item.text)?.[2] === to));
    if (!answered) out.waitingOn = to;
    break;
  }
  return out;
}

export function sessionState(meta: SessionMeta, f: { running: boolean; queued: boolean; transcript: () => { question?: string; waitingOn?: string } }): State {
  if (f.running || f.queued) return { kind: "working" };
  if (meta.marked_idle) return meta.unread ? { kind: "unread" } : { kind: "idle" };
  if (meta.failed) return { kind: "attention", detail: `Last run failed (${meta.failed})` };
  const t = f.transcript();
  if (t.question) return { kind: "attention", detail: `Asked you: ${t.question.slice(0, 160)}` };
  if (meta.unread) return { kind: "unread" };
  if (t.waitingOn) return { kind: "waiting", detail: `Waiting on ${t.waitingOn}` };
  return { kind: "idle" };
}

export function botState(states: Array<State & { session: string }>): State & { session?: string; count: number } {
  for (const kind of STATE_ORDER) {
    const hits = states.filter((s) => s.kind === kind);
    if (hits.length) return { ...hits[0], count: hits.length };
  }
  return { kind: "idle", count: 0 };
}
