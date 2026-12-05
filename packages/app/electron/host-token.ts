import { lstatSync, readFileSync } from "node:fs";

const TOKEN_RE = /^[A-Za-z0-9_-]{43,256}$/;

export function pairCommand(p: { name: string; sshAlias: string; vmTokenPath: string; tokenFile: string }): string {
  return `( umask 077; d="$HOME/Library/Application Support/myharness"; mkdir -p "$d" || exit 1; f="$d/${p.tokenFile}"; ssh ${p.sshAlias} cat ${p.vmTokenPath} > "$f.new" && mv "$f.new" "$f" || { rm -f "$f.new"; exit 1; } )`;
}

export class HostTokenError extends Error {}

export function readHostToken(file: string): string {
  let st;
  try { st = lstatSync(file); } catch { throw new HostTokenError("there is no owner token file yet"); }
  if (!st.isFile()) throw new HostTokenError("the owner token file is not a regular file; delete it and run the command below");
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new HostTokenError("the owner token file belongs to another user; delete it and run the command below");
  if ((st.mode & 0o177) !== 0) throw new HostTokenError(`the owner token file has mode ${(st.mode & 0o777).toString(8).padStart(3, "0")}, broader than 600; fix it with: chmod 600 "${file}"`);
  const token = readFileSync(file, "utf8").replace(/\n$/, "");
  if (!TOKEN_RE.test(token)) throw new HostTokenError("the owner token file does not hold a token; run the command below");
  return token;
}

export type HostProbe =
  | { state: "up" }
  | { state: "unpaired"; why: string }
  | { state: "rejected" }
  | { state: "down" };

export async function probeHost(url: string, tokenFile: string): Promise<HostProbe> {
  let token: string | undefined, why = "";
  try { token = readHostToken(tokenFile); } catch (err) { why = (err as Error).message; }
  try {
    const r = await fetch(`${url}/health`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(4000) });
    if (r.ok) return { state: "up" };
    if (r.status === 401) return token ? { state: "rejected" } : { state: "unpaired", why };
    return { state: "down" };
  } catch {
    return { state: "down" };
  }
}
