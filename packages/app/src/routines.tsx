import { useEffect, useState } from "preact/hooks";
import { isOneShotSchedule } from "../../shared/src/routine-schedule.ts";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { ago, api, useFile } from "./api.ts";
import { Editor } from "./editor.tsx";
import { FileBar } from "./ui.tsx";

export function scheduleLabel(schedule: string): string {
  return isOneShotSchedule(schedule) ? schedule.replace("T", " ") : schedule;
}

export type Routine = { bot: string; name: string; title: string; schedule: string; tz: string; enabled: boolean; session: string; folder: string | null; next: string[]; runs: Array<{ ts: string; status: string; session: string | null; ended: string | null; manual?: boolean }> };

export function split(text: string): { data: Record<string, any>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  try { return { data: parseYaml(m[1]) ?? {}, body: m[2] }; } catch { return { data: {}, body: m[2] }; }
}
export function join(data: Record<string, any>, body: string): string {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== ""));
  return `---\n${stringifyYaml(clean).trimEnd()}\n---\n${body.replace(/^\n+/, "")}`;
}

function SchedulePreview({ schedule, tz }: { schedule: string; tz: string }) {
  const [out, setOut] = useState<{ next?: Array<{ local: string }>; error?: string }>({});
  useEffect(() => {
    const t = setTimeout(() => api("POST", "/routines/preview", { schedule, tz }).then(setOut, () => {}), 200);
    return () => clearTimeout(t);
  }, [schedule, tz]);
  if (out.error) return <div class="hint" style={{ color: "var(--danger)" }}>{out.error}</div>;
  if (isOneShotSchedule(schedule)) return <div class="hint">Once: {scheduleLabel(schedule)} · {tz || "default time zone"}</div>;
  return <div class="hint">Next: {(out.next ?? []).map((n) => n.local).join(" · ")}</div>;
}

export function RoutineEditor({ bot, name, routine }: { bot: string; name: string; routine?: Routine }) {
  const path = `bots/${bot}/routines/${name}.md`;
  const f = useFile(path);
  const [mode, setMode] = useState<"form" | "text">("form");
  const { data, body } = split(f.text);
  const set = (k: string, v: any) => f.setText(join({ ...data, [k]: v }, body));
  const input = (k: string, placeholder = "") => <input type="text" aria-label={k === "tz" ? "Time zone" : k[0].toUpperCase()+k.slice(1)} value={data[k] ?? ""} placeholder={placeholder} onInput={(e) => set(k, (e.target as HTMLInputElement).value)} />;
  return (
    <div class="content" role="region" aria-label={`Routine ${bot}/${name}`}>
      <FileBar path={path} file={f}>
        <button class="btn small" onClick={() => api("POST", `/routines/${bot}/${name}/run`)}>Run now</button>
        <div class="seg"><button aria-pressed={mode==="form"} class={mode === "form" ? "active" : ""} onClick={() => setMode("form")}>Form</button><button aria-pressed={mode==="text"} class={mode === "text" ? "active" : ""} onClick={() => setMode("text")}>Text</button></div>
      </FileBar>
      {mode === "text" ? <div style={{ flex: 1, minHeight: 0 }}><Editor label="Routine source" lang="markdown" value={f.text} onChange={f.setText} onSave={f.save} /></div> : (
        <div class="pane">
          <label class="field"><span>Enabled</span><div><label class="row"><input type="checkbox" aria-label="Fire on schedule" checked={data.enabled === true} onChange={(e) => set("enabled", (e.target as HTMLInputElement).checked)} /> Fire on schedule</label></div></label>
          <label class="field"><span>Name</span><div>{input("name", name)}</div></label>
          <label class="field"><span>Description</span><div>{input("description")}</div></label>
          <label class="field"><span>Schedule</span><div>{input("schedule", "6 */6 * * *")}<div class="hint">Five fields: minute hour day-of-month month day-of-week. L, # and steps work. Or once at YYYY-MM-DDTHH:MM[:SS], in this time zone.</div><SchedulePreview schedule={data.schedule ?? ""} tz={data.tz ?? ""} /></div></label>
          <label class="field"><span>Time zone</span><div>{input("tz", "myharness.toml default")}</div></label>
          <label class="field"><span>Session</span><div>{input("session", data.name ?? name)}<div class="hint">An existing session ID of this bot, fresh (a new session per run), or a sticky session title. Empty: the routine's name.</div></div></label>
          <label class="field"><span>Folder</span><div>{input("folder", "none")}</div></label>
          <div style={{ marginTop: "12px" }} class="muted">Message delivered on each run</div>
          <textarea aria-label="Routine message" rows={Math.max(12, body.split("\n").length + 2)} class="mono" style={{ resize: "vertical" }} value={body} onInput={(e) => f.setText(join(data, (e.target as HTMLTextAreaElement).value))} />
          {routine && routine.runs.length > 0 && (
            <>
              <div style={{ marginTop: "16px" }} class="muted">Recent runs</div>
              <table class="list-table">
                <tbody>{[...routine.runs].reverse().slice(0, 12).map((r) => (
                  <tr><td class="mono">{new Date(r.ts).toLocaleString()}</td><td><span class={`pill ${r.status === "started" ? "on" : ""}`}>{r.status}{r.manual ? " (manual)" : ""}</span></td><td class="muted">{r.ended ? `ended ${ago(r.ended)} ago` : r.status === "started" ? "running or unfinished" : ""}</td></tr>
                ))}</tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}

