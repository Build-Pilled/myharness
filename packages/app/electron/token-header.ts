import type { Session } from "electron";

export function addTokenHeader(session: Pick<Session, "webRequest">, origin: string, bearer: () => string): void {
  session.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(details.requestHeaders)) if (name.toLowerCase() !== "authorization") headers[name] = value;
    if (toOrigin(details.url) === origin && (details.resourceType === "mainFrame" || details.resourceType === "subFrame" || toOrigin(details.frame?.url) === origin)) {
      try { headers.Authorization = bearer(); } catch {   }
    }
    callback({ requestHeaders: headers });
  });
}

function toOrigin(url: string | undefined): string | undefined {
  try { return url ? new URL(url).origin : undefined; } catch { return undefined; }
}
