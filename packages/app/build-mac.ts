import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { HOST } from "./variants.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = resolve(process.env.MYHARNESS_APP_OUT ?? join(root,"out"));
mkdirSync(out,{recursive:true});
const cache=join(out,".build-cache");mkdirSync(cache,{recursive:true});
const stage=mkdtempSync(join(out,".app-stage-"));
const run=(command:string,args:string[])=>execFileSync(command,args,{stdio:"inherit"});
const pins={
  arm64:{id:209933442,sha:"4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f"},
  x64:{id:209933462,sha:"dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002"},
};
try {
  if(process.platform!=="linux" || !(process.arch in pins))throw new Error("The app artifact is built on an arm64 or x64 Linux host");
  const pin=pins[process.arch as keyof typeof pins], archive=join(cache,`rcodesign-0.29.0-${process.arch}.tar.gz`);
  if(!existsSync(archive)){
    const response=await fetch(`https://api.github.com/repos/indygreg/apple-platform-rs/releases/assets/${pin.id}`,{headers:{accept:"application/octet-stream"},signal:AbortSignal.timeout(60000)});
    if(!response.ok)throw new Error("Cannot download the pinned signer");
    writeFileSync(archive,new Uint8Array(await response.arrayBuffer()),{flag:"wx"});
  }
  if(createHash("sha256").update(readFileSync(archive)).digest("hex")!==pin.sha)throw new Error("Signer checksum mismatch");
  const signerDir=join(stage,"signer");mkdirSync(signerDir);run("tar",["-xf",archive,"--strip-components=1","-C",signerDir]);
  const signer=join(signerDir,"rcodesign");
  const version=execFileSync(signer,["--version"],{encoding:"utf8"}).trim();
  if(version!=="apple-codesign 0.29.0")throw new Error("Unexpected signer version");
  const lock=JSON.parse(readFileSync(join(root,"package-lock.json"),"utf8"));
  const electronVersion=lock.packages["node_modules/electron"].version;
  const {downloadArtifact}=await import("@electron/get");
  const zip=await downloadArtifact({version:electronVersion,artifactName:"electron",platform:"darwin",arch:"arm64",cacheRoot:join(cache,"electron")});
  const unpack=join(stage,"electron");mkdirSync(unpack);run("unzip",["-q",zip,"-d",unpack]);
  const bundle=join(stage,"myharness.app");cpSync(join(unpack,"Electron.app"),bundle,{recursive:true,dereference:false,verbatimSymlinks:true});
  const resources=join(bundle,"Contents/Resources"), app=join(resources,"app");
  rmSync(join(resources,"default_app.asar"),{force:true});mkdirSync(join(app,"packages/app"),{recursive:true});
  for(const dir of ["dist-electron","icon"])cpSync(join(root,"packages/app",dir),join(app,"packages/app",dir),{recursive:true,dereference:false,verbatimSymlinks:true});
  writeFileSync(join(app,"package.json"),JSON.stringify({name:"myharness",version:"0.1.0",main:"packages/app/dist-electron/main.cjs"}));
  const plist=join(bundle,"Contents/Info.plist");let xml=readFileSync(plist,"utf8");
  const escape=(text:string)=>text.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  for(const [key,value] of Object.entries({CFBundleName:HOST.name,CFBundleDisplayName:HOST.name,CFBundleIdentifier:"local.myharness.app"})){
    const entry=`<key>${key}</key><string>${escape(value)}</string>`;
    const pattern=new RegExp(`<key>${key}</key>\\s*<string>[^<]*</string>`);
    xml=pattern.test(xml)?xml.replace(pattern,entry):xml.replace(/<\/dict>\s*<\/plist>/,entry+"</dict></plist>");
  }
  writeFileSync(plist,xml);
  const locale=join(resources,"en.lproj");mkdirSync(locale,{recursive:true});
  const strings=`"CFBundleName" = ${JSON.stringify(HOST.name)};\n"CFBundleDisplayName" = ${JSON.stringify(HOST.name)};\n`;
  for(const lang of readdirSync(resources).filter(n=>n.endsWith(".lproj")))writeFileSync(join(resources,lang,"InfoPlist.strings"),Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(strings,"utf16le")]));
  const frameworks=join(bundle,"Contents/Frameworks");
  for(const helper of readdirSync(frameworks).filter(name=>name.endsWith(".app"))){
    const executable=helper.slice(0,-4), file=join(frameworks,helper,"Contents/Info.plist");
    if(!existsSync(join(frameworks,helper,"Contents/MacOS",executable)))throw new Error("Missing helper executable");
    let helperXML=readFileSync(file,"utf8");const entry=`<key>CFBundleExecutable</key><string>${escape(executable)}</string>`;
    const key=/<key>CFBundleExecutable<\/key>\s*<string>[^<]*<\/string>/;
    helperXML=key.test(helperXML)?helperXML.replace(key,entry):helperXML.replace(/<\/dict>\s*<\/plist>/,entry+"</dict></plist>");writeFileSync(file,helperXML);
  }
  const signed=execFileSync("/bin/sh",["-c",'exec "$1" sign -C /dev/null "$2" 2>&1',"sign",signer,bundle],{encoding:"utf8",maxBuffer:8*1024*1024});
  process.stdout.write(signed);
  if(/could not find main executable|bundle has no main executable/i.test(signed))throw new Error("Signer reported a nested bundle without its main executable");
  const tar=join(stage,"myharness.app.tar.gz");
  run("tar",["--sort=name","--mtime=@0","--owner=0","--group=0","--numeric-owner","-czf",tar,"-C",stage,"myharness.app"]);
  const digest=createHash("sha256").update(readFileSync(tar)).digest("hex");
  writeFileSync(join(stage,"myharness.app.tar.gz.sha256"),digest+"  myharness.app.tar.gz\n");
  renameSync(tar,join(out,"myharness.app.tar.gz"));renameSync(join(stage,"myharness.app.tar.gz.sha256"),join(out,"myharness.app.tar.gz.sha256"));
  console.log(`Built ${join(out,"myharness.app.tar.gz")} (${electronVersion}, ad-hoc signature)`);
} finally {rmSync(stage,{recursive:true,force:true});}
