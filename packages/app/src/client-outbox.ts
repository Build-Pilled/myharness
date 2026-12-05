import { api } from "./api.ts";
import type { ClientFileRequest } from "../../shared/src/client-files.ts";
import type { DeliveryMode, Outbound } from "../../shared/src/outbound.ts";
export type Attachment = { id: string; name: string; type: string; data: string; url?: string; size: number };
export type LocalInput = Outbound & { scope: string; files: Attachment[]; queueId?: string; edit?: string; accepted?: Outbound; uncertain?: boolean; retryOf?: string };
export type LocalEdit = { scope: string; id: string; token: string; previousText: string; previousFiles: Attachment[]; text: string; files: Attachment[]; images?: unknown[] };
export const OUTBOUND_CHANGED = "myharness:outbound";
export const CONTINUED = "myharness:input-continued";
const inFlight = new Map<string, LocalInput>();
const cache = new Map<string, LocalInput>();
export async function recoveryFiles(request: ClientFileRequest): Promise<{ inputs: LocalInput[]; edit?: LocalEdit; draft?: { text: string; files: Attachment[] } }> {
  const native = (window as any).myharness?.clientFiles;
  return native ? native(request) : api("POST", "/app-outbox", request);
}
function notify(scope: string) { window.dispatchEvent(new CustomEvent(OUTBOUND_CHANGED, { detail: scope })); }
async function write(item: LocalInput) {
  const stored = await recoveryFiles({ scope: item.scope, action: "put", item });
  cache.set(item.id, stored.inputs[0] ?? item);
}
export async function completeLocal(id: string, scope: string) {
  await recoveryFiles({ scope, action: "remove", id }); cache.delete(id); inFlight.delete(id); notify(scope);
}
export async function localInputs(scope: string): Promise<LocalInput[]> {
  try { for (const i of (await recoveryFiles({ scope, action: "read" })).inputs) cache.set(i.id, i); }
  catch {   }
  return [...cache.values()].filter((i) => i.scope === scope).map((i) => inFlight.get(i.id) ?? i);
}
export async function sendLocal(scope: string, text: string, files: Attachment[], mode: DeliveryMode, queueId?: string, edit?: string, images?: unknown[]) {
  const id = crypto.randomUUID();
  const stored: LocalInput = { scope, id, text, images, files: files.map(({ url, ...f }) => f), mode, queueId, edit, at: new Date().toISOString(), state: "failed", error: "Send interrupted before acceptance. Retry manually." };
  try { await write(stored); }
  catch (e) { throw new Error(`Cannot persist this input; draft and attachments kept. ${(e as Error).message}`); }
  const item: LocalInput = { ...stored, state: mode === "followUp" && !queueId ? "queued" : "accepted", error: undefined };
  inFlight.set(id, item); notify(scope);
  return { item, promise: submit(item) };
}
async function acceptLocal(item: LocalInput, out: { item: Outbound; session?: string }) {
  const from = item.scope, scope = out.session ? `${from.split("/")[0]}/${out.session}` : from;
  Object.assign(item, { scope, accepted: out.item, state: out.item.state, error: out.item.error });
  cache.set(item.id, item);
  await write(item);
  if (scope !== from) window.dispatchEvent(new CustomEvent(CONTINUED, { detail: { from, to: scope } }));
  notify(scope);
}
export async function dismissOutbound(scope: string, known: Outbound) {
  await api("POST", `/sessions/${scope}/outbound/${known.id}/dismiss`, {});
}
export async function retryOutbound(scope: string, known: Outbound) {
  if (known.state === "delivery_unknown" && !window.confirm("This input may already have been picked up. Retry can duplicate actions. Send again?")) return;
  const item: LocalInput = { scope, id: crypto.randomUUID(), text: known.text, images: known.images, files: [], mode: "steer", at: new Date().toISOString(), state: "failed", retryOf: known.id, error: "Retry interrupted before acceptance. Check delivery and retry manually." };
  await write(item);
  return submitRetry(item, known);
}
async function submitRetry(item: LocalInput, known: Outbound) {
  inFlight.set(item.id, { ...item, state: "accepted", error: undefined }); notify(item.scope);
  try {
    const out = await api("POST", `/sessions/${item.scope}/outbound/${item.retryOf}/retry`, { id: item.id, confirmed: known.state === "delivery_unknown" });
    await acceptLocal(item, out);
    return out;
  } catch (e) {
    Object.assign(item, { state: "delivery_unknown", uncertain: true, error: `Retry acceptance unconfirmed: ${(e as Error).message}. Check delivery before manual Retry.` });
    cache.set(item.id, item);
    try { await write(item); } catch {   }
    throw e;
  } finally { inFlight.delete(item.id); notify(item.scope); }
}
async function submit(item: LocalInput) {
  const path = `/sessions/${item.scope}`;
  try {
    const images = item.files.filter((f) => ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(f.type)).map((f) => ({ type: "image", data: f.data, mimeType: f.type }));
    const paths: string[] = [];
    for (const f of item.files.filter((f) => !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(f.type))) paths.push((await api<{ path: string }>("POST", `${path}/attachments`, { name: f.name, data: f.data })).path);
    const text = paths.length ? `${item.text.trimEnd()}${item.text.trim() ? "\n\n" : ""}Attached files:\n${paths.map((p) => `- ${p}`).join("\n")}` : item.text;
    const payload = { text, images: [...(item.images ?? []), ...images], edit: item.edit };
    const out = item.queueId
      ? await api("POST", `${path}/queue/${item.queueId}`, { ...payload, action: item.mode === "followUp" ? "save" : "steer" })
      : await api("POST", `${path}/say`, { ...payload, id: item.id, mode: item.mode });
    if (out.item) {
      await acceptLocal(item, out);
    } else if (item.state !== "failed") await completeLocal(item.id, out.session ? `${item.scope.split("/")[0]}/${out.session}` : item.scope);
    inFlight.delete(item.id); notify(item.scope);
    return { ...out, accepted: !!out.item };
  } catch (e) {
    const failed: LocalInput = { ...item, state: "failed", error: (e as Error).message };
    const accepted = cache.get(item.id)?.accepted;
    if (accepted) failed.accepted = accepted;
    cache.set(item.id, failed); inFlight.delete(item.id);
    try { await write(failed); } finally { notify(item.scope); }
    throw e;
  }
}
export function localAccepted(item: LocalInput, outbound: Outbound[] = []) {
  return outbound.some((i) => i.id === item.id || (!!item.accepted && i.id === item.accepted.id));
}
export async function reconcileLocal(scope: string, outbound: Outbound[]) {
  for (const item of await localInputs(scope)) {
    const authoritative = outbound.find((i) => i.id === item.id || (item.accepted && i.id === item.accepted.id));
    if (authoritative && ["picked_up", "handled", "cancelled"].includes(authoritative.state)) await completeLocal(item.id, scope);
  }
}
export async function unavailableLocal(scope: string) {
  for (const item of await localInputs(scope)) if (item.accepted && ["accepted", "dispatching"].includes(item.state) && !inFlight.has(item.id)) {
    const unknown = { ...item, state: "delivery_unknown" as const, uncertain: true, error: "Pickup cannot be confirmed while disconnected. Retry manually; it may already have been sent." };
    cache.set(item.id, unknown);
    try { await write(unknown); } catch {   }
  }
}
export async function uncertainEdit(item: LocalInput) {
  const known = item.accepted ?? cache.get(item.id)?.accepted;
  if (known) { await acceptLocal(item, { item: known }); return; }
  const failed: LocalInput = { ...item, state: "delivery_unknown", uncertain: true, error: "Queue reservation ended. This edit may already have been sent. Retry manually; it can duplicate actions." };
  await write(failed); notify(item.scope);
}
export async function retryLocal(item: LocalInput) {
  let scope = item.scope;
  let view = await api("GET", `/sessions/${scope}`);
  const seen = new Set<string>();
  while (view.continuedIn && !localAccepted(item, view.outbound?.filter((i: Outbound) => !i.movedTo)) && !seen.has(scope)) { seen.add(scope); scope = `${scope.split("/")[0]}/${view.continuedIn}`; view = await api("GET", `/sessions/${scope}`); }
  if (localAccepted(item, view.outbound)) {
    const known = view.outbound.find((i: Outbound) => i.id === item.id || i.id === item.accepted?.id);
    if (["failed", "delivery_unknown"].includes(known.state)) {
      const out = await retryOutbound(scope, known);
      if (!out) return;
      await completeLocal(item.id, item.scope);
    } else if (["picked_up", "handled", "cancelled"].includes(known.state)) await completeLocal(item.id, item.scope);
    else await acceptLocal(item, { item: known, session: scope.split("/")[1] });
    return;
  }
  if ((item.uncertain || item.state === "delivery_unknown") && !window.confirm("This input may already have been picked up. Retry can duplicate actions. Send again?")) return;
  if (item.retryOf) {
    const original = view.outbound?.find((i: Outbound) => i.id === item.retryOf);
    if (!original || !["failed", "delivery_unknown"].includes(original.state)) throw new Error("Original attempt is no longer retryable. Check its authoritative delivery state.");
    if (original.state === "delivery_unknown" && !item.uncertain && !window.confirm("The original may already have been picked up. Retry can duplicate actions. Send again?")) return;
    item.scope = scope; await write(item); await submitRetry(item, original); return;
  }
  if (item.queueId) {
    const original = view.outbound?.find((i: Outbound) => i.id === item.queueId);
    if (!original || original.state !== "queued" || original.edit !== item.edit) item = { ...item, queueId: undefined, edit: undefined, mode: "steer" };
  }
  item = { ...item, scope }; await write(item);
  inFlight.set(item.id, { ...item, state: "accepted", error: undefined }); notify(scope);
  await submit(item);
}
export async function storeEdit(scope: string, item?: LocalEdit, token?: string) { await recoveryFiles({ scope, action: "edit", item, token }); }
export async function readEdit(scope: string) { return (await recoveryFiles({ scope, action: "read" })).edit; }
