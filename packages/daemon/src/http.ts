import type { IncomingMessage, ServerResponse } from "node:http";
import { AmbiguousSessionError } from "../../shared/src/sessions.ts";

export type Req = {
  method: string;
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  headers: IncomingMessage["headers"];
  body: any;
  raw: string;
  res: ServerResponse;
};
export type Handler = (req: Req) => unknown | Promise<unknown>;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Route = { method: string; re: RegExp; names: string[]; handler: Handler };

export class Router {
  private routes: Route[] = [];

  on(method: string, pattern: string, handler: Handler): this {
    const names: string[] = [];
    const re = new RegExp("^" + pattern.replace(/\/:(\w+)(\*)?/g, (_m, name: string, star: string) => {
      names.push(name);
      return star ? "/(.+)" : "/([^/]+)";
    }) + "/?$");
    this.routes.push({ method, re, names, handler });
    return this;
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const raw = await new Promise<string>((resolve) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => resolve(data));
    });
    for (const r of this.routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const params: Record<string, string> = {};
      r.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
      let body: any = undefined;
      if (raw && (req.headers["content-type"] ?? "").includes("json")) {
        try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "invalid JSON" }); }
      }
      try {
        const out = await r.handler({ method: req.method!, path: url.pathname, query: url.searchParams, params, headers: req.headers, body, raw, res });
        if (res.headersSent || res.writableEnded) return;
        if (out === undefined) { res.writeHead(204).end(); return; }
        if (typeof out === "string") { res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(out); return; }
        send(res, 200, out);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : err instanceof AmbiguousSessionError ? 400 : 500;
        if (!res.headersSent) send(res, status, { error: (err as Error).message });
      }
      return;
    }
    send(res, 404, { error: `no route for ${req.method} ${url.pathname}` });
  }
}

export function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

export function sse(res: ServerResponse, onClose: () => void): (event: unknown) => void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(": myharness\n\n");
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  res.on("close", () => { clearInterval(ping); onClose(); });
  return (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
}
