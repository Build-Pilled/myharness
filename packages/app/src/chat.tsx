import type { BotDelivery } from "../../shared/src/bot-delivery.ts";
import { compactCommand } from "../../shared/src/compaction.ts";

import { QueueKeys } from "./queue-keys.ts";
import { CompactionBlock } from "./compaction-block.tsx";
import { appShortcut, fastPan, fastPanDirection, keysInPane, onComposerFocus, paneHasKeys, pressPane } from "./keyboard.ts";
import { OUTBOUND_CHANGED, localInputs, sendLocal, retryLocal, retryOutbound, dismissOutbound, localAccepted, completeLocal, recoveryFiles, reconcileLocal, unavailableLocal, uncertainEdit, CONTINUED, readEdit, storeEdit, type LocalEdit, type LocalInput, type Attachment } from "./client-outbox.ts";
import { type Outbound, type DeliveryMode } from "../../shared/src/outbound.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, subscribe, useLive } from "./api.ts";
import { go, href, parse, REFOCUS_MESSAGE } from "./route.ts";
import type { World } from "./sidebar.tsx";
import { onCodeCopy } from "./markdown.ts";
import { messageTime } from "./message-time.ts";
import { replyModels, replyDeltas, tokenLabel, deltaLabel } from "./message-model.ts";
import { modelName, useModels, type Model } from "./models.tsx";
import { canOpenThreadFind, stepMatch } from "./thread-find.ts";
import { FindMarkdown, FindText } from "./thread-find-view.tsx";
import { XPostCards } from "./x-post-cards.tsx";
import { newSession, type Session } from "./sessions.tsx";
import { newSessionAt } from "./new-session-at.ts";
import { asTyped, splitAttached, blocksOf, bodyOf, FRAME, frameView, type Block, type Step, type Link, type Msg } from "../../shared/src/display-text.ts";
import { AnnotationLayer, PendingAnnotations, useAnnotations } from "./annotate-view.tsx";
import { annotationStore } from "./annotation-store.ts";
import { withAnnotations } from "./annotations.ts";
import { CheckIcon, ChevronIcon, CloseIcon, CopyIcon, FileIcon, ForkIcon, Lightbox, Mark, PaperclipIcon, SendIcon, StopIcon, TrashIcon } from "./ui.tsx";

const baseName = (path: string) => path.split("/").pop() ?? path;

const SENT = "myharness:sent";

function ChatMarkdown({ text, query, class: cls }: { text: string; query?: string; class?: string }) {
  return <><FindMarkdown text={text} query={query} class={cls} /><XPostCards text={text} /></>;
}

function Framing({ text, world, query }: { text: string; world?: World; query?: string }) {
  const view = frameView(text, (id) => world?.bots.find((b) => b.id === id)?.name);
  if (!view) return null;
  const bot = world?.bots.find((b) => b.id === view.who);
  return (
    <div class="speaker">
      {view.kind !== "routine" && <Mark seed={bot?.mark_seed ?? view.who} size={18} />}
      <span><FindText query={query} text={view.label} /></span>
    </div>
  );
}

function summarize(args: any): string {
  if (!args || typeof args !== "object") return "";
  const first = args.path ?? args.command ?? args.to ?? args.query ?? Object.values(args)[0];
  const s = typeof first === "string" ? first : JSON.stringify(first ?? "");
  return s.length > 90 ? s.slice(0, 87) + "..." : s;
}

function duration(from?: string, to?: string): string | undefined {
  if (!from || !to) return undefined;
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function MessageTime({ timestamp }: { timestamp?: string }) {
  const label = messageTime(timestamp);
  return label ? <time class="message-time" dateTime={timestamp}>{label}</time> : null;
}

function MessageModel({ id, models }: { id: string; models?: Model[] }) {
  return <span class="message-model" role="group" aria-label={`Model ${modelName(id, models)}`} aria-description={id} title={id}>{modelName(id, models)}</span>;
}

function MessageContext({ context, delta }: { context: number; delta?: number }) {
  const label = `${tokenLabel(context)}${delta !== undefined ? ` (${deltaLabel(delta)})` : ""}`;
  return <span class="message-context" role="group" aria-label={`Context ${label}`}>{label}</span>;
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button class="act" title={done ? "Copied" : "Copy"} aria-label={done ? "Copied" : "Copy"}
      onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); })}>
      {done ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

function Worked({ b, running, focus, query = "" }: { b: Extract<Block, { kind: "steps" }>; running?: boolean; focus?: string; query?: string }) {
  const holds = !!focus && b.steps.some((s) => s.link?.id === focus);
  const [open, setOpen] = useState(holds);
  useEffect(() => { if (holds) setOpen(true); }, [holds]);
  const failed = b.steps.filter((s) => s.isError).length;
  const calls = b.steps.filter((s) => s.name).length;
  const lastFailed = !!b.steps.findLast((s) => s.name)?.isError;
  const took = duration(b.from, b.to);
  const label = running ? "Working" : took ? `Worked for ${took}` : "Worked";
  const argsText = (s: Step) => query && s.name !== "send_message" ? JSON.stringify(s.args ?? "") : summarize(s.args);
  return (
    <div class="msg bot">
      <button class={`worked ${open || query ? "open" : ""}`} aria-label={`Worked ${calls}`} aria-expanded={!!(open || query)} onClick={() => setOpen(!open)}>
        {running ? <span class="dot running" /> : <span class={lastFailed ? "danger" : "ok"}>{lastFailed ? "✕" : "✓"}</span>}
        <span>{label}</span>
        <span class="faint">· {calls} step{calls === 1 ? "" : "s"}</span>
        {failed > 0 && <span class="danger">· {failed} failed</span>}
        <ChevronIcon size={12} />
      </button>
      {(open || !!query) && (
        <div class="steps" data-layout="tool-steps">
          {b.steps.map((s, index) => s.note
            ? <div class="step note"><FindText text={s.note} query={query} /></div>
            : (
              <div class={`step ${s.isError ? "error" : ""}`} data-link={s.link?.id}>
                {s.result !== undefined
                  ? <details open={!!query || (!!focus && s.link?.id === focus)}><summary role="button" aria-label={`Tool result ${index+1}`} onClick={(e) => { if (query) e.preventDefault(); }}><span class="mono"><FindText text={s.name} query={query} /></span> <span class="faint"><FindText text={argsText(s)} query={query} /></span></summary>{s.name === "send_message" && s.args?.text && <ChatMarkdown class="step-msg md" text={String(s.args.text)} query={query} />}<pre data-layout="tool-result"><FindText text={s.result} query={query} /></pre></details>
                  : <div><span class="mono"><FindText text={s.name} query={query} /></span> <span class="faint"><FindText text={argsText(s)} query={query} /></span>{query && s.name === "send_message" && s.args?.text && <ChatMarkdown class="step-msg md" text={String(s.args.text)} query={query} />}</div>}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

function BotLink({ link, dir, world }: { link: Link; dir: "sent" | "replied"; world?: World }) {
  const other = dir === "sent" ? link.to : link.from;
  const bot = world?.bots.find((b) => b.id === other.bot);
  const name = bot?.name ?? other.bot;
  if (link.error) {
    return <div class="bot-link failed" title={link.error}><Mark seed={bot?.mark_seed ?? other.bot} size={16} /><span>Not delivered to {name}</span></div>;
  }
  return (
    <button class="bot-link" data-link={link.id} title={bodyOf(link.text).slice(0, 300)}
      onClick={() => go({ v: "bot", bot: other.bot, tab: "chat", session: other.session, msg: link.id })}>
      <Mark seed={bot?.mark_seed ?? other.bot} size={16} />
      <span>{dir === "sent" ? `Sent to ${name}` : `${name} replied`}</span>
      <ChevronIcon size={12} />
    </button>
  );
}

function Thinking({ mark, since }: { mark: string; since: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return (
    <div class="msg bot thinking">
      <div class="row"><Mark seed={mark} size={22} /><span class="blink">Thinking…</span><span class="faint">{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</span></div>
    </div>
  );
}

function InputNotice(p: { text?: string; retry?: () => void; dismiss?: () => void; dismissTitle?: string }) {
  return <>
    <div class="status-line">{p.text}</div>
    {(p.retry || p.dismiss) && <div class="notice-actions">
      {p.retry && <button class="btn small" onClick={p.retry}>Retry</button>}
      {p.dismiss && <button class="icon-btn" title={p.dismissTitle ?? "Delete notice"} aria-label="Delete notice" onClick={p.dismiss}><TrashIcon size={14} /></button>}
    </div>}
  </>;
}

type ReadingPlace = { pinned: boolean; top: number; index: number; offset: number };
const readingPlaces = new Map<string, ReadingPlace>();

function Transcript(p: { bot: string; sid: string; focus?: string; world?: World; onReadOnly: (why?: string, continuedIn?: string) => void }) {
  const [snapshot, setView] = useState<{ session: Session; running: boolean; compacting: boolean; pending: unknown[]; messages: Msg[]; links?: Link[]; outbound: Outbound[]; incoming?: BotDelivery[] }>();
  const [locals, setLocals] = useState<LocalInput[]>([]);
  const view = snapshot ?? (locals.length ? { session: { id: p.sid } as Session, running: false, compacting: false, pending: [], messages: [], links: [], outbound: [] } : undefined);
  const loadVersion = useRef(0);
  const localVersion = useRef(0);
  const [live, setLive] = useState<{ text: string; tools: Step[] }>({ text: "", tools: [] });
  const [error, setError] = useState<string>();
  const [compactError, setCompactError] = useState<string>();
  const [sentAt, setSentAt] = useState<number>();
  const [zoom, setZoom] = useState<string>();
  const scroller = useRef<HTMLDivElement>(null);
  const models = useModels();
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [matchCount, setMatchCount] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const findMarks = useRef<HTMLElement[]>([]);
  const lastFindJump = useRef<{ query: string; index: number }>();
  const closeFind = () => {
    setFindOpen(false); setQuery(""); setActive(-1); setMatchCount(0);
    if (previousFocus.current?.isConnected) previousFocus.current.focus();
  };
  const pinned = useRef(true);
  const lastScrollTop = useRef(0);
  const captureScroll = () => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollTop !== lastScrollTop.current) {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
      pinned.current = atBottom && (pinned.current || el.scrollTop > lastScrollTop.current);
    }
    lastScrollTop.current = el.scrollTop;
    rememberPlace(el);
  };
  const placeKey = `${p.bot}/${p.sid}`;
  const placeReady = useRef(false);
  const rememberPlace = (el: HTMLElement) => {
    if (!placeReady.current || !el.getClientRects().length) return;
    const top = el.getBoundingClientRect().top;
    const kids = Array.from(el.children) as HTMLElement[];
    const index = Math.max(0, kids.findIndex((k) => k.getBoundingClientRect().bottom > top));
    readingPlaces.set(placeKey, { pinned: pinned.current, top: el.scrollTop, index, offset: kids[index] ? kids[index].getBoundingClientRect().top - top : 0 });
  };
  const restorePlace = (el: HTMLElement) => {
    const place = readingPlaces.get(placeKey);
    if (!place || place.pinned || p.focus) return;
    const anchor = el.children[place.index] as HTMLElement | undefined;
    el.scrollTop = anchor ? el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - place.offset : place.top;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
    lastScrollTop.current = el.scrollTop;
  };
  const reveal = (target: Element) => {
    const el = scroller.current;
    if (!el) return;
    target.scrollIntoView({ block: "center" });
    const viewport = el.getBoundingClientRect();
    const bottom = viewport.bottom - parseFloat(getComputedStyle(el).scrollPaddingBottom || "0");
    const message = (target.closest(".msg") ?? target).getBoundingClientRect();
    if (message.height <= bottom - viewport.top) {
      if (message.bottom > bottom) el.scrollTop += message.bottom - bottom;
      else if (message.top < viewport.top) el.scrollTop -= viewport.top - message.top;
    }
  };
  const findState = useRef({ open: findOpen, active });
  findState.current = { open: findOpen, active };
  useLayoutEffect(() => {
    const el = scroller.current;
    const chat = el?.closest<HTMLElement>(".chat");
    if (!el || !chat) return;
    let composer: HTMLElement | null = null;
    const measure = () => {
      const current = chat.querySelector<HTMLElement>(".composer");
      if (current !== composer) {
        if (composer) observer.unobserve(composer);
        composer = current;
        if (composer) observer.observe(composer);
      }
      chat.style.setProperty("--composer-h", `${composer?.getBoundingClientRect().height ?? 0}px`);
      const { open, active } = findState.current;
      if (!open && pinned.current) el.scrollTop = el.scrollHeight;
      else if (open && findMarks.current[active]) reveal(findMarks.current[active]);
      lastScrollTop.current = el.scrollTop;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => { observer.disconnect(); chat.style.removeProperty("--composer-h"); };
  }, [!!view]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !snapshot) return;
    restorePlace(el);
    placeReady.current = true;
  }, [!!snapshot]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = scroller.current;
      if (e.defaultPrevented || e.isComposing || !el?.getClientRects().length || document.querySelector(".modal-bg, .lightbox")) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f" && canOpenThreadFind(e.target as Element)) {
        e.preventDefault();
        if (!findOpen) previousFocus.current = document.activeElement as HTMLElement | null;
        setFindOpen(true);
        findInput.current?.focus(); findInput.current?.select();
      }
    };
    const escape = (e: KeyboardEvent) => {
      if (!findOpen || e.key !== "Escape" || e.defaultPrevented || e.isComposing
        || !scroller.current?.getClientRects().length || document.querySelector(".modal-bg, .lightbox, .menu")) return;
      if ((e.target as Element | null)?.closest?.(".annot-box")) return;
      e.preventDefault(); e.stopPropagation(); closeFind();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keydown", escape, true);
    };
  }, [findOpen]);
  useLayoutEffect(() => { if (findOpen) findInput.current?.focus(); }, [findOpen]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = scroller.current;
      if (!el?.getClientRects().length) return;
      if (appShortcut(e, "n")) {
        if (document.querySelector(".annot-box") || !paneHasKeys(el)) return;
        e.preventDefault(); if (!e.repeat) void newSessionAt({ bot: p.bot, like: p.sid }); return;
      }
      if (appShortcut(e, "2")) {
        if (document.querySelector(".annot-box")) return;
        e.preventDefault(); pressPane(el); return;
      }
      const direction = fastPanDirection(e);
      if (!direction || !keysInPane(el)) return;
      e.preventDefault();
      fastPan(el, direction);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const loadLocal = async () => {
    const version = ++localVersion.current;
    try {
      const local = await localInputs(`${p.bot}/${p.sid}`);
      if (version !== localVersion.current) return;
      captureScroll(); setLocals(local);
    } catch (e) { if (version === localVersion.current) setError((e as Error).message); }
  };
  const load = async () => {
    const version = ++loadVersion.current;
    void loadLocal();
    try {
      const v = await api("GET", `/sessions/${p.bot}/${p.sid}`);
      if (version !== loadVersion.current) return;
      captureScroll(); setView(v); setError(undefined); p.onReadOnly(v.readOnly, v.continuedIn);
      void reconcileLocal(`${p.bot}/${p.sid}`, v.outbound ?? []).catch((e) => setError(e.message));
    } catch (e) { if (version === loadVersion.current) { setError((e as Error).message); await unavailableLocal(`${p.bot}/${p.sid}`); void loadLocal(); } }
  };
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent).detail === `${p.bot}/${p.sid}`) void load(); };
    window.addEventListener(OUTBOUND_CHANGED, on);
    return () => { ++loadVersion.current; ++localVersion.current; window.removeEventListener(OUTBOUND_CHANGED, on); };
  }, [p.bot, p.sid]);

  useEffect(() => {
    setCompactError(undefined);
    void load();
    return subscribe(`/sessions/${p.bot}/${p.sid}/events`, (e) => {
      captureScroll();
      if (e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta") setLive((l) => ({ ...l, text: l.text + e.assistantMessageEvent.delta }));
      else if (e.type === "tool_execution_start") setLive((l) => ({ ...l, tools: [...l.tools, { name: e.toolName, args: e.args }] }));
      else if (e.type === "outbound_changed" || e.type === "incoming_changed" || e.type === "input_state") { void load(); }
      else if (e.type === "message_end" || e.type === "turn_end") { void load(); setLive({ text: "", tools: [] }); }
      else if (e.type === "compaction_error") setCompactError(e.error);
      else if (e.type === "myharness_hello") { setView((v) => (v ? { ...v, running: e.running, compacting: e.compacting ?? false } : v)); void load(); }
      else if (e.type === "agent_start" || e.type === "compaction_start") {
        setCompactError(undefined); setView((v) => (v ? { ...v, running: true, compacting: e.type === "compaction_start" || v.compacting } : v));
        if (e.type === "compaction_start") void load();
      }
      else if (e.type === "agent_settled" || e.type === "compaction_end" || e.type === "myharness_process_exit") { setView((v) => (v ? { ...v, running: e.type === "compaction_end" && !!e.running, compacting: false } : v)); setLive({ text: "", tools: [] }); setSentAt(undefined); void load(); }
      else if (e.type === "myharness_error") { if (e.notice) void load(); else setError(e.error); }
    });
  }, [p.bot, p.sid]);

  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent).detail !== p.sid) return;
      pinned.current = true;
      const el = scroller.current;
      if (el) { el.scrollTop = el.scrollHeight; lastScrollTop.current = el.scrollTop; }
      setSentAt(Date.now());
      void load();
    };
    window.addEventListener(SENT, on);
    return () => window.removeEventListener(SENT, on);
  }, [p.sid]);

  const focused = useRef<string>();
  const [focusAsk, setFocusAsk] = useState(0);
  useEffect(() => {
    const repeat = (e: Event) => {
      const r = (e as CustomEvent).detail;
      if (r.bot === p.bot && r.session === p.sid && r.msg === p.focus) { focused.current = undefined; setFocusAsk((n) => n + 1); }
    };
    window.addEventListener(REFOCUS_MESSAGE, repeat);
    return () => window.removeEventListener(REFOCUS_MESSAGE, repeat);
  }, [p.bot, p.sid, p.focus]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (p.focus && focused.current !== p.focus && el.querySelector(`[data-link="${CSS.escape(p.focus)}"]`)) return;
    if (!findOpen && pinned.current) { el.scrollTop = el.scrollHeight; lastScrollTop.current = el.scrollTop; }
  }, [view, locals, live.text, live.tools.length, sentAt, p.focus, findOpen, focusAsk]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (p.focus && focused.current !== p.focus) {
      const target = el.querySelector(`[data-link="${CSS.escape(p.focus)}"]`);
      if (target) {
        focused.current = p.focus;
        reveal(target);
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
        lastScrollTop.current = el.scrollTop;
        target.classList.add("flash");
        setTimeout(() => target.classList.remove("flash"), 1800);
        return;
      }
    }
  }, [view, live.text, live.tools.length, p.focus, focusAsk]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const marks = query ? Array.from(el.querySelectorAll<HTMLElement>("[data-thread-match]")) : [];
    findMarks.current = marks;
    setMatchCount(marks.length);
    const index = marks.length ? Math.max(0, Math.min(active, marks.length - 1)) : -1;
    if (index !== active) setActive(index);
    for (const part of el.querySelectorAll(".thread-match.active")) part.classList.remove("active");
    const target = marks[index];
    if (!target) lastFindJump.current = undefined;
    if (target) {
      const container = target.closest("[data-find-content]");
      for (const part of container?.querySelectorAll(`[data-find-offset="${target.dataset.findOffset}"]`) ?? []) part.classList.add("active");
      if (lastFindJump.current?.query !== query || lastFindJump.current.index !== index) {
        pinned.current = false;
        reveal(target);
        lastScrollTop.current = el.scrollTop;
        lastFindJump.current = { query, index };
      }
    }
  }, [query, active, view, locals, live.text, live.tools.length, p.world]);

  const stepFind = (direction: 1 | -1) => {
    const index = stepMatch(active, findMarks.current.length, direction);
    if (index === active && findMarks.current[index] && scroller.current) {
      pinned.current = false;
      reveal(findMarks.current[index]);
      lastScrollTop.current = scroller.current.scrollTop;
    }
    setActive(index);
  };

  const [pendingFork,setPendingFork] = useState(false);
  const fork = async (entry: string) => {
    if (pendingFork) return;setPendingFork(true);
    try { const out = await api("POST", `/sessions/${p.bot}/${p.sid}/fork`, { entry, position:"at" });go({v:"bot",bot:p.bot,tab:"chat",session:out.session.id});setError(undefined); }
    catch(error) { setError(`Fork failed: ${(error as Error).message}`); }
    finally { setPendingFork(false); }
  };

  if (error && !view) return <div class="empty">{error}</div>;
  if (!view) return <div class="empty">Loading…</div>;
  const ledger = view.outbound ?? [];
  const awaitingIds = new Set([...ledger, ...locals.filter((i) => !localAccepted(i, ledger)).map((i) => i.accepted ?? i)].filter((i) => !["picked_up", "handled", "queued", "cancelled"].includes(i.state)).map((i) => i.id));
  const messages = view.messages.filter((m) => !m.inputId || !awaitingIds.has(m.inputId));
  const unresolved = ledger.filter((i) => !["queued", "cancelled"].includes(i.state) && !messages.some((m) => m.inputId === i.id));
  const localOnly = locals.filter((i) => i.mode === "steer" && !localAccepted(i, ledger));
  const outbound = [...unresolved, ...localOnly];
  const retry = async (item: Outbound | LocalInput) => {
    try {
      if ("scope" in item) await retryLocal(item);
      else await retryOutbound(`${p.bot}/${p.sid}`, item);
      void load();
    } catch (e) { setError((e as Error).message); }
  };
  const dismiss = async (item: Outbound) => {
    try { await dismissOutbound(`${p.bot}/${p.sid}`, item); void load(); }
    catch (e) { setError((e as Error).message); }
  };
  const dismissIncoming = async (item: BotDelivery) => {
    try { await api("POST", `/sessions/${p.bot}/${p.sid}/incoming/${item.id}/dismiss`); void load(); }
    catch (e) { setError((e as Error).message); }
  };
  const blocks = blocksOf(messages, view.links, { bot: p.bot, sid: p.sid });
  const modelShown = replyModels(blocks);
  const deltas = replyDeltas(blocks);
  const answering = view.session.reply_to?.bot;
  const sentLinks = (steps: Step[]) => {
    const own = steps.flatMap((s) => (s.link && s.link.to.bot !== answering ? [s.link] : []));
    return own.length > 0 && <div class="msg bot bot-links">{own.map((l) => <BotLink link={l} dir="sent" world={p.world} />)}</div>;
  };
  const running = view.running || view.pending.length > 0 || outbound.some((i) => ["accepted", "dispatching"].includes(i.state));
  const lastPerson = [...view.messages].reverse().find((m) => m.role === "user");
  const startedAt = sentAt ?? (lastPerson?.timestamp ? Date.parse(lastPerson.timestamp) : Date.now());
  const mark = p.world?.bots.find((b) => b.id === p.bot)?.mark_seed ?? p.bot;
  let tail: Extract<Block, { kind: "steps" }> | undefined;
  if (running && blocks.at(-1)?.kind === "steps") tail = blocks.pop() as Extract<Block, { kind: "steps" }>;
  const liveSteps = [...(tail?.steps ?? []), ...live.tools];

  return (
    <>
    {(error || compactError) && <div class="status-line error" role="status">{error || compactError}</div>}
    {findOpen && <div class="thread-find" role="search" aria-label="Find in this thread">
      <input ref={findInput} type="search" aria-label="Find in this thread" placeholder="Find in this thread" value={query}
        onInput={(e) => { setQuery(e.currentTarget.value); setActive(-1); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
        }} />
      <span class="find-counter" aria-live="polite">{matchCount ? `${active + 1} of ${matchCount}` : "0 of 0"}</span>
      <button class="icon-btn" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!matchCount} onClick={() => stepFind(-1)}>↑</button>
      <button class="icon-btn" aria-label="Next match" title="Next match (Enter)" disabled={!matchCount} onClick={() => stepFind(1)}>↓</button>
      <button class="icon-btn" aria-label="Close find" title="Close find (Esc)" onClick={closeFind}><CloseIcon size={14} /></button>
    </div>}
    <div class="transcript" data-layout="transcript" ref={scroller}
      onScroll={captureScroll}
      onClick={(e) => {
        onCodeCopy(e as unknown as MouseEvent);
        const img = (e.target as HTMLElement).closest<HTMLImageElement>(".msg.bot .md img");
        if (img && !img.closest("a") && !window.getSelection()?.toString()) setZoom(img.src);
      }}>
      {view.session.forked_from && (
        <div class="status-line" role="status" aria-label="Forked from">Forked from <a role="link" aria-label="Original session" onClick={() => go({ v: "bot", bot: p.bot, tab: "chat", session: view.session.forked_from!.session })}>the original session</a>. Both continue independently.</div>
      )}
      {view.session.launch?.notice && <div class="msg bot"><div class="bubble error" role="status">{view.session.launch.notice}</div></div>}
      {view.messages.length === 0 && !outbound.length && !live.text && <div class="empty">A fresh context window. Nothing here yet.</div>}
      {blocks.map((b) => {
        if (b.kind === "divider") return <div class="context-divider"><FindText text={b.text} query={query} /></div>;
        if (b.kind === "compaction") return <CompactionBlock key={b.m.entry} entry={b.m.entry} text={b.m.text} query={query} />;
        if (b.kind === "steps") return <><Worked b={b} focus={p.focus} query={query} />{sentLinks(b.steps)}</>;
        if (b.kind === "person") {
          const split = splitAttached(b.m.text);
          const files = split.files, body = asTyped(split.body);
          const cmd = /^\/skill:\S+/.exec(body)?.[0];
          return (
            <div class="msg user" role="region" aria-label={`Message ${b.m.entry}`}>
              {(b.m.images?.length ?? 0) > 0 && (
                <div class="msg-images">{b.m.images!.map((_, i) => {
                  const src = `/sessions/${p.bot}/${p.sid}/images/${b.m.entry}/${i}`;
                  return <button class="thumb" title="View image" aria-label={`View image ${i + 1}`} onClick={() => setZoom(src)}><img src={src} alt="Attached image" /></button>;
                })}</div>
              )}
              {files.length > 0 && <div class="msg-files">{files.map((f) => <span class="file-chip" title={f}><FileIcon size={14} /><FindText text={baseName(f)} query={query} /></span>)}</div>}
              {body.trim() && <div class="bubble">{cmd ? <><span class="skill-cmd"><FindText text={cmd} query={query} /></span><FindText text={body.slice(cmd.length)} query={query} annotations /></> : <FindText text={body} query={query} annotations />}</div>}
              <XPostCards text={body} />
              <div class="actions"><Copy text={asTyped(b.m.text)} /><MessageTime timestamp={b.m.timestamp} /></div>
            </div>
          );
        }
        if (b.kind === "framed") {
          const body = b.m.text.replace(FRAME, "");
          if (!query && b.link && b.link.id !== p.focus && b.link.from.bot !== answering) return <div class="msg bot bot-links"><BotLink link={b.link} dir="replied" world={p.world} /></div>;
          return (
            <div class="msg bot" data-link={b.link?.id}><Framing text={b.m.text} world={p.world} query={query} />
              <ChatMarkdown text={body} query={query} />
              <div class="actions"><Copy text={body} /><MessageTime timestamp={b.m.timestamp} /></div></div>
          );
        }
        if (b.kind === "error") return <div class="msg bot"><div class="bubble error"><FindText text={b.m.error ?? ""} query={query} /></div></div>;
        return (
          <div class="msg bot" role="region" aria-label={`Message ${b.m.entry}`} data-annotate-entry={b.m.entry} data-annotate-time={messageTime(b.m.timestamp)}>
            <ChatMarkdown text={b.m.text} query={query} />
            <div class="actions">
              <Copy text={b.m.text} />
              {b.m.forkable !== false && <button class="act" title="Fork: a new session with the history up to here" aria-label="Fork" disabled={pendingFork} onClick={() => fork(b.m.entry)}><ForkIcon /></button>}
              <MessageTime timestamp={b.m.timestamp} />
              {b.m.model && modelShown.has(b.m) && <MessageModel id={b.m.model} models={models} />}
              {b.m.contextTokens && <MessageContext context={b.m.contextTokens} delta={deltas.get(b.m)} />}
            </div>
          </div>
        );
      })}
      {(view.incoming ?? []).filter((i) => i.state === "delivery_unknown" || (i.state === "pending" && i.error)).map((i) => <div class="msg bot" key={i.id} data-link={i.id}>
        <Framing text={i.text} world={p.world} query={query} />
        <div class="bubble error"><FindText text={bodyOf(i.text)} query={query} /></div>
        <InputNotice text={i.state === "delivery_unknown" ? "May already have been read." : `Bot message pending: ${i.error}`} dismiss={() => void dismissIncoming(i)} />
      </div>)}
      {outbound.map((i) => <div class={`msg user ${["accepted", "dispatching"].includes(i.state) ? "ghost" : ""}`} key={i.id}>
        {!!i.images?.length && <div class="msg-images">{(i.images as any[]).map((img) => img.data && ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(img.mimeType)
          ? <img class="thumb" src={`data:${img.mimeType};base64,${img.data}`} alt="Attached image" /> : <span class="faint">Attached image</span>)}</div>}
        {"files" in i && (i as LocalInput).files.length > 0 && <div class="msg-files">{(i as LocalInput).files.map((f) => <span class="file-chip">{f.name}</span>)}</div>}
        <div class={`bubble ${["failed", "delivery_unknown"].includes(i.state) ? "error" : ""}`}><FindText text={i.text} query={query} annotations /></div>
        <XPostCards text={i.text} />
        <InputNotice text={i.state === "accepted" ? "Sending…" : i.state === "dispatching" ? "Waiting for engine pickup / step boundary" : i.state === "handled" ? "Command handled (no conversational turn)" : i.error}
          retry={["failed", "delivery_unknown"].includes(i.state) ? () => void retry(i) : undefined}
          dismiss={["delivery_unknown", "failed"].includes(i.state) && !("scope" in i) ? () => void dismiss(i) : undefined}
          dismissTitle="Delete this notice (nothing is resent)" />
      </div>)}
      {running && liveSteps.length > 0 && <><Worked b={{ kind: "steps", steps: liveSteps }} running query={query} />{sentLinks(liveSteps)}</>}
      {live.text && <div class="msg bot"><FindMarkdown text={live.text} query={query} /></div>}
      {running && !live.text && (view.compacting
        ? <div class="msg bot thinking"><div class="row"><Mark seed={mark} size={22} /><span class="blink">Compacting…</span></div></div>
        : <Thinking mark={mark} since={startedAt} />)}
      {zoom && <Lightbox src={zoom} onClose={() => setZoom(undefined)} />}
      <AnnotationLayer scope={`${p.bot}/${p.sid}`} scroller={scroller} />
    </div>
    </>
  );
}

const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_FILE = 25 * 1024 * 1024;
const PI_IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

function readAttachment(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    r.onload = () => {
      const data = String(r.result).replace(/^data:[^,]*,/, "");
      const image = PI_IMAGES.includes(file.type);
      resolve({ id: Math.random().toString(36).slice(2), name: file.name || (image ? "pasted image" : "file"), type: file.type, data, size: file.size, url: image ? URL.createObjectURL(file) : undefined });
    };
    r.readAsDataURL(file);
  });
}

type Skill = { name: string; description: string; manual: boolean };

function Composer(p: { bot: string; name: string; sid: string }) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [running, setRunning] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [attached, setAttached] = useState(false);
  const [queue, setQueue] = useState<Outbound[]>([]);
  const [queueErrors, setQueueErrors] = useState<LocalInput[]>([]);
  const [editing, setEditing] = useState<LocalEdit>();
  const [opening, setOpening] = useState(false);
  const readingFiles = useRef(0);
  const editToken = useRef(editing?.token); editToken.current = editing?.token;
  const [hint, setHint] = useState<string>();
  const keys = useRef(new QueueKeys());
  const sending = useRef(false);
  const queueMutating = useRef(false);
  const draftRevision = useRef(0);
  const compactRequest = useRef<{ text: string; revision: number; cleared: boolean }>();
  const confirmCompact = () => {
    const request = compactRequest.current;
    if (request && !request.cleared && draftRevision.current === request.revision) {
      request.cleared = true; setText("");
    }
  };
  const [busy, setBusy] = useState(false);
  const scope = `${p.bot}/${p.sid}`;
  const notes = useAnnotations(scope).list;
  const queueVersion = useRef(0);
  const localQueueVersion = useRef(0);
  const queueSnapshot = useRef<any>();
  const localQueue = useRef<LocalInput[]>([]);
  const reconcileQueueErrors = () => setQueueErrors(localQueue.current.filter((i) => i.mode === "followUp" && ["failed", "delivery_unknown"].includes(i.state) && !localAccepted(i, queueSnapshot.current?.outbound)));
  const refreshLocal = async () => {
    const version = ++localQueueVersion.current;
    const local = await localInputs(scope);
    if (version !== localQueueVersion.current) return;
    localQueue.current = local; reconcileQueueErrors();
  };
  const refresh = async () => {
    const version = ++queueVersion.current;
    void refreshLocal().catch((e) => setErr(e.message));
    const v = await api("GET", `/sessions/${scope}`);
    if (version !== queueVersion.current) return;
    queueSnapshot.current = v;
    setRunning(v.running); setCompacting(!!v.compacting); setAttached(v.attached);
    if (v.compacting) confirmCompact();
    setQueue((v.outbound ?? []).filter((i: Outbound) => i.state === "queued"));
    reconcileQueueErrors();
    return v;
  };
  const [err, setErr] = useState<string>();
  const [zoom, setZoom] = useState<string>();
  const ta = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [skills] = useLive(() => api<Skill[]>("GET", `/bots/${p.bot}/skills`).catch(() => []), [p.bot], (e) => e.type === "files_changed");
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState<string>();
  const query = /^\/\S*$/.test(text) ? text.slice(1) : undefined;
  const matches = query === undefined || dismissed === text ? [] : (skills ?? []).filter((s) => `skill:${s.name}`.startsWith(query) || s.name.startsWith(query));
  const sel = Math.min(pick, matches.length - 1);
  const choose = (s: Skill) => { ++draftRevision.current; setText(`/skill:${s.name} `); ta.current?.focus(); };
  const draftReady = useRef(false);
  useEffect(() => {
    let mounted = true;
    void recoveryFiles({ scope, action: "read" }).then((r) => {
      if (mounted && draftRevision.current === 0 && r.draft && !r.edit) { setText(r.draft.text); setFiles(r.draft.files); }
    }).catch(() => {}).finally(() => { if (mounted) draftReady.current = true; });
    ta.current?.focus();
    return () => { mounted = false; };
  }, [scope]);
  useEffect(() => {
    if (draftReady.current) void recoveryFiles({ scope, action: "draft", item: { text, files: files.map(({ url, ...f }) => f) } }).catch(() => {   });
  }, [text, files]);
  useEffect(() => {
    let mounted = true;
    const restore = readEdit(scope).then((saved) => {
      if (mounted && saved) { setEditing(saved); setText(saved.text); setFiles(saved.files); }
      return saved;
    });
    void Promise.all([refresh(), restore]).then(async ([v, saved]) => {
      if (!mounted || !saved || !v) return;
      if (!v.outbound?.some((i: Outbound) => i.id === saved.id && i.state === "queued" && i.edit === saved.token)) {
        setText(saved.previousText); setFiles(saved.previousFiles); setEditing(undefined); await storeEdit(scope, undefined, saved.token);
      }
    }).catch((e) => setErr(e.message));
    const unsub = subscribe(`/sessions/${scope}/events`, (e) => {
      if (e.type === "compaction_start") { setCompacting(true); setRunning(true); confirmCompact(); }
      if (["myharness_hello", "agent_start", "agent_settled", "compaction_start", "compaction_end", "myharness_process_exit", "outbound_changed"].includes(e.type)) void refresh().catch((e) => setErr(e.message));
    });
    const on = (e: Event) => { if ((e as CustomEvent).detail === scope) void refresh().catch((e) => setErr(e.message)); };
    const blur = () => { keys.current.reset(); setHint(undefined); };
    window.addEventListener(OUTBOUND_CHANGED, on); window.addEventListener("blur", blur);
    return () => { mounted = false; ++queueVersion.current; ++localQueueVersion.current; keys.current.reset(); unsub(); window.removeEventListener(OUTBOUND_CHANGED, on); window.removeEventListener("blur", blur); };
  }, [scope]);
  useEffect(() => {
    if (editing && !sending.current) void storeEdit(scope, { ...editing, text, files: files.map(({ url, ...f }) => f) }).catch((e) => setErr(e.message));
  }, [editing, text, files, busy]);
  useEffect(() => { if (!hint) return; const t = setTimeout(() => setHint(undefined), 800); return () => clearTimeout(t); }, [hint]);
  useEffect(() => {
    const el = ta.current;
    if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 240)}px`; }
  }, [text]);
  useEffect(() => {
    const focus = () => {
      const a = document.activeElement as HTMLElement | null;
      if (!a || a === document.body || a === ta.current) ta.current?.focus();
    };
    const visible = () => { if (document.visibilityState === "visible") focus(); };
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "1") { e.preventDefault(); ta.current?.focus(); }
      else if (appShortcut(e, "n") && (e.target as Element | null)?.closest?.(".composer")) { e.preventDefault(); if (!e.repeat) void newSessionAt({ bot: p.bot, like: p.sid }); }
    };
    window.addEventListener("focus", focus);
    window.addEventListener("keydown", key);
    document.addEventListener("visibilitychange", visible);
    return () => { window.removeEventListener("focus", focus); window.removeEventListener("keydown", key); document.removeEventListener("visibilitychange", visible); };
  }, []);
  useEffect(() => onComposerFocus(p.bot, p.sid, () => ta.current?.focus()), [p.bot, p.sid]);

  const add = async (list: FileList | File[]) => {
    if (queueMutating.current) return;
    const target = editToken.current;
    ++readingFiles.current;
    const out: Attachment[] = [];
    for (const f of Array.from(list)) {
      const image = PI_IMAGES.includes(f.type);
      if (f.size > (image ? MAX_IMAGE : MAX_FILE)) { setErr(`${f.name} is larger than ${image ? 10 : 25} MB.`); continue; }
      try { out.push(await readAttachment(f)); } catch (e: any) { setErr(e.message); }
    }
    --readingFiles.current;
    if (target !== editToken.current) { out.forEach((f) => f.url && URL.revokeObjectURL(f.url)); return; }
    if (out.length) { ++draftRevision.current; setFiles((cur) => [...cur, ...out]); }
    ta.current?.focus();
  };
  const remove = (id: string) => { if (queueMutating.current) return; ++draftRevision.current; setFiles((cur) => { const gone = cur.find((x) => x.id === id); if (gone?.url) URL.revokeObjectURL(gone.url); return cur.filter((x) => x.id !== id); }); };

  const action = async (id: string, action: string) => {
    if (sending.current || queueMutating.current) return;
    queueMutating.current = true;
    ++draftRevision.current;
    let reservation: LocalEdit | undefined;
    let opened = false;
    try {
      if (action === "edit") {
        if (editing) { setErr("Finish or cancel the current edit first."); return; }
        if (readingFiles.current) { setErr("Wait for attachments to finish loading."); return; }
        setOpening(true);
        const original = queue.find((i) => i.id === id);
        if (!original) { setErr("already sent"); return; }
        const token = crypto.randomUUID();
        const saved: LocalEdit = { scope, id, token, previousText: text, previousFiles: files.map(({ url, ...f }) => f), text: original.text, files: [], images: original.images };
        await storeEdit(scope, saved);
        reservation = saved;
        await api("POST", `/sessions/${scope}/queue/${id}`, { action, edit: token });
        opened = true; setEditing(saved); setText(saved.text); setFiles([]); ta.current?.focus();
      } else {
        await api("POST", `/sessions/${scope}/queue/${id}`, { action, edit: editing?.id === id ? editing.token : undefined });
        if (editing?.id === id) { setText(editing.previousText); setFiles(editing.previousFiles); setEditing(undefined); await storeEdit(scope, undefined, editing.token); }
      }
      setErr(undefined); await refresh();
    } catch (e) {
      setErr((e as Error).message);
      if (reservation && !opened) {
        try {
          const v = await refresh();
          if (v?.outbound?.some((i: Outbound) => i.id === reservation!.id && i.state === "queued" && i.edit === reservation!.token)) {
            setEditing(reservation); setText(reservation.text); setFiles(reservation.files); setErr(undefined);
          } else if (v) await storeEdit(scope, undefined, reservation.token);
        } catch {   }
      } else if (editing?.id === id && ["cancel", "delete"].includes(action)) {
        try {
          const v = await refresh();
          if (v && !v.outbound?.some((i: Outbound) => i.id === id && i.state === "queued" && i.edit === editing.token)) {
            setText(editing.previousText); setFiles(editing.previousFiles); setEditing(undefined); await storeEdit(scope, undefined, editing.token);
          }
        } catch {   }
      }
    }
    finally { queueMutating.current = false; setOpening(false); }
  };
  const cancelEdit = async () => { if (editing) await action(editing.id, "cancel"); };
  const send = async (mode: DeliveryMode = "steer") => {
    const prompt = text.trim();
    if (sending.current || queueMutating.current || (!prompt && !files.length && !editing?.images?.length && (editing || !notes.length))) return;
    if (compactCommand(prompt)) {
      if (mode === "followUp" || editing) { setErr("/compact cannot be saved or promoted in a follow-up queue card. Draft kept."); return; }
      if (files.length || notes.length) { setErr("Compaction does not accept images or annotations. Draft kept."); return; }
      if (compactRequest.current) { setErr("Session is busy; compaction is already in progress. Draft kept."); return; }
      const request = { text, revision: draftRevision.current, cleared: false };
      compactRequest.current = request;
      try {
        await api("POST", `/sessions/${p.bot}/${p.sid}/say`, { text: prompt });
        confirmCompact();
        if (draftRevision.current === request.revision) setErr(undefined);
        await refresh();
      } catch (e) {
        if (request.cleared && draftRevision.current === request.revision) setText(request.text);
        const err = e as Error & { status?: number };
        setErr(err.status ? err.message : "Compaction status unknown; reload the thread before retrying");
      } finally { if (compactRequest.current === request) compactRequest.current = undefined; }
      return;
    }
    if (compacting && !editing) mode = "followUp";
    if (mode === "followUp" && !editing && !running) return;
    if (attached && mode === "steer") return;
    if (readingFiles.current) { setErr("Wait for attachments to finish loading."); return; }
    sending.current = true; setBusy(true);
    const revision = ++draftRevision.current;
    const [t, list, edit] = [text, files, editing];
    const annotated = edit ? [] : notes;
    const sent = () => annotationStore.remove(scope, annotated.map((a) => a.id));
    let attempt: LocalInput | undefined;
    try {
      const out = await sendLocal(scope, withAnnotations(prompt, annotated), list, mode, edit?.id, edit?.token, edit?.images);
      attempt = out.item;
      if (mode === "steer") { if (draftRevision.current === revision) { setText(""); setFiles([]); } sent(); window.dispatchEvent(new CustomEvent(SENT, { detail: p.sid })); }
      const response = await out.promise;
      if (!edit && mode === "followUp" && !response.accepted) { setErr(undefined); await refresh(); return; }
      if (edit) { setText(edit.previousText); setFiles(edit.previousFiles); setEditing(undefined); await storeEdit(scope, undefined, edit.token); }
      else if (mode === "followUp") { if (draftRevision.current === revision) { setText(""); setFiles([]); } sent(); }
      list.forEach((f) => f.url && URL.revokeObjectURL(f.url));
      setErr(undefined); await refresh();
    } catch (e) {
      setErr((e as Error).message);
      if (edit && attempt?.accepted) {
        setText(edit.previousText); setFiles(edit.previousFiles); setEditing(undefined);
        try { await storeEdit(scope, undefined, edit.token); } catch {   }
      } else if (edit) {
        setText(t); setFiles(list);
        if ((e as Error).message.includes("Session moved")) {
          try {
            const saved = await readEdit(scope);
            if (saved?.token === edit.token) {
              const attemptId = attempt?.id;
              const recovered = attemptId && (await localInputs(scope)).find((i) => i.id === attemptId);
              if (recovered) { saved.text = recovered.text; saved.files = recovered.files; }
              await storeEdit(scope, saved);
              setEditing(saved); setText(saved.text); setFiles(saved.files);
              if (attempt) await completeLocal(attempt.id, scope);
            }
          } catch {   }
        }
        try {
          const v = await refresh();
          if (attempt && v && !v.outbound?.some((i: Outbound) => i.id === edit.id && i.state === "queued" && i.edit === edit.token)) {
            if (attempt?.accepted && localAccepted(attempt, v.outbound)) { setErr(undefined); }
            else if (attempt) await uncertainEdit(attempt);
            setText(edit.previousText); setFiles(edit.previousFiles); setEditing(undefined); await storeEdit(scope, undefined, edit.token);
          }
        } catch {   }
      }
    }
    finally { sending.current = false; setBusy(false); }
  };
  const can = !!text.trim() || files.length > 0 || !!editing?.images?.length || (!editing && notes.length > 0);
  return (
    <div class="composer" data-layout="composer" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (e.dataTransfer?.files.length) void add(e.dataTransfer.files); }}>
      {attached && <div class="status-line">Steer disabled: terminal-attached session.</div>}
      {hint && <div class="status-line">{hint}</div>}
      {editing && <div class="status-line">Editing queued message · Enter to steer, Insert to save, Esc to cancel <button class="act" onClick={() => void cancelEdit()}>Cancel</button></div>}
      {queue.map((i, n) => <div class="queue-card" key={i.id} role="region" aria-label={`Queued message ${i.id}`}>
        <span>{n + 1}. {i.text}{i.images?.length ? ` · ${i.images.length} image(s)` : ""}{i.edit ? " · held for editing" : ""}</span>
        <button class="act" onClick={() => void action(i.id, "edit")}>Edit</button>
        <button class="act" disabled={attached || !!i.edit} onClick={() => void action(i.id, "steer")}>Steer</button>
        <button class="act" disabled={!!i.edit && editing?.id !== i.id} onClick={() => void action(i.id, "delete")}>Delete</button>
      </div>)}
      {queueErrors.map((i) => <div class="queue-card error">{i.text} · {i.error}
        <button class="act" onClick={() => void retryLocal(i).catch((e) => setErr(e.message))}>Retry</button>
      </div>)}
      {err && <div class="status-line" style={{ color: "var(--danger)" }}>{err}</div>}
      {matches.length > 0 && (
        <div class="skill-menu" role="listbox" aria-label="Skills">
          {matches.map((s, i) => (
            <button class={`skill-opt ${i === sel ? "on" : ""}`} role="option" aria-label={`/skill:${s.name}`} aria-selected={i === sel} onMouseDown={(e) => { e.preventDefault(); choose(s); }}>
              <span class="skill-cmd">/skill:{s.name}</span>
              {s.manual && <span class="skill-manual" title="Not in the bot's prompt: used only when you invoke it">manual</span>}
              <span class="faint">{s.description}</span>
            </button>
          ))}
        </div>
      )}
      <div class="box">
        {!editing && <PendingAnnotations scope={scope} />}
        {files.length > 0 && (
          <div class="attachments">
            {files.map((f, i) => (
              <div class={`attachment ${f.url ? "image" : "file"}`}>
                {f.url
                  ? <button class="thumb" title="View image" aria-label={`View image ${i + 1}`} onClick={() => setZoom(f.url)}><img src={f.url} alt={f.name} /></button>
                  : <span class="file-chip" title={f.name}><FileIcon size={14} />{f.name}</span>}
                <button class="remove" title="Remove" aria-label={`Remove ${f.name}`} onClick={() => remove(f.id)}><CloseIcon size={10} /></button>
              </div>
            ))}
          </div>
        )}
        <div class="input-row">
          <button class="attach" title="Attach files" aria-label="Attach files" onClick={() => picker.current?.click()}><PaperclipIcon size={18} /></button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { const el = e.target as HTMLInputElement; if (el.files?.length) void add(el.files); el.value = ""; }} />
          <textarea aria-label="Message" ref={ta} rows={1} value={text} placeholder={`Message ${p.name}`}
            disabled={opening || busy && !!editing}
            onInput={(e) => { ++draftRevision.current; setText((e.target as HTMLTextAreaElement).value); setPick(0); }}
            onPaste={(e) => { const fs = e.clipboardData?.files; if (fs && fs.length) { e.preventDefault(); void add(fs); } }}
            onBlur={() => { keys.current.reset(); setHint(undefined); }}
            onKeyDown={(e) => {
              const result = keys.current.key(e, queue.map((i) => i.id));
              if (result.consume) {
                e.preventDefault();
                if (result.action && result.id) { setHint(undefined); void action(result.id, result.action); }
                else setHint(result.prefix ? "Choose queued message 1–3" : undefined);
                return;
              }
              if (!e.isComposing && !e.repeat && e.key === "Escape" && editing) { e.preventDefault(); void cancelEdit(); return; }
              if (!e.isComposing && e.code === "Insert" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); if (!e.repeat) void send("followUp"); return; }
              if (matches.length && !e.isComposing) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPick((sel + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length); return; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(matches[sel]); return; }
                if (e.key === "Escape") { e.preventDefault(); setDismissed(text); return; }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!e.repeat) void send(); }
            }} />
          {running && !can
            ? <button class="round" title="Stop" aria-label="Stop" onClick={() => api("POST", `/sessions/${p.bot}/${p.sid}/abort`)}><StopIcon /></button>
            : <><button class="act" title="Queue follow-up (Insert)" onClick={() => void send("followUp")} disabled={!can || (!running && !editing)}>Queue</button><button class="round send" title={attached ? "Steer disabled for terminal-attached sessions" : "Send / Steer (Enter)"} aria-label="Send" onClick={() => void send()} disabled={!can || attached}><SendIcon /></button></>}
        </div>
      </div>
      {zoom && <Lightbox src={zoom} onClose={() => { setZoom(undefined); ta.current?.focus(); }} />}
    </div>
  );
}

export function Chat({ bot, session, msg, world }: { bot: string; session?: string; msg?: string; world?: World }) {
  const resolved = session;
  useEffect(() => {
    if (session) return;
    api("GET", `/sessions/${bot}/latest`).then((v) => {
      const r = parse(location.hash);
      if (r.v === "bot" && r.bot === bot && !r.session) location.replace(href({ v: "bot", bot, tab: r.tab, session: v.session.id }));
    }, () => {});
  }, [bot, session]);
  useEffect(() => {
    const moved = (event: Event) => {
      const { from, to } = (event as CustomEvent).detail;
      if (from === `${bot}/${resolved}`) go({ v: "bot", bot, tab: "chat", session: to.split("/")[1] });
    };
    window.addEventListener(CONTINUED, moved);
    return () => window.removeEventListener(CONTINUED, moved);
  }, [bot, resolved]);
  const name = world?.bots.find((b) => b.id === bot)?.name ?? bot;
  const [readOnly, setReadOnly] = useState<{ why: string; next?: string }>();
  useEffect(() => setReadOnly(undefined), [resolved]);
  return (
    <div class="chat" role="region" aria-label={resolved ? `Conversation ${bot}/${resolved}` : undefined}>
        {resolved ? (
          <>
            <Transcript key={resolved} bot={bot} sid={resolved} focus={msg} world={world} onReadOnly={(why, next) => setReadOnly(why ? { why, next } : undefined)} />
            {readOnly
              ? <div class="readonly-bar"><span style={{ flex: 1 }}>{readOnly.why}</span>{readOnly.next
                ? <button class="btn small primary" onClick={() => { const r = parse(location.hash); go({ v: "bot", bot, tab: r.v === "bot" ? r.tab : "chat", session: readOnly.next }); }}>Open continuation</button>
                : <button class="btn small primary" onClick={() => void newSession(bot)}>New session</button>}</div>
              : <Composer key={`${bot}/${resolved}`} bot={bot} name={name} sid={resolved} />}
          </>
        ) : <div class="empty">Choose a session.</div>}
    </div>
  );
}
