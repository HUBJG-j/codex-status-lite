#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const SESSIONS_DIR = path.join(CODEX_HOME, 'sessions');
const INDEX_FILE = path.join(CODEX_HOME, 'session_index.jsonl');
const APP_DIR = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'CodexStatusLite');
const PID_FILE = path.join(APP_DIR, 'daemon.pid');
const LOG_FILE = path.join(APP_DIR, 'daemon.log');
const PORTS = [9229, 9230, 9231, 9232, 9233, 12123];
const discoveredPorts = new Set();
let lastDiscoveryAt = 0;
const POLL_MS = 1000;
const INJECT_ID = 'cx-lite-statusline';
const TAIL_BYTES = 2 * 1024 * 1024;

let stopping = false;
let cdp = null;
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

function httpJson(url, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeout || 700 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { if (body.length < 2000000) body += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(body) }); }
        catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function discoverCodexDebugPorts() {
  if (Date.now() - lastDiscoveryAt < 30000) return;
  lastDiscoveryAt = Date.now();
  try {
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='ChatGPT.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.CommandLine }";
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    for (const line of out.split(/\r?\n/)) {
      const re = /--remote-debugging-port=(\d+)/g;
      let m;
      while ((m = re.exec(line))) {
        const port = Number(m[1]);
        if (Number.isInteger(port) && port > 0 && port < 65536) discoveredPorts.add(port);
      }
    }
  } catch {}
}

async function findCodexTarget() {
  let ports = Array.from(new Set([...PORTS, ...discoveredPorts]));
  for (const port of ports) {
    try {
      const res = await httpJson('http://127.0.0.1:' + port + '/json', 600);
      if (res.status !== 200 || !Array.isArray(res.json)) continue;
      const target = res.json.find((item) => item && item.type === 'page'
        && typeof item.url === 'string' && item.url.startsWith('app://-/')
        && typeof item.webSocketDebuggerUrl === 'string');
      if (target) return { port, target };
    } catch {}
  }
  discoverCodexDebugPorts();
  const extra = Array.from(discoveredPorts).filter((port) => !PORTS.includes(port));
  for (const port of extra) {
    try {
      const res = await httpJson('http://127.0.0.1:' + port + '/json', 600);
      if (res.status !== 200 || !Array.isArray(res.json)) continue;
      const target = res.json.find((item) => item && item.type === 'page'
        && typeof item.url === 'string' && item.url.startsWith('app://-/')
        && typeof item.webSocketDebuggerUrl === 'string');
      if (target) return { port, target };
    } catch {}
  }
  return null;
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
      throw new Error('eval exception: ' + JSON.stringify(result.exceptionDetails).slice(0, 240));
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
let latestCache = { at: 0, file: null };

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
  if (Date.now() - fileMapScannedAt > 30000 || !file) scanSessions();
  return fileMap.get(id) || null;
}

function latestSessionFile() {
  if (Date.now() - latestCache.at < 5000) return latestCache.file;
  let best = null;
  let bestM = 0;
  for (const file of fileMap.values()) {
    try {
      const m = fs.statSync(file).mtimeMs;
      if (m > bestM) { bestM = m; best = file; }
    } catch {}
  }
  latestCache = { at: Date.now(), file: best };
  return best;
}

function loadThreadIndex() {
  if (Date.now() - indexAt < 3000) return;
  indexAt = Date.now();
  const map = new Map();
  try {
    const lines = fs.readFileSync(INDEX_FILE, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row && row.id && row.thread_name) map.set(String(row.thread_name), String(row.id));
      } catch {}
    }
  } catch {}
  indexMap = map;
}

class SessionTracker {
  constructor(file) {
    this.file = file;
    this.offset = 0;
    this.snapshot = this.total = null;
    this.speeds = [];
    this.partial = '';
    this.lastInputTs = null;
    this.lastUsage = null;
    this.lastTps = null;
    this.contextWindow = null;
    this.lastModel = null;
    this.init();
  }
  init() {
    this.offset = 0;
    this.snapshot = this.total = null;
    this.speeds = [];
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
    for (const line of text.split(/\r?\n/)) this.feedLine(line);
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
    if (r.type === 'event_msg' && p.type === 'token_count' && Number.isFinite(ts)) {
      const limits = p.rate_limits;
      if (limits?.limit_id === 'codex') {
        const windows = [limits.primary, limits.secondary].filter(Boolean);
        this.snapshot = { ts, windows: windows.map(w => ({
          minutes: w.window_minutes, used: w.used_percent, reset: w.resets_at
        })) };
      }
      if (p.info?.total_token_usage) this.total = p.info.total_token_usage;
    }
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
      if (tps != null) this.speeds = [...this.speeds.slice(-11), tps];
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

function buildStats(title) {
  loadThreadIndex();
  let id = indexMap.get(title) || null;
  let file = id ? sessionFileForId(id) : null;
  if (!file) {
    file = latestSessionFile();
    id = null;
  }
  if (!file) return { ok: false, title };
  const tracker = getTracker(file);
  const stats = tracker.stats();
  return { ...stats, fallback: !id, snapshot: tracker.snapshot, total: tracker.total, speeds: tracker.speeds };
}

function quota(snapshot, minutes, now) {
  const w = snapshot?.windows.find(x => x.minutes === minutes);
  if (!w || !Number.isFinite(w.used) || w.used < 0 || w.used > 100) return ['--', '暂无数据'];
  const reset = w.reset * 1000;
  if (!Number.isFinite(reset) || reset <= now) return ['--', '等待刷新'];
  const left = +(100 - w.used).toFixed(1);
  const time = new Date(reset).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  return [left + '%', time + ' 重置', left];
}

function render(s, id) {
  const roots = [...document.querySelectorAll('[data-codex-composer-root]')];
  const root = roots.find(r => r.clientWidth > 120 && r.clientHeight) || roots[0];
  if (!root) return 'no-composer';
  let el = document.getElementById(id);
  if (!el?.matches('details')) {
    el?.remove();
    el = document.createElement('details');
    el.id = id;
    el.style.cssText = 'width:100%;box-sizing:border-box;padding:3px 16px 6px;font:12px/1.65 system-ui;font-variant-numeric:tabular-nums;color:inherit';
    const head = document.createElement('summary');
    head.style.cssText = 'cursor:pointer;opacity:.85;user-select:none;overflow-wrap:anywhere';
    head.title = '用量与速度监控 · 点击查看重置时间和会话统计';
    const body = document.createElement('div');
    body.style.cssText = 'margin-top:5px;padding:10px 14px;background:color-mix(in srgb,currentColor 5%,transparent);border-radius:12px;max-height:30vh;overflow:auto;white-space:pre-line';
    el.append(head,body);
  }
  if (el.parentElement !== root) root.append(el);
  const [head,body] = el.children;
  const fmt = n => Number.isFinite(n) ? n.toLocaleString('zh-CN') : '--';
  const pct = n => n == null ? '--' : n.toFixed(1) + '%';
  const [a,b] = s.quotas;
  const speed = s.tps == null ? '--' : s.tps.toFixed(1);
  const label = [s.fallback ? '最近活跃' : '', '⚡ ' + speed + ' tok/s', '5h 剩余 ' + a[0], '周剩余 ' + b[0], '缓存 ' + pct(s.cache), '上下文 ' + pct(s.ctxPct), '输出 ' + fmt(s.out)].filter(Boolean).join(' · ');
  if (head.textContent !== label) head.textContent = label;
  const key = JSON.stringify(s);
  if (el.monitorKey === key) return 'ok';
  el.monitorKey = key;
  const speeds = s.speeds || [];
  const peak = Math.max(1,...speeds);
  const trend = speeds.map(x => '▁▂▃▄▅▆▇█'[Math.round(7*x/peak)]).join('');
  const updated = s.snapshot ? new Date(s.snapshot.ts).toLocaleString('zh-CN') : '暂无快照';
  body.replaceChildren('用量与速度监控   /   ' + (s.fallback ? '最近活跃会话（未匹配标题）' : '当前会话') + '  ·  ' + (s.model || '--'));
  for (const [name,q] of [['5 小时',a],['每周',b]]) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap';
    row.append(name + ' 剩余 ' + q[0]);
    if (q[2] != null) {
      const bar = document.createElement('progress');
      bar.max = 100;
      bar.value = q[2];
      bar.style.cssText = 'flex:1;min-width:50px;height:8px;accent-color:' + (q[2] <= 15 ? '#e59436' : '#16a589');
      row.append(bar);
    }
    row.append(q[1]);
    body.append(row);
  }
  body.append([
    '额度记录  ' + updated + '（切换账号后以新请求为准）',
    '最近 ' + speeds.length + ' 次测速  ' + trend + (speeds.length ? '   均速 ' + (speeds.reduce((a,b)=>a+b,0)/speeds.length).toFixed(1) + ' tok/s' : ''),
    '上次调用  输入 ' + fmt(s.input) + '   其中缓存 ' + fmt(s.cached) + '   输出 ' + fmt(s.out),
    '上下文估算  ' + fmt(s.ctxUsed) + ' / ' + fmt(s.ctxMax),
    '会话累计  输入 ' + fmt(s.total?.input_tokens) + '   输出 ' + fmt(s.total?.output_tokens) + '   合计 ' + fmt(s.total?.total_tokens),
    '速度为输出量 ÷ 请求耗时，含首字等待。'
  ].join('\n'));
  return 'ok';
}

function buildPageScript(stats) {
  const quotas = [300,10080].map(m => quota(stats.snapshot,m,Date.now()));
  return '(' + render.toString() + ')(' + JSON.stringify({...stats, quotas}) + ',' + JSON.stringify(INJECT_ID) + ')';
}

async function tick() {
  const found = await findCodexTarget();
  if (!found) {
    if (cdp) { cdp.client.close(); cdp = null; }
    return;
  }
  if (!cdp || cdp.wsUrl !== found.target.webSocketDebuggerUrl) {
    if (cdp) { cdp.client.close(); cdp = null; }
    cdp = {
      port: found.port,
      wsUrl: found.target.webSocketDebuggerUrl,
      client: new CdpClient(found.target.webSocketDebuggerUrl),
    };
    log('attached to Codex CDP port ' + found.port);
  }
  let title = found.target.title || '';
  try {
    const t = await cdp.client.evaluate('document.title');
    if (typeof t === 'string' && t.trim()) title = t;
  } catch {}
  const stats = buildStats(title);
  const result = await cdp.client.evaluate(buildPageScript(stats));
  if (result === 'no-composer') {
    log('composer root not found yet; retry');
  }
}

async function loop() {
  while (!stopping) {
    try { await tick(); }
    catch (err) {
      log('tick error: ' + (err && err.message ? err.message : String(err)));
      if (cdp) { try { cdp.client.close(); } catch {} cdp = null; }
    }
    await sleep(POLL_MS);
  }
}

function cleanup() {
  try { if (cdp) cdp.client.close(); } catch {}
  try {
    if (fs.existsSync(PID_FILE) && Number(fs.readFileSync(PID_FILE, 'utf8')) === process.pid) fs.unlinkSync(PID_FILE);
  } catch {}
}

function main() {
  fs.mkdirSync(APP_DIR, { recursive: true });
  if (fs.existsSync(PID_FILE)) {
    const oldPid = Number(fs.readFileSync(PID_FILE, 'utf8'));
    if (oldPid && oldPid !== process.pid) {
      try { process.kill(oldPid, 0); process.exit(0); } catch {}
    }
  }
  fs.writeFileSync(PID_FILE, String(process.pid));
  scanSessions();
  loadThreadIndex();
  process.on('SIGINT', () => { stopping = true; cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { stopping = true; cleanup(); process.exit(0); });
  process.on('exit', cleanup);
  process.on('uncaughtException', (err) => { log('uncaught: ' + (err && err.stack ? err.stack : String(err))); });
  process.on('unhandledRejection', (err) => { log('unhandled: ' + String(err)); });
  log('started pid=' + process.pid);
  loop();
}

export { quota, SessionTracker, buildPageScript };
if (import.meta.main) main();
