// Explicit, user-opened fallback. It is not a background service: one random
// loopback route per invocation; no listener at login; idle windows expire.
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {Monitor} from './monitor.mjs';
import {buildPanelScript} from './panel.mjs';
import {lookupSession} from './daemon.mjs';

const page='<!doctype html><html lang="zh-CN" data-monitor-standalone="true"><head>'+
  '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Codex 用量与速度监控 · 独立面板</title>'+
  '<style>html{color-scheme:light dark}body{margin:0;background:light-dark(#edf0f4,#121417);font:14px system-ui}'+
  'header{box-sizing:border-box;margin:auto;max-width:830px;height:56px;display:flex;align-items:center;padding:0 18px;font-weight:600}'+
  '#offline{max-width:600px;margin:20vh auto;padding:18px;color:CanvasText}'+
  '@media(max-width:600px){header{font-size:0}}</style></head><body>'+
  '<header class="shell-header-controls">Codex · 独立监控</header><div id="offline" hidden></div>'+
  '<script src="monitor.js"></script><script src="client.js"></script></body></html>';

function runStandalone() {
  const ui=window.__codexUsagePanelV2;
  const offline=document.getElementById('offline');
  let running=false,errors=0;
  ui.open();
  async function pump() {
    if (running) return;
    running=true;
    try {
      const {batch}=ui.poll();
      if (!batch?.length && !errors) return;
      const response=await fetch('usage',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(batch||[]),cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(12000)});
      if (!response.ok) throw new Error('no-data');
      ui.deliver(await response.json());
      errors=0;
    } catch {
      if (++errors>=3) {
        ui.dispose();
        offline.hidden=false;
        offline.textContent='本次独立查看已结束。请重新打开「独立面板」读取最新数据。';
        clearInterval(timer);
      }
    } finally {running=false;}
  }
  const timer=setInterval(pump,350);
  void pump();
}

export async function startStandalone({monitor=new Monitor(),idleMs=180000,lookup=lookupSession}={}) {
  const prefix='/'+randomBytes(24).toString('hex')+'/';
  const script=buildPanelScript();
  const titles=new Map();
  let lastAccess=Date.now(),origin,base;
  const server=http.createServer(async (req,res)=>{
    function send(code,kind,body) {
      res.writeHead(code,{'Content-Type':kind+'; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; frame-src 'self'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
      res.end(body);
    }
    const deny=()=>send(404,'text/plain','Not found');
    if (req.headers.host!==base || !req.url.startsWith(prefix)) return deny();
    const name=req.url.slice(prefix.length);
    if (req.method==='GET' && ['', 'monitor.js','client.js'].includes(name)) {
      lastAccess=Date.now();
      if (!name) return send(200,'text/html',page);
      return send(200,'text/javascript',name==='monitor.js'?script:'('+runStandalone.toString()+')()');
    }
    if (req.method!=='POST' || name!=='usage'||req.headers.origin!==origin||
      req.headers['content-type']!=='application/json') return deny();
    try {
      let body='';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body+=chunk;
        if (body.length>48000) return deny();
      }
      const batch=JSON.parse(body);
      if (!Array.isArray(batch)||batch.length>20 || batch.some(r=>!Number.isInteger(r?.id) ||
          !['telemetry','accounts'].includes(r.kind) || typeof r.query!=='string'||r.query.length>1600)) return deny();
      lastAccess=Date.now();
      const refresh=monitor.refresh(batch.some(r=>new URLSearchParams(r.query).get('force')==='1'));
      if (!monitor.source.updated) await Promise.race([refresh,new Promise(r=>setTimeout(r,1800))]);
      monitor.updateIndex(titles);
      const latest=monitor.rows.at(-1)?.id||'';
      const result=batch.map(r=>[r.id,monitor.respond(r,latest,titles,id=>monitor.bySession.has(id)?lookup(id):null)]);
      send(200,'application/json',JSON.stringify(result));
    } catch {send(503,'text/plain','Unavailable');}
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  base='127.0.0.1:'+server.address().port;
  origin='http://'+base;
  const timer=setInterval(()=>{if (Date.now()-lastAccess>=idleMs) stop();},Math.min(10000,idleMs));
  function stop() {
    clearInterval(timer);
    if (server.listening) {
      server.close();
      server.closeAllConnections();
    }
  }
  return {url:origin+prefix,stop,server};
}

if (import.meta.main) {
  const app=await startStandalone();
  const opener=spawn('rundll32.exe',['url.dll,FileProtocolHandler',app.url],
    {windowsHide:true,stdio:'ignore'});
  opener.on('error',()=>app.stop());
  process.once('SIGINT',app.stop);
  process.once('SIGTERM',app.stop);
}
