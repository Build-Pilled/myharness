import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";

const { code } = await transform(readFileSync(new URL("../packages/app/src/sessions.tsx", import.meta.url), "utf8"), {
  loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "preact",
});
const sidebar = readFileSync(new URL("../packages/app/src/sidebar.tsx", import.meta.url), "utf8");
const api = readFileSync(new URL("../packages/app/src/api.ts", import.meta.url), "utf8");

type Kind = "working" | "attention" | "unread" | "waiting" | "idle";
const session = (id: string, kind?: Kind, extra: object = {}) => ({ id, title: id, folder: null, origin: "person", created: "2026-01-01",
  last_turn: null, archived: false, unread: kind === "unread", forked_from: null, routine: null, state: kind && { kind }, ...extra });

function load(respond: (path: string, body: any) => Promise<unknown> = async () => ({})) {
  const calls: any[] = [], errors: any[] = [];
  const module: any = { exports: {} };
  runInNewContext(code, {
    module, console: { error: (...a: any[]) => errors.push(a) }, window: { addEventListener() {}, removeEventListener() {} },
    navigator: {}, setTimeout: () => 0, clearTimeout: () => {},
    require: (name: string) => {
      if (name === "preact/hooks") return { useState: (v: any) => [v, () => {}], useRef: (v: any) => ({ current: v }), useEffect() {} };
      if (name === "preact/jsx-runtime") return { jsx: () => null, jsxs: () => null, Fragment: "fragment" };
      if (name === "./api.ts") return { ago: () => "", useLive: () => [undefined, () => {}],
        api: async (method: string, path: string, body: any) => { calls.push([method, path, body]); return respond(path, body); } };
      if (name === "./route.ts") return { go: () => {} };
      if (name === "./ui.tsx") return { Menu: "Menu", useAsk: () => ({ ask: async () => undefined, node: null }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
  return { m: module.exports, calls: () => plain(calls), errors, plain };
}
const refused = () => Object.assign(new Error("the session is working"), { status: 409 });
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

test("red, mauve and green sessions are marked; yellow, idle, archived and stateless ones are not", () => {
  const { m, plain } = load();
  const ids = m.markReadTargets([
    session("red", "attention"), session("mauve", "waiting"), session("green", "unread"),
    session("yellow", "working"), session("none", "idle"), session("gone", "attention", { archived: true }), session("nostate"),
    session("routine", "attention", { routine: "daily", origin: "routine" }),
  ]);
  assert.deepEqual(plain(ids), ["red", "mauve", "green", "routine"], "routine sessions count, as they show the same dots");
  assert.deepEqual(plain(m.markReadTargets(undefined)), []);
  assert.deepEqual(plain(m.markReadTargets([])), []);
});

test("the item shows only when something has a dot to clear, and is the item the menu gets", async () => {
  const { m, calls } = load();
  assert.equal(m.markReadItem("b", { ids: [], refresh() {} }), null, "all idle or working: hidden");
  let refreshed = 0;
  const item = m.markReadItem("b", { ids: ["x", "y"], refresh: () => refreshed++ });
  assert.equal(item[0], "Mark as read", "the captain's label");
  item[1]();
  await settle();
  assert.deepEqual(calls(), [["PATCH", "/sessions/b/x", { idle: true }], ["PATCH", "/sessions/b/y", { idle: true }]],
    "the session menu's own mark, once per session");
  assert.equal(refreshed, 1);
});

test("a session that began working (409) is skipped silently; the others are still marked", async () => {
  const { m, calls, errors } = load(async (path) => { if (path.endsWith("/busy")) throw refused(); return {}; });
  let refreshed = 0;
  await m.markBotRead("b", ["a", "busy", "c"], () => refreshed++);
  assert.deepEqual(calls().map((c: any) => c[1]), ["/sessions/b/a", "/sessions/b/busy", "/sessions/b/c"]);
  assert.deepEqual(errors, [], "nothing logged for a 409");
  assert.equal(refreshed, 1);
});

test("any other error surfaces as the session menu's does, and the rest are still marked", async () => {
  const { m, calls, errors } = load(async (path) => { if (path.endsWith("/bad")) throw Object.assign(new Error("boom"), { status: 500 }); return {}; });
  let refreshed = 0;
  await m.markBotRead("b", ["bad", "ok"], () => refreshed++);
  assert.equal(calls().length, 2);
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], "Could not mark the thread");
  assert.equal(refreshed, 1);
});

test("wiring: the item sits second in the bot menu, and api() carries the HTTP status the 409 check reads", () => {
  const menu = sidebar.slice(sidebar.indexOf("const botMenu"));
  const items = menu.slice(menu.indexOf("items: ["), menu.indexOf("] });"));
  const lines = items.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("[") || l.startsWith("markReadItem") || l.startsWith("("));
  assert.match(lines[0], /^\["New session"/);
  assert.match(lines[1], /^markReadItem\(b\.id, toRead\)/, "second, directly under New session");
  assert.match(api, /throw Object\.assign\(new Error\([^\n]*\{ status: r\.status \}\)/);
});
