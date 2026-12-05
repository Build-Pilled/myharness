import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";

const { code } = await transform(readFileSync(new URL("../packages/app/src/sessions.tsx", import.meta.url), "utf8"), {
  loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "preact",
});
const session = (id: string, folder: string | null = null, title = "Thread " + id) => ({ id, title, folder, origin: "person", created: "2026-01-01",
  last_turn: null, archived: false, unread: false, forked_from: null, routine: null });

function findAll(tree: any, match: (n: any) => boolean): any[] {
  if (!tree) return [];
  if (Array.isArray(tree)) return tree.flatMap((n) => findAll(n, match));
  return [...(match(tree) ? [tree] : []), ...findAll(tree.props?.children, match)];
}

function host(sessions: any[], folders: string[] = ["Work"]) {
  const listing = { index: { folders }, sessions };
  const slots: any[] = [];
  const apiCalls: any[] = [];
  let cursor = 0;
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
    module, console, confirm: () => true, window: { addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText: async () => {} } }, setTimeout: () => 0, clearTimeout: () => {},
    require: (name: string) => {
      if (name === "preact/hooks") return hooks;
      if (name === "preact/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "./api.ts") return { ago: () => "1m", useLive: () => [listing, () => {}], api: async (...args: any[]) => { apiCalls.push(args); } };
      if (name === "./route.ts") return { go: () => {} };
      if (name === "./ui.tsx") return { Menu: "Menu", useAsk: () => ({ ask: async () => undefined, node: null }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const draw = (current?: string, filter = "") => { cursor = 0; return module.exports.SessionTree({ bot: "b", current, filter }); };
  const view = (current?: string, filter = "") => {
    const tree = draw(current, filter);
    const rows = (container: any) => findAll(container, (n) => n.type?.name === "SessionRow").map((n) => n.props.s.id);
    const unfiled = findAll(tree, (n) => String(n.props?.class).startsWith("tree-folder unfiled"))[0];
    const more = findAll(unfiled, (n) => n.props?.class === "tree-more")[0];
    return { tree, unfiled, rows: rows(unfiled), filed: rows(findAll(tree, (n) => n.props?.class === "folder-body")), more, fold: more && String(more.props.children) };
  };
  return { view, apiCalls };
}

const work = [session("w1", "Work"), session("w2", "Work")];
const eight = Array.from({ length: 8 }, (_, i) => session("u" + (i + 1)));

test("folded: folders and their sessions, no unfiled row, only the fold button with the unfiled count", () => {
  const v = host([...work, ...eight]).view();
  assert.deepEqual(v.filed, ["w1", "w2"]);
  assert.deepEqual(v.rows, []);
  assert.equal(v.fold, "Show all 8 sessions");
});

test("a bot with fewer unfiled sessions than the old six also folds them all", () => {
  assert.equal(host([...work, session("u1"), session("u2")]).view().fold, "Show all 2 sessions");
  assert.equal(host([session("u1")]).view().fold, "Show all 1 session");
});

test("Show all lists every unfiled session, Show fewer folds them again", () => {
  const h = host([...work, ...eight]);
  h.view().more.props.onClick();
  const open = h.view();
  assert.deepEqual(open.rows, eight.map((s) => s.id));
  assert.equal(open.fold, "Show fewer");
  open.more.props.onClick();
  const shut = h.view();
  assert.deepEqual(shut.rows, []);
  assert.equal(shut.fold, "Show all 8 sessions");
});

test("no unfiled session: no fold button", () => {
  const v = host(work).view();
  assert.equal(v.more, undefined);
  assert.deepEqual(v.rows, []);
  assert.equal(host([]).view().more, undefined);
});

test("an archived session is not counted", () => {
  const h = host([session("u1"), { ...session("u2"), archived: true }]);
  assert.equal(h.view().fold, "Show all 1 session");
});

test("the open session stays above the fold while unfiled; the fold still counts every unfiled session", () => {
  const h = host([...work, ...eight]);
  const v = h.view("u3");
  assert.deepEqual(v.rows, ["u3"]);
  assert.equal(v.fold, "Show all 8 sessions");
  v.more.props.onClick();
  assert.deepEqual(h.view("u3").rows, eight.map((s) => s.id), "opened: each once, in order");
  assert.deepEqual(host([...work, ...eight]).view("w1").rows, [], "a filed open session shows in its folder, not above the fold");
});

test("a new unfiled session that is the only one shows, with no fold to open", () => {
  const v = host([...work, session("n1")]).view("n1");
  assert.deepEqual(v.rows, ["n1"]);
  assert.equal(v.more, undefined);
});

test("search lists every matching unfiled session and shows no fold", () => {
  const v = host([...work, ...eight.map((s, i) => ({ ...s, title: i < 7 ? "Hit " + s.id : "Other" }))]).view(undefined, "hit");
  assert.deepEqual(v.rows, ["u1", "u2", "u3", "u4", "u5", "u6", "u7"]);
  assert.equal(v.more, undefined);
});

test("a session dragged out of a folder onto the unfiled area is unfiled, with no unfiled row shown", () => {
  const h = host([...work, ...eight]);
  const v = h.view();
  assert.deepEqual(v.rows, []);
  const prevented: string[] = [];
  const drag = { types: ["text/session"], getData: () => "w1" };
  v.unfiled.props.onDragOver({ dataTransfer: drag, preventDefault: () => prevented.push("over"), stopPropagation() {} });
  v.unfiled.props.onDrop({ dataTransfer: drag, preventDefault: () => prevented.push("drop"), stopPropagation() {} });
  assert.deepEqual(prevented, ["over", "drop"]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.apiCalls)), [["PATCH", "/sessions/b/w1", { folder: null }]]);
});

test("the unfiled drop area exists with no unfiled session at all", () => {
  const h = host(work);
  const v = h.view();
  assert.equal(typeof v.unfiled.props.onDrop, "function");
  v.unfiled.props.onDrop({ dataTransfer: { types: ["text/session"], getData: () => "w2" }, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(h.apiCalls)), [["PATCH", "/sessions/b/w2", { folder: null }]]);
});
