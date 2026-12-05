import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import { revealListRow } from "../packages/app/src/list-scroll.ts";

function nodes(tree: any): any[] {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
async function host(file: string, component: string, props: any, stubs: any = {}) {
  const { code } = await transform(readFileSync(new URL(`../packages/app/src/${file}`, import.meta.url), "utf8") + (component === "BotView" ? `\nexport { ${component} };` : ""),
    { loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "preact" });
  const slots: any[] = [];
  let cursor = 0, dirty = true, tree: any;
  let effects: Array<() => void> = [];
  const keys = new Map<Function, boolean>();
  let active: any, overlay = false;
  const effect = (fn: () => any, deps: any[]) => {
    const i = cursor++, prior = slots[i];
    if (!prior || deps.some((v, n) => !Object.is(v, prior.deps[n]))) {
      effects.push(() => { prior?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
    }
  };
  const hooks = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (v: any) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; dirty = true; }]; },
    useRef(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect: effect, useLayoutEffect: effect,
  };
  const jsx = (type: any, props: any, key: any) => ({ type, props, key });
  const module: any = { exports: {} };
  const document = { getElementById: () => null, querySelector: () => overlay ? {} : null };
  const shared: any = { exports: {} };
  const { code: keyboard } = await transform(readFileSync(new URL("../packages/app/src/keyboard.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" });
  runInNewContext(keyboard, { module: shared, document });
  const matcher: any = { exports: {} };
  const { code: search } = await transform(readFileSync(new URL("../packages/app/src/model-search.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" });
  runInNewContext(search, { module: matcher });
  runInNewContext(code, {
    module, navigator: { userAgent: "", platform: "" },
    document,
    window: { addEventListener: (name: string, fn: Function, capture = false) => { if (name === "keydown") keys.set(fn, capture); },
      removeEventListener: (_name: string, fn: Function) => keys.delete(fn) },
    require: (name: string) => {
      if (name === "preact/hooks") return hooks;
      if (name === "preact/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "preact") return { render: () => {} };
      if (name === "./list-scroll.ts") return { revealListRow };
      if (name === "./keyboard.ts") return shared.exports;
      if (name === "./model-search.ts") return matcher.exports;
      return stubs[name] ?? { applyTheme: () => {} };
    },
  });
  function flush() {
    for (let n = 0; dirty && n < 10; n++) {
      dirty = false; cursor = 0; effects = [];
      tree = module.exports[component](props);
      for (const node of nodes(tree)) if (node.props?.ref && !node.props.ref.current) {
        const element = { focus: () => { active = element; }, contains: () => true };
        node.props.ref.current = element;
      }
      for (const fn of effects) fn();
    }
    return nodes(tree);
  }
  function key(key: string, extra: any = {}) {
    const e: any = { key, defaultPrevented: false, stopped: false, target: { closest: () => false },
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
    for (const [fn] of [...keys].sort((a, b) => Number(b[1]) - Number(a[1]))) { fn(e); if (e.stopped) break; }
    flush(); return e;
  }
  return { props, flush, key, change() { dirty = true; }, overlay() { overlay = true; }, get active() { return active; } };
}

test("Cmd/Ctrl+5 opens the model picker without remounting an open panel or intercepting other shortcuts (Cmd+2 is the conversation pane's; Cmd+4 the panel's)", async () => {
  const routes: any[] = [];
  const panel = () => {};
  const h = await host("main.tsx", "BotView", { bot: "bot", tab: "chat", session: "one" }, {
    "./models.tsx": { useModels: () => [] },
    "./route.ts": { go: (r: any) => routes.push(r) },
    "./panel.tsx": { BotPanel: panel, takeSections: () => undefined, sectionsFor: () => [] },
  });
  h.flush();
  assert.equal(h.key("2", { metaKey: true }).defaultPrevented, false, "Cmd+2 no longer opens the model picker");
  assert.equal(routes.length, 0);
  for (const extra of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }]) assert.equal(h.key("5", { metaKey: true, ...extra }).defaultPrevented, !!extra.defaultPrevented, JSON.stringify(extra));
  assert.equal(routes.length, 0, "Cmd+5 keeps the old Cmd+2 guards");
  assert.equal(h.key("5", { metaKey: true }).defaultPrevented, true);
  assert.equal(routes[0].bot, "bot"); assert.equal(routes[0].session, "one"); assert.equal(routes[0].tab, "config");
  h.props.tab = "config"; h.change();
  const before = h.flush().find((n) => n.type === panel);
  h.key("5", { ctrlKey: true });
  const after = h.flush().find((n) => n.type === panel);
  assert.equal(after.key, before.key, "shortcut must retain the panel's draft buffers");
  assert.equal(after.props.modelRequest, before.props.modelRequest + 1);
  for (const k of ["1", "2", "3", "f", "k"]) assert.equal(h.key(k, { metaKey: true }).defaultPrevented, false);
  after.props.onModelRequestHandled(after.props.modelRequest);
  assert.equal(h.flush().find((n) => n.type === panel).props.modelRequest, 0, "consume the actual shortcut once opened");
  h.props.bot = "other"; h.props.tab = "files"; h.change();
  assert.equal(h.flush().find((n) => n.type === panel).props.modelRequest, 0, "another bot's Files panel never replays a request");
  h.key("5", { metaKey: true });
  h.props.bot = "third"; h.change();
  assert.equal(h.flush().find((n) => n.type === panel).props.modelRequest, 0, "unconsumed requests are scoped to the bot");
  h.props.bot = "other"; h.change();
  assert.equal(h.flush().find((n) => n.type === panel).props.modelRequest, 0, "leaving the bot cancels an unconsumed request");
});

test("Cmd/Ctrl+4 opens the panel as the gear does with a one-shot bot.toml highlight request; an open panel is kept (behavior)", async () => {
  const routes: any[] = [];
  const panel = () => {};
  const h = await host("main.tsx", "BotView", { bot: "bot", tab: "chat", session: "one" }, {
    "./models.tsx": { useModels: () => [] },
    "./route.ts": { go: (r: any) => routes.push(r) },
    "./panel.tsx": { BotPanel: panel, takeSections: () => undefined, sectionsFor: () => [] },
  });
  h.flush();
  for (const extra of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }])
    assert.equal(h.key("4", { metaKey: true, ...extra }).defaultPrevented, !!extra.defaultPrevented, JSON.stringify(extra));
  assert.equal(routes.length, 0, "Cmd+Shift+4, Opt+Cmd+4 and IME keys are unbound");
  h.overlay();
  assert.equal(h.key("4", { metaKey: true }).defaultPrevented, false, "a dialog, lightbox or menu: Cmd+4 does nothing");
  assert.equal(routes.length, 0);
  const h2 = await host("main.tsx", "BotView", { bot: "bot", tab: "chat", session: "one" }, {
    "./models.tsx": { useModels: () => [] },
    "./route.ts": { go: (r: any) => routes.push(r) },
    "./panel.tsx": { BotPanel: panel, takeSections: () => undefined, sectionsFor: () => [] },
  });
  h2.flush();
  assert.equal(h2.key("4", { metaKey: true }).defaultPrevented, true);
  assert.deepEqual({ ...routes.at(-1) }, { v: "bot", bot: "bot", tab: "config", session: "one" }, "Cmd+4: the panel route, as the gear (no sections requested)");
  h2.props.tab = "config"; h2.change();
  const before = h2.flush().find((n) => n.type === panel);
  assert.ok(before.props.headRequest > 0, "the panel gets the highlight request");
  assert.equal(before.props.modelRequest, 0, "Cmd+4 does not open the model picker");
  const count = routes.length;
  assert.equal(h2.key("4", { ctrlKey: true }).defaultPrevented, true);
  const after = h2.flush().find((n) => n.type === panel);
  assert.equal(routes.length, count, "Ctrl+4 with the panel open: no route change (it stays open)");
  assert.equal(after.key, before.key, "Ctrl+4 with the panel open: not remounted, its drafts survive");
  assert.ok(after.props.headRequest > before.props.headRequest, "a new request moves the highlight again");
  after.props.onHeadRequestHandled(after.props.headRequest);
  assert.equal(h2.flush().find((n) => n.type === panel).props.headRequest, 0, "the request is consumed once");
  h2.key("4", { metaKey: true });
  h2.props.bot = "other"; h2.change();
  assert.equal(h2.flush().find((n) => n.type === panel).props.headRequest, 0, "an unconsumed request stays with its bot");
});

test("panel opens Model despite search filtering; Escape excludes composer, IME, overlays and consumed events", async () => {
  let closed = 0;
  const modelFields = () => {};
  const h = await host("panel.tsx", "BotPanel", { bot: "bot", open: ["identity"], modelRequest: 0, onClose: () => closed++ }, {
    "./config.tsx": { useBotToml: () => ({ f: { dirty: false, problems: [] } }), ModelFields: modelFields },
  });
  const search = h.flush().find((n) => n.type === "input");
  search.props.onInput({ target: { value: "identity" } }); h.flush();
  h.props.modelRequest = 1; h.change();
  const tree = h.flush();
  assert.equal(tree.find((n) => n.type === "input").props.value, "");
  assert.equal(tree.find((n) => n.type === modelFields).props.modelRequest, 1);
  h.key("Escape", { target: { closest: () => true } });
  h.key("Escape", { isComposing: true }); h.key("Escape", { defaultPrevented: true });
  assert.equal(closed, 0);
  assert.equal(h.key("Escape").defaultPrevented, true); assert.equal(closed, 1);
  h.overlay(); h.key("Escape"); assert.equal(closed, 1);
});

test("model request opens/focuses the picker, repeated request refocuses, Escape consumes only the popover", async () => {
  const h = await host("models.tsx", "ModelPicker", { value: "mock/old", onChange: () => {}, openRequest: 1 }, { "./api.ts": { api: async () => [] } });
  const search = h.flush().find((n) => n.type === "input");
  assert.equal(h.active, search.props.ref.current);
  h.key("Escape", { target: { closest: () => true } });
  assert.ok(h.flush().find((n) => n.type === "input"), "composer Escape leaves picker intact");
  const e = h.key("Escape"); assert.equal(e.defaultPrevented, true); assert.equal(e.stopped, true);
  assert.equal(h.flush().some((n) => n.type === "input"), false);
  assert.equal(h.key("Escape").defaultPrevented, false, "second Escape is available to panel");
  h.props.openRequest = 2; h.change();
  const reopened = h.flush().find((n) => n.type === "input"); assert.equal(h.active, reopened.props.ref.current);
});

test("Cmd5 preserves search-mounted SYSTEM.md and keys sections across filter reordering", async () => {
  const system = () => {};
  const h = await host("panel.tsx", "BotPanel", { bot: "bot", open: ["identity"], modelRequest: 0, onClose: () => {} }, {
    "./config.tsx": { useBotToml: () => ({ f: { dirty: false, problems: [] } }), SystemMd: system },
  });
  const search = h.flush().find((n) => n.type === "input");
  search.props.onInput({ target: { value: "system" } });
  const filtered = h.flush();
  assert.ok(filtered.find((n) => n.type === system), "search mounts SYSTEM.md without opening its section");
  assert.equal(filtered.find((n) => n.props?.class?.startsWith("psection ")).key, "system");
  h.props.modelRequest = 1; h.change();
  const cleared = h.flush();
  assert.ok(cleared.find((n) => n.type === system), "clearing the filter for Cmd5 must keep the file editor mounted");
  assert.equal(cleared.find((n) => n.key === "system").props.class, "psection open");
});

test("consumed model request is not replayed when ModelPicker is later remounted", async () => {
  const api = { "./api.ts": { api: async () => [] } };
  let h: Awaited<ReturnType<typeof host>>;
  const consumed: number[] = [];
  const props = { value: "mock/old", onChange: () => {}, openRequest: 1, onOpenRequestHandled: (id: number) => {
    consumed.push(id); h.props.openRequest = 0; h.change();
  } };
  h = await host("models.tsx", "ModelPicker", props, api);
  assert.ok(h.flush().find((n) => n.type === "input"));
  assert.deepEqual(consumed, [1]);
  h.key("Escape");
  const remounted = await host("models.tsx", "ModelPicker", { ...props }, api);
  assert.equal(remounted.flush().some((n) => n.type === "input"), false);
  assert.deepEqual(consumed, [1]);
});
