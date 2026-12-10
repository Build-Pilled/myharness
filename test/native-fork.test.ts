import assert from "node:assert/strict";
import { copyFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { makeHome } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { startDaemon, settled } from "./support/daemon.ts";

test("native Pi fork preserves old source bytes, compaction and rich entries; native resume is independent and refused cuts leave no files", async()=>{
 const mock=new MockLLM();await mock.start();
 const {home,env}=makeHome(mock,[{id:"solo"}]);
 const store=new SessionStore(home,"solo");
 const source=SessionManager.create(home,store.dir);
 source.appendModelChange("mock","mock-1");
 const first=source.appendMessage({role:"user",content:[{type:"text",text:"OLD_FIRST"}],timestamp:1000});
 const reply=source.appendMessage({role:"assistant",content:[{type:"text",text:"OLD_REPLY"},{type:"toolCall",id:"tool-one",name:"read",arguments:{path:"note.md"}}],api:"openai-completions",provider:"mock",model:"mock-1",usage:{input:5,output:2,cacheRead:0,cacheWrite:0,totalTokens:7,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"toolUse",timestamp:2000} as any);
 source.appendMessage({role:"toolResult",toolCallId:"tool-one",toolName:"read",content:[{type:"text",text:"NOTE_BYTES"}],isError:false,timestamp:2100});
 source.appendCompaction("COMPACTED_NATIVE_HISTORY",reply,7);
 const ask=source.appendMessage({role:"user",content:[{type:"text",text:"SECOND_ASK"},{type:"image",data:"aW1hZ2U=",mimeType:"image/png"}],timestamp:3000});
 const last=source.appendMessage({role:"assistant",content:[{type:"text",text:"FINAL_REPLY"}],api:"openai-completions",provider:"mock",model:"mock-1",usage:{input:7,output:3,cacheRead:0,cacheWrite:0,totalTokens:10,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"stop",timestamp:4000} as any);
 const src=store.create({id:source.getSessionId(),file:source.getSessionFile()!.split('/').at(-1),title:"Native",folder:"Research",origin:"person",engine:"pi"});
 const native=source.getSessionFile()!, meta=join(store.dir,src.id+".json");
 const beforeNative=readFileSync(native),beforeMeta=readFileSync(meta);
 const {d,call}=await startDaemon(home,env);
 try {
  const fork=await call("POST",`/sessions/solo/${src.id}/fork`,{entry:last,position:"at"});
  assert.deepEqual(readFileSync(native),beforeNative,"opening an older transcript must not append a thinking-level record to source");
  assert.deepEqual(readFileSync(meta),beforeMeta,"source metadata unchanged");
  assert.equal(mock.requests.length,0,"fork makes no model call");
  const file=store.piFile(fork.session.id)!;
  // Read with the real pinned native SDK, not just the harness's own parser.
  const forkNative=SessionManager.open(file,store.dir);
  assert.deepEqual(forkNative.buildSessionContext(),source.buildSessionContext(),"native compaction-aware context, image, tool calls/results, model and timestamps preserved");
  assert.equal(fork.session.folder,"Research");assert.equal(fork.session.origin,"fork");
  assert.equal(fork.session.unread,false);assert.equal(fork.session.forked_from.entry,last);
  const edit=await call("POST",`/sessions/solo/${src.id}/fork`,{entry:ask,position:"before"});
  assert.equal(edit.text,"SECOND_ASK");
  const editNative=SessionManager.open(store.piFile(edit.session.id)!,store.dir);
  assert.ok(!JSON.stringify(editNative.buildSessionContext()).includes("SECOND_ASK"));
  assert.ok(JSON.stringify(editNative.buildSessionContext()).includes("COMPACTED_NATIVE_HISTORY"));
  const files=readdirSync(store.dir).sort();
  for(const cut of [{entry:"unknown",position:"at"},{entry:first,position:"before"},{entry:last,position:"before"},{entry:"",position:"at"}]) {
   await assert.rejects(call("POST",`/sessions/solo/${src.id}/fork`,cut),/400/);
   assert.deepEqual(readdirSync(store.dir).sort(),files,"failed fork creates no orphan transcript or metadata");
  }
  await call("POST",`/sessions/solo/${fork.session.id}/say`,{text:"FORK_ONLY"});
  await settled(call,"solo",fork.session.id,1);
  assert.ok(JSON.stringify(mock.requests).includes("COMPACTED_NATIVE_HISTORY"),"native RPC resume uses the persisted compaction");
  assert.ok(JSON.stringify(mock.requests).includes("FORK_ONLY"));
  assert.deepEqual(readFileSync(native),beforeNative,"source transcript unchanged after fork's native turn");
  assert.deepEqual(readFileSync(meta),beforeMeta);
 } finally {await d.stop();await mock.stop();}
});
