import { revealListRow } from "./list-scroll.ts";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { CLAUDE_CODE_PREFIX, engineFor } from "../../shared/src/engine.ts";
import { THINKING } from "../../shared/src/constants.ts";
import { api } from "./api.ts";
import { canDismissSettings, navKey, stepIndex } from "./keyboard.ts";
import { modelMatches } from "./model-search.ts";
import { ChevronIcon, SearchIcon } from "./ui.tsx";

export type Model = { id: string; name: string; provider: string; reasoning?: boolean };

let cache: Promise<Model[]> | undefined;
export function useModels(): Model[] | undefined {
  const [models, setModels] = useState<Model[]>();
  useEffect(() => {
    cache ??= api<Model[]>("GET", "/models").catch(() => { cache = undefined; return []; });
    void cache.then(setModels);
  }, []);
  return models;
}

const GROUP: Record<string, string> = { "claude-code": "Anthropic · Subscription", anthropic: "Anthropic · API" };
const groupOf = (provider: string) => GROUP[provider] ?? provider;
export function routeTag(id: string | null | undefined): string | undefined {
  if (!id) return undefined;
  if (id.startsWith(CLAUDE_CODE_PREFIX)) return "Subscription";
  if (id.startsWith("anthropic/")) return "API";
  return undefined;
}

export function modelName(id: string | null | undefined, models?: Model[]): string {
  if (!id) return "Pi default";
  return models?.find((m) => m.id === id)?.name ?? id.split("/").slice(1).join("/") ?? id;
}

export function thinkingLevels(model: string | null | undefined): string[] {
  return engineFor(model) === "claude-code" ? ["low", "medium", "high", "xhigh", "max"] : THINKING;
}

let pickers = 0;

export function ModelPicker(p: { value: string; onChange: (id: string) => void; openRequest?: number; onOpenRequestHandled?: (id: number) => void }) {
  const models = useModels();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState<{ value: string } | "current" | "first">("current");
  const [uid] = useState(() => `model-pick-${++pickers}`);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const optionEls = useRef<(HTMLElement | null)[]>([]);
  const pointer = useRef("");
  useEffect(() => {
    if (!p.openRequest) return;
    setOpen(true); setQ(""); setHi("current");
    p.onOpenRequestHandled?.(p.openRequest);
  }, [p.openRequest]);
  useLayoutEffect(() => { if (open) search.current?.focus(); }, [open, p.openRequest]);
  useEffect(() => {
    if (!open) return;
    const escape = (e: KeyboardEvent) => {
      if (!canDismissSettings(e)) return;
      e.preventDefault(); e.stopPropagation(); setOpen(false); trigger.current?.focus();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const ql = q.trim().toLowerCase();
  const shown = (models ?? []).filter((m) => modelMatches(m, groupOf(m.provider), q));
  const order = (g: string) => (g === GROUP["claude-code"] ? 0 : g === GROUP.anthropic ? 1 : 2);
  const groups = [...new Set(shown.map((m) => groupOf(m.provider)))].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  const inGroup = (g: string) => shown.filter((m) => groupOf(m.provider) === g);
  const custom = ql && !shown.some((m) => m.id === q.trim()) && q.includes("/") ? q.trim() : undefined;
  const options = [...groups.flatMap((g) => inGroup(g).map((m) => m.id)), ...(custom === undefined ? [] : [custom]), ""];
  const selected = options.indexOf(p.value);
  const first = options.length > 1 ? 0 : -1;
  const cur = typeof hi === "object" ? options.indexOf(hi.value) : hi === "current" ? selected : first;
  useLayoutEffect(() => {
    if (!open) return;
    const row = optionEls.current[cur], header = row?.previousElementSibling;
    revealListRow(row, header?.matches(".model-group") ? header as HTMLElement : undefined);
  }, [open, cur]);
  const pick = (id: string) => { p.onChange(id); setOpen(false); setQ(""); trigger.current?.focus(); };
  const keyDown = (e: KeyboardEvent) => {
    const k = navKey(e);
    if (k === "up" || k === "down") { e.preventDefault(); setHi({ value: options[stepIndex(cur, k === "up" ? -1 : 1, options.length)] }); }
    else if (k === "enter" && cur >= 0) { e.preventDefault(); pick(options[cur]); }
  };
  const pointerMove = (e: MouseEvent) => {
    const at = `${e.clientX},${e.clientY}`;
    if (at === pointer.current) return;
    pointer.current = at;
    const opt = (e.target as Element | null)?.closest<HTMLElement>("[data-opt]");
    if (opt) setHi({ value: options[Number(opt.dataset.opt)] });
  };
  const option = (value: string, children: ComponentChildren, on = value === p.value) => {
    const i = options.indexOf(value);
    return (
      <button type="button" id={`${uid}-${i}`} role="option" aria-selected={i === cur} data-opt={i} ref={(el) => { optionEls.current[i] = el; }}
        class={`model-opt${on ? " on" : ""}${i === cur ? " hi" : ""}`} onClick={() => pick(value)}>{children}</button>
    );
  };
  const tag = routeTag(p.value);
  return (
    <div class="model-picker" ref={box}>
      <button ref={trigger} type="button" class="model-current" onClick={() => { if (!open) setHi("current"); setOpen(!open); }}>
        <span class="model-line">
          <span class="name">{modelName(p.value || null, models)}</span>
          {tag && <span class={`route-tag ${tag === "API" ? "api" : ""}`}>{tag}</span>}
        </span>
        <span class="faint mono">{p.value || "Pi's default model"}</span>
        <ChevronIcon size={12} />
      </button>
      {open && (
        <div class="popover model-pop" onMouseMove={pointerMove}>
          <label class="side-search" style={{ margin: "0 0 6px" }}><SearchIcon size={14} /><input ref={search} type="search" placeholder="Search models" value={q} autoFocus
            role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={`${uid}-list`} aria-activedescendant={cur >= 0 ? `${uid}-${cur}` : undefined}
            onKeyDown={keyDown} onInput={(e) => { setQ((e.target as HTMLInputElement).value); setHi("first"); }} /></label>
          <div class="model-list safe-list" id={`${uid}-list`} role="listbox" aria-label="Models">
            {groups.map((g, n) => (
              <div role="group" aria-labelledby={`${uid}-g${n}`}>
                <div class="model-group" id={`${uid}-g${n}`}>{g}</div>
                {inGroup(g).map((m) => option(m.id, <><span class="model-opt-name">{m.name}</span><span class="faint mono">{m.id}</span></>))}
              </div>
            ))}
            {custom !== undefined && option(custom, <><span>Use "{custom}"</span><span class="faint">a model not listed</span></>, false)}
            {models && !shown.length && !q.includes("/") && <div class="hint" style={{ padding: "8px" }}>No model matches. Type a full provider/model id to use one that is not listed.</div>}
            {!models && <div class="hint" style={{ padding: "8px" }}>Loading models…</div>}
            {option("", <><span>Pi's default model</span><span class="faint">no model in bot.toml</span></>)}
            {models && !models.some((m) => m.provider === "anthropic") && !ql && (
              <div class="hint" style={{ padding: "8px" }}>Anthropic · API models appear here once Pi has an Anthropic API key: run <span class="mono">pi</span>, then <span class="mono">/login</span>. See Settings → Connections.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
