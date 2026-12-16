#!/usr/bin/env node
import fs from 'node:fs';
import {DisplayPublisher} from './dragon-bridge.mjs';
import { Monitor } from './monitor.mjs';
import {CockpitData} from './cockpit.mjs';
import { buildPanelScript } from './panel.mjs';
import path from 'node:path';
import os from 'node:os';
import {currentPorts,targets,chooseTarget,identifyPage,DesktopLink} from './desktop.mjs';
import {isMonitorProcess} from './process-state.mjs';

const HOME = os.homedir();
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const SESSIONS_DIR = path.join(CODEX_HOME, 'sessions');
const INDEX_FILE = path.join(CODEX_HOME, 'session_index.jsonl');
const APP_DIR = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'CodexStatusLite');
const PID_FILE = path.join(APP_DIR, 'daemon.pid');
const LOG_FILE = path.join(APP_DIR, 'daemon.log');
const HEALTH_FILE=path.join(APP_DIR,'health.json');
const TAIL_BYTES = 8 * 1024 * 1024;

let stopping = false;
let link;
let lastHealthAt=0;
let previousHealth='';
const publisher=new DisplayPublisher();
let lastLogAt = 0;
let lastLogMsg = '';

function log(msg) {
  const now = Date.now();
  if (msg === lastLogMsg && now - lastLogAt < 60000) return;
  lastLogAt = now;
  lastLogMsg = msg;
  try {
    fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + msg + '\n');
    const st = fs.statSync(LOG_FILE);
    if (st.size > 512 * 1024) fs.truncateSync(LOG_FILE, 0);
  } catch {}
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function findCodexTarget() {
  return chooseTarget(await currentPorts(),targets,async target=>{
    const client=new CdpClient(target.webSocketDebuggerUrl);
    try { return await client.evaluate(identifyPage); }
    finally { client.close(); }
  });
}

function openMonitorLink(found) {
  const client=new CdpClient(found.target.webSocketDebuggerUrl);
  const ref='window.__codexUsagePanelV2';
  return {
    ready:()=>client.ws?.readyState===1,
    close:()=>client.close(),
    poll:()=>client.evaluate(ref+'?.poll?.()'),
    identify:()=>client.evaluate(identifyPage),
    mount:(script,stamp)=>client.evaluate(script+';'+ref+'.version='+JSON.stringify(stamp)),
    deliver:answers=>client.evaluate(ref+'?.deliver('+JSON.stringify(answers)+')')
  };
}

function recordHealth() {
  if (!link || !monitor) return;
  const now=Date.now();
  const source=monitor.source;
  const flag=[link.state,link.anchor,source.issue,link.mounted,source.accounts.length,source.members?.length,source.switches?.last?.at,source.switches?.last?.state].join('|');
  if (flag===previousHealth && now-lastHealthAt<30000) return;
  const health={time:new Date(now).toISOString(),pid:process.pid,state:link.state,anchor:link.anchor,
    switchRefresh:source.switches?.report,
    mounts:link.mounted,failures:link.failures,localRefresh:source.gate?.reason,cockpit:source.issue||(!source.updated?'waiting':'ok'),
    accounts:source.accounts.length,members:source.members?.length??null,
    lastSuccess:source.lastSuccess?new Date(source.lastSuccess).toISOString():null};
  try {
    fs.writeFileSync(HEALTH_FILE+'.tmp',JSON.stringify(health,null,2));
    fs.renameSync(HEALTH_FILE+'.tmp',HEALTH_FILE);
    previousHealth=flag;lastHealthAt=now;
  } catch { /* a diagnostic file must never take down the monitor */ }
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.opening = null;
    this.nextId = 1;
    this.pending = new Map();
  }
  async ensure() {
    if (this.ws && this.ws.readyState === 1) return;
    if (this.opening) return this.opening;
    this.opening = new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error('websocket open timeout'));
      }, 4000);
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      });
      ws.addEventListener('message', (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (!msg || !msg.id || !this.pending.has(msg.id)) return;
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      });
      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('websocket error'));
      });
      ws.addEventListener('close', () => {
        if (this.ws === ws) this.ws = null;
        for (const p of this.pending.values()) p.reject(new Error('websocket closed'));
        this.pending.clear();
      });
    }).finally(() => { this.opening = null; });
    return this.opening;
  }
  async call(method, params) {
    await this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('cdp timeout'));
      }, 5000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, returnByValue: true });
    if (result && result.exceptionDetails) {
      throw new Error('monitor UI error at line ' + result.exceptionDetails.lineNumber);
    }
    return result && result.result ? result.result.value : undefined;
  }
  close() {
    try { if (this.ws) this.ws.close(); } catch {}
    this.ws = null;
    for (const p of this.pending.values()) p.reject(new Error('client closed'));
    this.pending.clear();
  }
}

let fileMap = new Map();
let fileMapScannedAt = 0;
let indexMap = new Map();
let indexAt = 0;
let titles = new Map();
let indexVersion;

function scanSessions() {
  const map = new Map();
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.jsonl')) {
        const m = entry.name.match(/-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.jsonl$/);
        if (m) map.set(m[1], full);
      }
    }
  };
  walk(SESSIONS_DIR);
  fileMap = map;
  fileMapScannedAt = Date.now();
}

function sessionFileForId(id) {
  let file = fileMap.get(id);
  if (file && fs.existsSync(file)) return file;
  if (Date.now() - fileMapScannedAt > 5000) scanSessions();
  return fileMap.get(id) || null;
}

function loadThreadIndex() {
  if (Date.now() - indexAt < 3000) return;
  indexAt = Date.now();
  const map = new Map();
  try {
    const version=fs.statSync(INDEX_FILE).mtimeMs;
    if (version===indexVersion) return;
    const next=new Map();
    const lines = fs.readFileSync(INDEX_FILE, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row && row.id && row.thread_name) {
          const title=String(row.thread_name).slice(0,300);
          map.set(title,String(row.id));
          next.set(String(row.id),title);
        }
      } catch {}
    }
    titles=next;
    indexVersion=version;
  } catch { return; }
  indexMap = map;
}

class SessionTracker {
  constructor(file) {
    this.file = file;
    this.init();
  }
  init() {
    this.offset = 0;
    this.calls=[];
    this.lastEvent=0;
    this.running=false;
    this.turn=0;
    this.partial = '';
    this.lastInputTs = null;
    this.lastUsage = null;
    this.lastTps = null;
    this.contextWindow = null;
    this.lastModel = null;
    let st;
    try { st = fs.statSync(this.file); } catch { return; }
    const size = st.size;
    const start = Math.max(0, size - TAIL_BYTES);
    const len = size - start;
    let text = '';
    if (len > 0) {
      try {
        const fd = fs.openSync(this.file, 'r');
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        fs.closeSync(fd);
        text = buf.toString('utf8');
      } catch { return; }
    }
    if (start > 0) {
      const cut = text.indexOf('\n');
      text = cut >= 0 ? text.slice(cut + 1) : '';
    }
    this.offset = size;
    const lines=text.split(/\r?\n/);
    this.partial=lines.pop()||'';
    for (const line of lines) this.feedLine(line);
  }
  update() {
    let st;
    try { st = fs.statSync(this.file); } catch { return; }
    if (st.size < this.offset || st.size === 0) { this.init(); return; }
    if (st.size === this.offset) return;
    const len = st.size - this.offset;
    if (len > 8 * 1024 * 1024) { this.init(); return; }
    let text = '';
    try {
      const fd = fs.openSync(this.file, 'r');
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, this.offset);
      fs.closeSync(fd);
      text = buf.toString('utf8');
    } catch { return; }
    this.offset = st.size;
    const all = this.partial + text;
    const lines = all.split(/\r?\n/);
    this.partial = lines.pop() || '';
    for (const line of lines) this.feedLine(line);
  }
  feedLine(line) {
    if (!line || !line.trim()) return;
    let r;
    try { r = JSON.parse(line); } catch { return; }
    const ts = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
    const p = r.payload || {};
    if (r.type === 'event_msg' && p.type === 'token_count' && p.info && Number.isFinite(p.info.model_context_window)) {
      this.contextWindow = Number(p.info.model_context_window);
    }
    if (!Number.isFinite(ts)) return;
    this.lastEvent=ts;
    if (r.type==='event_msg' && p.type==='task_started') {
      this.running=true;
      this.turn++;
    }
    if (r.type==='event_msg' && ['task_complete','turn_aborted','task_failed'].includes(p.type)) this.running=false;
    if (r.type === 'response_item') {
      if (p.type === 'message' && p.role === 'user' && Number.isFinite(ts)) this.lastInputTs = ts;
      else if ((p.type === 'custom_tool_call_output' || p.type === 'function_call_output') && Number.isFinite(ts)) this.lastInputTs = ts;
    }
    if (r.type === 'event_msg' && p.type === 'user_message' && Number.isFinite(ts)) this.lastInputTs = ts;
    if (r.type === 'event_msg' && p.type === 'task_started' && this.lastInputTs == null && Number.isFinite(ts)) this.lastInputTs = ts;
    if (r.type === 'token_usage_record') {
      const u = p.usage;
      if (!u) return;
      let tps = null;
      if (Number.isFinite(ts) && this.lastInputTs && ts > this.lastInputTs && Number(u.output_tokens) > 0) {
        const dur = (ts - this.lastInputTs) / 1000;
        if (dur >= 0.1 && dur < 1800) tps = Number(u.output_tokens) / dur;
      }
      this.lastUsage = {
        input_tokens: Number(u.input_tokens) || 0,
        cached_input_tokens: Number(u.cached_input_tokens) || 0,
        output_tokens: Number(u.output_tokens) || 0,
        reasoning_output_tokens: Number(u.reasoning_output_tokens) || 0,
        total_tokens: Number(u.total_tokens) || 0,
      };
      const cached=Math.max(0,Math.min(this.lastUsage.cached_input_tokens,this.lastUsage.input_tokens));
      this.calls.push({model:p.model||'Codex',at:ts,tps,turn:this.turn,
        duration:tps?this.lastUsage.output_tokens/tps:null,cached,input:this.lastUsage.input_tokens-cached,
        out:this.lastUsage.output_tokens,thinking:Math.min(this.lastUsage.output_tokens,this.lastUsage.reasoning_output_tokens),
        total:this.lastUsage.input_tokens+this.lastUsage.output_tokens});
      if (this.calls.length>24000) this.calls.splice(0,4000);
      this.lastTps = tps;
      this.lastModel = p.model || null;
      this.lastInputTs = null;
    }
  }
  stats() {
    const u = this.lastUsage;
    if (!u) return { ok: false, tps: null, cache: null, ctxPct: null, ctxUsed: null, ctxMax: null, out: null, model: this.lastModel };
    const cache = u.input_tokens > 0 ? (u.cached_input_tokens / u.input_tokens) * 100 : null;
    const used = u.total_tokens || (u.input_tokens + u.output_tokens);
    const max = this.contextWindow && this.contextWindow > 0 ? this.contextWindow : null;
    const ctxPct = max ? (used / max) * 100 : null;
    return {
      ok: true,
      tps: this.lastTps,
      cache,
      ctxPct,
      ctxUsed: used,
      ctxMax: max,
      out: u.output_tokens,
      input: u.input_tokens,
      cached: u.cached_input_tokens,
      model: this.lastModel,
    };
  }
}

const trackers = new Map();

function getTracker(file) {
  let tracker = trackers.get(file);
  if (!tracker) {
    tracker = new SessionTracker(file);
    trackers.set(file, tracker);
    if (trackers.size > 12) {
      const firstKey = trackers.keys().next().value;
      trackers.delete(firstKey);
    }
  } else {
    tracker.update();
  }
  return tracker;
}

let monitor;
let uiCode;
let activeScan=0;
function runningSessions() {
  const now=Date.now();
  if (now-activeScan<4000) return;
  activeScan=now;
  if (now-fileMapScannedAt>15000) scanSessions();
  const running=[];
  const recent=[];
  for (const [id,file] of fileMap) {
    try {
      const mtime=fs.statSync(file).mtimeMs;
      if (now-mtime<15*60000) recent.push([id,mtime]);
    } catch {}
  }
  for (const [id,mtime] of recent.sort((a,b)=>b[1]-a[1]).slice(0,8)) {
    const t=lookup(id);
    if (!t?.running || now-t.lastEvent>=15*60000) continue;
    const stats=t.stats();
    running.push({cascadeId:id,title:titles.get(id)||'Codex · '+id.slice(-8),isRunning:true,isMainRunning:true,
      lastModifiedMs:mtime,latestTokPerSec:stats.tps,contextUsedPct:stats.ctxPct,subagents:[],
      mainActivity:{phase:'generating',label:'运行中',startedAtMs:t.lastInputTs||t.lastEvent}});
  }
  monitor.running=running;
}
function lookup(id) {
  const file=sessionFileForId(id);
  return file?getTracker(file):null;
}

async function tick() {
  const state=await link.poll();
  if (!state?.batch?.length) return;
  loadThreadIndex();
  const byTitle=indexMap.get(state.title);
  const id=state.id && (titles.has(state.id) || fileMap.has(state.id))?state.id:byTitle || state.id || '';
  if (id && !titles.has(id) && state.title) titles.set(id,state.title);
  runningSessions();
  const batch=state.batch.slice(0,20);
  const force=batch.some(req=>new URLSearchParams(req.query).get('force')==='1');
  const refresh=monitor.refresh(force);
  // Never hold the UI connection hostage to an installer locking the Cockpit CLI.
  if (force || !monitor.source.updated) await Promise.race([refresh,sleep(1250)]);
  const answers=batch.map(req=>{
    try { return [req.id,monitor.respond(req,id,titles,lookup)]; }
    catch { log('Could not prepare monitor data'); return [req.id,null]; }
  });
  await link.deliver(answers);
}

async function loop() {
  while (!stopping) {
    try { await tick(); }
    catch (err) {
      log('monitor retry: '+link.state);
    }
    // Keep detecting confirmed binding changes while Codex restarts; no
    // second switch observer is created by the independent panel or pet.
    if (!link.current) void monitor.refresh();
    try { publisher.publish(monitor.source); } catch { log('display handoff unavailable'); }
    recordHealth();
    await sleep(link.delay());
  }
}

function cleanup() {
  link?.reset();
  try {
    if (fs.existsSync(PID_FILE) && Number(fs.readFileSync(PID_FILE, 'utf8')) === process.pid) fs.unlinkSync(PID_FILE);
  } catch {}
}

function main() {
  fs.mkdirSync(APP_DIR, { recursive: true });
  if (fs.existsSync(PID_FILE)) {
    const oldPid = Number(fs.readFileSync(PID_FILE, 'utf8'));
    if (oldPid && oldPid !== process.pid) {
      if (isMonitorProcess(oldPid)) process.exit(0);
    }
  }
  fs.writeFileSync(PID_FILE, String(process.pid));
  monitor=new Monitor(new CockpitData(undefined,{refreshOnSwitch:true}));
  link=new DesktopLink({discover:findCodexTarget,connect:openMonitorLink,
    script:()=>uiCode??=buildPanelScript(),version:process.pid,notice:state=>log('desktop: '+state)});
  scanSessions();
  loadThreadIndex();
  process.on('SIGINT', () => { stopping = true; cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { stopping = true; cleanup(); process.exit(0); });
  process.on('exit', cleanup);
  process.on('uncaughtException', () => { log('unexpected runtime failure'); link?.reset(); });
  process.on('unhandledRejection', () => { log('async work failed; awaiting next refresh'); });
  log('started pid=' + process.pid);
  loop();
}

export { SessionTracker, findCodexTarget, CdpClient, lookup as lookupSession };
if (import.meta.main) main();
