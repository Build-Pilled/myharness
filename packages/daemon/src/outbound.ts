import { join } from "node:path";
import { ClientFiles } from "../../shared/src/client-files.ts";
import { hasRetiredAttachmentAddress } from "../../shared/src/attachment-storage.ts";
import { SessionStore, readJson, writeJson, nowIso } from "../../shared/src/sessions.ts";
import { type Outbound, type OutboundLedger, type DeliveryMode } from "../../shared/src/outbound.ts";

export class Outbox {
  private home: string;
  private changed: (bot: string, sid: string) => void;
  constructor(home: string, changed: (bot: string, sid: string) => void) { this.home = home; this.changed = changed; }
  private file(bot: string, sid: string) { return join(new SessionStore(this.home, bot).dir, `${sid}.outbound.json`); }
  read(bot: string, sid: string): OutboundLedger { return readJson(this.file(bot, sid), { active: true, items: [] }); }
  private write(bot: string, sid: string, ledger: OutboundLedger) { writeJson(this.file(bot, sid), ledger); this.changed(bot, sid); }
  mutate(bot: string, sid: string, fn: (l: OutboundLedger) => void) { const l = this.read(bot, sid); fn(l); this.write(bot, sid, l); return l; }
  accept(bot: string, sid: string, msg: { id: string; text: string; images?: unknown[]; mode: DeliveryMode }, running: boolean): Outbound | undefined {
    const l = this.read(bot, sid);
    const existing = l.items.find((i) => i.id === msg.id);
    if (existing) return existing;
    if (msg.mode === "followUp") {
      if (!running) return;
      if (l.items.filter((i) => i.state === "queued").length >= 3) throw new Error("Queue full (maximum 3). Draft kept.");
    } else l.active = true;
    const item: Outbound = { ...msg, at: nowIso(), state: msg.mode === "followUp" ? "queued" : "accepted" };
    l.items.push(item); this.write(bot, sid, l); return item;
  }
  queueAction(bot: string, sid: string, id: string, action: string, edit?: string, patch?: { text: string; images?: unknown[] }): Outbound {
    let result!: Outbound;
    this.mutate(bot, sid, (l) => {
      const i = l.items.find((i) => i.id === id);
      if (!i || i.state !== "queued") throw new Error("already sent");
      if (i.edit && i.edit !== edit) throw new Error("This message is being edited in another window.");
      if (action === "edit") { if (!edit) throw new Error("edit token required"); i.edit = edit; }
      else if (action === "delete") { i.state = "cancelled"; delete i.edit; }
      else if (action === "cancel") { delete i.edit; }
      else if (action === "save" || action === "steer") {
        if (patch) {
          const meta = new SessionStore(this.home, bot).get(sid);
          if (hasRetiredAttachmentAddress(this.home, bot, meta?.continues ?? [], patch.text)) throw new Error("Session moved; re-open the edit. Your text and attachments are kept.");
          i.text = patch.text; i.images = patch.images;
        }
        if (!i.text.trim() && !i.images?.length) throw new Error("text is required");
        delete i.edit;
        if (action === "steer") { i.mode = "steer"; i.state = "accepted"; l.active = true; }
      } else throw new Error("unknown queue action");
      result = i;
    });
    return result;
  }
  retry(bot: string, sid: string, oldId: string, newId: string, confirmed: boolean): Outbound {
    let result!: Outbound;
    this.mutate(bot, sid, (l) => {
      const duplicate = l.items.find((i) => i.id === newId);
      if (duplicate) { result = duplicate; return; }
      const old = l.items.find((i) => i.id === oldId);
      if (!old || !["failed", "delivery_unknown"].includes(old.state)) throw new Error("Input is no longer retryable (already picked up or retried).");
      if (old.state === "delivery_unknown" && !confirmed) throw new Error("May already have been picked up. Confirm manual Retry to risk duplicate actions.");
      result = { id: newId, text: old.text, images: old.images, mode: "steer", state: "accepted", at: nowIso() };
      old.state = "cancelled";
      l.items.push(result); l.active = true;
    });
    return result;
  }
  dismiss(bot: string, sid: string, id: string): Outbound {
    let result!: Outbound;
    this.mutate(bot, sid, (l) => {
      const i = l.items.find((i) => i.id === id);
      if (!i) throw new Error("No such input.");
      result = i;
      if (i.state === "cancelled") return;
      if (!["delivery_unknown", "failed"].includes(i.state)) throw new Error("This notice is no longer deletable (its input changed state).");
      i.state = "cancelled"; delete i.error;
    });
    return result;
  }

  migrate(bot: string, from: string, to: string) {
    const source = this.read(bot, from), target = this.read(bot, to);
    const moving = source.items.filter((i) => i.state === "queued" || i.state === "accepted");
    if (!moving.length) return;
    const ids = new Set(target.items.map((i) => i.id));
    new ClientFiles(this.home).migrateQueued(bot, from, to, moving, (canonical) => {
      target.items.push(...canonical.filter((i) => !ids.has(i.id)));
      target.active = source.active;
      this.write(bot, to, target);
      for (const i of moving) { i.state = "cancelled"; i.movedTo = to; }
      this.write(bot, from, source);
    });
  }

  claim(bot: string, sid: string, running: boolean): Outbound | undefined {
    const l = this.read(bot, sid);
    let i = l.items.find((i) => i.state === "accepted");
    if (!i && !running && l.active) {
      const head = l.items.find((i) => i.state === "queued");
      if (head && !head.edit) i = head;
    }
    if (!i) return;
    i.state = "dispatching"; this.write(bot, sid, l); return i;
  }
  state(bot: string, sid: string, id: string, state: Outbound["state"], error?: string, entry?: string) {
    this.mutate(bot, sid, (l) => {
      const i = l.items.find((i) => i.id === id);
      if (!i || i.state === "picked_up" || i.state === "handled" || i.state === "cancelled") return;
      if (i.state === "delivery_unknown" && state === "failed") return;
      i.state = state; i.error = error; if (entry) i.entry = entry;
    });
  }
  pause(bot: string, sid: string) { this.mutate(bot, sid, (l) => { l.active = false; }); }
  failOutstanding(bot: string, sid: string, error: string) {
    this.mutate(bot, sid, (l) => {
      l.active = false;
      for (const i of l.items) {
        if (i.state === "dispatching") { i.state = "delivery_unknown"; i.error = error; }
        else if (i.state === "accepted") { i.state = "failed"; i.error = error; }
      }
    });
  }
  recover(bot: string, sid: string, messages: Array<{ entry: string; inputId?: string }>, pickups: Array<{ id: string; entry?: string }> = []) {
    const l = this.read(bot, sid);
    if (!l.items.length) return;
    for (const i of l.items) {
      const m = messages.find((m) => m.inputId === i.id);
      const receipt = pickups.find((p) => p.id === i.id);
      if (m || receipt) { i.state = "picked_up"; i.entry = m?.entry ?? receipt?.entry; delete i.error; }
      else if (i.state === "dispatching" || i.state === "accepted") {
        i.state = i.state === "dispatching" ? "delivery_unknown" : "failed";
        i.error = "Daemon restarted before confirmed pickup. Retry manually; the message may already have been picked up.";
      }
    }
    l.active = false; this.write(bot, sid, l);
  }
}
