import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";

const { code } = await transform(readFileSync(new URL("../packages/app/src/sessions.tsx", import.meta.url), "utf8"), {
  loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "preact",
});
type Kind = "working" | "attention" | "unread" | "waiting" | "idle";
const ids: Record<Kind, string> = {
  idle: "00000000-0000-4000-8000-000000000001", waiting: "00000000-0000-4000-8000-000000000002",
  attention: "00000000-0000-4000-8000-000000000003", unread: "00000000-0000-4000-8000-000000000004",
  working: "00000000-0000-4000-8000-000000000005",
};
const session = (kind: Kind) => ({ id: ids[kind], title: kind, folder: null, origin: "person", created: "2026-01-01", last_turn: null,
  archived: false, unread: kind === "unread", forked_from: null, routine: null, state: { kind } });

function findAll(tree: any, match: (n: any) => boolean): any[] {
  if (!tree) return [];
  if (Array.isArray(tree)) return tree.flatMap((n) => findAll(n, match));
  return [...(match(tree) ? [tree] : []), ...findAll(tree.props?.children, match)];
}

function host(finder = false) {
  const listing = { index: { folders: ["Filed"] }, sessions: (Object.keys(ids) as Kind[]).map(session) };
  const slots: any[] = [];
  const apiCalls: any[] = [], errors: any[] = [];
  let cursor = 0, refreshes = 0, fail: Error | undefined;
  const hooks = {
    useState(initial: any) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], (next: any) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect() { cursor++; },
  };
  const jsx = (type: any, props: any) => ({ type, props });
  const module: any = { exports: {} };
  runInNewContext(code, {
    module, console: { error: (...args: any[]) => errors.push(args) }, confirm: () => true,
    window: { addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: () => 0, clearTimeout: () => {},
    require: (name: string) => {
      if (name === "preact/hooks") return hooks;
      if (name === "preact/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "./api.ts") return {
        ago: () => "1m", useLive: () => [listing, () => refreshes++],
        api: async (...args: any[]) => { apiCalls.push(args); if (fail) throw fail; },
      };
      if (name === "./route.ts") return { go: () => {} };
      if (name === "./ui.tsx") return { Menu: "Menu", useAsk: () => ({ ask: async () => undefined, node: null }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const render = () => {
    cursor = 0;
    if (finder) return module.exports.SessionFinder({ bot: "b", current: ids.idle });
    const tree = module.exports.SessionTree({ bot: "b", current: ids.idle, filter: "" });
    const more = findAll(tree, (n) => n.props?.class === "tree-more" && String(n.props.children).startsWith("Show all"))[0];
    if (!more) return tree;
    more.props.onClick();
    cursor = 0;
    return module.exports.SessionTree({ bot: "b", current: ids.idle, filter: "" });
  };
  const rows = (tree: any): any[] => finder ? findAll(tree, (n) => n.props?.class?.startsWith("tree-row"))
    : findAll(tree, (n) => n.type?.name === "SessionRow").map((n) => n.type(n.props));
  const rowOf = (kind: Kind) => rows(render()).find((r) => findAll(r, (n) => n.props?.class === "title" && [n.props.children].flat()[0] === kind).length);
  const open = (kind: Kind) => {
    const action = findAll(rowOf(kind), (n) => n.type === "button" && n.props["aria-label"] === "Session actions")[0];
    assert.ok(action, "row exposes Session actions");
    action.props.onClick({ clientX: 1, clientY: 1, preventDefault() {}, stopPropagation() {} });
    return findAll(render(), (n) => n.type === "Menu")[0].props;
  };
  const labels = (menu: any) => menu.items.filter(Boolean).map((it: any) => it[0]).join("|");
  return { listing, render, open, labels, apiCalls, errors, refreshes: () => refreshes, failWith(e: Error) { fail = e; },
    module };
}
const settle = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

test("markItems: Mark as unread on idle, Mark as read on waiting, attention or unread, nothing while working", () => {
  const { module } = host();
  const items = (kind?: Kind) => JSON.parse(JSON.stringify(module.exports.markItems({ state: kind && { kind } }).map((m: any) => [m.label, m.body])));
  assert.deepEqual(items("idle"), [["Mark as unread", { unread: true }]]);
  assert.deepEqual(items("waiting"), [["Mark as read", { idle: true }]]);
  assert.deepEqual(items("attention"), [["Mark as read", { idle: true }]]);
  assert.deepEqual(items("unread"), [["Mark as read", { idle: true }]]);
  assert.deepEqual(items("working"), []);
  assert.deepEqual(items(undefined), [], "no state from the daemon: no state items");
});

test("each row's menu offers only the item that applies, before Archive, and PATCHes the daemon", async () => {
  const h = host();
  assert.equal(h.labels(h.open("idle")), "Copy thread ID|Rename|Move to Filed|Mark as unread|Archive|Delete…");
  assert.equal(h.labels(h.open("waiting")), "Copy thread ID|Rename|Move to Filed|Mark as read|Archive|Delete…");
  assert.equal(h.labels(h.open("attention")), "Copy thread ID|Rename|Move to Filed|Mark as read|Archive|Delete…");
  assert.equal(h.labels(h.open("unread")), "Copy thread ID|Rename|Move to Filed|Mark as read|Archive|Delete…");
  assert.equal(h.labels(h.open("working")), "Copy thread ID|Rename|Move to Filed|Archive|Delete…");
  for (const [kind, label] of [["idle", "Mark as unread"], ["waiting", "Mark as read"], ["attention", "Mark as read"], ["unread", "Mark as read"]] as const) {
    const menu = h.open(kind);
    menu.items.find((it: any) => it?.[0] === label)[1]();
    menu.onClose();
    await settle();
  }
  assert.deepEqual(JSON.parse(JSON.stringify(h.apiCalls)), [
    ["PATCH", `/sessions/b/${ids.idle}`, { unread: true }],
    ["PATCH", `/sessions/b/${ids.waiting}`, { idle: true }],
    ["PATCH", `/sessions/b/${ids.attention}`, { idle: true }],
    ["PATCH", `/sessions/b/${ids.unread}`, { idle: true }],
  ]);
  assert.equal(h.refreshes(), 4);
});

test("an open menu follows the live state: a session that starts working, or is deleted, loses its item", () => {
  const h = host();
  assert.match(h.labels(h.open("waiting")), /Mark as read/);
  h.listing.sessions.find((s) => s.id === ids.waiting)!.state = { kind: "working" };
  assert.doesNotMatch(h.labels(findAll(h.render(), (n) => n.type === "Menu")[0].props), /Mark as/);
  assert.match(h.labels(h.open("idle")), /Mark as unread/);
  h.listing.sessions = h.listing.sessions.filter((s) => s.id !== ids.idle);
  assert.doesNotMatch(h.labels(findAll(h.render(), (n) => n.type === "Menu")[0].props), /Mark as/);
});

test("a refused mark (the session started working) is logged and refreshes; nothing throws", async () => {
  const h = host();
  h.failWith(new Error("the session is working"));
  const menu = h.open("waiting");
  menu.items.find((it: any) => it?.[0] === "Mark as read")[1]();
  await settle();
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0][0], "Could not mark the thread");
  assert.equal(h.refreshes(), 1);
});

test("the All sessions finder shares the same items", () => {
  const h = host(true);
  findAll(h.render(), (n) => n.props?.class === "chip-btn")[0].props.onClick();
  assert.match(h.labels(h.open("idle")), /\|Mark as unread\|Archive\|/);
  assert.match(h.labels(h.open("attention")), /\|Mark as read\|Archive\|/);
  assert.match(h.labels(h.open("unread")), /\|Mark as read\|Archive\|/);
});
