import { existsSync, lstatSync, readdirSync, readFileSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { join, relative, dirname, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { layout } from "./home.ts";

type Address = { from: string; to: string };
function sessionId(id: string) { if (!/^[-a-zA-Z0-9_]+$/.test(id)) throw new Error("Invalid attachment session scope"); return id; }
function rebound(text: string, addresses: Address[]): string {
  for (const { from, to } of addresses.sort((a,b)=>b.from.length-a.from.length)) text = text.replaceAll(from,to).replaceAll(JSON.stringify(from).slice(1,-1),JSON.stringify(to).slice(1,-1));
  return text;
}
function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  if (lstatSync(dir).isSymbolicLink()) throw new Error("Attachment storage cannot follow symlinks");
  return readdirSync(dir).flatMap(name => {
    const path=join(dir,name),stat=lstatSync(path);
    if(stat.isSymbolicLink()) return [];
    return stat.isDirectory()?files(path):stat.isFile()?[path]:[];
  });
}
export function migrateAttachmentTexts(home: string, bot: string, from: string, to: string, texts: string[]): string[] {
  const root=join(layout(home).sessions(bot),"attachments"),source=join(root,sessionId(from)),target=join(root,sessionId(to));
  let canonical=texts.slice();
  for(const path of files(source).sort((a,b)=>b.length-a.length)) {
    const escaped=JSON.stringify(path).slice(1,-1);
    if(!canonical.some(text=>text.includes(path)||text.includes(escaped))) continue;
    const rel=relative(source,path),namespace=rel.includes(sep)?rel:join(from,rel);
    const destination=join(target,namespace);
    mkdirSync(dirname(destination),{recursive:true});
    const tmp=destination+"."+randomUUID()+".tmp";
    try {writeFileSync(tmp,readFileSync(path),{mode:0o600});renameSync(tmp,destination);}
    finally {if(existsSync(tmp))unlinkSync(tmp);}
    canonical=canonical.map(text=>rebound(text,[{from:path,to:destination}]));
  }
  return canonical;
}
export function canonicalAttachmentText(home: string, bot: string, sid: string, ancestors: string[], text: string): string {
  const root=join(layout(home).sessions(bot),"attachments"),target=join(root,sessionId(sid));
  const addresses: Address[]=[];
  for(const path of files(target)) {
    const rel=relative(target,path),parts=rel.split(sep);
    for(const ancestor of ancestors.map(sessionId)) {
      addresses.push({from:join(root,ancestor,rel),to:path});
      if(parts[0]===ancestor)addresses.push({from:join(root,ancestor,...parts.slice(1)),to:path});
    }
  }
  return rebound(text,addresses);
}
export function hasRetiredAttachmentAddress(home: string, bot: string, ancestors: string[], text: string): boolean {
  return ancestors.map(sessionId).some(id=>{
    const prefix=join(layout(home).sessions(bot),"attachments",id)+sep;
    return text.includes(prefix)||text.includes(JSON.stringify(prefix).slice(1,-1));
  });
}
