import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { ANNOTATION_COLOURS, annotationAnchor, annotationColour, annotationCount, colourIndex, DELETE_SHORTCUT, deleteKeyRemovesAnnotation, locate, openingWords, trimSpan, type Annotation } from "./annotations.ts";
import { annotationStore, type AnnotationState } from "./annotation-store.ts";
import { CloseIcon, CommentIcon, PencilIcon, TrashIcon } from "./ui.tsx";

export function useAnnotations(scope: string): AnnotationState {
  const [, tick] = useState(0);
  useEffect(() => annotationStore.subscribe(() => tick((n) => n + 1)), []);
  return annotationStore.get(scope);
}

type TextIndex = { plain: string; nodes: Array<{ node: Text; start: number; end: number }> };
const BLOCK = /^(P|DIV|PRE|LI|UL|OL|H[1-6]|BLOCKQUOTE|TR|TD|TH|TABLE|HR|BR)$/;
const SKIP = ".code-bar, button, script, style, .remote-image";

function textIndex(root: Element): TextIndex {
  const nodes: TextIndex["nodes"] = [];
  let plain = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const start = plain.length;
      plain += (node as Text).data;
      nodes.push({ node: node as Text, start, end: plain.length });
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (el.matches(SKIP)) return;
      const block = BLOCK.test(el.tagName);
      if (block) plain += "\n";
      for (const child of el.childNodes) walk(child);
      if (block) plain += "\n";
    }
  };
  for (const child of root.childNodes) walk(child);
  return { plain, nodes };
}

function offsetOf(ix: TextIndex, container: Node, offset: number): number {
  const own = ix.nodes.find((n) => n.node === container);
  if (own) return own.start + Math.min(offset, own.node.length);
  const point = document.createRange();
  point.setStart(container, offset);
  const next = ix.nodes.find((n) => point.comparePoint(n.node, 0) >= 0);
  return next ? next.start : ix.plain.length;
}

function rangeAt(ix: TextIndex, start: number, end: number): Range | undefined {
  const a = ix.nodes.find((n) => n.end > start), b = ix.nodes.findLast((n) => n.start < end);
  if (!a || !b) return;
  const r = document.createRange();
  r.setStart(a.node, Math.max(0, start - a.start));
  r.setEnd(b.node, Math.min(b.node.length, end - b.start));
  return r.collapsed ? undefined : r;
}

const REPLY = "[data-annotate-entry]";
const POST = "[data-annotate-post]";
const rootOf = (msg: Element) => msg.querySelector(":scope > .bubble");
const elementOf = (n: Node) => (n.nodeType === Node.ELEMENT_NODE ? n as Element : n.parentElement);

type Source = Pick<Extract<Annotation, { source: "reply" }>, "source" | "entry" | "reply">
  | Pick<Extract<Annotation, { source: "post" }>, "source" | "post">;

function selectionInSource(scroller: Element): { source: Source; ix: TextIndex; start: number; end: number } | undefined {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount !== 1) return;
  const range = sel.getRangeAt(0);
  const post = elementOf(range.startContainer)?.closest<HTMLElement>(POST);
  if (post && scroller.contains(post) && post.contains(range.endContainer)) {
    const ix = textIndex(post);
    const [start, end] = trimSpan(ix.plain, offsetOf(ix, range.startContainer, range.startOffset), offsetOf(ix, range.endContainer, range.endOffset));
    const source: Source = { source: "post", post: { id: post.dataset.annotatePost!, handle: post.dataset.postHandle!, url: post.dataset.postUrl!, text: post.textContent ?? "" } };
    return start < end ? { source, ix, start, end } : undefined;
  }
  if (Array.from(scroller.querySelectorAll(".x-post-card")).some((card) => range.intersectsNode(card))) return;
  const msg = (elementOf(range.startContainer)?.closest(REPLY) ?? elementOf(range.endContainer)?.closest(REPLY)) as HTMLElement | null;
  const root = msg && rootOf(msg);
  if (!msg || !root || !scroller.contains(msg)) return;
  let [sc, so, ec, eo] = [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
  const gap = document.createRange();
  if (!root.contains(sc)) {
    gap.setStart(sc, so); gap.setEnd(root, 0);
    if (gap.toString().trim()) return;
    [sc, so] = [root, 0];
  }
  if (!root.contains(ec)) {
    gap.setStart(root, root.childNodes.length); gap.setEnd(ec, eo);
    if (gap.toString().trim()) return;
    [ec, eo] = [root, root.childNodes.length];
  }
  if (elementOf(sc)?.closest(SKIP)) return;
  const ix = textIndex(root);
  const [start, end] = trimSpan(ix.plain, offsetOf(ix, sc, so), offsetOf(ix, ec, eo));
  const source: Source = { source: "reply", entry: msg.dataset.annotateEntry!, reply: { time: msg.dataset.annotateTime || undefined, opening: openingWords(ix.plain) } };
  return start < end ? { source, ix, start, end } : undefined;
}

const isTrigger = (e: KeyboardEvent) => e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === "KeyC";

const highlightName = (i: number) => `myharness-annotation-${i}`;
let styled = false;
function highlightStyles() {
  if (styled) return;
  styled = true;
  const style = document.createElement("style");
  style.textContent = ANNOTATION_COLOURS.map((c, i) => `::highlight(${highlightName(i)}) { background-color: color-mix(in srgb, ${c.bg} 38%, transparent); }`).join("\n");
  document.head.append(style);
}

type Spot = { x: number; y: number; left: number; top: number; bottom: number };
const BOX_WIDTH = 340;

export function AnnotationLayer({ scope, scroller }: { scope: string; scroller: RefObject<HTMLDivElement> }) {
  const state = useAnnotations(scope);
  const latest = useRef(state); latest.current = state;
  const layer = useRef<HTMLDivElement>(null);
  const [spots, setSpots] = useState<Record<string, Spot>>({});
  const highlights = useRef<Highlight[]>([]);

  useEffect(() => {
    if (typeof Highlight === "undefined" || !CSS.highlights) return;
    highlightStyles();
    highlights.current = ANNOTATION_COLOURS.map((_, i) => { const h = new Highlight(); CSS.highlights.set(highlightName(i), h); return h; });
    return () => { ANNOTATION_COLOURS.forEach((_, i) => CSS.highlights.delete(highlightName(i))); highlights.current = []; };
  }, []);

  const relayout = () => {
    const el = scroller.current;
    for (const h of highlights.current) h.clear();
    if (!el) return;
    const frame = el.getBoundingClientRect();
    const ox = frame.left + el.clientLeft - el.scrollLeft, oy = frame.top + el.clientTop - el.scrollTop;
    const indexes = new Map<string, TextIndex | undefined>();
    const next: Record<string, Spot> = {};
    latest.current.list.forEach((a, i) => {
      const anchor = annotationAnchor(a);
      if (!indexes.has(anchor)) {
        const msg = a.source === "reply" && el.querySelector(`[data-annotate-entry="${CSS.escape(a.entry)}"]`);
        const root = a.source === "post"
          ? Array.from(el.querySelectorAll(`[data-annotate-post="${CSS.escape(a.post.id)}"]`)).find((p) => p.getClientRects().length)
          : msg && rootOf(msg);
        indexes.set(anchor, root ? textIndex(root) : undefined);
      }
      const ix = indexes.get(anchor);
      if (!ix || ix.plain.slice(a.start, a.end) !== a.text) return;
      const range = rangeAt(ix, a.start, a.end);
      if (!range) return;
      highlights.current[colourIndex(i + 1)]?.add(range);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) return;
      const first = rects[0], last = rects[rects.length - 1];
      next[a.id] = { x: last.right - ox, y: last.top - oy, left: first.left - ox, top: first.top - oy, bottom: last.bottom - oy };
    });
    setSpots((prev) => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
  };
  useLayoutEffect(relayout, [state]);

  const any = state.list.length > 0;
  useEffect(() => {
    const el = scroller.current;
    if (!any || !el) return;
    let frame = 0;
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; relayout(); }); };
    const mutations = new MutationObserver((records) => { if (records.some((r) => !layer.current?.contains(r.target))) schedule(); });
    mutations.observe(el, { subtree: true, childList: true, characterData: true });
    const sizes = new ResizeObserver(schedule);
    sizes.observe(el);
    for (const m of el.querySelectorAll(`${REPLY}, ${POST}`)) sizes.observe(m);
    window.addEventListener("resize", schedule);
    void document.fonts?.ready.then(schedule);
    return () => { cancelAnimationFrame(frame); mutations.disconnect(); sizes.disconnect(); window.removeEventListener("resize", schedule); };
  }, [any, scope]);

  const [selectionTop, setSelectionTop] = useState<number>();
  const annotateSelection = () => {
    const el = scroller.current;
    if (!el?.getClientRects().length || document.querySelector(".modal-bg, .lightbox")) return;
    const hit = selectionInSource(el);
    if (!hit) return;
    window.getSelection()?.removeAllRanges();
    const anchor = hit.source.source === "reply" ? `reply:${hit.source.entry}` : `post:${hit.source.post.id}`;
    const same = annotationStore.get(scope).list.find((a) => annotationAnchor(a) === anchor && a.start === hit.start && a.end === hit.end);
    if (same) { annotationStore.open(scope, same.id); return; }
    annotationStore.add(scope, {
      id: crypto.randomUUID(), ...hit.source, start: hit.start, end: hit.end, comment: "",
      ...locate(hit.ix.plain, hit.start, hit.end),
    });
  };
  useEffect(() => {
    const el = scroller.current;
    const selection = () => setSelectionTop(el && selectionInSource(el) ? el.scrollTop + 8 : undefined);
    const key = (e: KeyboardEvent) => {
      if (!isTrigger(e) || e.repeat || e.isComposing || e.defaultPrevented) return;
      const el = scroller.current;
      if (!el?.getClientRects().length || document.querySelector(".modal-bg, .lightbox") || !selectionInSource(el)) return;
      e.preventDefault(); annotateSelection();
    };
    document.addEventListener("selectionchange", selection);
    el?.addEventListener("scroll", selection, { passive: true });
    window.addEventListener("resize", selection);
    window.addEventListener("keydown", key);
    return () => { document.removeEventListener("selectionchange", selection); el?.removeEventListener("scroll", selection); window.removeEventListener("resize", selection); window.removeEventListener("keydown", key); };
  }, [scope]);

  const open = state.list.find((a) => a.id === state.open);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!(e.target as Element | null)?.closest?.(".annot-box, .annot-badge")) annotationStore.open(scope, undefined); };
    document.addEventListener("mousedown", down, true);
    return () => document.removeEventListener("mousedown", down, true);
  }, [open?.id, scope]);

  const openSpot = open && spots[open.id];
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); }, [open?.id, !!openSpot]);

  const el = scroller.current;
  let boxStyle: Record<string, string | number> | undefined;
  if (openSpot && el) {
    const left = Math.max(8, Math.min(openSpot.left - 8, el.clientWidth - BOX_WIDTH - 8));
    boxStyle = openSpot.top - el.scrollTop > 120
      ? { left, top: openSpot.top - 8, transform: "translateY(-100%)" }
      : { left, top: openSpot.bottom + 8 };
  }
  return (
    <div class="annot-layer" ref={layer}>
      {selectionTop !== undefined && <button class="btn small annot-trigger" style={{ left: 8, top: selectionTop }} onMouseDown={(e) => e.preventDefault()} onClick={annotateSelection}>Annotate selection</button>}
      {state.list.map((a, i) => {
        const s = spots[a.id];
        if (!s) return null;
        const c = annotationColour(i + 1);
        return <button class="annot-badge" key={a.id} style={{ left: s.x - 6, top: s.y - 12, background: c.bg, color: c.ink }}
          title={a.comment ? `${i + 1}. ${a.comment}` : `Annotation ${i + 1}`} aria-label={`Annotation ${i + 1}`}
          onClick={() => annotationStore.open(scope, a.id)}>{i + 1}</button>;
      })}
      {open && boxStyle && <div ref={box} class="annot-box-anchor" style={boxStyle}>
        <CommentBox key={open.id} annotation={open} n={state.list.indexOf(open) + 1}
          onSave={(comment) => annotationStore.save(scope, open.id, comment)}
          onCancel={() => annotationStore.open(scope, undefined)}
          onDelete={() => annotationStore.remove(scope, [open.id])} />
      </div>}
    </div>
  );
}

function CommentBox(p: { annotation: Annotation; n: number; onSave: (comment: string) => void; onCancel: () => void; onDelete: () => void }) {
  const [value, setValue] = useState(p.annotation.comment);
  const ta = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { const el = ta.current; if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  useLayoutEffect(() => { const el = ta.current; if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; } }, [value]);
  return (
    <div class="annot-box" role="dialog" aria-label={`Annotation ${p.n}`}>
      <textarea ref={ta} rows={1} value={value} placeholder="Add an optional comment…" aria-label={`Comment on annotation ${p.n}`}
        onInput={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          const done = (f: () => void) => { e.preventDefault(); e.stopPropagation(); f(); };
          if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) done(() => p.onSave(value));
          else if (e.key === "Escape") done(p.onCancel);
          else if (deleteKeyRemovesAnnotation(e)) done(p.onDelete);
        }} />
      <div class="annot-box-row">
        <button class="act" title={`Delete annotation (${DELETE_SHORTCUT})`} aria-label="Delete annotation" aria-keyshortcuts="Shift+Backspace Shift+Delete" onClick={p.onDelete}><TrashIcon /></button>
        <span class="spacer" />
        <button class="btn small" onClick={p.onCancel}>Cancel</button>
        <button class="btn small light" onClick={() => p.onSave(value)}>Save</button>
      </div>
    </div>
  );
}

export function PendingAnnotations({ scope }: { scope: string }) {
  const { list } = useAnnotations(scope);
  if (!list.length) return null;
  return (
    <div class="annot-chip-wrap" role="region" aria-label="Annotations">
      <div class="annot-pop"><div class="annot-pop-card" role="list">
        {list.map((a, i) => {
          const c = annotationColour(i + 1);
          return (
            <div class="annot-item" role="listitem">
              <span class="annot-num" style={{ background: c.bg, color: c.ink }}>{i + 1}</span>
              <div class="annot-item-body">
                <div class="faint">Selected text:</div>
                <div class="annot-quote">{a.text}</div>
                <div class="faint">User comment:</div>
                <div class={a.comment ? "annot-comment" : "annot-comment faint"}>{a.comment || "(none)"}</div>
              </div>
              <div class="annot-item-actions">
                <button class="act" tabIndex={-1} title="Edit comment" aria-label={`Edit annotation ${i + 1}`} onClick={() => annotationStore.open(scope, a.id)}><PencilIcon /></button>
                <button class="act" tabIndex={-1} title="Delete annotation" aria-label={`Delete annotation ${i + 1}`} onClick={() => annotationStore.remove(scope, [a.id])}><TrashIcon /></button>
              </div>
            </div>
          );
        })}
      </div></div>
      <span class="annot-chip"><CommentIcon size={14} /><span>{annotationCount(list.length)}</span>
        <button class="annot-clear" tabIndex={-1} title="Clear all annotations" aria-label="Clear all annotations" onClick={() => annotationStore.clear(scope)}><CloseIcon size={10} /></button>
      </span>
    </div>
  );
}
