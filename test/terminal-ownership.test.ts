import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { SessionStore } from "../packages/shared/src/sessions.ts";
import { makeHome, waitUntil } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { startDaemon } from "./support/daemon.ts";

for (const engine of ["pi", "claude-code"]) test(`${engine}: exclusive terminal, durable mailbox/queue across restart, liveness releases without new input`, async () => {
  const mock = new MockLLM(); await mock.start();
  const {home,env} = makeHome(mock,[{id:"solo"}]);
  let {d,url,call} = await startDaemon(home,env);
  const holder=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});
  const exited=once(holder,"exit");
  try {
    const sid=new SessionStore(home,"solo").create({title:"Terminal",origin:"person",engine:"pi"}).id;
    const path=`/sessions/solo/${sid}`;
    const {token}=await call("POST",`${path}/token`);
    const request=async(method:string,route:string,body?:unknown)=>fetch(url+route,{method,headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
    assert.equal((await request("GET","/mailbox?wait=0")).status,409,"unknown attachment is not an empty successful mailbox");
    assert.equal((await request("POST","/attach",{pid:holder.pid,engine})).status,200);
    const view=await call("GET",path);assert.equal(view.attached,true);assert.equal(view.pid,undefined);assert.equal(view.token,undefined);
    await assert.rejects(call("POST",`${path}/token`),/409/);
    await assert.rejects(call("POST",`${path}/say`,{text:"blocked",mode:"steer",id:crypto.randomUUID()}),/terminal-attached/);
    await assert.rejects(call("POST",`${path}/say`,{text:"/compact"}),/409|busy/);
    await d.procs.deliver("solo",sid,{text:"first",from:"sender/one"});
    await d.procs.deliver("solo",sid,{text:"second",from:"sender/two"});
    assert.equal(d.procs.get("solo",sid),undefined,"no daemon writer while terminal owns transcript");
    await d.stop();({d,url,call}=await startDaemon(home,env));
    assert.equal((await call("GET",path)).attached,true,"live owner recovered before dispatch");
    assert.equal(d.procs.get("solo",sid),undefined);
    if(engine==="pi") {
      const response=await request("GET","/mailbox?wait=0");assert.equal(response.status,200,"same scoped token works after daemon restart");
      assert.deepEqual((await response.json()).messages.map((m:any)=>m.text),["first","second"]);
      await d.procs.deliver("solo",sid,{text:"third",from:"sender/three"});
    }
    holder.kill("SIGKILL");await exited;
    await waitUntil(async()=>!(await call("GET",path)).attached,10000);
    await waitUntil(()=>mock.requests.length>0,10000);
    await waitUntil(()=>!d.procs.isRunning("solo",sid),10000);
    const raw=JSON.stringify(mock.requests);
    assert.ok(raw.includes(engine==="pi"?"third":"first"),"undelivered work resumes without another message");
    if(engine==="claude-code")assert.ok(raw.indexOf("first")<raw.indexOf("second"),"held FIFO order survives restart");
    else assert.ok(!raw.includes('"text":"first"'),"transport-acknowledged mailbox is not automatically replayed");
  } finally {holder.kill("SIGKILL");await d.stop();await mock.stop();}
});
