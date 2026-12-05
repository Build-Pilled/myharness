import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PI_INPUT_START, PI_INPUT_RECEIPT, PI_INPUT_WARNING } from "../outbound.ts";
import type { Outgoing } from "../engine.ts";
import { join, basename } from "node:path";
import type { Agent, Engine, EngineEvent, StartOptions } from "../engine.ts";
import { piLaunch } from "../launch.ts";
import { RpcClient } from "../rpc.ts";
import type { SessionStore } from "../sessions.ts";
import { activeBranch, lastMessage, messagesOf, readEntries } from "../transcript.ts";

class PiAgent implements Agent {
  readonly rpc: RpcClient;
  extensionCommands = new Set<string>();
  private awaitingPickup = new Set<string>();
  private picked = new Set<string>();
  private nextReceipt?: { id: string; sequence: number };
  private seenSequences = new Set<number>();
  private inputSecret: string;
  private callbacks: Array<(e: EngineEvent) => void> = [];
  private sends = Promise.resolve();
  private generation = 0;
  private stopping = false;
  private aborted = false;
  private modelFailed = false;
  private inPrompt = false;
  private compacting = false;
  private correlationBroken = false;
  private queueCounts = { steer: 0, followUp: 0 };
  private pendingQueueDrop = false;
  launchState?: { model?: string; thinking: string };
  constructor(rpc: RpcClient, inputSecret: string) { this.rpc = rpc; this.inputSecret = inputSecret; this.rpc.on("event", (e) => this.receive(e)); }

  private emit(e: EngineEvent) { for (const cb of this.callbacks) cb(e); }
  private unconfirmed(error: string) {
    this.correlationBroken = true;
    for (const id of this.awaitingPickup) this.emit({ type: "input_state", id, state: "delivery_unknown", error });
    this.awaitingPickup.clear(); this.nextReceipt = undefined;
  }
  private receive(e: EngineEvent) {
    if (e.type === "compaction_start") this.compacting = true;
    if (e.type === "compaction_end") this.compacting = false;
    if (e.type === "agent_start") { this.modelFailed = false; this.aborted = false; }
    if (e.type === "turn_end" && e.message?.role === "assistant") this.modelFailed = e.message.stopReason === "error";
    if (e.type === "queue_update" && Array.isArray(e.steering) && Array.isArray(e.followUp)) {
      const next = { steer: e.steering.length, followUp: e.followUp.length };
      const removed = Math.max(0, this.queueCounts.steer - next.steer) + Math.max(0, this.queueCounts.followUp - next.followUp);
      if (!this.correlationBroken) {
        if (this.pendingQueueDrop || removed > 1) this.unconfirmed("Pi native queue changed without a matching pickup. May already have been picked up; Retry manually.");
        else if (removed === 1) this.pendingQueueDrop = true;
      }
      this.queueCounts = next;
    }
    if (e.type === "entry_appended" && e.entry?.type === "custom") {
      const { customType, data } = e.entry;
      if (customType === PI_INPUT_START) {
        if (!data || !this.awaitingPickup.has(data.id) || this.nextReceipt || !Number.isInteger(data.sequence) || this.seenSequences.has(data.sequence)) {
          this.unconfirmed("Pi receipt sequence broke. May already have been picked up; Retry manually.");
        } else { this.nextReceipt = data; this.pendingQueueDrop = false; }
      } else if (customType === PI_INPUT_RECEIPT && this.picked.has(data?.id)) {
        this.emit({ type: "input_state", id: data.id, state: "picked_up", entry: data.entry });
      } else if (customType === PI_INPUT_WARNING) {
        this.unconfirmed(data?.error ?? "Pi input sequence is unconfirmed. Retry manually.");
      }
    }
    if (e.type === "message_start" && e.message?.role === "user") {
      const receipt = this.nextReceipt;
      this.nextReceipt = undefined;
      if (receipt && this.awaitingPickup.delete(receipt.id)) {
        this.seenSequences.add(receipt.sequence); this.picked.add(receipt.id);
        this.emit({ type: "input_state", id: receipt.id, state: "picked_up" });
      } else if (this.awaitingPickup.size) this.unconfirmed("Unmatched Pi user message_start. May already have been picked up; Retry manually.");
    }
    if (e.type === "agent_settled") {
      if (this.modelFailed && !this.aborted) e = { ...e, failed: true };
      this.unconfirmed("Pi ended without a matching pickup. May already have been picked up; Retry manually.");
      this.picked.clear(); this.correlationBroken = false; this.pendingQueueDrop = false;
    }
    this.emit(e);
  }
  private async prompt(cmd: Record<string, unknown>) {
    let commandError: string | undefined;
    const command = String(cmd.message ?? "").slice(1).split(/\s/)[0];
    const onError = (e: EngineEvent) => {
      if (e.type === "extension_error" && e.extensionPath === `command:${command}`) commandError = e.error;
    };
    this.rpc.on("event", onError);
    let r: any;
    try { r = await this.rpc.request(cmd).catch((err: Error) => ({ success: false, error: err.message })); }
    finally { this.rpc.off("event", onError); }
    return commandError ? { success: false, error: commandError } : r;
  }
  private control(data: { id: string; action: "register" | "finish" | "reset"; accepted?: boolean }) {
    return this.prompt({ type: "prompt", message: `/myharness-input ${JSON.stringify({ ...data, key: this.inputSecret })}` });
  }
  send(item: Outgoing, followUp: boolean | "steer") {
    const generation = this.generation;
    const next = this.sends.then(() => this.sendLocked(item, followUp, generation));
    this.sends = next.then(() => undefined, () => undefined);
    return next;
  }
  private async sendLocked(item: Outgoing, followUp: boolean | "steer", generation: number) {
    if (this.stopping || generation !== this.generation) return { ok: false, unsent: true, error: "Stopped before Pi dispatch. Retry manually." };
    if (this.pendingQueueDrop) this.unconfirmed("Pi queue was cleared without consumption. Delivery is unconfirmed; Retry after settlement.");
    if (this.correlationBroken) return { ok: false, unsent: true, error: "Pi input sequence is unconfirmed. Wait for settlement, then Retry." };
    const command = item.text.startsWith("/") && this.extensionCommands.has(item.text.slice(1).split(/\s/)[0]);
    const bridge = !command && this.extensionCommands.has("myharness-input");
    if (item.id && !command && !bridge) return { ok: false, unsent: true, error: "Pi input receipt bridge is unavailable; Retry after restarting with the Myharness extension." };
    const id = item.id ?? randomUUID();
    if (bridge) {
      const registered = await this.control({ id, action: "register" });
      if (!registered.success) return { ok: false, unsent: true, error: registered.error ?? "Could not register Pi input receipt" };
      if (generation !== this.generation) {
        await this.control({ id, action: "finish", accepted: false });
        return { ok: false, unsent: true, error: "Stopped before Pi dispatch" };
      }
      this.awaitingPickup.add(id);
    }
    const cmd: Record<string, unknown> = { type: "prompt", message: item.text };
    if (item.images?.length) cmd.images = item.images;
    if (followUp) cmd.streamingBehavior = followUp === "steer" ? "steer" : "followUp";
    this.inPrompt = true;
    let r: any;
    try { r = await this.prompt(cmd); } finally { this.inPrompt = false; }
    if (generation !== this.generation) return { ok: false, error: "Stopped before confirmed Pi pickup. Retry manually." };
    if (bridge) {
      const accepted = !!r.success && r.data?.disposition !== "handled";
      if (!accepted) this.awaitingPickup.delete(id);
      const finished = await this.control({ id, action: "finish", accepted });
      if (!finished.success) this.unconfirmed("Pi receipt registration could not be finalized. May already have been picked up; Retry manually.");
    }
    return { ok: !!r.success, error: r.success ? undefined : r.error ?? "prompt rejected", handled: r.data?.disposition === "handled" };
  }
  async compact(instructions?: string) {
    let aborted = false;
    const observe = (e: EngineEvent) => { if (e.type === "compaction_end" && e.aborted) aborted = true; };
    this.rpc.on("event", observe);
    this.compacting = true;
    try {
      const r = await this.rpc.request({ type: "compact", customInstructions: instructions }, 0);
      return { ok: r.success, error: aborted ? "Compaction cancelled" : r.error, before: r.data?.tokensBefore, after: r.data?.estimatedTokensAfter, afterSource: "pi-estimate" };
    } catch {
      return { ok: false, error: "Compaction status unknown; reload the thread before retrying" };
    } finally { this.compacting = false; this.rpc.off("event", observe); }
  }
  async abort() {
    ++this.generation; this.stopping = true; this.aborted = true;
    try {
      if (this.compacting) {
        await this.rpc.request({ type: "abort" });
        return;
      }
      if (this.inPrompt) {
        this.unconfirmed("Stopped during Pi dispatch. Retry manually; pickup is unconfirmed.");
        this.rpc.terminate("SIGTERM");
        const force = setTimeout(() => this.rpc.terminate("SIGKILL"), 1000);
        try { await this.rpc.exit; await this.sends; } finally { clearTimeout(force); }
      } else {
        await this.sends;
        if (this.extensionCommands.has("myharness-input")) await this.control({ id: randomUUID(), action: "reset" });
        await this.rpc.request({ type: "clear_queue" }).catch(() => {});
        const r = await this.rpc.request({ type: "abort" }).catch(() => ({ success: false }));
        if (r.success) { this.correlationBroken = false; this.pendingQueueDrop = false; }
      }
    } finally { this.stopping = false; }
  }
  async setName(title: string) { await this.rpc.request({ type: "set_session_name", name: title }).catch(() => {}); }
  async setLaunch(model: string | undefined, thinking: string) {
    let refusal: string | undefined;
    const onError = (e: EngineEvent) => {
      if (e.type === "extension_error" && e.extensionPath === "command:myharness-launch") refusal = e.error;
    };
    this.rpc.on("event", onError);
    try {
      await this.rpc.call({ type: "prompt", message: `/myharness-launch ${JSON.stringify({ model, thinking })}` });
      if (refusal) return { ok: false, error: refusal };
      const state = await this.rpc.call({ type: "get_state" });
      this.launchState = { model: state.model ? `${state.model.provider}/${state.model.id}` : undefined, thinking: state.thinkingLevel };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      this.rpc.off("event", onError);
    }
  }
  close() { return this.rpc.close(); }
  onEvent(cb: (e: EngineEvent) => void) { this.callbacks.push(cb); }
  onExit(cb: () => void) { this.rpc.on("exit", cb); }
  stderrTail() { return this.rpc.stderrTail; }
}

const branch = (store: SessionStore, id: string) => {
  const file = store.piFile(id);
  const { entries, leafId } = file ? readEntries(file) : { entries: [], leafId: null };
  return { file, entries, leafId };
};

export const piEngine: Engine = {
  id: "pi",

  async start(o: StartOptions) {
    o.signal?.throwIfAborted();
    const file = o.store.piFile(o.meta.id);
    const launch = piLaunch({
      home: o.home, config: o.config, bot: file ? { ...o.bot, model: undefined, thinking: "" } : o.bot, mode: "rpc",
      sessionId: o.meta.id, sessionFile: file ?? undefined, api: o.api, token: o.token,
    });
    const inputSecret = randomUUID();
    launch.env.MYHARNESS_INPUT_RECEIPT_SECRET = inputSecret;
    const rpc = new RpcClient({ ...launch, log: (dir, line) => {
      if (dir === "out") {
        try {
          const frame = JSON.parse(line);
          if (frame.type === "prompt" && frame.message?.startsWith("/myharness-input ")) {
            const data = JSON.parse(frame.message.slice("/myharness-input ".length));
            if (data.key) data.key = "<redacted>";
            frame.message = `/myharness-input ${JSON.stringify(data)}`;
            line = JSON.stringify(frame);
          }
        } catch {   }
      }
      o.log?.(dir, line);
    } });
    const agent = new PiAgent(rpc, inputSecret);
    const stopStartup = () => { void rpc.close(); };
    o.signal?.addEventListener("abort", stopStartup, { once: true });
    try {
      const state = await rpc.call({ type: "get_state" }, 60000);
      if (state.sessionFile && !o.meta.file) o.store.update(o.meta.id, { file: basename(state.sessionFile) });
      const commands = await rpc.call({ type: "get_commands" });
      agent.extensionCommands = new Set(commands?.commands?.filter((c: any) => c.source === "extension").map((c: any) => c.name));
      if (o.meta.title) await agent.setName(o.meta.title);
      agent.launchState = { model: state.model ? `${state.model.provider}/${state.model.id}` : undefined, thinking: state.thinkingLevel };
      return agent;
    } catch (err) {
      await rpc.close().catch(() => {});
      throw err;
    } finally {
      o.signal?.removeEventListener("abort", stopStartup);
    }
  },

  messages(store, meta) {
    const { entries, leafId } = branch(store, meta.id);
    return messagesOf(activeBranch(entries, leafId), meta.id);
  },

  pickups(store, meta) {
    const { entries, leafId } = branch(store, meta.id);
    return activeBranch(entries, leafId).filter((e) => e.type === "custom" && [PI_INPUT_START, PI_INPUT_RECEIPT].includes(e.customType) && typeof e.data?.id === "string" && e.data.session === meta.id)
      .map((e) => ({ id: e.data.id, entry: e.customType === PI_INPUT_RECEIPT ? e.data.entry : undefined }));
  },

  lastMessage(store, meta) {
    const file = store.piFile(meta.id);
    return file ? lastMessage(file) : null;
  },

  image(store, meta, entry, index) {
    const e = branch(store, meta.id).entries.find((x) => x.id === entry);
    const images = Array.isArray(e?.message?.content) ? e!.message.content.filter((p: any) => p?.type === "image") : [];
    const img = images[index];
    return img ? { mimeType: String(img.mimeType ?? "image/png"), data: String(img.data) } : undefined;
  },

  async fork({ store, src, entry, position }) {
    const file = store.piFile(src.id); if (!file) throw new Error("this session has no transcript yet");
    const {entries,leafId} = readEntries(file), path = activeBranch(entries,leafId);
    const index = path.findIndex(e=>e.id === entry), selected = path[index];
    if (index < 0) throw new Error(`no entry ${entry} in this session`);
    if (position === "before" && selected.message?.role !== "user") throw new Error("there is no person text to return");
    if (position === "before" && !path.slice(0,index).some(e=>e.type === "message")) throw new Error("there is nothing before the first message to fork from");
    const id = randomUUID(), target = join(store.dir,`${id}.pi.jsonl`);
    const header = JSON.parse(readFileSync(file,"utf8").split("\n")[0]);
    const cut = path.slice(0,index+(position === "before" ? 0 : 1));
    const text = position === "before" ? messagesOf([selected])[0]?.text : undefined;
    try {
      writeFileSync(target,[JSON.stringify({...header,id}),...cut.map(e=>JSON.stringify(e))].join("\n")+"\n",{flag:"wx",mode:0o600});
      const session = store.create({id,title:`${src.title} (fork)`,origin:"fork",file:basename(target),folder:src.folder,forked_from:{session:src.id,entry:entry!},engine:"pi"});
      return {session,text};
    } catch(error) { rmSync(target,{force:true});rmSync(join(store.dir,`${id}.json`),{force:true});throw error; }
  },

  terminal(o) {
    return piLaunch({
      home: o.home, config: o.config, bot: o.store.piFile(o.meta.id) ? { ...o.bot, model: undefined, thinking: "" } : o.bot, mode: "interactive",
      sessionId: o.meta.id, sessionFile: o.store.piFile(o.meta.id) ?? undefined, api: o.api, token: o.token,
    });
  },
};
