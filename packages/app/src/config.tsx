import { cloneElement, toChildArray } from "preact";
import { parse as parseToml } from "smol-toml";
import { useEffect, useRef, useState } from "preact/hooks";
import { BUILTIN_TOOLS, DEFAULT_THINKING, DESCRIPTION_LIMIT, PI_DEFAULT_TOOLS, WEB_TOOLS } from "../../shared/src/constants.ts";
import { engineFor } from "../../shared/src/engine.ts";
import { setTomlKey, type TomlValue } from "../../shared/src/tomledit.ts";
import { api, useFile, useLive } from "./api.ts";
import { Editor } from "./editor.tsx";
import { ModelPicker, thinkingLevels } from "./models.tsx";
import { FileBar, Mark } from "./ui.tsx";

export function useBotToml(bot: string) {
  const path = `bots/${bot}/bot.toml`;
  const f = useFile(path);
  let raw: Record<string, any> = {};
  let parseError: string | undefined;
  try { raw = parseToml(f.text) as Record<string, any>; } catch (e: any) { parseError = e.message.split("\n")[0]; }
  const set = (key: string, value: TomlValue) => f.setText(setTomlKey(f.text, key, value === "" ? undefined : value));
  const str = (k: string) => (typeof raw[k] === "string" ? raw[k] : "");
  const list = (k: string): string[] => (Array.isArray(raw[k]) ? raw[k] : []);
  const toggle = (k: string, item: string, on: boolean) => {
    const cur = list(k);
    set(k, on ? [...new Set([...cur, item])] : cur.filter((x) => x !== item));
  };
  return { bot, path, f, raw, parseError, set, str, list, toggle };
}
export type BotToml = ReturnType<typeof useBotToml>;

export function Switch(p: { on: boolean; onChange: (on: boolean) => void; label?: string }) {
  return <button type="button" role="switch" aria-checked={p.on} aria-label={p.label} class={`switch ${p.on ? "on" : ""}`} onClick={() => p.onChange(!p.on)}><span /></button>;
}

function Field(p: { label: string; hint?: string; children: any }) {
  return <label class="pfield"><span class="plabel">{p.label}</span>{toChildArray(p.children).map((child: any) => child?.type ? cloneElement(child,{"aria-label":p.label}) : child)}{p.hint && <span class="hint">{p.hint}</span>}</label>;
}

function SwitchRow(p: { title: string; sub?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  if (p.disabled) return (
    <div class="switch-row disabled">
      <div style={{ minWidth: 0 }}><div class="mono">{p.title}</div>{p.sub && <div class="hint">{p.sub}</div>}</div>
      <Switch on={false} onChange={() => {}} label={p.title} />
    </div>
  );
  return (
    <div class="switch-row">
      <div style={{ minWidth: 0 }}><div class="mono">{p.title}</div>{p.sub && <div class="hint">{p.sub}</div>}</div>
      <Switch on={p.on} onChange={p.onChange} label={p.title} />
    </div>
  );
}

const broken = (t: BotToml) => t.parseError && <div class="problems">bot.toml does not parse ({t.parseError}). Fix it in the bot.toml section.</div>;

export function IdentityFields({ t }: { t: BotToml }) {
  const desc = t.str("description");
  const reroll = useRef<HTMLButtonElement>(null);
  return (
    <div class="card">
      {broken(t)}
      <div class="identity-mark">
        <Mark seed={t.str("mark_seed") || t.bot} size={88} />
        <div class="row">
          <button ref={reroll} class="btn small" onClick={() => t.set("mark_seed", `${t.bot}-${Math.random().toString(36).slice(2, 7)}`)}>Reroll mark</button>
          {t.str("mark_seed") && <button class="btn small" onClick={() => { t.set("mark_seed", undefined); reroll.current?.focus(); }}>Reset</button>}
        </div>
      </div>
      <Field label="Name"><input type="text" value={t.str("name")} onInput={(e) => t.set("name", (e.target as HTMLInputElement).value)} /></Field>
      <Field label="Description" hint={`${desc.length}/${DESCRIPTION_LIMIT}. Leads see: "- ${t.bot}: ${desc.slice(0, DESCRIPTION_LIMIT)}"`}>
        <textarea rows={3} value={desc} onInput={(e) => t.set("description", (e.target as HTMLTextAreaElement).value.replace(/\n/g, " "))} />
      </Field>
    </div>
  );
}

export function ModelFields({ t, modelRequest = 0, onModelRequestHandled }: { t: BotToml; modelRequest?: number; onModelRequestHandled?: (id: number) => void }) {
  const [saveError, setSaveError] = useState<string>();
  const model = t.str("model");
  const thinking = t.str("thinking") || DEFAULT_THINKING;
  const levels = thinkingLevels(model);
  const claude = engineFor(model) === "claude-code";
  return (
    <>
      <div class="card">
        {broken(t)}
        <div class="plabel">Model</div>
        <ModelPicker value={model} openRequest={modelRequest} onOpenRequestHandled={onModelRequestHandled} onChange={(id) => {
          if (thinking && !thinkingLevels(id).includes(thinking)) t.set("thinking", "low");
          void t.f.saveEdit((text) => setTomlKey(text, "model", id || undefined))
            .then(() => setSaveError(undefined), (e) => setSaveError(e.message));
        }} />
        {saveError && <div class="problems">Could not save model: {saveError}</div>}
        <div class="hint">Model changes save immediately. Other settings use Save.</div>
        <div class="hint">One bot has one model: every new session uses it. Subscription models run on your Claude subscription; API models on an API key, billed per token. Sessions started on the other route stay readable.</div>
      </div>
      <div class="card">
        <div class="plabel">Thinking</div>
        <div class="hint" style={{ marginBottom: "8px" }}>{claude ? "Claude's effort on every turn." : "How hard the bot thinks on every turn."}</div>
        <div class="chips">
          {levels.map((v) => <button class={`chip-opt ${thinking === v ? "on" : ""}`} onClick={() => t.set("thinking", v)}>{v}</button>)}
        </div>
      </div>
    </>
  );
}

export function ToolFields({ t }: { t: BotToml }) {
  const [mcp] = useLive(() => api<Array<{ path: string; dir: boolean }>>("GET", "/list/mcp").catch(() => []), [], (e) => e.type === "files_changed");
  const servers = (mcp ?? []).filter((s) => s.path.endsWith(".toml")).map((s) => s.path.replace(/\.toml$/, ""));
  const tools = Array.isArray(t.raw.tools) ? (t.raw.tools as string[]) : undefined;
  const claude = engineFor(t.str("model")) === "claude-code";
  const defaults = claude ? [...PI_DEFAULT_TOOLS, ...WEB_TOOLS] : PI_DEFAULT_TOOLS;
  const on = (x: string) => (tools ?? defaults).includes(x);
  const toggle = (x: string, value: boolean) => {
    const cur = tools ?? defaults;
    t.set("tools", value ? [...new Set([...cur, x])] : cur.filter((y) => y !== x));
  };
  return (
    <>
      <div class="card">
        {broken(t)}
        <div class="plabel">Built-in tools</div>
        <SwitchRow title="Defaults" sub={defaults.join(", ")} on={!tools} onChange={(v) => t.set("tools", v ? undefined : defaults)} />
        {tools && BUILTIN_TOOLS.map((x) => <SwitchRow title={x} on={tools.includes(x)} onChange={(v) => t.toggle("tools", x, v)} />)}
        <div class="hint">Only restricts the built-in tools. Myharness's own tools and MCP tools are separate.</div>
      </div>
      <div class="card">
        <div class="plabel">Web</div>
        {WEB_TOOLS.map((x) => <SwitchRow title={x} sub={x === "web_search" ? "Search the web" : "Fetch a web page"} on={on(x)} onChange={(v) => toggle(x, v)} disabled={!claude} />)}
        <div class="hint">{claude ? "On by default for subscription models." : "Only subscription models (Claude Code) have web tools; Pi models have none."}</div>
      </div>
      <div class="card">
        <div class="plabel">MCP servers</div>
        {servers.map((s) => <SwitchRow title={s} sub={`~/.myharness-home/mcp/${s}.toml`} on={t.list("mcp").includes(s)} onChange={(on) => t.toggle("mcp", s, on)} />)}
        {servers.length === 0 && <div class="hint">No MCP servers defined. Add one in Skills &amp; MCP.</div>}
      </div>
      <div class="card">
        <Field label="Working directory" hint="Where the bot runs its shell and file tools. Empty: the bot's own directory.">
          <div class="row">
            <input type="text" value={t.str("cwd")} placeholder="home directory" onInput={(e) => t.set("cwd", (e.target as HTMLInputElement).value)} />
          </div>
        </Field>
        <SwitchRow title="Context files" sub="Load AGENTS.md from the working directory upward" on={t.raw.context_files === true} onChange={(on) => t.set("context_files", on ? true : undefined)} />
      </div>
    </>
  );
}

export function SharedSkillFields({ t }: { t: BotToml }) {
  const [skills] = useLive(() => api<Array<{ path: string; dir: boolean }>>("GET", "/list/skills").catch(() => []), [], (e) => e.type === "files_changed");
  const shared = (skills ?? []).filter((s) => s.dir && !s.path.includes("/")).map((s) => s.path);
  const native = (window as any).myharness;
  const openSkills = () => Promise.resolve(native.openVmPath("skills")).catch(() => {});
  return (
    <div class="card">
      {broken(t)}
      <div class="row">
        <div class="plabel">Shared skills</div>
        <span class="spacer" />
        {native?.openVmPath && <button class="btn small" title="Open the VM shared skills folder in the connected VS Code window" onClick={openSkills}>Open in VS Code</button>}
        {native?.copyVmPath && <button class="btn small" onClick={() => Promise.resolve(native.copyVmPath("skills")).catch(() => {})}>Copy path</button>}
      </div>
      {shared.map((s) => <SwitchRow title={s} sub={`~/.myharness-home/skills/${s}`} on={t.list("skills").includes(s)} onChange={(on) => t.toggle("skills", s, on)} />)}
      {shared.length === 0 && <div class="hint">No shared skills yet. Add one in Skills &amp; MCP.</div>}
    </div>
  );
}

export function LimitFields({ t }: { t: BotToml }) {
  return (
    <div class="card">
      {broken(t)}
      <Field label="Live processes" hint="Sessions of this bot that may run at once.">
        <input type="number" min={1} value={t.raw.max_processes ?? ""} placeholder="default" onInput={(e) => t.set("max_processes", (e.target as HTMLInputElement).value ? Number((e.target as HTMLInputElement).value) : undefined)} />
      </Field>
      <Field label="Idle timeout" hint='How long an idle session keeps its process, for example "10m" or "30s".'>
        <input type="text" value={t.str("idle_timeout")} placeholder="default" onInput={(e) => t.set("idle_timeout", (e.target as HTMLInputElement).value)} />
      </Field>
    </div>
  );
}

export function TomlText({ t }: { t: BotToml }) {
  return <div class="panel-editor"><Editor lang="toml" value={t.f.text} onChange={t.f.setText} onSave={t.f.save} /></div>;
}

export function SystemMd({ bot }: { bot: string }) {
  const path = `bots/${bot}/SYSTEM.md`;
  const f = useFile(path);
  const [preview, setPreview] = useState("");
  useEffect(() => {
    const t = setTimeout(() => api<string>("POST", `/bots/${bot}/prompt/preview`, { system: f.text }).then(setPreview, () => {}), 200);
    return () => clearTimeout(t);
  }, [bot, f.text]);
  const cut = f.text.trimEnd().length;
  return (
    <div class="system-md">
      <FileBar path={path} file={f} />
      <div class="split panel-editor tall">
        <Editor lang="markdown" value={f.text} onChange={f.setText} onSave={f.save} placeholder="The whole system prompt, as the model should read it." />
        <div class="preview" role="region" aria-label="Prompt preview">
          <div class="hint" style={{ marginBottom: "8px" }}>Exactly what the model receives: SYSTEM.md, then the Myharness block and skills (in colour).</div>
          <pre>{preview.slice(0, cut)}<span class="part-myharness">{preview.slice(cut)}</span></pre>
        </div>
      </div>
    </div>
  );
}
