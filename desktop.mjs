// Only attach to the local port explicitly advertised by the running Codex desktop.
// Do not keep a list of past ports: another application could inherit them after an update.
import http from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile);
export async function currentPorts() {
  const script=String.raw`
    Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'" |
      Where-Object { $_.CommandLine -notmatch '--type=' -and $_.ExecutablePath -match '(?i)[\\/]([^\\/]*Codex[^\\/]*)[\\/]' } |
      ForEach-Object {
        if ($_.CommandLine -match '--remote-debugging-port(?:=|\s+)"?([0-9]{1,5})') { $Matches[1] }
      }
  `;
  try {
    const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
      {encoding:'utf8',windowsHide:true,timeout:5500,maxBuffer:4096});
    return [...new Set(stdout.trim().split(/\s+/).map(Number).filter(n=>Number.isInteger(n)&&n>0&&n<65536))];
  } catch { return []; }
}

export function targets(port) {
  return new Promise((resolve,reject)=>{
    const req=http.get({host:'127.0.0.1',port,path:'/json/list',agent:false},res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',chunk=>{
        body+=chunk;
        if (body.length>2000000) req.destroy(new Error('target-list-size'));
      });
      res.on('error',reject);
      res.on('end',()=>{
        try {
          const list=JSON.parse(body);
          resolve(res.statusCode===200 && Array.isArray(list)?list:[]);
        } catch { resolve([]); }
      });
    });
    const timer=setTimeout(()=>req.destroy(new Error('target-timeout')),1500);
    req.on('close',()=>clearTimeout(timer));
    req.on('error',reject);
  });
}

export function trustedTarget(item,port) {
  try {
    if (item?.type!=='page') return false;
    const app=new URL(item.url);
    const ws=new URL(item.webSocketDebuggerUrl);
    return app.protocol==='app:' && app.hostname==='-' && !app.username && !app.password &&
      !app.port && ws.protocol==='ws:' && ['127.0.0.1','localhost','[::1]'].includes(ws.hostname) &&
      Number(ws.port)===port && !ws.username && !ws.password && ws.pathname.startsWith('/devtools/page/');
  } catch { return false; }
}

export const identifyPage=String.raw`(()=>{
  const root=document.documentElement;
  return location.protocol==='app:' && location.hostname==='-' && !!document.body &&
    (root.hasAttribute('data-codex-window-type') || root.hasAttribute('data-codex-os') ||
      Boolean(document.querySelector('[data-codex-composer-root],[data-app-action-sidebar-thread-id],header.shell-header-controls')));
})()`;

export async function chooseTarget(ports,getList,identify) {
  for (const port of ports) {
    let candidates;
    try { candidates=await getList(port); } catch { continue; }
    if (!Array.isArray(candidates)) continue;
    const score=o=>new URL(o.url).pathname==='/index.html'?1:0;
    for (const target of candidates.filter(item=>trustedTarget(item,port)).sort((a,b)=>score(b)-score(a))) {
      try {
        if (await identify(target)) return {port,target};
      } catch { /* An update may retire a page while its target list is being read. */ }
    }
  }
  return null;
}

export class DesktopLink {
  constructor({discover,connect,script,version,notice=()=>{}}) {
    Object.assign(this,{discover,connect,script,version,notice});
    this.current=null;
    this.failures=0;
    this.mounted=0;
    this.anchor='';
    this.state='starting';
  }
  set(state) {
    if (this.state!==state) this.notice(state);
    this.state=state;
  }
  reset() {
    try { this.current?.close(); } catch {}
    this.current=null;
    this.anchor='';
  }
  async poll() {
    try {
      if (this.current && !this.current.ready()) this.reset();
      if (!this.current) {
        const found=await this.discover();
        if (!found) {
          this.failures++;
          this.set('waiting-for-codex');
          return null;
        }
        this.current=this.connect(found);
      }
      const c=this.current;
      let state=await c.poll();
      if (!state || state.version!==this.version || state.intact===false) {
        if (!await c.identify()) throw new Error('unrecognized-page');
        await c.mount(this.script(),this.version);
        this.mounted++;
        state=await c.poll();
        if (!state || state.intact===false || state.version!==this.version) throw new Error('mount-incomplete');
      }
      this.anchor=state.anchor||'unknown';
      this.set(this.anchor==='floating'?'floating-fallback':'connected');
      this.failures=0;
      return state;
    } catch (error) {
      this.failures++;
      this.reset();
      this.set('reconnecting');
      throw error;
    }
  }
  async deliver(payload) {
    if (!this.current) return;
    try { await this.current.deliver(payload); }
    catch (error) {this.reset();this.failures++;this.set('reconnecting');throw error;}
  }
  delay() {
    if (this.current) return 450;
    return Math.min(20000,1500*2**Math.min(4,Math.max(0,this.failures-1)));
  }
}
