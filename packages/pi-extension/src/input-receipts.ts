import { PI_INPUT_START as INPUT_START, PI_INPUT_RECEIPT as INPUT_RECEIPT, PI_INPUT_WARNING as INPUT_WARNING } from "../../shared/src/outbound.ts";
type Kind = "turn" | "steer" | "followUp";
type Registered = { id: string; sequence: number };

export class InputOrder {
  private armed?: Registered;
  private processing?: Registered;
  private pending: Array<Registered & { kind: Kind }> = [];
  private sequence = 0;
  private broken = false;
  register(id: string): Registered {
    if (this.broken || this.armed || this.processing) throw new Error("Pi input sequence is unconfirmed. Wait for settlement, then Retry.");
    if (this.pending.some((i) => i.id === id)) throw new Error("Duplicate Pi dispatch ID");
    return this.armed = { id, sequence: ++this.sequence };
  }
  input(source: string, behavior?: "steer" | "followUp"): boolean {
    if (this.broken || source !== "rpc" || !this.armed || this.processing) { this.break(); return false; }
    const item = this.armed; this.armed = undefined; this.processing = item;
    const kind = behavior ?? "turn";
    if (kind === "turn" && this.pending.some((i) => i.kind === "turn")) { this.break(); return false; }
    this.pending.push({ ...item, kind });
    return true;
  }
  finish(id: string, accepted: boolean) {
    if (!accepted) this.pending = this.pending.filter((i) => i.id !== id);
    if (this.armed?.id === id) this.armed = undefined;
    if (this.processing?.id === id) this.processing = undefined;
  }
  start(): Registered | undefined {
    if (this.broken) return;
    const kind = ["turn", "steer", "followUp"].find((k) => this.pending.some((i) => i.kind === k));
    const index = this.pending.findIndex((i) => i.kind === kind);
    if (index < 0) { this.break(); return; }
    return this.pending.splice(index, 1)[0];
  }
  break() { this.broken = true; this.armed = undefined; this.processing = undefined; this.pending = []; }
  settle() { const unconfirmed = this.broken || !!this.armed || !!this.processing || !!this.pending.length; this.break(); this.broken = false; return unconfirmed; }
}

export function installInputReceipts(pi: any): void {
  const order = new InputOrder();
  let rpc = false;
  const consumed: Array<{ item: Registered; message: any }> = [];
  const warn = () => pi.appendEntry(INPUT_WARNING, { error: "Pi input sequence broke or included unregistered input. Delivery is unconfirmed; Retry manually." });
  const flush = (ctx: any) => {
    const entries = ctx.sessionManager.getEntries();
    for (let n = consumed.length - 1; n >= 0; n--) {
      const c = consumed[n];
      const entry = entries.find((e: any) => e.type === "message" && e.message === c.message && e.message.role === "user");
      if (entry) { pi.appendEntry(INPUT_RECEIPT, { ...c.item, entry: entry.id, session: ctx.sessionManager.getSessionId() }); consumed.splice(n, 1); }
    }
  };
  pi.on("session_start", (_e: any, ctx: any) => { rpc = ctx.mode === "rpc"; });
  pi.registerCommand("myharness-input", {
    description: "Register a daemon RPC input receipt without modifying user content",
    handler: async (args: string, ctx: any) => {
      if (ctx.mode !== "rpc") throw new Error("Input receipts are daemon-RPC only");
      const data = JSON.parse(args);
      if (!process.env.MYHARNESS_INPUT_RECEIPT_SECRET || data.key !== process.env.MYHARNESS_INPUT_RECEIPT_SECRET) throw new Error("Daemon-only input receipt command");
      if (typeof data.id !== "string" || !/^[a-f0-9-]{36}$/.test(data.id)) throw new Error("Invalid input receipt ID");
      if (data.action === "register") order.register(data.id);
      else if (data.action === "finish") order.finish(data.id, data.accepted === true);
      else if (data.action === "reset") { order.break(); warn(); if (ctx.isIdle()) order.settle(); }
      else throw new Error("Unknown input receipt action");
    },
  });
  pi.on("input", (e: any) => { if (rpc && !order.input(e.source, e.streamingBehavior)) warn(); });
  pi.on("message_start", (e: any, ctx: any) => {
    if (!rpc) return;
    if (e.message.role !== "user") return;
    const item = order.start();
    if (!item) { warn(); return; }
    consumed.push({ item, message: e.message });
    pi.appendEntry(INPUT_START, { ...item, session: ctx.sessionManager.getSessionId(), userTimestamp: e.message.timestamp });
  });
  pi.on("agent_settled", (_e: any, ctx: any) => {
    if (!rpc) return;
    flush(ctx);
    if (order.settle()) warn();
    consumed.length = 0;
  });
}
