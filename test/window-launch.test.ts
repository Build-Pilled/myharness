import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import * as guards from "../packages/app/electron/guards.ts";

const { code } = await transform(
  readFileSync(new URL("../packages/app/electron/host-main.ts", import.meta.url), "utf8") + "\nexport { openWindow };",
  { loader: "ts", format: "cjs" },
);

function host(hidden = false) {
  const calls: string[] = [];
  const writes: unknown[][] = [];
  const tokens: string[] = [];
  const windows: Window[] = [];
  const events: Record<string, (...args: any[]) => any> = {};
  const trayEvents: typeof events = {};
  const ipc: typeof events = {};
  const notices: Array<{ click?: () => void }> = [];
  const workArea = { x: -1920, y: 25, width: 1920, height: 1055 };
  const cursor = { x: -1000, y: 200 };
  let ready: () => Promise<void>;
  class Window {
    options: any;
    bounds: any;
    maximized = false;
    visible = false;
    handlers: typeof events = {};
    webContents = { setWindowOpenHandler: () => {}, on: () => {}, mainFrame: { url: "http://127.0.0.1:7797/" }, getURL: () => "", send: () => {} };
    isDestroyed() { return false; }
    getContentBounds() { return { x: 100, y: 50, width: 1200, height: 800 }; }
    constructor(options: any) {
      this.options = options;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.visible = options.show !== false;
      windows.push(this); calls.push("create");
    }
    on(name: string, fn: (...args: any[]) => any) { this.handlers[name] = fn; }
    maximize() { this.maximized = true; this.bounds = { ...workArea }; calls.push("maximize"); }
    show() { this.visible = true; calls.push("show"); }
    hide() { this.visible = false; calls.push("hide"); }
    loadURL(url: string) { calls.push(`load:${url}`); return Promise.resolve(); }
  }
  let shutdownRelease: (() => void) | undefined;
  const module: any = { exports: {} };
  runInNewContext(code, {
    module, URL, clearTimeout, setTimeout, __HOST__: {name:"My Harness",daemonUrl:"http://127.0.0.1:7797",vmHome:"/test/home",sshAlias:"myharness-ssh",tokenFile:"owner-token",iconPng:"host.png",iconTray:"host-tray.png"}, __dirname: "/test/packages/app/dist-electron",
    process: { platform: "darwin", env: {}, on: () => {} },
    fetch: async () => ({ ok: true }),
    require: (name: string) => {
      if (name === "../../shared/src/constants.ts") return { VM_USER_HOME: "/test" };
      if (name === "../../shared/src/client-files.ts") return { ClientFiles: class { request(r: unknown) { writes.push([r]); return Promise.resolve({ inputs: [] }); } } };
      if (name === "../../shared/src/owner-token.ts") return { probeDaemon: async () => ({ state: "up" }) };
      if (name === "../../shared/src/daemon-log.ts") return { openDaemonLog: () => 3, closeDaemonLog: () => {} };
      if (name === "./owner-auth.ts") return { addOwnerToken: (_session: unknown, origin: string, home: string) => { tokens.push(`${origin} ${home}`); } };
      if (name === "./tunnel.ts") return { HostTunnel: class {} };
      if (name === "./host-links.ts") return { webLink: () => undefined, isFileLink: () => false };
      if (name === "./host-token.ts") return {probeHost: async () => ({state:"up"}), readHostToken: () => "test-token"};
      if (name === "./token-header.ts") return {addTokenHeader: (_s: unknown, origin: string, token: () => string) => tokens.push(`${origin} ${token()}`)};
      if (name === "./guards.ts") return guards;
      if (name === "./host-shutdown.ts") return {
        checkShutdownScript: () => ({ ok: false, reason: "stubbed out in the window-launch host", script: "/stub" }),
        runShutdownScript: (opts: { force?: boolean }) => {
          writes.push(["shutdown", opts.force === true]);
          return new Promise((resolve) => { shutdownRelease = () => resolve({ code: 0 }); });
        },
      };
      if (name === "./press-pane.ts") return { pressPane: (...args: unknown[]) => { writes.push(["press", ...args]); return true; } };
      if (name === "./save-conversation.ts") return { writeConversation: (...args: unknown[]) => { writes.push(args); return Promise.resolve("/test/Downloads/conversation.html"); } };
      if (name === "node:path") return path;
      if (name === "node:os") return os;
      if (name === "node:fs") return { existsSync: () => false, readFileSync: () => '{"url":"http://127.0.0.1:7797"}' };
      if (name === "node:child_process") return { spawnSync: () => ({ stdout: "" }) };
      assert.equal(name, "electron");
      return {
        app: {
          setName: () => {}, getPath: (name: string) => name === "downloads" ? "/test/Downloads" : "/test/appData", setPath: () => {}, requestSingleInstanceLock: () => true,
          on: (name: string, fn: typeof events[string]) => { events[name] = fn; },
          whenReady: () => ({ then: (fn: typeof ready) => { ready = fn; } }),
          getLoginItemSettings: () => ({ wasOpenedAtLogin: hidden }), dock: { setIcon: () => {} },
        },
        BrowserWindow: Window,
        session: { defaultSession: {} },
        screen: {
          getCursorScreenPoint: () => cursor,
          getDisplayNearestPoint: (point: any) => { assert.equal(point, cursor); calls.push("display"); return { workArea }; },
        },
        nativeTheme: { shouldUseDarkColors: false }, nativeImage: { createFromPath: () => ({}) },
        Menu: { buildFromTemplate: (items: any) => items },
        Tray: class {
          setToolTip() {} setContextMenu() {}
          on(name: string, fn: typeof events[string]) { trayEvents[name] = fn; }
        },
        Notification: class {
          constructor() { notices.push(this); }
          click?: () => void;
          on(_name: string, fn: () => void) { this.click = fn; }
          show() {}
        },
        ipcMain: { handle: (name: string, fn: typeof events[string]) => { ipc[name] = fn; } },
        shell: {}, dialog: { showErrorBox: (_title: string, error: string) => assert.fail(error) },
      };
    },
  });
  return { calls, tokens, writes, windows, events, trayEvents, ipc, notices, workArea, start: async () => { await ready(); await new Promise(r => setTimeout(r, 0)); }, open: module.exports.openWindow, releaseShutdown: () => { const g = shutdownRelease; shutdownRelease = undefined; g?.(); } };
}

test("fresh launch selects the cursor display and maximizes before showing, with normal restore dimensions", async () => {
  const h = host(); await h.start();
  assert.deepEqual(h.calls, ["display", "create", "maximize", "show", "load:http://127.0.0.1:7797/"]);
  assert.equal(h.windows.length, 1);
  assert.deepEqual(h.tokens, ["http://127.0.0.1:7797 Bearer test-token"], "the owner token is wired to the daemon's origin before the window loads");
  const w = h.windows[0];
  assert.equal(w.options.show, false);
  assert.equal(w.options.width, 1280); assert.equal(w.options.height, 820);
  assert.equal(w.options.x, -1600); assert.equal(w.options.y, 143);
  assert.equal(w.options.minWidth, 900); assert.equal(w.options.minHeight, 560);
  assert.equal(w.options.titleBarStyle, "hiddenInset");
  assert.equal(w.options.fullscreenable, undefined, "keep standard macOS fullscreen and Option-click zoom behavior");
  assert.equal(w.options.trafficLightPosition.x, 18); assert.equal(w.options.trafficLightPosition.y, 18);
  assert.equal(w.options.fullscreen, undefined); assert.equal(w.options.simpleFullscreen, undefined);
  assert.deepEqual(w.bounds, h.workArea);
});

test("hide-on-close and tray, second-instance and notification reopen preserve the user's size", async () => {
  const h = host(); await h.start();
  const w = h.windows[0];
  w.maximized = false;
  const resized = { x: -1800, y: 100, width: 1000, height: 700 };
  w.bounds = resized;
  let prevented = false;
  w.handlers.close({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented); assert.equal(w.visible, false);
  h.calls.length = 0;
  h.trayEvents.click(); await h.open();
  h.events["second-instance"](); await h.open();
  h.ipc["myharness:notify"]({ sender: w.webContents, senderFrame: w.webContents.mainFrame }, "Title", "Body", "#thread");
  h.notices[0].click!(); await h.open();
  assert.equal(w.visible, true); assert.equal(w.maximized, false);
  assert.equal(w.bounds, resized); assert.equal(h.windows.length, 1);
  assert.ok(h.calls.every((call) => call === "show" || call === "load:http://127.0.0.1:7797/#thread"));
  assert.ok(h.calls.includes("load:http://127.0.0.1:7797/#thread"));
});

test("hidden login starts no daemon; first user open maximizes once", async () => {
  const h = host(true); await h.start();
  assert.equal(h.windows.length, 0); assert.deepEqual(h.calls, []);
  await h.open();
  assert.equal(h.windows.length, 1); assert.equal(h.windows[0].maximized, true);
  assert.equal(h.calls.filter((call) => call === "maximize").length, 1);
});

test("conversation export accepts only the app window's trusted main frame on the daemon origin", async () => {
  const h = host(); await h.start();
  const contents = h.windows[0].webContents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  assert.equal(await h.ipc["myharness:saveConversation"](event, "conversation", "<!doctype html>safe"), "/test/Downloads/conversation.html");
  assert.deepEqual(h.writes, [["/test/Downloads", "conversation", "<!doctype html>safe"]]);
  assert.throws(() => h.ipc["myharness:saveConversation"]({ ...event, sender: {} }, "conversation", "html"), /Untrusted export sender/);
  assert.throws(() => h.ipc["myharness:saveConversation"]({ ...event, senderFrame: { url: "http://127.0.0.1:7797/" } }, "conversation", "html"), /Untrusted export sender/);
  contents.mainFrame.url = "https://untrusted.example/";
  assert.throws(() => h.ipc["myharness:saveConversation"](event, "conversation", "html"), /Untrusted export sender/);
  assert.equal(h.writes.length, 1);
});

test("the paired app exposes no local recovery or file-picker IPC", async () => {
  const h = host(); await h.start();
  for (const name of ["clientFiles", "openInEditor", "reveal", "pickDirectory"]) assert.equal(h.ipc[`myharness:${name}`], undefined);
});

test("the ⌘2 press accepts only the trusted app main frame, and hands main the window size and the real pointer", async () => {
  const h = host(); await h.start(); const contents = h.windows[0].webContents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  assert.equal(await h.ipc["myharness:pressPane"](event, 12, 400), true);
  const [press] = h.writes;
  assert.equal(press[1], contents, "presses the app window's own page");
  assert.equal(JSON.stringify(press.slice(2)), JSON.stringify([12, 400, { x: 100, y: 50, width: 1200, height: 800 }, { x: -1100, y: 150 }]));
  assert.throws(() => h.ipc["myharness:pressPane"]({ ...event, sender: {} }, 12, 400), /Untrusted press sender/);
  assert.throws(() => h.ipc["myharness:pressPane"]({ ...event, senderFrame: { url: "http://127.0.0.1:7797/" } }, 12, 400), /Untrusted press sender/);
  contents.mainFrame.url = "https://untrusted.example/";
  assert.throws(() => h.ipc["myharness:pressPane"](event, 12, 400), /Untrusted press sender/);
  assert.equal(h.writes.length, 1);
});

test("the shutdown IPC answers only the trusted window, one run at a time, and passes --force only for a true flag", async () => {
  const h = host(); await h.start();
  const contents = h.windows[0].webContents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  assert.deepEqual(h.ipc["myharness:hostShutdownCheck"](event), { ok: false, reason: "stubbed out in the window-launch host", script: "/stub" });
  assert.throws(() => h.ipc["myharness:hostShutdownCheck"]({ ...event, sender: {} }), /Untrusted shutdown check sender/);
  assert.throws(() => h.ipc["myharness:hostShutdownRun"]({ ...event, senderFrame: { url: "http://127.0.0.1:7797/" } }, false), /Untrusted shutdown sender/);
  contents.mainFrame.url = "https://untrusted.example/";
  assert.throws(() => h.ipc["myharness:hostShutdownRun"](event, false), /Untrusted shutdown sender/);
  contents.mainFrame.url = "http://127.0.0.1:7797/";
  const first = h.ipc["myharness:hostShutdownRun"](event, false);
  assert.throws(() => h.ipc["myharness:hostShutdownRun"](event, false), /already in progress/);
  h.releaseShutdown();
  assert.deepEqual(await first, { code: 0 });
  const stringFlag = h.ipc["myharness:hostShutdownRun"](event, "yes");
  h.releaseShutdown();
  await stringFlag;
  const trueFlag = h.ipc["myharness:hostShutdownRun"](event, true);
  h.releaseShutdown();
  await trueFlag;
  assert.deepEqual(h.writes.filter((w) => w[0] === "shutdown"), [["shutdown", false], ["shutdown", false], ["shutdown", true]], "force reaches the runner only as a strict boolean true");
});
