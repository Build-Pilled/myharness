import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function isAppSender(
  e: { sender: unknown; senderFrame: { url: string } | null },
  win: { webContents: { mainFrame: unknown } } | undefined,
  origin: string | undefined,
): boolean {
  try {
    return !!win && !!origin && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame && new URL(e.senderFrame!.url).origin === origin;
  } catch {
    return false;
  }
}

export function onOrigin(url: string, origin: string | undefined): boolean {
  try { return !!origin && new URL(url).origin === origin; } catch { return false; }
}

export type Link = { kind: "external"; url: string } | { kind: "file"; path: string };

export function classifyLink(url: unknown): Link | undefined {
  if (typeof url !== "string") return undefined;
  let u: URL;
  try { u = new URL(url); } catch { return undefined; }
  if (u.protocol === "javascript:" || u.protocol === "about:") return undefined;
  if (u.protocol === "file:") {
    try { return { kind: "file", path: fileURLToPath(u) }; } catch { return undefined; }
  }
  return { kind: "external", url: u.href };
}

const RUNS_PROGRAM = new Set([
  "app", "command", "tool", "terminal", "pkg", "mpkg", "workflow", "action", "service", "webloc", "inetloc", "fileloc", "ftploc", "afploc", "vncloc",
  "sh", "bash", "zsh", "csh", "tcsh", "ksh", "fish", "py", "pyw", "pl", "rb", "jar",
  "prefpane", "saver", "plugin", "bundle", "component", "kext", "xpc", "appex", "qlgenerator", "mdimporter", "mobileconfig", "configprofile",
]);

function isAlias(path: string): boolean {
  if (process.platform !== "darwin") return false;
  try {
    const info = execFileSync("/usr/bin/xattr", ["-px", "com.apple.FinderInfo", path], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).replace(/\s+/g, "");
    return info.slice(0, 8).toLowerCase() === "616c6973" || (parseInt(info.slice(16, 20), 16) & 0x8000) !== 0;
  } catch {
    return false;
  }
}

function realTarget(path: string): { path: string; exists: boolean; dangling: boolean } {
  const tail: string[] = [];
  let at = path;
  for (;;) {
    try { return { path: join(realpathSync.native(at), ...tail), exists: tail.length === 0, dangling: false }; } catch {
      let link = false;
      try { lstatSync(at); link = true; } catch {   }
      if (link) return { path: join(realpathSync.native(dirname(at)), basename(at), ...tail), exists: false, dangling: true };
      const parent = dirname(at);
      if (parent === at) return { path: join(at, ...tail), exists: false, dangling: false };
      tail.unshift(basename(at));
      at = parent;
    }
  }
}

export function runsProgram(path: string, kind: { exists: boolean; dangling: boolean }): boolean {
  const dot = basename(path).lastIndexOf(".");
  if (dot > 0 && RUNS_PROGRAM.has(basename(path).slice(dot + 1).toLowerCase())) return true;
  if (kind.dangling) return true;
  if (!kind.exists) return false;
  try {
    const st = statSync(path);
    if (st.isDirectory()) return false;
    if (!st.isFile()) return true;
    return (st.mode & 0o111) !== 0 || isAlias(path);
  } catch {
    return true;
  }
}

export function openTarget(home: string, input: unknown): { action: "open" | "reveal"; path: string } {
  if (typeof input !== "string" || input === "" || input.includes("\0")) throw new Error("Not a path");
  let path = input;
  if (/^file:/i.test(input)) {
    const link = classifyLink(input);
    if (link?.kind !== "file") throw new Error("Not a path on this Mac");
    path = link.path;
    if (path.includes("\0")) throw new Error("Not a path");
  }
  const real = realTarget(resolve(home, path));
  return { action: runsProgram(real.path, real) ? "reveal" : "open", path: real.path };
}
