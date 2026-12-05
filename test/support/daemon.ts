import { Daemon } from "../../packages/daemon/src/daemon.ts";
import { bearerHeader, readOwnerToken } from "../../packages/shared/src/owner-token.ts";
import { waitUntil } from "./fixture.ts";

export const ownerAuth = (home: string): { authorization: string } => ({ authorization: bearerHeader(readOwnerToken(home)) });

export async function startDaemon(home: string, env: NodeJS.ProcessEnv): Promise<{ d: Daemon; url: string; call: (method: string, path: string, body?: unknown) => Promise<any> }> {
  process.env.PI_CODING_AGENT_DIR = env.PI_CODING_AGENT_DIR;
  process.env.PI_OFFLINE = "1";
  const d = new Daemon({ home, port: 0 });
  const url = await d.start();
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, {
      method,
      headers: { ...ownerAuth(home), ...(body === undefined ? {} : typeof body === "string" ? { "content-type": "text/plain" } : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await r.text();
    const data = text && (r.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : text;
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
    return data;
  };
  return { d, url, call };
}

export async function settled(call: (m: string, p: string) => Promise<any>, bot: string, sid: string, count: number, timeoutMs = 30000) {
  let view: any;
  await waitUntil(async () => {
    view = await call("GET", `/sessions/${bot}/${sid}`);
    return !view.running && view.pending.length === 0 && view.messages.filter((m: any) => m.role === "assistant" && m.text).length >= count;
  }, timeoutMs, 100);
  return view;
}
