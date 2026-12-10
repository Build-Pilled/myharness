import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { modelName, type Model } from "./models.tsx";
import type { World } from "./sidebar.tsx";
import { DownloadIcon } from "./ui.tsx";
import { archiveFilename, archiveMessages, archiveStylesheet, conversationHTML, downloadArchive } from "./conversation-export.ts";
import type { Msg } from "../../shared/src/display-text.ts";
import type { Session } from "./sessions.tsx";

export function SaveConversation({ bot, name, session, world }: { bot: string; name: string; session?: string; world?: World }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const save = async () => {
    if (!session || busy) return;
    setBusy(true); setNotice(undefined);
    try {
      const view = await api<{ session: Session; messages: Msg[] }>("GET", `/sessions/${bot}/${session}`);
      const embedResource = async (url: string, image: boolean): Promise<string> => {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`Could not read a conversation ${image ? "image" : "font"}`);
        const blob = await response.blob();
        if (image && !/^image\/[a-z0-9.+-]+(?:;|$)/i.test(blob.type)) throw new Error("Unsupported conversation image type");
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader(); reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("Could not embed a conversation image")); reader.readAsDataURL(blob);
        });
        if (image) await new Promise<void>((resolve, reject) => {
          const preview = new Image();
          preview.onload = () => resolve(); preview.onerror = () => reject(new Error("Unreadable conversation image"));
          preview.src = data;
        });
        return data;
      };
      const embedImage = (url: string) => embedResource(url, true);
      const styleURL = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href$="styles.css"]')?.href;
      if (!styleURL) throw new Error("Could not locate conversation styles");
      const styleResponse = await fetch(styleURL, { signal: AbortSignal.timeout(15000) });
      if (!styleResponse.ok) throw new Error("Could not read conversation styles");
      const stylesheet = await archiveStylesheet(await styleResponse.text(), (url) => embedResource(new URL(url, styleURL).href, false));
      const models = await api<Model[]>("GET", "/models").catch(() => undefined);
      const messages = await archiveMessages(view.messages, (m, i) => embedImage(`/sessions/${encodeURIComponent(bot)}/${encodeURIComponent(session)}/images/${encodeURIComponent(m.entry)}/${i}`), embedImage, { modelName: (id) => modelName(id, models), nameOf: (id) => world?.bots.find((b) => b.id === id)?.name });
      const missing = messages.reduce((n, m) => n + m.images.filter((src) => src === null).length + (m.missingInlineImages ?? 0), 0);
      const warning = missing ? ` (${missing} image${missing === 1 ? "" : "s"} not included)` : "";
      const date = new Date().toISOString();
      const filename = archiveFilename(name, view.session.title, date);
      const html = conversationHTML({ title: view.session.title, bot: name, date, filename, messages }, stylesheet);
      const native = (window as any).myharness;
      if (native?.saveConversation) { await native.saveConversation(filename, html); setNotice(`Saved to Downloads${warning}`); }
      else { downloadArchive(html, filename); setNotice(`Download started${warning}`); }
    } catch (e) { setNotice(`Save failed: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setBusy(false); }
  };
  return <>
    {notice && <span class="hint" role="status">{notice}</span>}
    <button class="icon-btn hdr" aria-label="Save" title="Save" aria-busy={busy} disabled={!session || busy} onClick={() => void save()}><DownloadIcon /></button>
  </>;
}
