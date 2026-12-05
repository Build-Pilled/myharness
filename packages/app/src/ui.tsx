import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { fitMenu } from "./menu-position.ts";
import { menuClosed, popupKeyDown, returnPopupFocus, takeKeyboardOpen, type MenuEnd } from "./menu-keys.ts";
import { markSvg } from "../../shared/src/mark.ts";
import type { Problem } from "./api.ts";

export function theme(): "dark" | "light" {
  return document.documentElement.classList.contains("light") ? "light" : "dark";
}

export function Mark({ seed, size = 20 }: { seed: string; size?: number }) {
  return <span class="mark" dangerouslySetInnerHTML={{ __html: markSvg(seed, { size, theme: theme() }) }} />;
}

const icon = (paths: string) => ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: paths }} />
);
export const CopyIcon = icon('<rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M10.5 3.2A1.8 1.8 0 0 0 8.7 2.5H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 .7 1.8"/>');
export const CheckIcon = icon('<path d="m3 8 3.2 3.2L13 4.5"/>');
export const ForkIcon = icon('<path d="M2.5 12h4c1.4 0 2.4-.6 3.1-1.7l3.4-5.6"/><path d="M9.7 4.2h3.6v3.6"/><path d="M6.5 12h7"/><path d="M11.5 10l2 2-2 2"/>');
export const SendIcon = icon('<path d="M8 13V3.5"/><path d="M4 7.5 8 3.5l4 4"/>');
export const DownloadIcon = icon('<path d="M8 2.5v7M4.5 6.5 8 10l3.5-3.5"/><path d="M2.5 10.5v3h11v-3"/>');
export const StopIcon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" /></svg>;
export const ChevronIcon = icon('<path d="M6 4l4 4-4 4"/>');

export const GripIcon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">{[5, 11].flatMap((x) => [4, 8, 12].map((y) => <circle cx={x} cy={y} r="1.3" />))}</svg>;
export const FolderIcon = icon('<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/>');
export const FolderPlusIcon = icon('<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><path d="M8 7.5v3M6.5 9h3"/>');
export const PlusIcon = icon('<path d="M8 3.5v9M3.5 8h9"/>');
export const SearchIcon = icon('<circle cx="7" cy="7" r="4"/><path d="m10 10 3 3"/>');
export const ExchangeIcon = icon('<path d="M2.5 5.5h10"/><path d="m10.5 3.3 2.2 2.2-2.2 2.2"/><path d="M13.5 10.5h-10"/><path d="m5.5 8.3-2.2 2.2 2.2 2.2"/>');
export const ActivityIcon = icon('<path d="M2 8h2.5l1.5-4 3 8 1.5-4H14"/>');
export const GearIcon = icon('<path d="M6.85 0.89 L9.15 0.89 L9.29 2.55 L10.94 3.23 L12.22 2.16 L13.84 3.78 L12.77 5.06 L13.45 6.71 L15.11 6.85 L15.11 9.15 L13.45 9.29 L12.77 10.94 L13.84 12.22 L12.22 13.84 L10.94 12.77 L9.29 13.45 L9.15 15.11 L6.85 15.11 L6.71 13.45 L5.06 12.77 L3.78 13.84 L2.16 12.22 L3.23 10.94 L2.55 9.29 L0.89 9.15 L0.89 6.85 L2.55 6.71 L3.23 5.06 L2.16 3.78 L3.78 2.16 L5.06 3.23 L6.71 2.55Z"/><circle cx="8" cy="8" r="2.3"/>');
export const ToolsIcon = icon('<path d="M10.5 2.5a3 3 0 0 0-2.8 4L3 11.2a1.2 1.2 0 0 0 1.8 1.8l4.7-4.7a3 3 0 0 0 4-2.8l-1.8 1.8-1.7-.4-.4-1.7z"/>');
export const CrownIcon = icon('<path d="M2.5 5.5 5 8l3-4 3 4 2.5-2.5-1 6h-9z"/>');

export const DocIcon = icon('<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3M6 8.5h4M6 11h4"/>');
export const ClockIcon = icon('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/>');
export const CloseIcon = icon('<path d="m4 4 8 8M12 4l-8 8"/>');
export const ExpandIcon = icon('<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/>');
export const CollapseIcon = icon('<path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5l4-4M6.5 9.5l-4 4"/>');

export const PaperclipIcon = icon('<path d="m13.2 7.6-5.5 5.5a3.4 3.4 0 0 1-4.8-4.8l5.8-5.8a2.3 2.3 0 0 1 3.2 3.2L6.2 11.4a1.1 1.1 0 0 1-1.6-1.6l5.2-5.2"/>');
export const FileIcon = icon('<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>');
export const PencilIcon = icon('<path d="M10.5 3 13 5.5 6 12.5H3.5V10z"/><path d="m9 4.5 2.5 2.5"/>');
export const TrashIcon = icon('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.2a1 1 0 0 0 1 .8h3.8a1 1 0 0 0 1-.8l.6-8.2M6.8 7v4M9.2 7v4"/>');
export const CommentIcon = icon('<path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z"/><path d="M5 6.5h6M5 8.5h4"/>');

export function Lightbox({ src, alt, onClose }: { src: string; alt?: string; onClose: () => void }) {
  const image = useRef<HTMLImageElement>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; imageX: number; imageY: number }>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const copy = async (point?: { x: number; y: number }) => {
    setError("");
    try {
      const img = image.current;
      if (!img?.complete || !img.naturalWidth) throw new Error("Image not loaded");
      const rect = img.getBoundingClientRect();
      const x = point?.x ?? rect.left + rect.width / 2;
      const y = point?.y ?? rect.top + rect.height / 2;
      setMenu(undefined);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const native = (globalThis as any).myharness;
      const zoom = native.zoomFactor();
      await native.copyImageAt(x * zoom, y * zoom);
      setDone(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 1200);
    } catch { setError("Could not copy image"); }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === "Escape" && !document.querySelector(".lightbox .menu")) onClose();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) void copy();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => { window.removeEventListener("keydown", k, true); clearTimeout(timer.current); };
  }, [src, onClose]);
  return (
    <div class="lightbox" role="dialog" aria-modal="true" aria-label="Image" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <button class="lightbox-close" title="Close image" aria-label="Close image" onClick={onClose}><CloseIcon size={18} /></button>
      <span class="lightbox-status" role="status">{error || (done ? "Copied" : "")}</span>
      <img ref={image} src={src} alt={alt ?? ""} onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ ...fitMenu(e.clientX, e.clientY, 190, 48, window.innerWidth, window.innerHeight), imageX: e.clientX, imageY: e.clientY });
      }} />
      {menu && <Menu x={menu.x} y={menu.y} items={[["Copy", () => void copy({ x: menu.imageX, y: menu.imageY })]]} onClose={() => setMenu(undefined)} />}
    </div>
  );
}

export function Modal(props: { title: string; children: ComponentChildren; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") props.onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  return (
    <div class="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div class="modal" role="dialog" aria-modal="true" aria-label={props.title}><h2>{props.title}</h2>{props.children}</div>
    </div>
  );
}

export function useAsk() {
  const [state, setState] = useState<{ title: string; fields: Array<{ key: string; label: string; value?: string; hint?: string }>; resolve: (v?: Record<string, string>) => void }>();
  const ask = (title: string, fields: Array<{ key: string; label: string; value?: string; hint?: string }>) =>
    new Promise<Record<string, string> | undefined>((resolve) => setState({ title, fields, resolve }));
  const node = state ? <AskModal {...state} done={(v) => { state.resolve(v); setState(undefined); }} /> : null;
  return { ask, node };
}

function AskModal(p: { title: string; fields: Array<{ key: string; label: string; value?: string; hint?: string }>; done: (v?: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(p.fields.map((f) => [f.key, f.value ?? ""])));
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <Modal title={p.title} onClose={() => p.done()}>
      <form onSubmit={(e) => { e.preventDefault(); p.done(values); }} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        {p.fields.map((f, i) => (
          <div>
            <div class="muted" style={{ marginBottom: "3px" }}>{f.label}</div>
            <input type="text" aria-label={f.label} ref={i === 0 ? first : undefined} value={values[f.key]} onInput={(e) => setValues({ ...values, [f.key]: (e.target as HTMLInputElement).value })} />
            {f.hint && <div class="hint">{f.hint}</div>}
          </div>
        ))}
        <div class="row"><span class="spacer" /><button type="button" class="btn" onClick={() => p.done()}>Cancel</button><button class="btn primary">OK</button></div>
      </form>
    </Modal>
  );
}

export function Menu(props: { label?: string; items: Array<[string, () => void] | null>; onClose: () => void; x: number; y: number; abovePopover?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const [byKeyboard] = useState(takeKeyboardOpen);
  const keys = useRef(byKeyboard);
  const end = useRef<MenuEnd>("other");
  const itemButtons = () => [...(box.current?.querySelectorAll<HTMLElement>("button") ?? [])];
  const focusOpener = (visible: boolean) => returnPopupFocus(opener.current, visible);
  useLayoutEffect(() => {
    if (byKeyboard) itemButtons()[0]?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    else box.current?.focus({ preventScroll: true });
    return () => {
      if (!keys.current && document.activeElement === box.current) focusOpener(false);
      menuClosed(end.current, opener.current);
    };
  }, []);
  useLayoutEffect(() => {
    if (!props.abovePopover) return;
    const place = () => {
      const el = box.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const { x, y } = fitMenu(props.x, props.y, rect.width, rect.height, window.innerWidth, window.innerHeight);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [props.abovePopover, props.x, props.y, props.items]);
  useEffect(() => {
    const close = () => props.onClose();
    setTimeout(() => window.addEventListener("click", close), 0);
    return () => window.removeEventListener("click", close);
  }, []);
  const onKeyDown = (e: KeyboardEvent) => popupKeyDown(e, itemButtons(), () => {
    end.current = "escape"; focusOpener(true); props.onClose();
  }, () => { keys.current = true; });
  const settle = () => requestAnimationFrame(() => setTimeout(() => {
    const active = document.activeElement;
    if ((!active || active === document.body) && !document.querySelector(".modal-bg, .lightbox")) focusOpener(true);
  }, 0));
  const node = (
    <div ref={box} role="menu" aria-label={props.label} class={`menu${props.abovePopover ? " menu-above-popover" : ""}`} style={{ left: `${props.x}px`, top: `${props.y}px`, position: "fixed" }}
      tabIndex={-1} onKeyDown={onKeyDown}>
      {props.items.filter(Boolean).map((it) => <button role="menuitem" onClick={(e) => {
        const viaKey = (e as MouseEvent).detail === 0;
        if (viaKey) { keys.current = true; end.current = "enter"; }
        it![1](); props.onClose(); if (viaKey) settle();
      }}>{it![0]}</button>)}
    </div>
  );
  return props.abovePopover ? createPortal(node, document.body) : node;
}

export function Problems({ problems }: { problems: Problem[] }) {
  if (!problems.length) return null;
  return <div class="problems">{problems.map((p) => <div>{p.message}</div>)}</div>;
}

export function FileBar(props: { path: string; file: ReturnType<typeof import("./api.ts").useFile>; children?: ComponentChildren }) {
  const f = props.file;
  const bar = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string>();
  const save = () => f.save().then(() => setErr(undefined), (e) => setErr(e.message));
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s" || !f.dirty) return;
      const selector = ".content, .system-md, .settings-dialog, .panel";
      const scope = bar.current?.closest(selector);
      if (!scope || scope !== (e.target as Element | null)?.closest?.(selector)) return;
      e.preventDefault();
      void save();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [f.dirty, f.save]);
  const native = (window as any).myharness;
  return (
    <>
      <div ref={bar} class={`toolbar ${native?.openVmPath ? "vm-file-toolbar" : ""}`}>
        {native?.openVmPath ? <div class="vm-file-detail">
          <span class="mono muted">{props.path}</span>
          {f.dirty && <span class="pill prompt">unsaved</span>}
          {f.missing && !f.dirty && <span class="pill">new file</span>}
          {props.children}
        </div> : <>
          <span class="mono muted">{props.path}</span>
          {f.dirty && <span class="pill prompt">unsaved</span>}
          {f.missing && !f.dirty && <span class="pill">new file</span>}
          <span class="spacer" />
          {props.children}
        </>}
        {native?.openVmPath && <button class="btn small" title="Open in the connected VS Code window" onClick={() => Promise.resolve(native.openVmPath(props.path)).catch(() => {})}>Open in VS Code</button>}
        {native?.copyVmPath && <button class="btn small" onClick={() => Promise.resolve(native.copyVmPath(props.path)).catch(() => {})}>Copy path</button>}
        <button class="btn primary small" disabled={!f.dirty} onClick={save} title="Cmd/Ctrl+S">Save</button>
      </div>
      {f.conflict !== undefined && (
        <div class="banner" style={{ margin: "8px 16px" }}>
          This file changed on disk while you were editing it.
          <span class="spacer" />
          <button class="btn small" onClick={f.reloadFromDisk}>Reload</button>
          <button class="btn small" onClick={f.keepMine}>Keep mine</button>
        </div>
      )}
      {err && <div class="problems" style={{ margin: "8px 16px" }}>{err}</div>}
      {f.problems.length > 0 && <div style={{ padding: "0 16px" }}><Problems problems={f.problems} /></div>}
    </>
  );
}
