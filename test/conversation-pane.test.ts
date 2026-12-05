import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { electronSkip } from "./support/electron-runtime.ts";
import { ARROW_STEP, FAST_PAN_STEPS, arrowStep, emptySpot, fastPan, fastPanDirection, keysInPane, pressPane as pressConversation } from "../packages/app/src/keyboard.ts";
import { pressPane } from "../packages/app/electron/press-pane.ts";

const key = (key: string, extra: Partial<KeyboardEvent> = {}) => ({ key, shiftKey: true, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 0, defaultPrevented: false, ...extra }) as KeyboardEvent;

test("Shift+↑/↓ only, with no other modifier, no IME and not already handled", () => {
  assert.equal(fastPanDirection(key("ArrowUp")), -1);
  assert.equal(fastPanDirection(key("ArrowDown")), 1);
  assert.equal(fastPanDirection(key("ArrowDown", { shiftKey: false })), 0, "plain ↓ stays native");
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }])
    assert.equal(fastPanDirection(key("ArrowDown", extra)), 0, JSON.stringify(extra));
  for (const k of ["ArrowLeft", "ArrowRight", "PageDown", "End", "j"]) assert.equal(fastPanDirection(key(k)), 0, k);
});

function pane(scrollTop = 1000, scrollHeight = 5000, clientHeight = 800) {
  const calls: ScrollToOptions[] = [];
  let ends: Array<() => void> = [];
  let target = scrollTop;
  const el: any = {
    scrollTop, scrollHeight, clientHeight, calls,
    scrollTo(o: ScrollToOptions) { calls.push(o); target = o.top!; },
    addEventListener(name: string, fn: () => void) { if (name === "scrollend") ends.push(fn); },
    settle() { el.scrollTop = target; const fns = ends; ends = []; for (const fn of fns) fn(); },
  };
  return el;
}

test("a pan moves three arrow steps, smoothly", () => {
  assert.equal(ARROW_STEP * FAST_PAN_STEPS, 120);
  const el = pane();
  assert.equal(fastPan(el, 1), 1120);
  assert.deepEqual(el.calls.at(-1), { top: 1120, behavior: "smooth" });
  el.settle();
  assert.equal(fastPan(el, -1), 1000);
  assert.deepEqual(el.calls.at(-1), { top: 1000, behavior: "smooth" });
});

test("the step follows page zoom as Chromium's arrow does (measured in Electron 43: 32 px at 125%, 50 px at 80%)", () => {
  assert.equal(arrowStep(1), 40);
  assert.equal(arrowStep(1.25), 32);
  assert.equal(arrowStep(0.8), 50);
  for (const zoom of [undefined, 0, -1, NaN]) assert.equal(arrowStep(zoom), 40, `no usable zoom (${zoom}): 100%`);
  assert.equal(arrowStep(), 40, "no app bridge (a browser tab): 100%");
  (globalThis as any).myharness = { zoomFactor: () => 1.25 };
  try {
    assert.equal(arrowStep(), 32, "the app's preload reports the zoom");
    const el = pane();
    assert.equal(fastPan(el, 1), 1096, "Shift+↓ at 125%: three 32 px steps");
  } finally { delete (globalThis as any).myharness; }
});

test("a held key stacks onto the target still being animated to; a finished pan starts afresh", () => {
  const el = pane();
  fastPan(el, 1); fastPan(el, 1); fastPan(el, 1);
  assert.deepEqual(el.calls.map((c: ScrollToOptions) => c.top), [1120, 1240, 1360], "three repeats, three full pans");
  el.settle();
  el.scrollTop = 200;
  assert.equal(fastPan(el, 1), 320);
});

test("the ends hold: no pan past the start or the end, and no scroll at all when already there", () => {
  const top = pane(50);
  assert.equal(fastPan(top, -1), 0);
  top.settle();
  const calls = top.calls.length;
  assert.equal(fastPan(top, -1), 0);
  assert.equal(top.calls.length, calls, "already at the start: nothing to do");
  const end = pane(4150);
  assert.equal(fastPan(end, 1), 4200);
  end.settle();
  assert.equal(fastPan(end, 1), 4200);
});

test("Shift+↑/↓ go where the arrows go: nothing focused, the last real press in the pane, no dragged selection", () => {
  const body = {} as Element;
  const doc = { body };
  const inside = { isConnected: true } as Element, outside = { isConnected: true } as Element, gone = { isConnected: false } as Element;
  const pane = { contains: (n: Element) => n === inside || n === gone } as unknown as Element;
  const active = (el: object) => Object.assign(el, { ownerDocument: doc }) as Element;
  const caret = { type: "Caret" } as Selection, range = { type: "Range" } as Selection;
  assert.equal(keysInPane(pane, active(body), inside, caret), true, "after a click (or ⌘2's press) in the pane");
  assert.equal(keysInPane(pane, null, inside, caret), true, "no active element at all");
  assert.equal(keysInPane(pane, active({}), inside, caret), false, "a focused element (the message box, a button) keeps its keys");
  assert.equal(keysInPane(pane, active(body), outside, caret), false, "the last press elsewhere: the arrows do not reach the pane, nor does Shift");
  assert.equal(keysInPane(pane, active(body), gone, caret), false, "the pressed node is gone");
  assert.equal(keysInPane(pane, active(body), null, caret), false, "no press yet");
  assert.equal(keysInPane(pane, active(body), inside, range), false, "a dragged selection: Shift+↑/↓ extend it natively");
});

test("the press spot: the pane's left gutter, mid-height first, never on anything live", () => {
  const pane: any = { getBoundingClientRect: () => ({ left: 300, top: 100, height: 400 }), contains: (n: any) => n.inPane };
  const el = (inPane: boolean, live = false) => ({ inPane, closest: () => (live ? {} : null) }) as unknown as Element;
  const hits: Array<[number, number]> = [];
  assert.deepEqual(emptySpot(pane, (x, y) => { hits.push([x, y]); return el(true); }), { x: 306, y: 300 });
  assert.deepEqual(hits, [[306, 300]]);
  assert.deepEqual(emptySpot(pane, (_x, y) => (y === 300 ? el(true, true) : y === 284 ? el(false) : el(true))), { x: 306, y: 316 });
  assert.equal(emptySpot(pane, () => el(true, true)), undefined, "nothing empty: no spot");
});

test("⌘2 in the Mac app only ever presses: no spot or a refused press changes nothing; a browser tab blurs and places the caret", async () => {
  const g = globalThis as any;
  const blurred: string[] = [], collapsed: unknown[] = [], pressed: number[][] = [];
  let live = false;
  const pane: any = { getBoundingClientRect: () => ({ left: 300, top: 100, height: 400 }), contains: () => true };
  g.document = { elementFromPoint: () => ({ closest: () => (live ? {} : null) }), activeElement: { blur: () => blurred.push("composer") } };
  g.getSelection = () => ({ collapse: (...a: unknown[]) => collapsed.push(a) });
  try {
    pressConversation(pane, { pressPane: async (x, y) => { pressed.push([x, y]); return true; } });
    assert.deepEqual(pressed, [[306, 300]], "the Mac app presses the gutter");
    pressConversation(pane, { pressPane: async () => false });
    pressConversation(pane, { pressPane: () => Promise.reject(new Error("ipc")) });
    live = true;
    pressConversation(pane, { pressPane: async (x, y) => { pressed.push([x, y]); return true; } });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(pressed.length, 1, "no empty spot: no press");
    assert.deepEqual([blurred, collapsed], [[], []], "the Mac app never fakes the state: refused, failed or no spot leave focus and selection as they were");
    pressConversation(pane, undefined);
    assert.deepEqual(blurred, ["composer"], "a browser tab takes focus off the message box");
    assert.deepEqual(collapsed, [[pane, 0]], "and puts the caret in the conversation");
  } finally { delete g.document; delete g.getSelection; }
});

test("main's press: one left click at the zoomed point inside the window, then the mouse back to the real pointer", () => {
  const sent: any[] = [];
  const target = (zoom = 1) => ({ getZoomFactor: () => zoom, sendInputEvent: (e: any) => sent.push(e) });
  const size = { width: 1200, height: 800 };
  assert.equal(pressPane(target(), 306.4, 400.6, size, { x: -50, y: 900 }), true);
  assert.deepEqual(sent, [
    { type: "mouseDown", x: 306, y: 401, button: "left", clickCount: 1 },
    { type: "mouseUp", x: 306, y: 401, button: "left", clickCount: 1 },
    { type: "mouseMove", x: -50, y: 900 },
  ]);
  sent.length = 0;
  assert.equal(pressPane(target(1.25), 100, 200, size), true, "CSS px scale to window px at 125%");
  assert.deepEqual(sent.map((e) => [e.type, e.x, e.y]), [["mouseDown", 125, 250], ["mouseUp", 125, 250]], "no pointer known: no move");
  sent.length = 0;
  for (const [x, y] of [[-1, 10], [10, -1], [1200, 10], [10, 800], [NaN, 10], [10, Infinity], ["10", 10], [10, undefined], [{}, 10]] as unknown[][])
    assert.equal(pressPane(target(), x, y, size), false, `refused: ${String(x)}, ${String(y)}`);
  assert.equal(pressPane(target(2), 700, 100, size), false, "inside in CSS px but outside the window once zoomed");
  assert.equal(sent.length, 0, "a refused point presses nothing");
});

const electronSuite = await electronSkip();
test("real app in Electron: ⌘2 = the state a click leaves, ↑/↓, Shift+↑/↓ 3×, ⌘↑/⌘↓ after both, F6, ⌘5 model picker, F3 no-ops", { skip: electronSuite }, async () => {
  const run = await promisify(execFile)(process.execPath, ["test/support/conversation-pane-electron.mjs"], { timeout: 180000 })
    .catch((e) => { throw new Error(`Electron suite failed: ${e.message}\n${e.stdout ?? ""}${e.stderr ?? ""}`); });
  assert.match(run.stdout, /^PASS: /m);
});
