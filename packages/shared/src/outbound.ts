export type DeliveryMode = "steer" | "followUp";
export type InputState = "queued" | "accepted" | "dispatching" | "picked_up" | "handled" | "failed" | "delivery_unknown" | "cancelled";
export type Outbound = {
  id: string; text: string; images?: unknown[]; at: string; mode: DeliveryMode;
  state: InputState; error?: string; entry?: string; edit?: string; movedTo?: string;
};
export type OutboundLedger = { active: boolean; items: Outbound[] };

export const NO_RECEIPT_ERROR = "Claude Code ended without a pickup receipt. Retry manually; it may already have been picked up.";

export const PI_INPUT_START = "myharness-input-start";
export const PI_INPUT_RECEIPT = "myharness-input-receipt";
export const PI_INPUT_WARNING = "myharness-input-warning";
export function userText(content: unknown): string {
  return typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => c.text).join("") : "";
}
