import { posix } from "node:path";

export const isFileLink = (url: unknown): boolean => typeof url === "string" && /^file:/i.test(url);

const MAX_PATH = 4096;

export function vmPath(vmHome: string, allowedRoot: string, input: unknown): string {
  if (typeof input !== "string" || input === "" || input.length > MAX_PATH) throw new Error("Not a path");
  let path = input;
  if (isFileLink(input)) {
    let u: URL;
    try { u = new URL(input); } catch { throw new Error("Not a path"); }
    if (u.host !== "" && u.host !== "localhost") throw new Error("Not a path on the host VM");
    if (/%(2f|5c|00)/i.test(u.pathname)) throw new Error("Not a path");
    try { path = decodeURIComponent(u.pathname); } catch { throw new Error("Not a path"); }
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) throw new Error("Not a path");
  if (path.split("/").includes("..")) throw new Error("Not a path inside the host home");
  const abs = posix.normalize(posix.resolve(vmHome, path));
  if (abs !== allowedRoot && !abs.startsWith(allowedRoot + "/")) throw new Error("Not a path inside the host home");
  return abs;
}
