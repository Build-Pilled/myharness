import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ClientFiles } from "../packages/shared/src/client-files.ts";
import { Outbox } from "../packages/daemon/src/outbound.ts";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { addBot } from "./support/fixture.ts";

function fixture() { const home = mkdtempSync(join(tmpdir(), "myharness-files-")); return { home, store: new ClientFiles(home), scope: `bot/${randomUUID()}` }; }
const input = (scope: string) => ({ scope, id: randomUUID(), text: "offline payload", mode: "steer", state: "failed", files: [{ name: "bytes.txt", data: "Ynl0ZXM=", type: "text/plain", size: 5, id: randomUUID() }] });

test("app recovery is editor-readable files with attachment bytes; survives a new store without daemon or database", async () => {
  const { home, store, scope } = fixture(); const item = input(scope);
  await store.request({ scope, action: "put", item });
  const files = readdirSync(join(home, "log", "app-outbox")).filter(n=>n.endsWith(".json")); assert.equal(files.length, 1);
  const raw = readFileSync(join(home, "log", "app-outbox", files[0]), "utf8"); assert.match(raw,/Ynl0ZXM=/);
  assert.deepEqual((await new ClientFiles(home).request({ scope, action: "read" })).inputs, [item]);
  await assert.rejects(store.request({ scope: "bot/../../escape", action: "read" }), /Invalid app recovery scope/);
  await store.request({ scope, action: "remove", id: item.id }); assert.equal((await store.request({ scope, action: "read" })).inputs.length, 0);
});

test("file edit reservation has cross-process atomic owner checks and owner-conditioned cleanup", async () => {
  const { home, store, scope } = fixture(); const id = randomUUID();
  const module = new URL("../packages/shared/src/client-files.ts", import.meta.url).href;
  const attempt = (token: string) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", `import {ClientFiles} from ${JSON.stringify(module)}; try { await new ClientFiles(${JSON.stringify(home)}).request({scope:${JSON.stringify(scope)},action:'edit',item:{scope:${JSON.stringify(scope)},id:${JSON.stringify(id)},token:${JSON.stringify(token)},previousText:'original draft',previousFiles:[],text:'edited',files:[]}}); console.log('won'); } catch(e) {console.log('refused');}`]);
  const a = randomUUID(), b = randomUUID(); const outcomes = await Promise.all([attempt(a), attempt(b)]);
  assert.deepEqual(outcomes.map(v=>v.stdout.trim()).sort(), ["refused", "won"]);
  const saved = (await store.request({ scope, action: "read" })).edit; assert.ok(saved);
  await store.request({ scope, action: "edit", token: saved.token === a ? b : a });
  assert.equal((await store.request({ scope, action: "read" })).edit?.token, saved.token);
  await store.request({ scope, action: "edit", token: saved.token });
  assert.equal((await store.request({ scope, action: "read" })).edit, undefined);
  const lock = join(home,"log","app-outbox",".lock"); mkdirSync(lock); writeFileSync(join(lock,`99999999-${randomUUID()}`), "");
  assert.equal((await store.request({ scope, action: "read" })).edit, undefined, "dead mutex owner cannot strand reload recovery");
});

test("continuation moves undispatched IDs/order/holds and their file backups, not ambiguous receipts", async () => {
  const { home, store } = fixture(); const sessions = new SessionStore(home,"bot");
  addBot(home, { id: "bot" }); const source = sessions.create({ title: "continuation", origin: "person", engine: "pi" });
  const box = new Outbox(home,()=>{}); const old = input(`bot/${source.id}`);
  box.accept("bot",source.id,{id:old.id,text:old.text,mode:"steer"},false); box.claim("bot",source.id,false); box.state("bot",source.id,old.id,"delivery_unknown","manual Retry");
  await store.request({scope:old.scope,action:"put",item:old});
  const attachment = join(sessions.dir,"attachments",source.id,"kept.txt"); mkdirSync(join(sessions.dir,"attachments",source.id),{recursive:true}); writeFileSync(attachment,"attachment survives source deletion"); writeFileSync(join(sessions.dir,"attachments",source.id,"kept"),"wrong prefix file"); writeFileSync(join(sessions.dir,"attachments",source.id,"unused.txt"),"must not copy");
  const q = [`one\n\nAttached files:\n- ${attachment}`,"two"].map(text=>box.accept("bot",source.id,{id:randomUUID(),text,mode:"followUp"},true)!);
  const accepted = box.accept("bot",source.id,{id:randomUUID(),text:"not dispatched",mode:"steer"},false)!;
  box.queueAction("bot",source.id,q[0].id,"edit","held"); box.pause("bot",source.id);
  await store.request({scope:old.scope,action:"edit",item:{scope:old.scope,id:q[0].id,token:"held",previousText:`previous draft\n- ${attachment}`,previousFiles:[],text:`person edited\nedit survives\n- ${attachment}\n- ${join(sessions.dir,"attachments",source.id,"kept")}`,files:[]}});
  const next = sessions.continueAs(source); box.migrate("bot",source.id,next.id); box.migrate("bot",source.id,next.id);
  const target = box.read("bot",next.id); assert.deepEqual(target.items.map(i=>i.id),[q[0].id,q[1].id,accepted.id]);
  const rebound = target.items[0].text.split("- ").at(-1)!;
  assert.ok(!("attachmentBindings" in target.items[0]));
  assert.ok(!readdirSync(join(sessions.dir,"attachments",next.id,source.id)).includes("unused.txt"));
  assert.notEqual(rebound,attachment); assert.equal(readFileSync(rebound,"utf8"),"attachment survives source deletion");
  assert.equal(target.active,false); assert.equal(target.items[0].edit,"held");
  assert.equal(box.read("bot",source.id).items.find(i=>i.id===old.id)?.state,"delivery_unknown");
  assert.ok(!target.items.some(i=>i.id===old.id));
  const moved = await store.request({scope:`bot/${next.id}`,action:"read"}); assert.equal(moved.edit?.id,q[0].id); assert.ok(moved.edit?.text.includes("person edited")); assert.ok(moved.edit?.text.includes(rebound)); assert.ok(!moved.edit?.text.includes(attachment)); assert.deepEqual(moved.edit?.files,[]); assert.ok(moved.edit?.previousText.includes(rebound));
  const editedOnlyPath=moved.edit!.text.split("- ").at(-1)!; assert.equal(readFileSync(editedOnlyPath,"utf8"),"wrong prefix file","held-only dependency not present in daemon original is preserved");
  assert.equal((await store.request({scope:old.scope,action:"read"})).inputs[0].id,old.id);
  await store.request({scope:old.scope,action:"delete"}); sessions.delete(source.id);
  assert.equal(readFileSync(rebound,"utf8"),"attachment survives source deletion","retired source deletion cannot break queued attachment");
  assert.equal((await store.request({scope:old.scope,action:"read"})).inputs.length,0);
  assert.equal((await store.request({scope:`bot/${next.id}`,action:"read"})).edit?.id,q[0].id,"deleting the retired source cannot delete a moved held backup");
  const stale=`still-open person edits\n- ${attachment}\n- ${join(sessions.dir,"attachments",source.id,"kept")}`;
  const recovery=(await store.request({scope:`bot/${next.id}`,action:"read"})).edit;
  await store.request({scope:`bot/${next.id}`,action:"edit",item:{...recovery,text:stale}});
  assert.throws(()=>box.queueAction("bot",next.id,q[0].id,"save","held",{text:stale}),/Session moved/);
  assert.equal(box.read("bot",next.id).items[0].edit,"held");
  const kept=(await store.request({scope:`bot/${next.id}`,action:"read"})).edit;
  assert.ok(kept.text.includes("still-open person edits")); assert.ok(kept.text.includes(rebound));
  box.queueAction("bot",next.id,q[0].id,"save","held",{text:kept.text});
  box.queueAction("bot",next.id,q[0].id,"edit","held");
  const final = sessions.continueAs(next); box.migrate("bot",next.id,final.id);
  const finalPath=box.read("bot",final.id).items[0].text.split("- ")[1].trim();
  await store.request({scope:`bot/${next.id}`,action:"delete"}); sessions.delete(next.id);
  assert.equal(readFileSync(finalPath,"utf8"),"attachment survives source deletion","multiple continuations preserve dependencies after intermediate deletion");
  assert.equal(readFileSync((await store.request({scope:`bot/${final.id}`,action:"read"})).edit!.text.split("- ").at(-1)!,"utf8"),"wrong prefix file");
  assert.equal((await store.request({scope:`bot/${final.id}`,action:"read"})).edit?.id,q[0].id);
  assert.ok((await store.request({scope:`bot/${final.id}`,action:"read"})).edit?.text.includes(finalPath));
  await store.request({scope:`bot/${final.id}`,action:"edit",token:"held"}); assert.equal((await store.request({scope:`bot/${final.id}`,action:"read"})).edit,undefined);
});

test("JSON-escaped retired addresses in quoted MYHARNESS_HOME refuse save/promote without consuming hold", () => {
  const home=join(mkdtempSync(join(tmpdir(),"myharness-escaped-")), 'myharness"home');
  addBot(home, { id: "bot" });
  const sessions=new SessionStore(home,"bot"),source=sessions.create({title:"escaped attachment",origin:"person"});
  const attachment=join(sessions.dir,"attachments",source.id,"quoted.txt");
  mkdirSync(join(sessions.dir,"attachments",source.id),{recursive:true});writeFileSync(attachment,"quoted home bytes");
  const box=new Outbox(home,()=>{}),id=randomUUID(),oldText=`read ${JSON.stringify(attachment)}`;
  box.accept("bot",source.id,{id,text:oldText,mode:"followUp"},true);box.queueAction("bot",source.id,id,"edit","escaped-hold");
  const next=sessions.continueAs(source);box.migrate("bot",source.id,next.id);sessions.delete(source.id);
  const before=box.read("bot",next.id).items[0];assert.notEqual(before.text,oldText);
  const canonical=JSON.parse(before.text.slice(5));assert.equal(readFileSync(canonical,"utf8"),"quoted home bytes");
  for(const action of ["save","steer"]){
    assert.throws(()=>box.queueAction("bot",next.id,id,action,"escaped-hold",{text:oldText}),/Session moved/);
    assert.deepEqual(box.read("bot",next.id).items[0],before,"refusal cannot change payload, hold or order");
  }
  assert.equal(box.queueAction("bot",next.id,id,"save","escaped-hold",{text:before.text}).text,before.text);
});
