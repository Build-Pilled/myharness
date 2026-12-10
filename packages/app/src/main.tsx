import { render } from "preact";
import doneSoundBase64 from "../assets/done.mp3";
import { completionSound } from "./completion-sound.ts";
import { useEffect, useRef, useState } from "preact/hooks";
import { api, onDaemonEvent, useLive } from "./api.ts";
import { Chat } from "./chat.tsx";
import { appShortcut } from "./keyboard.ts";
import { onFileLink } from "./markdown.ts";
import { go, useRoute, type BotTab } from "./route.ts";
import { modelName, routeTag, useModels } from "./models.tsx";
import { BotPanel, requestSections, sectionsFor, takeSections } from "./panel.tsx";
import { SaveConversation } from "./save-conversation.tsx";
import { SessionFinder } from "./sessions.tsx";
import { Sidebar, type World } from "./sidebar.tsx";
import { CheckIcon, ChevronIcon, CrownIcon, DocIcon, GearIcon, Mark, Modal } from "./ui.tsx";
import { BridgePage, RoutinesPage, SettingsDialog, TeamMap } from "./pages.tsx";
import { applyTheme, Changes, Library } from "./views.tsx";

import { Tasks } from "./tasks.tsx";

applyTheme();
if (/Electron\//.test(navigator.userAgent) && /Mac/.test(navigator.platform)) document.documentElement.classList.add("mac-app");

function PromptModal({ bot, onClose }: { bot: string; onClose: () => void }) {
  const [text, setText] = useState<string>();
  useEffect(() => { api<string>("GET", `/bots/${bot}/prompt`).then(setText, (e) => setText(`Could not assemble the prompt: ${e.message}`)); }, [bot]);
  return (
    <Modal title="Prompt" onClose={onClose}>
      <div class="hint">Exactly what the model receives as its system prompt on the next turn: SYSTEM.md, the Myharness block, skills. ≈ {Math.round((text?.length ?? 0) / 4).toLocaleString()} tokens.</div>
      <pre class="prompt-bytes">{text ?? "…"}</pre>
    </Modal>
  );
}

function BotView({ world, bot, tab, session, msg }: { world?: World; bot: string; tab: BotTab; session?: string; msg?: string }) {
  const b = world?.bots.find((x) => x.id === bot);
  const [prompt, setPrompt] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [modelRequest, setModelRequest] = useState<{ bot: string; id: number }>();
  const requestId = useRef(0);
  const [headRequest, setHeadRequest] = useState<{ bot: string; id: number }>();
  useEffect(() => { setModelRequest(undefined); setHeadRequest(undefined); }, [bot]);
  const consumeModelRequest = (id: number) => setModelRequest((request) => request?.id === id ? undefined : request);
  const consumeHeadRequest = (id: number) => setHeadRequest((request) => request?.id === id ? undefined : request);
  const models = useModels();
  const panelOpen = tab !== "chat";
  const openPanel = (sections?: string[]) => { if (sections) { requestSections(sections); setNonce((n) => n + 1); } go({ v: "bot", bot, tab: "config", session }); };
  const closePanel = () => { setModelRequest(undefined); setHeadRequest(undefined); go({ v: "bot", bot, tab: "chat", session }); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && !e.isComposing && (e.metaKey || e.ctrlKey) && e.key === "5" && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        setModelRequest({ bot, id: ++requestId.current });
        if (!panelOpen) openPanel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [bot, session, panelOpen]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!appShortcut(e, "4")) return;
      e.preventDefault();
      setHeadRequest({ bot, id: ++requestId.current });
      if (!panelOpen) openPanel();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [bot, session, panelOpen]);
  return (
    <div class="main">
      <div class="header">
        <button type="button" class="header-mark" aria-label="Bot settings" aria-expanded={panelOpen} onClick={() => (panelOpen ? closePanel() : openPanel())}>{b && <Mark seed={b.mark_seed} size={32} />}</button>
        <div class="header-title">
          <h1>{b?.name ?? bot}</h1>
          {b && b.roster.length > 0 && <span class="lead-badge pill-badge"><CrownIcon size={12} />Lead</span>}
        </div>
        <div class="header-tools">
          <SaveConversation key={`${bot}/${session}`} bot={bot} name={b?.name ?? bot} session={session} world={world} />
          <SessionFinder bot={bot} current={session} />
          {b && <button class="chip-btn model-pill" title="Model and thinking: one setting for every session of this bot" onClick={() => openPanel(["model"])}>
            <span>{modelName(b.model, models)}</span>{routeTag(b.model) && <span class={`route-tag ${routeTag(b.model) === "API" ? "api" : ""}`}>{routeTag(b.model)}</span>}{b.thinking && <span class="faint">· {b.thinking}</span>}<ChevronIcon size={12} />
          </button>}
          <button class="icon-btn hdr" title="Prompt: the exact bytes the model receives" onClick={() => setPrompt(true)}><DocIcon size={18} /></button>
          <button class={`icon-btn hdr ${panelOpen ? "on" : ""}`} title="Configuration" aria-expanded={panelOpen} onClick={() => (panelOpen ? closePanel() : openPanel())}><GearIcon size={18} /></button>
        </div>
      </div>
      {b && b.problems.length > 0 && <div class="problems" style={{ margin: "8px 20px" }}>{(b.problems as any[]).map((p) => <div>{p.file.split("/").slice(-2).join("/")}: {p.message}</div>)}</div>}
      <div class="body">
        <Chat key={bot} bot={bot} session={session} msg={msg} world={world} />
        {panelOpen && <BotPanel key={`${bot}/${tab}/${nonce}`} bot={bot} world={world} modelRequest={modelRequest?.bot === bot ? modelRequest.id : 0} onModelRequestHandled={consumeModelRequest} headRequest={headRequest?.bot === bot ? headRequest.id : 0} onHeadRequestHandled={consumeHeadRequest} open={takeSections() ?? sectionsFor(tab)} onClose={closePanel} />}
      </div>
      {prompt && <PromptModal bot={bot} onClose={() => setPrompt(false)} />}
    </div>
  );
}

function Page({ title, children, landmark = false }: { title: string; children: any; landmark?: boolean }) {
  return <div class="main" role={landmark ? "main" : undefined} aria-labelledby={landmark ? "tools-page-title" : undefined}><div class="header"><h1 id={landmark ? "tools-page-title" : undefined}>{title}</h1></div><div class="body">{children}</div></div>;
}

function Home({ world }: { world?: World }) {
  useEffect(() => {
    const first = world?.teams[0]?.lead ?? world?.bots[0]?.id;
    if (first) go({ v: "bot", bot: first, tab: "chat" });
  }, [world]);
  if (world && world.bots.length === 0) {
    return <Page title="Welcome"><div class="empty">No bots yet. Use + in the sidebar, or run <span class="mono">myharness init --starter &lt;path-to-starter&gt;</span> with BYOH's starter folder.</div></Page>;
  }
  return <Page title="Myharness"><div class="empty">Loading…</div></Page>;
}

function PathOpenNotice() {
  const [result, setResult] = useState<{ message: string; path?: string; error?: string; pending?: boolean; id: number }>();
  const serial = useRef(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = (window as any).myharness?.onPathOpenResult?.((next: { message: string; path?: string; error?: string; pending?: boolean }) => {
      clearTimeout(timer);
      setResult({ ...next, id: ++serial.current });
      if (!next.pending) timer = setTimeout(() => setResult(undefined), next.error ? 4000 : 1200);
    });
    return () => { off?.(); clearTimeout(timer); };
  }, []);
  return result ? <div class="path-open-region"><div key={result.id} class={`path-open-notice ${result.error ? "is-error" : ""} ${result.pending ? "is-pending" : ""}`} role={result.error ? "alert" : "status"} style={{ "--notice-hold": result.error ? "3840ms" : "1040ms" }}>
    <span class="path-open-symbol" aria-hidden="true">{result.pending ? "…" : result.error ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m8 2 6 11H2Z" stroke-linejoin="round" /><path d="M8 6v3m0 1.5v1" /></svg> : <CheckIcon size={16} />}</span>
    <span class="path-open-content"><span class="path-open-label">{result.message}</span><span class="path-open-detail">{result.error && result.error !== result.message ? result.error : result.path}</span></span>
  </div></div> : null;
}

function App() {
  const route = useRoute();
  const [world] = useLive(() => api<World>("GET", "/bots"), [], (e) => e.type !== "bridge_message");
  const [offline, setOffline] = useState(false);
  const [settings, setSettings] = useState(route.v === "settings");
  const [settingsFocus, setSettingsFocus] = useState(0);
  const settingsAsk = useRef(0);
  useEffect(() => {
    const t = setInterval(() => fetch("/health").then(() => setOffline(false), () => setOffline(true)), 5000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    window.addEventListener("click", onFileLink);
    return () => {
      window.removeEventListener("click", onFileLink);
    };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === ",") { e.preventDefault(); setSettings(true); setSettingsFocus(++settingsAsk.current); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  useEffect(() => {
    if (!(window as any).myharness) return;
    const audio = new Audio(`data:audio/mpeg;base64,${doneSoundBase64}`);
    const off = onDaemonEvent(completionSound(() => { audio.currentTime = 0; return audio.play(); }));
    return () => { off(); audio.pause(); };
  }, []);
  useEffect(() => onDaemonEvent((e) => {
    const native = (window as any).myharness;
    if (e.type === "unread" && native && !document.hasFocus()) native.notify(e.bot, e.title, `#/bot/${e.bot}/chat/${e.session}`);
  }), []);
  return (
    <div class="app">
      <PathOpenNotice />
      <Sidebar world={world} route={route} onSettings={() => setSettings(true)} />
      {offline && <div class="banner" style={{ position: "fixed", bottom: "12px", right: "12px", background: "var(--panel)" }}>The Myharness daemon is not reachable.</div>}
      {route.v === "bot" && <BotView world={world} bot={route.bot} tab={route.tab} session={route.session} msg={route.msg} />}
      {route.v === "home" && <Home world={world} />}
      {route.v === "teams" && <div class="main" role="main" aria-labelledby="tools-page-title"><div class="header"><h1 id="tools-page-title">Team map</h1><span class="faint">{world?.teams.length ?? ""} teams · {world?.bots.length ?? ""} bots</span></div><TeamMap world={world} team={route.team} /></div>}
      {route.v === "tasks" && <Tasks />}
      {route.v === "routines" && <Page title="Routines" landmark><RoutinesPage world={world} /></Page>}
      {route.v === "bridges" && <BridgePage world={world} pair={route.pair} />}
      {route.v === "library" && <Page title="Skills & MCP" landmark><Library /></Page>}
      {route.v === "changes" && <Page title="Changes" landmark><Changes world={world} sha={route.sha} /></Page>}
      {route.v === "settings" && <Home world={world} />}
      {settings && <SettingsDialog focusRequest={settingsFocus} onFocusHandled={(id) => setSettingsFocus((now) => now === id ? 0 : now)} onClose={() => { setSettings(false); if (route.v === "settings") go({ v: "home" }); }} />}
    </div>
  );
}

render(<App />, document.getElementById("root")!);
