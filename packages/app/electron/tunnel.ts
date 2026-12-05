import { spawn, type ChildProcess } from "node:child_process";
export class HostTunnel {
  state: "tunnel-starting"|"tunnel-up"|"tunnel-down"|"tunnel-failed"="tunnel-starting";
  message="";
  private child?:ChildProcess;
  private timer?:ReturnType<typeof setTimeout>;
  private closed=false;
  private delay=1000;
  constructor(private alias:string,private changed:()=>void){}
  start():void{
    if(!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(this.alias))throw new Error("Invalid bot SSH name");
    if(this.closed||this.child)return;
    clearTimeout(this.timer);this.state="tunnel-starting";this.message="";this.changed();
    let established=false,buffer="";
    const child=spawn("/usr/bin/ssh",["-v","-N","-o","ExitOnForwardFailure=yes","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=3","-L","127.0.0.1:7797:127.0.0.1:7797",this.alias],{stdio:["ignore","ignore","pipe"]});
    this.child=child;
    child.stderr!.setEncoding("utf8");child.stderr!.on("data",(chunk:string)=>{
      buffer=(buffer+chunk).slice(-8192);const lines=buffer.split(/\r?\n/);buffer=lines.pop()??"";
      for(const line of lines){
        this.message=line;
        if(/^debug[123]: Local forwarding listening on 127\.0\.0\.1 port 7797\./.test(line)){established=true;this.delay=1000;this.state="tunnel-up";}
      }
      this.changed();
    });
    child.on("error",(error)=>{this.message=error.message;});
    child.on("close",()=>{
      if(this.child===child)this.child=undefined;if(this.closed)return;
      this.state=established?"tunnel-down":"tunnel-failed";this.changed();
      if(established){this.timer=setTimeout(()=>this.start(),this.delay);this.delay=Math.min(30000,this.delay*2);}
    });
  }
  stop():void{this.closed=true;clearTimeout(this.timer);this.child?.kill();}
}
