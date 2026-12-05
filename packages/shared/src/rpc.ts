import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";

export type RpcEvent = { type: string; [key: string]: any };
export type RpcResponse = { type: "response"; id?: string; command: string; success: boolean; data?: any; error?: string };

export type RpcSpawn = {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  log?: (dir: "in" | "out", line: string) => void;
};

export class RpcClient extends EventEmitter {
  readonly child: ChildProcess;
  private seq = 0;
  private pending = new Map<string, { resolve: (r: RpcResponse) => void; reject: (e: Error) => void }>();
  private stderr = "";
  private exited = false;
  private inputError?: Error;
  readonly exit: Promise<number | null>;
  private opts: RpcSpawn;

  constructor(opts: RpcSpawn) {
    super();
    this.opts = opts;
    this.child = spawn(opts.command, opts.args, { cwd: opts.cwd, env: opts.env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    this.child.stdin!.on("error", (err: Error) => this.failInput(err));
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    this.child.stdout!.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.trim()) this.onLine(line);
      }
    });
    this.child.stderr!.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-8000);
    });
    this.exit = new Promise((resolve) => {
      this.child.on("exit", (code) => {
        this.exited = true;
        for (const p of this.pending.values()) p.reject(new Error(`pi exited (${code}): ${this.stderr.trim().slice(-2000)}`));
        this.pending.clear();
        this.emit("exit", code);
        resolve(code);
      });
      this.child.on("error", (err) => {
        this.exited = true;
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        this.emit("exit", null);
        resolve(null);
      });
    });
  }

  get alive(): boolean {
    return !this.exited;
  }

  get stderrTail(): string {
    return this.stderr;
  }

  private onLine(line: string): void {
    this.opts.log?.("in", line);
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "response" && msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      p.resolve(msg);
      return;
    }
    if (msg.type === "extension_ui_request") {
      if (["select", "confirm", "input", "editor"].includes(msg.method)) {
        this.write({ type: "extension_ui_response", id: msg.id, cancelled: true });
      }
    }
    this.emit("event", msg as RpcEvent);
  }

  private failInput(err: Error): void {
    this.inputError = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private write(obj: object): void {
    if (this.inputError) return;
    const line = JSON.stringify(obj);
    this.opts.log?.("out", line);
    try { this.child.stdin!.write(line + "\n"); }
    catch (err) { this.failInput(err instanceof Error ? err : new Error(String(err))); }
  }

  async call(command: Record<string, unknown>, timeoutMs = 30000): Promise<any> {
    const r = await this.request(command, timeoutMs);
    if (!r.success) throw new Error(`${r.command}: ${r.error ?? "failed"}`);
    return r.data;
  }

  request(command: Record<string, unknown>, timeoutMs = 30000): Promise<RpcResponse> {
    if (this.exited) return Promise.reject(new Error(`pi is not running: ${this.stderr.trim().slice(-2000)}`));
    if (this.inputError) return Promise.reject(this.inputError);
    const id = `v${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${String(command.type)}`));
      }, timeoutMs) : undefined;
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.write({ ...command, id });
    });
  }

  waitFor(pred: (e: RpcEvent) => boolean, timeoutMs = 60000): Promise<RpcEvent> {
    return new Promise((resolve, reject) => {
      const onEvent = (e: RpcEvent) => {
        if (pred(e)) { cleanup(); resolve(e); }
      };
      const onExit = () => { cleanup(); reject(new Error(`pi exited while waiting: ${this.stderr.trim().slice(-2000)}`)); };
      const timer = setTimeout(() => { cleanup(); reject(new Error("timeout waiting for event")); }, timeoutMs);
      const cleanup = () => { clearTimeout(timer); this.off("event", onEvent); this.off("exit", onExit); };
      this.on("event", onEvent);
      this.on("exit", onExit);
    });
  }

  terminate(signal: NodeJS.Signals = "SIGTERM") {
    try {
      if (process.platform !== "win32" && this.child.pid) process.kill(-this.child.pid, signal);
      else this.child.kill(signal);
    } catch (e: any) { if (e.code !== "ESRCH") throw e; }
  }

  async close(graceMs = 3000): Promise<void> {
    if (this.exited) return;
    this.child.stdin!.end();
    const timer = setTimeout(() => this.child.kill("SIGTERM"), graceMs);
    const hard = setTimeout(() => this.child.kill("SIGKILL"), graceMs * 2);
    await this.exit;
    clearTimeout(timer);
    clearTimeout(hard);
  }
}
