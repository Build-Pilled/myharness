import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import { revealListRow } from "../packages/app/src/list-scroll.ts";
import { navKey, stepIndex } from "../packages/app/src/keyboard.ts";

const MODELS = [
  { id: "openai/gpt-5", name: "GPT-5", provider: "openai" },
  { id: "anthropic/claude-sonnet", name: "Sonnet", provider: "anthropic" },
  { id: "claude-code/opus", name: "Opus", provider: "claude-code" },
  { id: "claude-code/sonnet", name: "Sonnet", provider: "claude-code" },
];
const ORDER = ["claude-code/opus", "claude-code/sonnet", "anthropic/claude-sonnet", "openai/gpt-5", ""];

const ev = (key: string, extra: any = {}) => ({ key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra }) as any;

test("navKey takes the arrows and Enter only, never letters, IME composition, handled events or modifiers", () => {
  assert.equal(navKey(ev("ArrowUp")), "up");
  assert.equal(navKey(ev("ArrowDown")), "down");
  assert.equal(navKey(ev("ArrowLeft")), "left");
  assert.equal(navKey(ev("ArrowRight")), "right");
  assert.equal(navKey(ev("Enter")), "enter");
  for (const k of ["w", "a", "s", "d", "W", "j", "k", " ", "Tab", "Escape"]) assert.equal(navKey(ev(k)), undefined, k);
  assert.equal(navKey(ev("ArrowDown", { isComposing: true })), undefined);
  assert.equal(navKey(ev("Enter", { isComposing: true })), undefined);
  assert.equal(navKey(ev("Enter", { keyCode: 229 })), undefined);
  assert.equal(navKey(ev("ArrowDown", { defaultPrevented: true })), undefined);
  for (const mod of ["metaKey", "ctrlKey", "altKey", "shiftKey"]) assert.equal(navKey(ev("ArrowDown", { [mod]: true })), undefined, mod);
});

test("stepIndex moves one stop and stays put at both ends", () => {
  assert.equal(stepIndex(0, 1, 3), 1);
  assert.equal(stepIndex(1, -1, 3), 0);
  assert.equal(stepIndex(0, -1, 3), 0);
  assert.equal(stepIndex(2, 1, 3), 2);
  assert.equal(stepIndex(0, 1, 1), 0);
  assert.equal(stepIndex(0, 1, 0), -1);
});

function nodes(tree: any): any[] {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree: any): string {
  if (tree == null || typeof tree === "boolean") return "";
  if (typeof tree !== "object") return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join("");
  return text(tree.props?.children);
}

async function picker(value: string, models: any[] | Promise<any[]> | (() => Promise<any[]>) = MODELS) {
  const { code } = await transform(readFileSync(new URL("../packages/app/src/models.tsx", import.meta.url), "utf8"),
    { loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "preact" });
  const { code: keyboard } = await transform(readFileSync(new URL("../packages/app/src/keyboard.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" });
  const { code: search } = await transform(readFileSync(new URL("../packages/app/src/model-search.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" });
  const slots: any[] = [];
  let cursor = 0, dirty = true, tree: any, effects: Array<() => void> = [];
  const keys = new Map<Function, boolean>();
  const elements = new Map<string, any>();
  const scrolled: string[] = [];
  let active: any;
  const element = (name: string) => {
    if (!elements.has(name)) {
      const el = { name, closest: () => null, focus: () => { active = el; }, contains: () => true, scrollIntoView: (o: any) => { assert.equal(o?.block, "nearest"); scrolled.push(name); } };
      elements.set(name, el);
    }
    return elements.get(name);
  };
  const effect = (fn: () => any, deps: any[]) => {
    const i = cursor++, prior = slots[i];
    if (!prior || deps.some((v, n) => !Object.is(v, prior.deps[n]))) effects.push(() => { prior?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
  };
  const hooks = {
    useState(initial: any) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (v: any) => { const next = typeof v === "function" ? v(slots[i]) : v; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true; } }];
    },
    useRef(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect: effect, useLayoutEffect: effect,
  };
  const shared: any = { exports: {} };
  const document = { querySelector: () => null };
  runInNewContext(keyboard, { module: shared, document });
  const matcher: any = { exports: {} };
  runInNewContext(search, { module: matcher });
  const module: any = { exports: {} };
    runInNewContext(code, {
    module, document,
    window: { addEventListener: (name: string, fn: Function, capture = false) => { if (name === "keydown") keys.set(fn, capture); },
      removeEventListener: (_name: string, fn: Function) => keys.delete(fn) },
    require: (name: string) => {
      if (name === "preact/hooks") return hooks;
      if (name === "preact/jsx-runtime") return { jsx: (type: any, props: any, key: any) => ({ type, props, key }), jsxs: (type: any, props: any, key: any) => ({ type, props, key }), Fragment: "fragment" };
      if (name === "./list-scroll.ts") return { revealListRow };
      if (name === "./keyboard.ts") return shared.exports;
      if (name === "./model-search.ts") return matcher.exports;
      if (name === "./api.ts") return { api: () => (typeof models === "function" ? models() : Promise.resolve(models)) };
      if (name === "./ui.tsx") return { ChevronIcon: () => null, SearchIcon: () => null };
      if (name.endsWith("/engine.ts")) return { CLAUDE_CODE_PREFIX: "claude-code/", engineFor: () => "pi" };
      if (name.endsWith("/constants.ts")) return { THINKING: [] };
      throw new Error(`unexpected import ${name}`);
    },
  });
  const props: any = { value, picked: [] as string[], onChange(id: string) { props.picked.push(id); } };
  function flush() {
    for (let n = 0; dirty && n < 10; n++) {
      dirty = false; cursor = 0; effects = [];
      tree = module.exports.ModelPicker(props);
      for (const node of nodes(tree)) {
        const ref = node.props?.ref;
        if (typeof ref === "function") ref(element(node.props.id));
        else if (ref && !ref.current) ref.current = element(node.type === "input" ? "search" : node.props.class?.split(" ")[0] ?? node.type);
      }
      for (const fn of effects) fn();
    }
    return nodes(tree);
  }
  const all = () => flush();
  const input = () => all().find((n) => n.type === "input");
  const options = () => all().filter((n) => n.props?.role === "option");
  const h = {
    props, scrolled,
    get active() { return active?.name; },
    async settle() { await new Promise((r) => setImmediate(r)); flush(); },
    async open() { await h.settle(); all().find((n) => n.props?.class === "model-current").props.onClick(); flush(); },
    isOpen: () => !!input(),
    options,
    none() {
      assert.equal(input().props["aria-activedescendant"], undefined);
      assert.deepEqual(options().filter((o) => o.props["aria-selected"] === true || /\bhi\b/.test(o.props.class)), []);
      return true;
    },
    highlighted() {
      const id = input().props["aria-activedescendant"];
      const on = options().filter((o) => o.props["aria-selected"] === true);
      assert.equal(on.length, 1, "exactly one option is highlighted");
      assert.equal(on[0].props.id, id, "aria-activedescendant names the highlighted option");
      assert.match(on[0].props.class, /\bhi\b/);
      assert.equal(options().filter((o) => /\bhi\b/.test(o.props.class)).length, 1);
      return text(on[0].props.children);
    },
    press(key: string, extra: any = {}) { const e = ev(key, extra); input().props.onKeyDown(e); flush(); return e; },
    type(value: string) { input().props.onInput({ target: { value } }); flush(); },
    escape(extra: any = {}) {
      const e: any = ev("Escape", { stopped: false, target: { closest: () => null }, stopPropagation() { this.stopped = true; }, ...extra });
      for (const [fn] of [...keys].sort((a, b) => Number(b[1]) - Number(a[1]))) { fn(e); if (e.stopped) break; }
      flush(); return e;
    },
    move(i: number, x = i, y = i) { all().find((n) => n.props?.class?.startsWith("popover")).props.onMouseMove({ clientX: x, clientY: y, target: { closest: () => ({ dataset: { opt: String(i) } }) } }); flush(); },
  };
  flush();
  return h;
}

const label = (id: string) => (id === "" ? "Pi's default modelno model in bot.toml" : MODELS.find((m) => m.id === id)!.name + id);

test("opening keeps the cursor in the search box and highlights the current model", async () => {
  const h = await picker("anthropic/claude-sonnet");
  await h.open();
  assert.equal(h.active, "search");
  assert.equal(h.highlighted(), label("anthropic/claude-sonnet"));
  assert.equal(h.scrolled.at(-1), h.options()[2].props.id, "the highlighted option scrolls into view");
  const pi = await picker("");
  await pi.open();
  assert.equal(pi.highlighted(), label(""), "no model in bot.toml highlights Pi's default");
});

test("a current model that is not in the shown list highlights nothing; Enter does nothing until the user moves", async () => {
  const h = await picker("someone/unlisted");
  await h.open();
  assert.ok(h.none());
  assert.equal(h.press("Enter").defaultPrevented, false);
  assert.ok(h.isOpen());
  assert.deepEqual(h.props.picked, []);
  h.press("ArrowUp");
  assert.equal(h.highlighted(), label(ORDER[0]), "an arrow starts at the first option");
  h.type("");
  h.type("gpt");
  assert.equal(h.highlighted(), label("openai/gpt-5"), "typing still highlights the first match");
  const mouse = await picker("someone/unlisted");
  await mouse.open();
  mouse.move(1);
  assert.equal(mouse.highlighted(), label(ORDER[1]));
  mouse.press("Enter");
  assert.deepEqual(mouse.props.picked, [ORDER[1]]);
  const down = await picker("someone/unlisted");
  await down.open();
  down.press("ArrowDown");
  assert.equal(down.highlighted(), label(ORDER[0]));
});

test("a current model missing from a list that arrives after opening stays unhighlighted", async () => {
  let arrive!: (m: any[]) => void;
  const h = await picker("someone/unlisted", new Promise<any[]>((r) => { arrive = r; }));
  await h.open();
  arrive(MODELS);
  await h.settle();
  assert.ok(h.none());
  assert.equal(h.press("Enter").defaultPrevented, false);
  assert.deepEqual(h.props.picked, []);
});

test("arrows walk every option in order, skip group headings, and do not wrap", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  assert.equal(h.options().length, ORDER.length, "headings are not options");
  assert.equal(h.highlighted(), label(ORDER[0]));
  const up = h.press("ArrowUp");
  assert.equal(up.defaultPrevented, true);
  assert.equal(h.highlighted(), label(ORDER[0]), "↑ on the first option stays put");
  for (const id of ORDER.slice(1)) {
    assert.equal(h.press("ArrowDown").defaultPrevented, true);
    assert.equal(h.highlighted(), label(id));
    assert.equal(h.scrolled.at(-1), h.options()[ORDER.indexOf(id)].props.id);
  }
  h.press("ArrowDown");
  assert.equal(h.highlighted(), label(""), "↓ on the last option stays put");
  for (const id of [...ORDER].reverse().slice(1)) { h.press("ArrowUp"); assert.equal(h.highlighted(), label(id)); }
});

test("letters, IME composition and modified arrows leave the highlight alone", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  for (const k of ["s", "w", "d"]) assert.equal(h.press(k).defaultPrevented, false);
  for (const k of ["ArrowLeft", "ArrowRight"]) assert.equal(h.press(k).defaultPrevented, false, k);
  assert.equal(h.press("ArrowDown", { isComposing: true }).defaultPrevented, false);
  assert.equal(h.press("ArrowDown", { shiftKey: true }).defaultPrevented, false);
  assert.equal(h.highlighted(), label(ORDER[0]));
  assert.equal(h.press("Enter", { isComposing: true }).defaultPrevented, false);
  assert.equal(h.press("Enter", { keyCode: 229 }).defaultPrevented, false);
  assert.deepEqual(h.props.picked, [], "a composing Enter does not pick");
  assert.ok(h.isOpen());
});

test("changing the filter resets the highlight to the first shown option", async () => {
  const h = await picker("openai/gpt-5");
  await h.open();
  assert.equal(h.highlighted(), label("openai/gpt-5"));
  h.type("sonnet");
  assert.equal(h.options().length, 3, "two Sonnets and Pi's default");
  assert.equal(h.highlighted(), label("claude-code/sonnet"));
  h.press("ArrowDown");
  assert.equal(h.highlighted(), label("anthropic/claude-sonnet"));
  h.type("sonne");
  assert.equal(h.highlighted(), label("claude-code/sonnet"));
  h.type("");
  assert.equal(h.highlighted(), label(ORDER[0]), "clearing the filter is a change too");
});

test("Enter picks the highlighted option, closes the picker and returns focus to the trigger", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  h.press("ArrowDown"); h.press("ArrowDown");
  const e = h.press("Enter");
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(h.props.picked, ["anthropic/claude-sonnet"]);
  assert.equal(h.isOpen(), false);
  assert.equal(h.active, "model-current");
  await h.open();
  assert.equal(h.highlighted(), label("claude-code/opus"), "reopening starts again from the current model");
});

test("\"Use <id>\" and Pi's default are reachable and pickable with the keyboard", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  h.type("acme/new-model");
  assert.deepEqual(h.options().map((o) => text(o.props.children)), ['Use "acme/new-model"a model not listed', "Pi's default modelno model in bot.toml"]);
  assert.equal(h.highlighted(), 'Use "acme/new-model"a model not listed');
  h.press("Enter");
  assert.deepEqual(h.props.picked, ["acme/new-model"]);
  await h.open();
  h.type("gpt");
  h.press("ArrowDown");
  assert.equal(h.highlighted(), label(""));
  h.press("Enter");
  assert.deepEqual(h.props.picked, ["acme/new-model", ""]);
});

test("Escape still closes the picker without picking", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  h.press("ArrowDown");
  assert.equal(h.escape({ isComposing: true }).defaultPrevented, false);
  assert.ok(h.isOpen(), "an IME Escape is the IME's");
  const e = h.escape();
  assert.equal(e.defaultPrevented, true);
  assert.equal(h.isOpen(), false);
  assert.equal(h.active, "model-current");
  assert.deepEqual(h.props.picked, []);
});

test("a real mouse move highlights the option under it; a resting pointer does not", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  h.move(3, 10, 10);
  assert.equal(h.highlighted(), label(ORDER[3]));
  h.press("ArrowUp");
  assert.equal(h.highlighted(), label(ORDER[2]));
  h.move(3, 10, 10);
  assert.equal(h.highlighted(), label(ORDER[2]), "the same pointer position (list scrolled under it) is not a move");
  h.move(4, 10, 40);
  assert.equal(h.highlighted(), label(ORDER[4]));
});

test("no match: nothing is highlighted and Enter does nothing until an arrow reaches Pi's default", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  h.type("opsu");
  assert.equal(h.options().length, 1);
  assert.ok(h.none());
  assert.equal(h.press("Enter").defaultPrevented, false);
  assert.ok(h.isOpen(), "Enter with nothing highlighted keeps the picker open");
  assert.deepEqual(h.props.picked, []);
  h.press("ArrowUp");
  assert.equal(h.highlighted(), label(""), "↑ reaches it too");
  h.type("opsuu");
  assert.ok(h.none(), "a filter change takes the highlight away again");
  h.press("ArrowDown");
  assert.equal(h.highlighted(), label(""));
  assert.equal(h.press("Enter").defaultPrevented, true);
  assert.deepEqual(h.props.picked, [""], "an arrow-highlighted Pi's default is picked");
  assert.equal(h.isOpen(), false);
});

test("a filter that leaves only models never highlights Pi's default; arrowing to it does", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  h.type("gpt");
  assert.equal(h.highlighted(), label("openai/gpt-5"));
  h.press("ArrowDown");
  assert.equal(h.highlighted(), label(""));
});

const sources: Array<[string, () => Promise<any[]>]> = [
  ["still loading", () => new Promise(() => {})], ["failed to load", () => Promise.reject(new Error("daemon down"))], ["cached as empty", async () => []]];
for (const [name, source] of sources) {
  test(`models ${name}: nothing is highlighted and Enter does nothing`, async () => {
    const h = await picker("claude-code/opus", source);
    await h.open();
    assert.equal(h.options().length, 1);
    assert.ok(h.none());
    assert.equal(h.press("Enter").defaultPrevented, false);
    assert.ok(h.isOpen());
    assert.deepEqual(h.props.picked, []);
    h.press("ArrowDown");
    assert.equal(h.highlighted(), label(""));
    h.press("Enter");
    assert.deepEqual(h.props.picked, [""]);
  });
}

test("Pi's default highlighted by an arrow while loading stays highlighted when the list arrives", async () => {
  let arrive!: (m: any[]) => void;
  const h = await picker("claude-code/opus", new Promise<any[]>((r) => { arrive = r; }));
  await h.open();
  assert.ok(h.none());
  h.press("ArrowDown");
  arrive(MODELS);
  await h.settle();
  assert.equal(h.options().length, ORDER.length);
  assert.equal(h.highlighted(), label(""), "the highlight follows the option, not its old index");
  h.press("Enter");
  assert.deepEqual(h.props.picked, [""]);
});

test("models arriving while nothing was moved highlight the current model", async () => {
  let arrive!: (m: any[]) => void;
  const h = await picker("anthropic/claude-sonnet", new Promise<any[]>((r) => { arrive = r; }));
  await h.open();
  assert.ok(h.none());
  arrive(MODELS);
  await h.settle();
  assert.equal(h.highlighted(), label("anthropic/claude-sonnet"));
});

test("a mouse move onto Pi's default highlights it and Enter picks it", async () => {
  const h = await picker("claude-code/opus");
  await h.open();
  h.move(ORDER.length - 1);
  assert.equal(h.highlighted(), label(""));
  h.press("Enter");
  assert.deepEqual(h.props.picked, [""]);
});

test("a multi-word query shows the models holding every word, in display order, first one highlighted", async () => {
  const models = [
    ...MODELS,
    { id: "openrouter/openai/gpt-5", name: "OpenAI: GPT-5", provider: "openrouter" },
    { id: "openrouter/anthropic/claude-opus-4.1", name: "Anthropic: Claude Opus 4.1", provider: "openrouter" },
    { id: "openrouter/anthropic/claude-opus-4", name: "Anthropic: Claude Opus 4", provider: "openrouter" },
  ];
  const h = await picker("claude-code/opus", models);
  await h.open();
  const ids = () => h.options().map((o) => o.props.children.props.children[1].props.children);
  for (const q of ["opus open router", "router opus", "OPUS openrouter", "  opus   router "]) {
    h.type(q);
    assert.deepEqual(ids(), ["openrouter/anthropic/claude-opus-4.1", "openrouter/anthropic/claude-opus-4", "no model in bot.toml"], q);
    assert.equal(h.highlighted(), "Anthropic: Claude Opus 4.1openrouter/anthropic/claude-opus-4.1", q);
  }
  h.type("opus open router mini");
  assert.equal(h.options().length, 1, "a word no model holds leaves only Pi's default");
  assert.ok(h.none());
  h.type("subscription opus");
  assert.deepEqual(ids(), ["claude-code/opus", "no model in bot.toml"], "the group heading is searched");
});
