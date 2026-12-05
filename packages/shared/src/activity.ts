import type { SessionRef } from "./sessions.ts";

export type BridgeMessage = {
  id: string; ts: string; from: SessionRef; to: SessionRef;
  kind: "message" | "introduction" | "auto-reply";
  text: string; delivered: string | null; error?: string;
};
export type ActivityPage = { items: BridgeMessage[]; next: string | null; total: number };
export type ActivityPosition = Pick<BridgeMessage, "ts" | "id">;
export function activityOrder(a: ActivityPosition, b: ActivityPosition): number {
  const time = Date.parse(b.ts) - Date.parse(a.ts);
  return time || (a.id === b.id ? 0 : a.id > b.id ? -1 : 1);
}
