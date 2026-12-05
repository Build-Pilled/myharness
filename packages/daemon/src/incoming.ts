import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type BotDelivery, botBatchText } from "../../shared/src/bot-delivery.ts";
import { SessionStore, readJson, writeJson, nowIso } from "../../shared/src/sessions.ts";

export class Incoming {
  constructor(home: string, changed: (bot: string, sid: string) => void) { this.home = home; this.changed = changed; }
  private home: string;
  private changed: (bot: string, sid: string) => void;
  private file(bot: string, sid: string) { return join(new SessionStore(this.home, bot).dir, `${sid}.incoming.json`); }
  read(bot: string, sid: string): BotDelivery[] { return readJson(this.file(bot, sid), []); }
  private write(bot: string, sid: string, items: BotDelivery[]) { writeJson(this.file(bot, sid), items); this.changed(bot, sid); }
  pending(bot: string, sid: string) { return this.read(bot, sid).filter((i) => i.state === "pending"); }
  accept(bot: string, sid: string, item: Pick<BotDelivery, "id" | "text" | "from" | "at">) {
    const store = new SessionStore(this.home, bot);
    for (const id of store.lineage(sid)) if (this.read(bot, id).some((i) => i.id === item.id)) return;
    this.write(bot, sid, [...this.read(bot, sid), { ...item, state: "pending" }]);
  }
  claim(bot: string, sid: string, running: boolean) {
    const items = this.read(bot, sid), batch = items.filter((i) => i.state === "pending");
    if (!batch.length) return;
    const inputId = randomUUID();
    for (const i of batch) { i.state = "dispatching"; i.inputId = inputId; delete i.error; }
    this.write(bot, sid, items);
    return { id: inputId, text: running || batch.length > 1 ? botBatchText(batch) : batch[0].text, from: batch[0].from, at: batch[0].at, mode: "steer" as const };
  }
  state(bot: string, sid: string, inputId: string, state: "picked_up" | "delivery_unknown", error?: string, entry?: string) {
    const items = this.read(bot, sid);
    let changed = false;
    for (const i of items) if (i.inputId === inputId && ["dispatching", "delivery_unknown", "picked_up"].includes(i.state)) {
      if (i.state === "picked_up" && state !== "picked_up") continue;
      i.state = state; i.error = error; if (entry) i.entry = entry; changed = true;
    }
    if (changed) this.write(bot, sid, items);
  }
  unsent(bot: string, sid: string, inputId: string, error: string) {
    const items = this.read(bot, sid);
    for (const i of items) if (i.inputId === inputId && ["dispatching", "delivery_unknown"].includes(i.state)) {
      i.state = "pending"; i.error = error; delete i.inputId;
    }
    this.write(bot, sid, items);
  }
  cancel(bot: string, sid: string, id: string): BotDelivery {
    const items = this.read(bot, sid), item = items.find((i) => i.id === id);
    if (!item) throw new Error("No such bot message.");
    if (item.state === "cancelled") return item;
    if (item.state !== "delivery_unknown" && !(item.state === "pending" && item.error)) throw new Error("Bot message already picked up or changed state; refresh the notice.");
    item.cancellation = { at: nowIso(new Date(), true), by: "person", from: item.state };
    item.state = "cancelled";
    this.write(bot, sid, items);
    return item;
  }
  pendingError(bot: string, sid: string, error: string) {
    const items = this.read(bot, sid);
    if (!items.some((i) => i.state === "pending")) return;
    for (const i of items) if (i.state === "pending") i.error = error;
    this.write(bot, sid, items);
  }
  unknown(bot: string, sid: string, error: string) {
    const items = this.read(bot, sid);
    if (!items.some((i) => i.state === "dispatching")) return;
    for (const i of items) if (i.state === "dispatching") { i.state = "delivery_unknown"; i.error = error; }
    this.write(bot, sid, items);
  }
  recover(bot: string, sid: string, messages: Array<{ entry: string; inputId?: string }>, pickups: Array<{ id: string; entry?: string }> = []) {
    const items = this.read(bot, sid);
    if (!items.length) return;
    for (const i of items) {
      if (!i.inputId || !["dispatching", "delivery_unknown"].includes(i.state)) continue;
      const receipt = pickups.find((p) => p.id === i.inputId);
      const message = messages.find((m) => m.inputId === i.inputId);
      if (receipt || message) { i.state = "picked_up"; i.entry = message?.entry ?? receipt?.entry; delete i.error; }
      else { i.state = "delivery_unknown"; i.error = "Daemon restarted before confirmed bot-message pickup. May already have been read; no automatic replay. Resend intentionally with a new message ID if needed."; }
    }
    this.write(bot, sid, items);
  }
  migrate(bot: string, from: string, to: string) {
    const source = this.read(bot, from), target = this.read(bot, to);
    const moving = source.filter((i) => i.state === "pending");
    if (!moving.length) return;
    const ids = new Set(target.map((i) => i.id));
    this.write(bot, to, [...target, ...moving.filter((i) => !ids.has(i.id))].sort((a, b) => a.at.localeCompare(b.at)));
    for (const i of moving) { i.state = "moved"; i.movedTo = to; }
    this.write(bot, from, source);
  }
  terminal(bot: string, sid: string) {
    const items = this.read(bot, sid), pending = items.filter((i) => i.state === "pending");
    if (pending.length) {
      for (const i of pending) i.state = "terminal";
      this.write(bot, sid, items);
    }
    return pending.map(({ text, from, at }) => ({ text, from, at }));
  }
}
