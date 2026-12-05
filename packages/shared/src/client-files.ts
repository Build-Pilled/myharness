import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, rmdirSync, lstatSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { canonicalAttachmentText, migrateAttachmentTexts } from "./attachment-storage.ts";
import type { Outbound } from "./outbound.ts";
import { latestContinuation } from "./continuation.ts";
import { layout } from "./home.ts";
export type ClientFileRequest = { scope: string; action: "read" | "put" | "remove" | "edit" | "draft" | "delete"; item?: any; id?: string; token?: string };
type Recovery = { inputs: any[]; edit?: any; draft?: { text: string; files: any[] } };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export class ClientFiles {
  private dir: string;
  private home: string;
  constructor(home: string) { this.home = home; this.dir = join(layout(home).log, "app-outbox"); }
  private scope(scope: string) {
    if (!/^[-a-zA-Z0-9_]+\/[-a-zA-Z0-9_]+$/.test(scope) || scope.length > 200) throw new Error("Invalid app recovery scope");
    return scope;
  }
  private path(scope: string) { return join(this.dir, encodeURIComponent(this.scope(scope)) + ".json"); }
  private read(scope: string): Recovery {
    const path = this.path(scope);
    try {
      if (lstatSync(path).isSymbolicLink()) throw new Error("Recovery files cannot be symlinks");
      const value = JSON.parse(readFileSync(path, "utf8"));
      if (!Array.isArray(value.inputs)) throw new Error("Invalid app recovery file");
      return value;
    } catch (e: any) { if (e.code === "ENOENT") return { inputs: [] }; throw e; }
  }
  private write(scope: string, value: Recovery) {
    const tmp = this.path(scope) + "." + randomUUID() + ".tmp";
    try { writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 }); renameSync(tmp, this.path(scope)); }
    finally { try { unlinkSync(tmp); } catch (e: any) { if (e.code !== "ENOENT") throw e; } }
  }
  private mutex() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (lstatSync(this.dir).isSymbolicLink()) throw new Error("App recovery directory cannot be a symlink");
    return { lock: join(this.dir, ".lock"), owner: `${process.pid}-${randomUUID()}` };
  }
  private acquire(lock: string, owner: string) {
    try { mkdirSync(lock, { mode: 0o700 }); writeFileSync(join(lock, owner), "", { mode: 0o600 }); return true; }
    catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (lstatSync(lock).isSymbolicLink() || !lstatSync(lock).isDirectory()) throw new Error("Invalid recovery mutex");
        const names = readdirSync(lock);
        if (!names.length && Date.now() - statSync(lock).mtimeMs > 30000) rmdirSync(lock);
        else if (names.length === 1) {
          try { process.kill(Number(names[0].split("-")[0]), 0); }
          catch (dead: any) { if (dead.code === "ESRCH") { unlinkSync(join(lock, names[0])); rmdirSync(lock); } }
        }
      } catch (race: any) { if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(race.code)) throw race; }
      return false;
    }
  }
  private release(lock: string, owner: string) { unlinkSync(join(lock, owner)); rmdirSync(lock); }
  private async locked<T>(fn: () => T): Promise<T> {
    const { lock, owner } = this.mutex();
    for (let n = 0; !this.acquire(lock, owner); n++) {
      if (n > 600) throw new Error("App recovery file is busy. Retry manually.");
      await new Promise((r) => setTimeout(r, 5));
    }
    try { return fn(); } finally { this.release(lock, owner); }
  }
  private lockedSync<T>(fn: () => T): T {
    const { lock, owner } = this.mutex(), sleeper = new Int32Array(new SharedArrayBuffer(4));
    for (let n = 0; !this.acquire(lock, owner); n++) {
      if (n > 600) throw new Error("App recovery file is busy. Retry manually.");
      Atomics.wait(sleeper, 0, 0, 5);
    }
    try { return fn(); } finally { this.release(lock, owner); }
  }
  private states() {
    return new Map<string, Recovery>(readdirSync(this.dir).filter(n=>n.endsWith(".json")).map(name=>{
      const scope=decodeURIComponent(name.slice(0,-5)); return [scope,this.read(scope)];
    }));
  }
  migrateQueued(bot: string, from: string, to: string, items: Outbound[], publish: (items: Outbound[]) => void) {
    this.lockedSync(() => {
      const states=this.states(),ids=new Set(items.map(i=>i.id)),texts=items.map(i=>i.text);
      const fields: Array<{item:any;field:string}>=[];
      for(const [scope,state] of states) for(const item of [...state.inputs,...(state.edit?[state.edit]:[])]) {
        const id=item.queueId??item.id;
        if(!ids.has(id)||this.target(item.scope??scope,id)!==`${bot}/${from}`)continue;
        for(const field of ["text","previousText"]) if(typeof item[field]==="string"){fields.push({item,field});texts.push(item[field]);}
        if(item.accepted?.text){fields.push({item:item.accepted,field:"text"});texts.push(item.accepted.text);}
        item.scope=`${bot}/${to}`;
      }
      const canonical=migrateAttachmentTexts(this.home,bot,from,to,texts);
      fields.forEach(({item,field},n)=>{item[field]=canonical[items.length+n];});
      for(const [scope,state] of states)this.write(scope,state);
      publish(items.map((item,n)=>({...item,text:canonical[n]})));
    });
  }
  private target(scope: string, id?: string, seen = new Set<string>()): string {
    this.scope(scope);
    if (seen.has(scope)) throw new Error("Recovery continuation cycle");
    seen.add(scope);
    const [bot, sid] = scope.split("/");
    const dir = layout(this.home).sessions(bot);
    const metadata = (id: string) => {
      this.scope(`${bot}/${id}`);
      try { return JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")); }
      catch (e: any) { if (e.code === "ENOENT") return undefined; throw e; }
    };
    const latest = () => {
      try {
        return latestContinuation(sid, metadata, () => readdirSync(dir)
          .filter((name) => /^[^.]+\.json$/.test(name) && name !== "index.json")
          .map((name) => metadata(name.slice(0, -5)))
          .filter((m) => m && typeof m.id === "string" && typeof m.created === "string")
          .sort((a, b) => Date.parse(b.last_turn ?? b.created) - Date.parse(a.last_turn ?? a.created)))?.id;
      } catch (e: any) { if (e.code === "ENOENT") return undefined; throw e; }
    };
    try {
      const ledger = JSON.parse(readFileSync(join(dir, `${sid}.outbound.json`), "utf8"));
      const item = ledger.items?.find((i: any) => i.id === id);
      if (item?.movedTo) return this.target(`${bot}/${latest() ?? item.movedTo}`, id, seen);
      if (item) return scope;
    } catch (e: any) { if (e.code !== "ENOENT") throw e; }
    const meta = metadata(sid), next = meta?.continued_as && latest();
    return next ? this.target(`${bot}/${next}`, id, seen) : scope;
  }

  private rebound(scope: string, item: any) {
    const [bot,sid]=scope.split("/");
    let ancestors:string[]=[];
    try { ancestors=JSON.parse(readFileSync(join(layout(this.home).sessions(bot),`${sid}.json`),"utf8")).continues??[]; }
    catch(e:any){if(e.code!=="ENOENT")throw e;}
    const fields=["text",...(typeof item.previousText==="string"?["previousText"]:[])];
    let texts=fields.map(field=>item[field]); if(item.accepted)texts.push(item.accepted.text);
    for(const ancestor of ancestors)texts=migrateAttachmentTexts(this.home,bot,ancestor,sid,texts);
    texts=texts.map(text=>canonicalAttachmentText(this.home,bot,sid,ancestors,text));
    const result={...item,scope};fields.forEach((field,n)=>{result[field]=texts[n];});
    if(item.accepted)result.accepted={...item.accepted,text:texts[fields.length]};
    return result;
  }

  async request(req: ClientFileRequest): Promise<Recovery> {
    this.scope(req.scope);
    if (!["read", "put", "remove", "edit", "draft", "delete"].includes(req.action)) throw new Error("Invalid recovery action");
    return this.locked(() => {
      const states = this.states();
      const effective = (scope: string, item: any) => this.target(item?.scope ?? scope, item?.queueId ?? item?.id);
      let own = states.get(req.scope) ?? { inputs: [] };
      const inputs = [...states].flatMap(([s, state]) => state.inputs.filter((i) => effective(s, i) === req.scope).map((i) => this.rebound(req.scope, i)));
      const editOwner = [...states].find(([s, state]) => state.edit && effective(s, state.edit) === req.scope);
      if (req.action === "put") {
        if (!req.item || req.item.scope !== req.scope || !uuid.test(req.item.id) || typeof req.item.text !== "string" || !Array.isArray(req.item.files)) throw new Error("Invalid recovery input");
        const found = [...states].find(([, state]) => state.inputs.some((i) => i.id === req.item.id));
        if (found && effective(found[0], req.item) !== req.scope) throw new Error("Recovery ID belongs to another scope");
        req.item = this.rebound(req.scope, req.item);
        if (found) { own = found[1]; own.inputs = own.inputs.map((i) => i.id === req.item.id ? req.item : i); this.write(found[0], own); }
        else { own.inputs.push(req.item); this.write(req.scope, own); }
      } else if (req.action === "remove") {
        if (!req.id || !uuid.test(req.id)) throw new Error("Invalid recovery ID");
        for (const [s, state] of states) if (state.inputs.some((i) => i.id === req.id && effective(s, i) === req.scope)) { state.inputs = state.inputs.filter((i) => i.id !== req.id); this.write(s, state); }
      } else if (req.action === "edit") {
        if (req.item && (req.item.scope !== req.scope || typeof req.item.token !== "string" || !uuid.test(req.item.id))) throw new Error("Invalid edit recovery");
        if (req.item && editOwner && editOwner[1].edit.token !== req.item.token) throw new Error("Another window owns this edit. Finish or cancel it there first.");
        const [s, state] = editOwner ?? [req.scope, own];
        if (req.item) state.edit = this.rebound(req.scope, req.item);
        else if (state.edit?.token === req.token) delete state.edit;
        this.write(s, state);
      } else if (req.action === "delete") {
        for (const [s, state] of states) {
          state.inputs = state.inputs.map((i) => this.rebound(effective(s, i), i)).filter((i) => i.scope !== req.scope);
          if (state.edit) { state.edit = this.rebound(effective(s, state.edit), state.edit); if (state.edit.scope === req.scope) delete state.edit; }
          if (s === req.scope) delete state.draft;
          this.write(s, state);
        }
      } else if (req.action === "draft") {
        if (typeof req.item?.text !== "string" || !Array.isArray(req.item.files)) throw new Error("Invalid draft");
        own.draft = req.item; this.write(req.scope, own);
      }
      return req.action === "read" ? { inputs, edit: editOwner ? this.rebound(req.scope, editOwner[1].edit) : undefined, draft: own.draft } : { inputs: req.action === "put" ? [req.item] : [] };
    });
  }
}
