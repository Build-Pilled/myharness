import { mkdir, open, link, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
export async function writeConversation(downloads: string, filename: string, html: string): Promise<string> {
  if (typeof filename !== "string" || !/^[\p{L}\p{N}_-]{1,200}$/u.test(filename)) throw new Error("Invalid export filename");
  if (typeof html !== "string" || !html.startsWith("<!doctype html>")) throw new Error("Invalid conversation export");
  await mkdir(downloads, { recursive: true });
  const partial = join(downloads, `.myharness-export-${randomUUID()}.tmp`);
  const file = await open(partial, "wx", 0o600);
  try {
    await file.writeFile(html, "utf8"); await file.sync(); await file.close();
    for (let suffix=0;;suffix++) {
      const path = join(downloads, `${filename}${suffix ? `-${suffix}` : ""}.html`);
      try { await link(partial, path); return path; }
      catch(e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    }
  } finally { await file.close().catch(()=>{}); await unlink(partial).catch(()=>{}); }
}
