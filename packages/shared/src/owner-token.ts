import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureRepo } from "./git.ts";

export class OwnerTokenError extends Error {}

export const ownerTokenPath = (home: string): string => join(home, "secrets", "owner-token");

const TOKEN_RE = /^[A-Za-z0-9_-]{43,256}$/;

function readChecked(file: string): string {
  const fix = `fix its mode with \`chmod 600 ${file}\`, or delete it and restart the daemon to make a new token`;
  const st = lstatSync(file);
  if (!st.isFile()) throw new OwnerTokenError(`the owner token ${file} is not a regular file; delete it and restart the daemon to make a new token`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new OwnerTokenError(`the owner token ${file} belongs to another user; delete it and restart the daemon to make a new token`);
  if ((st.mode & 0o177) !== 0) throw new OwnerTokenError(`the owner token ${file} has mode ${(st.mode & 0o777).toString(8).padStart(3, "0")}, broader than 600; ${fix}`);
  const token = readFileSync(file, "utf8").replace(/\n$/, "");
  if (!token) throw new OwnerTokenError(`the owner token ${file} is empty; delete it and restart the daemon to make a new token`);
  if (!TOKEN_RE.test(token)) throw new OwnerTokenError(`the owner token ${file} is not a valid token; delete it and restart the daemon to make a new token`);
  return token;
}

export function ensureOwnerToken(home: string): string {
  ensureRepo(home);
  const file = ownerTokenPath(home);
  const dir = join(home, "secrets");
  if (!existsSync(dir)) {
    try { mkdirSync(dir, { mode: 0o700 }); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
  }
  if (!existsSync(file)) {
    const tmp = join(dir, `.owner-token.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      writeFileSync(tmp, randomBytes(32).toString("base64url") + "\n", { mode: 0o600, flag: "wx" });
      linkSync(tmp, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return readChecked(file);
}

export function readOwnerToken(home: string): string {
  const file = ownerTokenPath(home);
  if (!existsSync(file)) throw new OwnerTokenError(`there is no owner token at ${file}; start (or restart) the daemon, which makes one`);
  const token = readFileSync(file, "utf8").replace(/\n$/, "");
  if (!TOKEN_RE.test(token)) throw new OwnerTokenError(`the owner token ${file} is not a valid token; delete it and restart the daemon to make a new token`);
  return token;
}

export const bearerHeader = (token: string): string => `Bearer ${token}`;

export function presented(authorization: string | string[] | undefined): string {
  return /^Bearer\s+(.+)$/i.exec(String(authorization ?? ""))?.[1] ?? "";
}

export function sameSecret(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export const tokenRejectedMessage = (home: string, unreadable = ""): string => unreadable
  ? `the daemon is running, but this client has no usable owner token: ${unreadable}`
  : `the daemon is running but rejected the owner token; the token file is ${ownerTokenPath(home)}`;

export type DaemonProbe =
  | { state: "up" }
  | { state: "rejected"; why: string }
  | { state: "down" };

export async function probeDaemon(url: string, home: string): Promise<DaemonProbe> {
  let token: string | undefined;
  let missing = "";
  try { token = readOwnerToken(home); } catch (err) { missing = (err as Error).message; }
  try {
    const r = await fetch(`${url}/health`, token ? { headers: { authorization: bearerHeader(token) } } : {});
    if (r.ok) return { state: "up" };
    if (r.status === 401) return { state: "rejected", why: tokenRejectedMessage(home, missing) };
    return { state: "down" };
  } catch {
    return { state: "down" };
  }
}
