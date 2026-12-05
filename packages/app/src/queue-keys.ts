type Key = { code: string; key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean; repeat: boolean; isComposing: boolean };
export type QueueKeyAction = { consume: boolean; action?: "edit" | "delete"; id?: string; prefix?: boolean };
export class QueueKeys {
  private pending?: { action: "edit" | "delete"; ids: string[]; until: number };
  reset() { this.pending = undefined; }
  key(e: Key, ids: string[], now = Date.now()): QueueKeyAction {
    if (e.isComposing) return { consume: false };
    if (this.pending && now > this.pending.until) this.reset();
    if (this.pending && e.key === "Escape") { this.reset(); return { consume: true }; }
    if (e.ctrlKey || e.metaKey || e.altKey) { this.reset(); return { consume: false }; }
    if (this.pending && /^(Digit|Numpad)\d$/.test(e.code)) {
      if (e.repeat) return { consume: true };
      const p = this.pending; this.reset();
      const id = p.ids[Number(e.code.slice(-1)) - 1];
      return id ? { consume: true, action: p.action, id } : { consume: true };
    }
    if (e.shiftKey && (e.code === "Insert" || e.code === "Delete")) {
      if (e.repeat) return { consume: true };
      const action = e.code === "Insert" ? "edit" : "delete";
      if (ids.length === 1) { this.reset(); return { consume: true, action, id: ids[0] }; }
      this.pending = ids.length ? { action, ids: [...ids], until: now + 800 } : undefined;
      return { consume: true, prefix: !!this.pending };
    }
    if (this.pending && !["ShiftLeft", "ShiftRight", "Insert", "Delete"].includes(e.code)) this.reset();
    return { consume: false };
  }
}
