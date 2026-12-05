import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";

const { code } = await transform(readFileSync(new URL("../packages/app/src/sessions.tsx", import.meta.url), "utf8"), {
  loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "preact",
});
const uuid = "09e0a738-e428-4911-85a5-a5d9ced9834d";
const session = (id: string, extra = {}) => ({ id, title: "Same title", folder: null, origin: "person", created: "2026-01-01", archived: false, ...extra });
const listing = { index: { folders: ["Filed"] }, sessions: [
  session(uuid), session("e1ee1dc5-2fc7-45e5-91c6-be42ee0524d4", { folder: "Filed", origin: "routine" }),
  session("aa7c2f5f-1234-4321-8765-123456789abc", { archived: true, origin: "bot" }),
] };
function findAll(tree: any, match: (n: any) => boolean): any[] {
  if (!tree) return [];
  if (Array.isArray(tree)) return tree.flatMap((n) => findAll(n, match));
  return [...(match(tree) ? [tree] : []), ...findAll(tree.props?.children, match)];
}
function host(finder = false) {
  const slots: any[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const effects: Array<() => void> = [];
  const cleanup: Array<() => void> = [];
  const writes: string[] = [], apiCalls: any[] = [], routes: any[] = [], errors: any[] = [];
  let cursor = 0, timerId = 0, refreshes = 0;
  let write = async (_text: string) => {};
  const hooks = {
    useState(initial: any) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], (next: any) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect(fn: () => any, _deps: any[]) {
      const i = cursor++;
      if (!(i in slots)) { slots[i] = true; effects.push(() => { const c = fn(); if (c) cleanup.push(c); }); }
    },
  };
  const jsx = (type: any, props: any) => ({ type, props });
  const module: any = { exports: {} };
  runInNewContext(code, {
    module, console: { error: (...args: any[]) => errors.push(args) }, confirm: () => true,
    window: { addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText: (text: string) => { writes.push(text); return write(text); } } },
    setTimeout: (fn: () => void, ms: number) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
    require: (name: string) => {
      if (name === "preact/hooks") return hooks;
      if (name === "preact/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "./api.ts") return {
        ago: () => "1m", useLive: () => [listing, () => refreshes++],
        api: async (...args: any[]) => { apiCalls.push(args); },
      };
      if (name === "./route.ts") return { go: (route: any) => routes.push(route) };
      if (name === "./ui.tsx") return { Menu: "Menu", useAsk: () => ({ ask: async () => ({ title: "New title" }), node: null }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  function render() {
    cursor = 0;
    const tree = finder ? module.exports.SessionFinder({ bot: "myharness-bot-keeper", current: uuid })
      : module.exports.SessionTree({ bot: "myharness-bot-keeper", current: uuid, filter: "" });
    effects.splice(0).forEach((fn) => fn());
    return tree;
  }
  function rows(tree: any) {
    return finder ? findAll(tree, (n) => n.props?.class?.startsWith("tree-row"))
      : findAll(tree, (n) => n.type?.name === "SessionRow").map((n) => n.type(n.props));
  }
  function open(row: any) {
    let prevented = false, stopped = false;
    const action = findAll(row, (n) => n.type === "button" && n.props["aria-label"] === "Session actions")[0];
    assert.ok(action, "row exposes Session actions");
    action.props.onClick({
      clientX: 42, clientY: 24, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; },
    });
    assert.ok(prevented && stopped, "menu opening must not navigate the row");
    return findAll(render(), (n) => n.type === "Menu")[0].props;
  }
  function choose(menu: any, label: string) {
    const result = menu.items.find((item: any) => item?.[0] === label)[1]();
    menu.onClose();
    return result;
  }
  return { render, rows, open, choose, timers, writes, routes, apiCalls, errors,
    setWrite(fn: typeof write) { write = fn; }, unmount() { cleanup.forEach((fn) => fn()); },
    refreshes: () => refreshes,
  };
}
const copied = (row: any) => findAll(row, (n) => n.props?.role === "status" && n.props.children === "Copied").length;
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

test("every sidebar row copies the exact bot/full UUID; feedback survives menu closure for 1200ms", async () => {
  const h = host();
  for (const row of h.rows(h.render())) {
    let resolve!: () => void;
    h.setWrite(() => new Promise<void>((done) => { resolve = done; }));
    const menu = h.open(row);
    assert.equal(menu.items.filter((it: any) => it?.[0] === "Copy thread ID").length, 1);
    const rowId = listing.sessions.find((s) => s.origin === (findAll(row, (n) => n.props?.class === "when")[0].props.title))!.id;
    h.choose(menu, "Copy thread ID");
    assert.equal(h.writes.at(-1), `myharness-bot-keeper/${rowId}`);
    assert.equal(h.rows(h.render()).some(copied), false, "no success before clipboard resolves");
    resolve(); await settle();
    assert.equal(h.rows(h.render()).filter(copied).length, 1);
    assert.equal(findAll(h.render(), (n) => n.type === "Menu").length, 0);
    const [id, timer] = [...h.timers][0];
    assert.equal(timer.ms, 1200);
    h.timers.delete(id); timer.fn();
    assert.equal(h.rows(h.render()).some(copied), false);
  }
  assert.equal(h.apiCalls.length, 0); assert.equal(h.routes.length, 0); assert.equal(h.refreshes(), 0);
});

test("repeated copies reset feedback; failures never show Copied; unmount cancels timer", async () => {
  const h = host();
  h.choose(h.open(h.rows(h.render())[0]), "Copy thread ID"); await settle();
  const firstTimer = [...h.timers.keys()][0];
  h.choose(h.open(h.rows(h.render())[0]), "Copy thread ID"); await settle();
  assert.equal(h.timers.size, 1); assert.ok(!h.timers.has(firstTimer));
  h.unmount(); assert.equal(h.timers.size, 0);
  const failed = host(); failed.setWrite(async () => { throw new Error("denied"); });
  failed.choose(failed.open(failed.rows(failed.render())[0]), "Copy thread ID"); await settle();
  assert.equal(failed.rows(failed.render()).some(copied), false);
  assert.equal(failed.timers.size, 0); assert.equal(failed.errors.length, 1);
});

test("finder shares the copy action, including archived sessions", async () => {
  const h = host(true);
  findAll(h.render(), (n) => n.props?.class === "chip-btn")[0].props.onClick();
  findAll(h.render(), (n) => n.type === "input" && n.props.type === "checkbox")[0].props.onChange({ target: { checked: true } });
  const rows = h.rows(h.render()); assert.equal(rows.length, 3);
  h.choose(h.open(rows[2]), "Copy thread ID"); await settle();
  assert.equal(h.writes[0], `myharness-bot-keeper/${listing.sessions[2].id}`);
  assert.equal(copied(h.rows(h.render())[2]), 1);
});

test("existing menu items retain labels/order and archive/rename/move/delete behavior", async () => {
  const h = host();
  const row = () => h.rows(h.render()).find((r) => findAll(r, (n) => n.props?.title === "person").length)!;
  const menu = h.open(row());
  assert.equal(menu.items.filter(Boolean).map((it: any) => it[0]).join("|"), "Copy thread ID|Rename|Move to Filed|Archive|Delete…");
  await h.choose(menu, "Rename");
  await h.choose(h.open(row()), "Move to Filed"); await settle();
  await h.choose(h.open(row()), "Archive"); await settle();
  await h.choose(h.open(row()), "Delete…");
  const confirmation = findAll(h.render(), (n) => n.props?.title === "Delete session")[0];
  assert.ok(confirmation, "Delete… opens the in-app confirmation before any deletion");
  assert.equal(h.apiCalls.length, 3, "opening the confirmation does not delete");
  findAll(confirmation, (n) => n.type === "button" && n.props.children === "Delete")[0].props.onClick(); await settle();
  assert.equal(JSON.stringify(h.apiCalls), JSON.stringify([
    ["PATCH", `/sessions/myharness-bot-keeper/${uuid}`, { title: "New title" }],
    ["PATCH", `/sessions/myharness-bot-keeper/${uuid}`, { folder: "Filed" }],
    ["PATCH", `/sessions/myharness-bot-keeper/${uuid}`, { archived: true }],
    ["DELETE", `/sessions/myharness-bot-keeper/${uuid}`],
  ]));
  assert.equal(h.refreshes(), 4); assert.equal(h.routes.length, 1);
});
