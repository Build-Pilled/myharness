import { HostTunnel } from "./tunnel.ts";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, session, shell, Tray } from "electron";
import { join, resolve } from "node:path";

import { VM_USER_HOME } from "../../shared/src/constants.ts";
import type { HostRuntime } from "../variants.ts";
import { isAppSender, onOrigin } from "./guards.ts";
import { isFileLink, vmPath, webLink } from "./host-links.ts";
import { checkShutdownScript, runShutdownScript, type ShutdownLine } from "./host-shutdown.ts";
import { pairCommand, probeHost, readHostToken, type HostProbe } from "./host-token.ts";
import { pressPane } from "./press-pane.ts";
import { writeConversation } from "./save-conversation.ts";
import { addTokenHeader } from "./token-header.ts";

declare const __HOST__: HostRuntime;
const P = { ...__HOST__, ...(process.env.BYOH_KIT_RUN && process.env.MYHARNESS_API ? {daemonUrl:process.env.MYHARNESS_API} : {}) };
if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/.test(P.daemonUrl)) throw new Error("paired API must be loopback");
const ORIGIN = new URL(P.daemonUrl).origin;

const isolated = !!process.env.BYOH_KIT_RUN && !!process.env.MYHARNESS_API && !!process.env.MYHARNESS_TOKEN_FILE;
const userData = isolated ? join(app.getPath("appData"), "myharness-test") : join(app.getPath("appData"), "myharness");
app.setPath("userData", userData);app.setPath("sessionData",userData);
app.setName(P.name);
const TOKEN_FILE = isolated ? process.env.MYHARNESS_TOKEN_FILE! : join(userData, P.tokenFile);

const ICON = join(resolve(__dirname, "..", "..", ".."), "packages", "app", "icon");

let win: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let noticeUrl = "";

function notice(headline: string, detail: string): string {
  const dark = nativeTheme.shouldUseDarkColors;
  const html = `<!doctype html><meta charset="utf-8"><title>${esc(P.name)}</title><style>
    html, body { height: 100%; margin: 0; }
    body { display: flex; align-items: center; justify-content: center; font: 15px -apple-system, system-ui, sans-serif; background: ${dark ? "#000000" : "#f4f4f2"}; color: ${dark ? "#e6e6e6" : "#1a1a1a"}; -webkit-app-region: drag; }
    main { max-width: 44em; padding: 2em; } h1 { font-size: 20px; margin: 0 0 .6em; } p { margin: .4em 0; opacity: .75; line-height: 1.45; } code { font-family: ui-monospace, monospace; opacity: 1; -webkit-app-region: no-drag; user-select: text; word-break: break-all; }
  </style><main><h1>${esc(headline)}</h1>${detail}</main>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function noticeFor(probe: Exclude<HostProbe, { state: "up" }>): string {
  const where = P.daemonUrl.replace(/^https?:\/\//, "");
  const line = `<p>Run this in a terminal, once (again after a token rotation); this window picks the token up by itself:</p><p><code data-pair>${esc(pairCommand(P))}</code></p>`;
  if (probe.state === "down") return notice("host is not running", `<p>${esc(P.name)} could not reach the host daemon at <code>${where}</code>. It does not start it; start the host VM. This window tries again every few seconds.</p>`);
  if (probe.state === "unpaired") return notice(`${P.name} is not paired`, `<p>The host daemon at <code>${where}</code> is running, but this app has no usable owner token (${esc(probe.why)}).</p>${line}`);
  return notice(`host refused the owner token`, `<p>The host daemon at <code>${where}</code> is running, but did not accept this app's owner token (it may have been rotated).</p>${line}`);
}

let hostShutdownBusy = false;
let deferredConnect: string | undefined;

const tunnel = P.ownHost && !isolated ? new HostTunnel(P.sshAlias,()=>{void connect();}) : undefined;
process.on("exit",()=>tunnel?.stop());
ipcMain.handle("myharness:retryTunnel",(event)=>{if(event.sender===win?.webContents && event.senderFrame===win.webContents.mainFrame && event.senderFrame.url===noticeUrl && tunnel?.state==="tunnel-failed")tunnel.start();});

async function connect(hash = ""): Promise<void> {
  if(tunnel && tunnel.state!=="tunnel-up"){
    if(!win || win.isDestroyed())return;
    const retry=tunnel.state==="tunnel-failed"?`<button onclick="window.myharness.retryTunnel()">Try again</button>`:"";
    noticeUrl=notice(tunnel.state,`<p>${esc(tunnel.message)}</p>${retry}`);await win.loadURL(noticeUrl);return;
  }
  if (hostShutdownBusy) { deferredConnect = hash || deferredConnect || ""; return; }
  clearTimeout(retry);
  const probe = await probeHost(P.daemonUrl, TOKEN_FILE);
  if (hostShutdownBusy) { deferredConnect = hash || deferredConnect || ""; return; }
  if (!win || win.isDestroyed()) return;
  if (probe.state === "up") {
    if (!onOrigin(win.webContents.getURL(), ORIGIN) || hash) await win.loadURL(`${P.daemonUrl}/${hash}`);
    return;
  }
  noticeUrl = noticeFor(probe);
  await win.loadURL(noticeUrl);
  retry = setTimeout(() => void connect(hash), 3000);
}

async function openWindow(hash = ""): Promise<void> {
  if (win) { win.show(); if (hash) await connect(hash); return; }
  const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  win = new BrowserWindow({
    show: false,
    x: Math.round(x + (width - 1280) / 2), y: Math.round(y + (height - 820) / 2),
    width: 1280, height: 820, minWidth: 900, minHeight: 560,
    title: P.name, backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#f4f4f2",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 18, y: 18 } } : {}),
    webPreferences: { preload: join(__dirname, "host-preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: "no-user-gesture-required" },
  });
  win.on("close", (e) => { if (!quitting) { e.preventDefault(); win?.hide(); } });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url: target }) => { openLink(target); return { action: "deny" }; });
  const stay = (event: { url: string; preventDefault(): void }): void => { if (!onOrigin(event.url, ORIGIN)) event.preventDefault(); };
  win.webContents.on("will-navigate", stay);
  win.webContents.on("will-redirect", stay);
  win.webContents.on("did-navigate", (_e, url) => { if (url !== noticeUrl && !onOrigin(url, ORIGIN)) void connect(); });
  win.maximize();
  win.show();
  await connect(hash);
}

const showWindow = (hash = ""): void => { void openWindow(hash).catch((err) => dialog.showErrorBox(P.name, String((err as Error)?.message ?? err))); };

function setupTray(): void {
  tray = new Tray(nativeImage.createFromPath(join(ICON, P.iconTray)));
  tray.setToolTip(P.name);
  const loginItem = () => app.getLoginItemSettings().openAtLogin;
  const menu = () => Menu.buildFromTemplate([
    { label: `Open ${P.name}`, click: () => showWindow() },
    { type: "separator" },
    { label: `Run ${P.name} at login`, type: "checkbox", checked: loginItem(), click: (item) => { app.setLoginItemSettings({ openAtLogin: item.checked }); tray?.setContextMenu(menu()); } },
    { type: "separator" },
    { label: "Quit (the host keeps running)", click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu());
  tray.on("click", () => showWindow());
}

function openLink(url: unknown): void {
  const web = webLink(url);
  if (web) { void shell.openExternal(web); return; }
  if (isFileLink(url)) void openVmPath(url).catch(() => {   });
}

function reportPathResult(result: { message: string; path?: string; error?: string; pending?: boolean }): void {
  if (win && !win.isDestroyed()) win.webContents.send("myharness:pathOpenResult", result);
}

async function requestVmOpen(path: string, waitForWindow = false): Promise<{ status: string; error?: string }> {
  const response = await fetch(`${P.daemonUrl}/host/open-path`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readHostToken(TOKEN_FILE)}` },
    body: JSON.stringify({ path, waitForWindow }), signal: AbortSignal.timeout(waitForWindow ? 66_000 : 6000),
  });
  if (response.status === 400) throw new Error("Path refused by the host daemon");
  if (!response.ok) throw new Error("Host daemon could not open the path");
  return await response.json() as { status: string; error?: string };
}

async function performVmOpen(input: unknown): Promise<string> {
  const path = vmPath(P.vmHome, VM_USER_HOME, input);
  let result = await requestVmOpen(path);
  if (result.status === "no-window") {
    reportPathResult({ message: "Starting VS Code…", path, pending: true });
    const url = `vscode://vscode-remote/ssh-remote+${P.sshAlias}${path.split("/").map(encodeURIComponent).join("/")}`;
    await shell.openExternal(url);
    result = await requestVmOpen(path, true);
  }
  if (result.status === "no-window") throw new VSCodeConnectionTimeout("No VS Code window connected within 60 seconds");
  if (result.status !== "opened") throw new Error(result.error || "VS Code open failed");
  reportPathResult({ message: "Opened in VS Code", path });
  return "";
}

class VSCodeConnectionTimeout extends Error {}
type VmOpenRequest = { input: unknown; resolve: (value: string) => void; reject: (err: unknown) => void };
const vmOpenQueue: VmOpenRequest[] = [];
let vmOpenRunning = false;

function openVmPath(input: unknown): Promise<string> {
  const result = new Promise<string>((resolve, reject) => vmOpenQueue.push({ input, resolve, reject }));
  void drainVmOpens();
  return result;
}

async function drainVmOpens(): Promise<void> {
  if (vmOpenRunning) return;
  vmOpenRunning = true;
  try {
    let request: VmOpenRequest | undefined;
    while ((request = vmOpenQueue.shift())) {
      try { request.resolve(await performVmOpen(request.input)); }
      catch (err) {
        const failed = err instanceof VSCodeConnectionTimeout ? vmOpenQueue.splice(0) : [];
        const error = String((err as Error)?.message ?? err) + (failed.length ? ` · ${failed.length} queued open${failed.length === 1 ? "" : "s"} also failed` : "");
        reportPathResult({ message: "Could not open in VS Code", error });
        request.reject(err);
        for (const queued of failed) queued.reject(err);
      }
    }
  } finally { vmOpenRunning = false; }
}

async function copyVmPath(input: unknown): Promise<void> {
  try {
    const path = vmPath(P.vmHome, VM_USER_HOME, input);
    await clipboard.writeText(path);
    reportPathResult({ message: "Path copied", path });
  } catch (err) {
    reportPathResult({ message: "Could not copy path", error: String((err as Error)?.message ?? err) });
    throw err;
  }
}

function trust(e: { sender: unknown; senderFrame: { url: string } | null }, what: string): void {
  if (!isAppSender(e, win, ORIGIN)) throw new Error(`Untrusted ${what} sender`);
}

ipcMain.handle("myharness:saveConversation", (e, filename: string, html: string) => {
  trust(e, "export");
  return writeConversation(app.getPath("downloads"), filename, html);
});
ipcMain.handle("myharness:copyImageAt", (e, x: unknown, y: unknown) => {
  trust(e, "copy image");
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Invalid image coordinates");
  e.sender.copyImageAt(Math.round(x), Math.round(y));
});
ipcMain.handle("myharness:pressPane", (e, x: unknown, y: unknown) => {
  trust(e, "press");
  const bounds = win!.getContentBounds(), cursor = screen.getCursorScreenPoint();
  return pressPane(win!.webContents, x, y, bounds, { x: cursor.x - bounds.x, y: cursor.y - bounds.y });
});
ipcMain.handle("myharness:copyVmPath", (e, path: unknown) => { trust(e, "copy VM path"); return copyVmPath(path); });
ipcMain.handle("myharness:openVmPath", (e, path: unknown) => { trust(e, "open VM path"); return openVmPath(path); });
ipcMain.handle("myharness:notify", (e, title: string, body: string, hash: string) => {
  trust(e, "notification");
  const n = new Notification({ title: `${P.name}: ${title}`, body });
  n.on("click", () => showWindow(hash));
  n.show();
});
ipcMain.handle("myharness:hostShutdownCheck", (e) => {
  trust(e, "shutdown check");
  return checkShutdownScript();
});
ipcMain.handle("myharness:hostShutdownRun", (e, force: unknown) => {
  trust(e, "shutdown");
  if (hostShutdownBusy) throw new Error("A shutdown run is already in progress");
  hostShutdownBusy = true;
  return runShutdownScript({
    force: force === true,
    onLine: (line: ShutdownLine) => {
      if (win && !win.isDestroyed()) try { win.webContents.send("myharness:hostShutdownLine", line); } catch {   }
    },
  }).finally(() => {
    hostShutdownBusy = false;
    if (deferredConnect !== undefined) { const h = deferredConnect; deferredConnect = undefined; void connect(h).catch(() => {}); }
  });
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on("second-instance", () => showWindow());
app.on("before-quit", () => { quitting = true;tunnel?.stop(); });
app.on("window-all-closed", () => {   });
app.whenReady().then(() => {
  if (!gotLock) return;
  tunnel?.start();
  addTokenHeader(session.defaultSession, ORIGIN, () => `Bearer ${readHostToken(TOKEN_FILE)}`);
  app.dock?.setIcon(join(ICON, P.iconPng));
  setupTray();
  if (!app.getLoginItemSettings().wasOpenedAtLogin) showWindow();
});
