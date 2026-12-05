import { parse as parseToml } from "smol-toml";
import { setTomlKey, type TomlValue } from "../../shared/src/tomledit.ts";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import { PROMPT_BEARING } from "../../shared/src/constants.ts";
import { ago, api, useFile, useLive } from "./api.ts";
import { Editor } from "./editor.tsx";
import { go } from "./route.ts";
import { focusToolPage } from "./tools-keys.ts";
import { focusToolRow, toolListKey } from "./tool-list-keys.ts";
import type { World } from "./sidebar.tsx";
import { FileBar, Mark, Modal, PlusIcon, useAsk } from "./ui.tsx";

type Root = { label: string; dir: string; create?: { label: string; make: (name: string) => [string, string] } };

export function FileEditor({ path }: { path: string }) {
  const f = useFile(path);
  return <FileContents path={path} file={f} />;
}

function FileContents({ path, file: f }: { path: string; file: ReturnType<typeof useFile> }) {
  return (
    <div class="content" role="region" aria-label={`File ${path}`}>
      <FileBar path={path} file={f} />
      <div style={{ flex: 1, minHeight: 0 }}><Editor lang={path.endsWith(".toml") ? "toml" : path.endsWith(".md") ? "markdown" : "text"} value={f.text} onChange={f.setText} onSave={f.save} /></div>
    </div>
  );
}

function FileBrowser({ roots }: { roots: Root[] }) {
  const [lists, refresh] = useLive(async () => Promise.all(roots.map((r) => api<Array<{ path: string; dir: boolean }>>("GET", `/list/${r.dir}`).catch(() => []))), [roots.map((r) => r.dir).join()], (e) => e.type === "files_changed");
  const [sel, setSel] = useState<{ path: string }>();
  const f = useFile(sel?.path);
  useLayoutEffect(() => { focusToolPage({ v: "library" }); }, []);
  const select = (path: string) => {
    if (f.dirty && path !== sel?.path) {
      focusToolRow(document.querySelector<HTMLElement>('[data-tool-page="library"] .side .active'));
      return false;
    }
    setSel({ path });
    return true;
  };
  const files = roots.flatMap((r, i) => (lists?.[i] ?? []).filter((x) => !x.dir).map((x) => `${r.dir}/${x.path}`));
  const { ask, node } = useAsk();
  return (
    <div class="cols" data-tool-page="library">
      <div class="side safe-list tool-list" tabIndex={0} data-tool-landing aria-label="Skills &amp; MCP files" onKeyDown={(e) => toolListKey(e, e.currentTarget, {
        selected: files.indexOf(sel?.path ?? ""), select: (i) => select(files[i]),
      })}>
        {roots.map((r, i) => (
          <>
            <div class="toolbar" data-list-sticky><strong>{r.label}</strong><span class="spacer" />
              {r.create && <button class="icon-btn add" onClick={async () => {
                if (f.dirty) return;
                const v = await ask(r.create!.label, [{ key: "name", label: "Name", hint: "lowercase letters, digits, hyphens" }]);
                if (!v?.name || f.dirty) return;
                const [path, text] = r.create!.make(v.name);
                await api("PUT", `/files/${path}`, text, true);
                select(path); refresh();
              }} title={r.create.label} aria-label={r.create.label}><PlusIcon size={14} /></button>}
            </div>
            {(lists?.[i] ?? []).filter((x) => !x.dir).map((x) => {
              const path = `${r.dir}/${x.path}`;
              return <div key={path} role="button" aria-label={`Open ${path}`} tabIndex={-1} data-tool-row class={`item mono ${sel?.path === path ? "active" : ""}`} onClick={() => select(path)}>{x.path}</div>;
            })}
            {lists && (lists[i] ?? []).filter((x) => !x.dir).length === 0 && <div class="hint" style={{ padding: "8px 12px" }}>Empty.</div>}
          </>
        ))}
      </div>
      {sel ? <FileContents path={sel.path} file={f} /> : <div class="content"><div class="empty">Choose a file.</div></div>}
      {node}
    </div>
  );
}

const skillTemplate = (name: string) => `---\nname: ${name}\ndescription: Use when ... (one sentence Pi shows the model)\n---\n# ${name}\n\n`;

export function Library() {
  return <FileBrowser roots={[
    { label: "Shared skills", dir: "skills", create: { label: "New shared skill", make: (n) => [`skills/${n}/SKILL.md`, skillTemplate(n)] } },
    { label: "MCP servers", dir: "mcp", create: { label: "New MCP server", make: (n) => [`mcp/${n}.toml`, `# stdio server; $VAR values come from the daemon's environment\ncommand = "/absolute/path/to/pinned-server"\nargs = []\n`] } },
  ]} />;
}

export function TeamEditor({ id, world }: { id: string; world?: World }) {
  const path = `teams/${id}.toml`;
  const f = useFile(path);
  const [mode, setMode] = useState<"form" | "text">("form");
  let raw: any = {};
  try { raw = parseToml(f.text); } catch {   }
  const members: string[] = Array.isArray(raw.members) ? raw.members : [];
  const set = (key: string, value: TomlValue) => f.setText(setTomlKey(f.text, key, value));
  const elsewhere = new Set((world?.teams ?? []).filter((t) => t.id !== id).flatMap((t) => t.lead ? [t.lead, ...t.members] : t.members));
  const bots = (world?.bots ?? []).filter((b) => !elsewhere.has(b.id));
  const roster = members.filter((m) => m !== raw.lead).sort();
  return (
    <div class="content" role="region" aria-label={`File ${path}`}>
      <FileBar path={path} file={f}>
        <div class="seg"><button aria-pressed={mode==="form"} class={mode === "form" ? "active" : ""} onClick={() => setMode("form")}>Form</button><button aria-pressed={mode==="text"} class={mode === "text" ? "active" : ""} onClick={() => setMode("text")}>Text</button></div>
      </FileBar>
      {mode === "text" ? <div style={{ flex: 1, minHeight: 0 }}><Editor lang="toml" value={f.text} onChange={f.setText} onSave={f.save} /></div> : (
        <div class="pane" style={{ maxWidth: "860px" }}>
          <label class="field"><span>Name</span><div><input type="text" aria-label="Name" value={raw.name ?? ""} onInput={(e) => set("name", (e.target as HTMLInputElement).value)} /></div></label>
          <label class="field"><span>Lead</span><div>
            <select aria-label="Lead" value={raw.lead ?? ""} onChange={(e) => { const lead = (e.target as HTMLSelectElement).value; f.setText(setTomlKey(setTomlKey(f.text, "lead", lead || undefined), "members", members.filter((m) => m !== lead))); }}>
              <option value="">No lead (display only)</option>{bots.map((b) => <option value={b.id}>{b.name} ({b.id})</option>)}
            </select>
            <div class="hint">With a lead, the lead is told about the members and everyone in the team can message each other. Without one, the team only groups its members in the app.</div>
          </div></label>
          <label class="field"><span>Members</span><div class="checks">
            {bots.filter((b) => b.id !== raw.lead).map((b) => (
              <label><input type="checkbox" aria-label={`Member ${b.id}`} checked={members.includes(b.id)} onChange={(e) => {
                const on = (e.target as HTMLInputElement).checked;
                set("members", on ? [...members, b.id] : members.filter((m) => m !== b.id));
              }} /><Mark seed={b.mark_seed} size={16} />{b.name}</label>
            ))}
          </div></label>
          <label class="field" role="region" aria-label="Lead's roster"><span>Lead's roster</span><div>
            {raw.lead ? <div class="mono">{roster.map((r) => `- ${r}`).join("\n") || "(empty)"}</div> : <span class="hint">No lead; this team has no roster.</span>}
            <div class="hint">This is the list in the lead's prompt.</div>
          </div></label>
          <div class="hint">A bot belongs to one team. Bots already in another team are not listed; move them with the Team map or a bot's Move to team.</div>
        </div>
      )}
    </div>
  );
}

export type Commit = { sha: string; author: string; date: string; message: string; files: string[]; filesOmitted?: number };

export function Changes({ world, sha }: { world?: World; sha?: string }) {
  const [listError,setListError]=useState("");
  const [diffError,setDiffError]=useState("");
  const [revertError,setRevertError]=useState("");
  const [reverted,setReverted]=useState("");
  const [pending,setPending]=useState(false);
  const [confirm,setConfirm]=useState<Commit>();
  const [consent,setConsent]=useState<{sha:string;files:string[];complete:boolean}>();
  const [filesError,setFilesError]=useState("");
  const [filesRevision,reloadFiles]=useState(0);
  useEffect(()=>{
    let stale=false;setFilesError("");setConsent(undefined);
    if(confirm) void (async()=>{
      const files:string[]=[];let offset=0;
      do {
        const page=await api<{files:string[];next?:number}>("GET",`/changes/${confirm.sha}/files?offset=${offset}`);
        if(stale)return;
        files.push(...page.files);
        setConsent({sha:confirm.sha,files:[...files],complete:page.next===undefined});
        if(page.next===undefined)return;
        if(page.next<=offset)throw new Error("File-list pagination did not advance");
        offset=page.next;
      } while(!stale);
    })().catch(error=>{if(!stale)setFilesError(String(error.message));});
    return()=>{stale=true;};
  },[confirm,filesRevision]);
  const [revision,reload]=useState(0);
  const [commits,refresh]=useLive(async()=>{
    try{const out=await api<Commit[]>("GET","/changes?limit=100");setListError("");return out;}
    catch(error){setListError(String((error as Error).message));throw error;}
  },[],e=>e.type==="files_changed");
  const current=sha??commits?.[0]?.sha;
  const selected=commits?.find(c=>c.sha===current);
  const [diff,setDiff]=useState<{sha:string;text:string}>();
  useLayoutEffect(()=>{focusToolPage({v:"changes"});},[]);
  useEffect(()=>{
    let stale=false;setDiffError("");
    if(current)api<string>("GET",`/changes/${current}`).then(text=>{if(!stale)setDiff({sha:current,text});},error=>{if(!stale){setDiff(undefined);setDiffError(String(error.message));}});
    return()=>{stale=true;};
  },[current,revision]);
  const revert=async()=>{
    if(!confirm||pending||!consent?.complete||consent.sha!==confirm.sha)return;setPending(true);setRevertError("");
    try{const out=await api<{commit:string}>("POST",`/changes/${confirm.sha}/revert`);setReverted(out.commit);setConfirm(undefined);refresh();}
    catch(error){setRevertError(String((error as Error).message));}
    finally{setPending(false);}
  };
  const error=listError||diffError||revertError;
  return <div class="cols" data-tool-page="changes">
    <div class="side safe-list tool-list" role="listbox" aria-label="Changes" tabIndex={0} data-tool-landing onKeyDown={e=>toolListKey(e,e.currentTarget,{selected:(commits??[]).findIndex(c=>c.sha===current),select:i=>go({v:"changes",sha:commits![i].sha})})}>
      <div class="toolbar" data-list-sticky><h1>Changes</h1></div>
      {(commits??[]).map(c=><div key={c.sha} role="option" aria-label={`Change ${c.sha.slice(0,7)}`} aria-selected={c.sha===current} tabIndex={-1} data-tool-row class={`item ${c.sha===current?"active":""}`} onClick={()=>go({v:"changes",sha:c.sha})}>
        {c.author.startsWith("bot:")?<Mark seed={world?.bots.find(b=>b.id===c.author.slice(4))?.mark_seed??c.author} size={18}/>:<span class="pill">{c.author}</span>}
        <div><div>{c.message}</div><div class="hint">{c.author} · {ago(c.date)} {c.files.some(p=>PROMPT_BEARING.some(re=>re.test(p)))&&<span class="pill prompt">prompt</span>}</div></div>
      </div>)}
    </div>
    <div class="content" role="region" aria-label={current?`Change ${current.slice(0,7)}`:undefined}>
      {error&&!(confirm&&revertError)&&<div role="alert" aria-label="Changes error">{error}<button onClick={()=>{refresh();reload(n=>n+1);}}>Reload</button></div>}
      {reverted&&<div role="status" aria-label="Reverted">Reverted as {reverted}</div>}
      {current&&<div class="toolbar"><span class="mono">{current.slice(0,10)}</span><span class="spacer"/><button class="btn small danger" disabled={pending||!selected} onClick={()=>{setRevertError("");setConfirm(selected);}}>Revert</button></div>}
      <div class="diff" role="region" aria-label="Diff">{(diff&&diff.sha===current?diff.text:"").split("\n").map(l=><div class={l.startsWith("+++")||l.startsWith("---")||l.startsWith("diff ")||l.startsWith("index ")?"meta":l.startsWith("+")?"add":l.startsWith("-")?"del":l.startsWith("@@")?"hunk":""}>{l||" "}</div>)}</div>
    </div>
    {confirm&&<Modal title="Revert change" onClose={()=>{if(!pending)setConfirm(undefined);}}>
      <p>{confirm.sha.slice(0,7)} · {confirm.message} · {confirm.author}</p>
      <p>A new change undoes this one; the original stays in history. Added files are removed and deleted files return. Restored instructions apply to running conversations on their next turn. This does not restore conversations or runtime data.</p>
      <ul>{(consent?.sha===confirm.sha?consent.files:[]).map(path=><li key={path}>{path}</li>)}</ul>
      {!consent?.complete&&!filesError&&<p role="status">Loading all affected files…</p>}
      {filesError&&<div role="alert" aria-label="Changes error">{filesError}<button onClick={()=>reloadFiles(n=>n+1)}>Reload</button></div>}
      {revertError&&<div role="alert" aria-label="Changes error">{revertError}</div>}
      <div class="row"><button class="btn danger" disabled={pending||!consent?.complete||consent.sha!==confirm.sha||!!filesError} onClick={()=>void revert()}>Revert</button><button class="btn" disabled={pending} onClick={()=>setConfirm(undefined)}>Cancel</button></div>
    </Modal>}
  </div>;
}

export function applyTheme(): void {
  const choice = localStorage.getItem("myharness-theme") ?? "system";
  const light = choice === "light" || (choice === "system" && window.matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.classList.toggle("light", light);
}
