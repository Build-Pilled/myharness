import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { FileDraft } from "./file-draft.ts";

export async function api<T = any>(method: string, path: string, body?: unknown, createOnly = false): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    if (typeof body === "string") { init.body = body; init.headers = { "content-type": "text/plain" }; }
    else { init.body = JSON.stringify(body); init.headers = { "content-type": "application/json" }; }
  }
  if (createOnly) init.headers = { ...init.headers, "if-none-match": "*" };
  const r = await fetch(path, init);
  const text = await r.text();
  const isJson = (r.headers.get("content-type") ?? "").includes("json");
  const data = text && isJson ? JSON.parse(text) : text;
  if (!r.ok) throw Object.assign(new Error(isJson && data?.error ? data.error : `${r.status} ${text}`), { status: r.status });
  return data as T;
}

export const get = <T = any>(p: string) => api<T>("GET", p);

type Subscription = { source: EventSource; callbacks: Set<(e: any) => void> };
const subscriptions = new Map<string, Subscription>();
export function subscribe(path: string, onEvent: (e: any) => void): () => void {
  let entry = subscriptions.get(path);
  if (!entry) {
    entry = { source: new EventSource(path), callbacks: new Set() };
    const callbacks = entry.callbacks;
    entry.source.onmessage = (m) => {
      let event: any;
      try { event = JSON.parse(m.data); } catch { return; }
      for (const fn of [...callbacks]) { try { fn(event); } catch {   } }
    };
    subscriptions.set(path, entry);
  }
  const current = entry;
  const listener = (e: any) => onEvent(e);
  current.callbacks.add(listener);
  return () => {
    current.callbacks.delete(listener);
    if (!current.callbacks.size && subscriptions.get(path) === current) { current.source.close(); subscriptions.delete(path); }
  };
}

type Listener = (e: any) => void;
const listeners = new Set<Listener>();
let stream: (() => void) | undefined;
export function onDaemonEvent(fn: Listener): () => void {
  listeners.add(fn);
  if (!stream) stream = subscribe("/events", (e) => { for (const l of listeners) l(e); });
  return () => listeners.delete(fn);
}

export function useLive<T>(load: () => Promise<T>, deps: unknown[], relevant: (e: any) => boolean = () => true): [T | undefined, () => void, string | undefined] {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const loadRef = useRef(load);
  loadRef.current = load;
  const refresh = () => { loadRef.current().then((d) => { setData(d); setError(undefined); }, (e) => setError(String(e.message ?? e))); };
  useEffect(() => {
    refresh();
    let timer: any;
    const off = onDaemonEvent((e) => { if (relevant(e)) { clearTimeout(timer); timer = setTimeout(refresh, 150); } });
    return () => { off(); clearTimeout(timer); };
  }, deps);
  return [data, refresh, error];
}

export type Problem = { file: string; message: string };

export function useFile(path: string | undefined) {
  const [, redraw] = useState(0);
  const f = useMemo(() => new FileDraft(path, api, () => redraw((n) => n + 1)), [path]);
  const [problems, setProblems] = useState<Problem[]>([]);
  const { text, saved } = f;
  useEffect(() => { void f.load(true); }, [f]);
  useEffect(() => onDaemonEvent((e) => {
    if (e.type === "files_changed" && path && (e.paths.length === 0 || e.paths.includes(path))) void f.load();
  }), [f]);

  const checked = useRef(0);
  useEffect(() => {
    if (!path || !/\.(toml|md)$/.test(path) || saved === undefined) { setProblems([]); return; }
    const n = ++checked.current;
    const t = setTimeout(() => { api<Problem[]>("POST", "/validate", { path, text }).then((p) => { if (n === checked.current) setProblems(p); }, () => {}); }, 250);
    return () => clearTimeout(t);
  }, [path, text, saved === undefined]);

  return {
    text, saved, dirty: f.dirty, conflict: f.conflict, missing: f.missing, problems,
    setText: f.setText, save: f.save, saveEdit: f.saveEdit,
    reloadFromDisk: f.reloadFromDisk, keepMine: f.keepMine, reload: () => f.load(true),
  };
}

export function ago(iso?: string | null): string {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString();
}
