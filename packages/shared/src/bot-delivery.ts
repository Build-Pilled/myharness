export type BotDelivery = {
  id: string; text: string; from: string; at: string;
  state: "pending" | "dispatching" | "picked_up" | "delivery_unknown" | "terminal" | "moved" | "cancelled";
  inputId?: string; entry?: string; error?: string; movedTo?: string;
  cancellation?: { at: string; by: "person"; from: "pending" | "delivery_unknown" };
};

const BATCH = "[bot-message batch v1]\n";
export function botBatchText(items: Array<{ id: string; text: string }>): string {
  return BATCH + JSON.stringify(items.map(({ id, text }) => ({ id, text })));
}
export function botBatchItems(text: string): Array<{ id: string; text: string }> | undefined {
  if (!text.startsWith(BATCH)) return;
  try {
    const items = JSON.parse(text.slice(BATCH.length));
    if (Array.isArray(items) && items.length && items.every((i) => typeof i?.id === "string" && /^m_[a-f0-9-]{36}$/.test(i.id) && typeof i.text === "string" && i.text.startsWith("[from "))) return items;
  } catch {   }
}
