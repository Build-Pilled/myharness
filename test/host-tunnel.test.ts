import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {transform} from "esbuild";

test("a healthy SSH connection resets reconnect backoff before its next drop",async()=>{
 const {code}=await transform(readFileSync(new URL("../packages/app/electron/tunnel.ts",import.meta.url),"utf8"),{loader:"ts",format:"cjs"});
 const children:Array<EventEmitter & {stderr:EventEmitter & {setEncoding:()=>void};kill:()=>void}>=[];
 const waits:number[]=[],timers:Array<()=>void>=[];
 const module={exports:{} as any};
 runInNewContext(code,{module,require:()=>({spawn:()=>{const child=Object.assign(new EventEmitter(),{stderr:Object.assign(new EventEmitter(),{setEncoding:()=>{}}),kill:()=>{}});children.push(child);return child;}}),clearTimeout:()=>{},setTimeout:(fn:()=>void,ms:number)=>{waits.push(ms);timers.push(fn);return timers.length;}});
 const tunnel=new module.exports.HostTunnel("myharness-ssh",()=>{});
 try {
  tunnel.start();
  for(let i=0;i<4;i++){
   children[i].stderr.emit("data","debug1: Local forwarding listening on 127.0.0.1 port 7797.\n");
   assert.equal(tunnel.state,"tunnel-up");
   children[i].emit("close",255);
   assert.equal(waits.at(-1),1000,"a new drop after a healthy connection starts at one second, not historical backoff");
   timers.shift()!();
  }
 } finally {tunnel.stop();}
});
