"use strict";
const {spawnSync,spawn}=require('node:child_process');
const {readFileSync,lstatSync}=require('node:fs');
const {homedir}=require('node:os');
const {join}=require('node:path');
const args=process.argv.slice(2),force=args.includes('--force');
const fail=(message,code=1)=>{console.error('reason: '+message);process.exit(code);};
if(args.some(a=>a!=='--force')||args.length>1)fail('usage: clean-stop [--force]',2);
const lima=join(homedir(),'.local/bin/limactl');
let child;
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{child?.kill(sig);process.exit(1);});
process.on('exit',()=>{child?.kill();});
function status(){
 const r=spawnSync(lima,['list','--json'],{encoding:'utf8',timeout:10000});
 if(r.error||r.status!==0)throw new Error('Cannot read Lima status');
 const rows=r.stdout.split('\n').filter(s=>s.trim()).map(s=>JSON.parse(s));
 const vm=rows.find(v=>v.name==='myharness-vm');if(!vm)throw new Error('myharness-vm is missing');return vm.status;
}
async function ask(){
 let token;
 try{
  const file=join(homedir(),'Library/Application Support/myharness/owner-token'),st=lstatSync(file);
  if(st.isFile()&&st.uid===process.getuid()&&!(st.mode&0o177)){
   const value=readFileSync(file,'utf8').replace(/\n$/,'');if(/^[A-Za-z0-9_-]{43,256}$/.test(value))token=value;
  }
 }catch{}
 let rows;
 try{
  const r=await fetch('http://127.0.0.1:7797/bots',{headers:token?{authorization:`Bearer ${token}`}:{},signal:AbortSignal.timeout(5000)});
  if(!r.ok)throw new Error('HTTP '+r.status);
  rows=(await r.json()).bots;
  if(!Array.isArray(rows)||rows.some(b=>!Array.isArray(b.live)||typeof b.id!=='string'||b.live.some(s=>typeof s.session!=='string'||typeof s.running!=='boolean')))throw new Error('malformed daemon state');
 }catch(e){
  if(e.cause?.code==='ECONNREFUSED')return;
  console.error('busy: unknown ('+e.message+')');process.exit(3);
 }
 const busy=rows.flatMap(b=>b.live.filter(s=>s.running).map(s=>`${b.id}/${s.session}`));
 if(busy.length){for(const id of busy)console.error('busy: '+id);process.exit(3);}
}
(async()=>{
 const current=status();
 if(current==='Stopped'){console.log('result: already-stopped');return;}
 if(current!=='Running')fail('VM is neither Running nor Stopped');
 if(!force){await ask();await ask();}
 console.log('Stopping myharness-vm…');
 child=spawn(lima,['stop','myharness-vm'],{stdio:'inherit'});
 const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});child=undefined;
 if(code!==0)fail('Lima stop failed');if(status()!=='Stopped')fail('Lima did not report Stopped');console.log('result: stopped');
})().catch(e=>fail(e.message));
