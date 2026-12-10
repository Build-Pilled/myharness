import { resolve,join } from "node:path";
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";

export const HOST_SHUTDOWN_SCRIPT = typeof __dirname === "string" ? join(__dirname,"clean-stop.cjs") : resolve("packages/app/electron/clean-stop.cjs");

export type ShutdownLine = { stream: "out" | "err"; text: string };
export type ShutdownRunResult = { code: number | null; error?: string };

export function checkShutdownScript(script: string = HOST_SHUTDOWN_SCRIPT): { ok: boolean; reason?: string; script: string } {
  try {
    accessSync(script, constants.X_OK);
    return { ok: true, script };
  } catch {
    return { ok: false, reason: `The bundled clean-stop program is missing or not executable at ${script}`, script };
  }
}

export function runShutdownScript(opts: {
  force?: boolean;
  script?: string;
  onLine: (line: ShutdownLine) => void;
}): Promise<ShutdownRunResult> {
  const script = opts.script ?? HOST_SHUTDOWN_SCRIPT;
  const check = checkShutdownScript(script);
  if (!check.ok) return Promise.reject(new Error(check.reason!));
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [script,...(opts.force ? ["--force"] : [])], { env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: null, error: `could not start the script: ${(e as Error).message}` });
      return;
    }
    const cancel=()=>child.kill();
    process.on("exit",cancel);process.on("SIGINT",cancel);process.on("SIGTERM",cancel);
    let settled = false;
    const buffers: Record<"out" | "err", string> = { out: "", err: "" };
    const emit = (stream: "out" | "err", chunk: string) => {
      buffers[stream] += chunk;
      const parts = buffers[stream].split("\n");
      buffers[stream] = parts.pop() ?? "";
      for (const text of parts) opts.onLine({ stream, text: text.replace(/\r$/, "") });
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => emit("out", d));
    child.stderr?.on("data", (d: string) => emit("err", d));
    const finish = (result: ShutdownRunResult) => {
      if (settled) return;
      settled = true;
      process.removeListener("exit",cancel);process.removeListener("SIGINT",cancel);process.removeListener("SIGTERM",cancel);
      for (const stream of ["out", "err"] as const) if (buffers[stream]) opts.onLine({ stream, text: buffers[stream] });
      resolve(result);
    };
    child.on("error", (e) => finish({ code: null, error: `could not run the script: ${e.message}` }));
    child.on("close", (code) => finish({ code: code ?? null }));
  });
}
