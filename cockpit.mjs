import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import {fileURLToPath} from 'node:url';

import {RefreshGate} from './refresh-gate.mjs';
import {SwitchRefresh} from './switch-refresh.mjs';
import {LastKnown,normalizeQuota,accountList,memberList,binding,millis} from './compat.mjs';

const run = promisify(execFile);
const root = path.join(os.homedir(), '.cockpit_tools');

export async function nativePool() {
  if (process.platform!=='win32') return null;
  try {
    const file=fileURLToPath(new URL('pool-status.ps1',import.meta.url));
    const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-File',file],
      {windowsHide:true,encoding:'utf8',timeout:5000,maxBuffer:16384});
    if (!stdout.trim()) return null;
    return JSON.parse(stdout.replace(/^\uFEFF/,''));
  } catch { return null; }
}

export function locateCli() {
  const local=process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData','Local');
  const directories=[];
  try {
    const ps="[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -Name 'cockpit-tools' -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }; "+
      "foreach ($h in 'HKCU:', 'HKLM:') { $k=$h+'\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Cockpit Tools'; "+
      "$d=(Get-ItemProperty -LiteralPath $k -Name InstallLocation -ErrorAction SilentlyContinue).InstallLocation; "+
      "if ($d) { Join-Path $d.Trim([char]34) 'cockpit-tools.exe' } }; exit 0";
    const paths=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],
      {encoding:'utf8',windowsHide:true,timeout:3500,stdio:['ignore','pipe','ignore']});
    for (const file of paths.split(/\r?\n/)) {
      if (path.isAbsolute(file) && path.basename(file).toLowerCase()==='cockpit-tools.exe')
        directories.push(path.dirname(file));
    }
  } catch { /* Cockpit may be shut down for an update. */ }
  for (const dir of [local,path.join(local,'Programs'),process.env.ProgramFiles,process.env['ProgramFiles(x86)']])
    if (dir) directories.push(path.join(dir,'Cockpit Tools'));
  const candidates = [process.env.COCKPIT_CLI,
    ...directories.flatMap(dir => ['cockpit-cli-bundled.exe','cockpit-cli.exe'].map(file => path.join(dir,file)))];
  return candidates.find(file => file && path.isAbsolute(file) && fs.statSync(file,{throwIfNoEntry:false})?.isFile());
}

// Resolve the executable again after a failed invocation or a versioned folder move.
export function client(file,resolve=locateCli,execute=run) {
  let current=file,checked=0,failed=false;
  function locate() {
    const now=Date.now();
    if (!file && (now-checked>60000 || ((!current||failed||!fs.existsSync(current)) && now-checked>=2500))) {
      checked=now;
      const next=resolve();
      current=next || (current && fs.existsSync(current)?current:undefined);
      failed=false;
    }
    return current;
  }
  async function call(...args) {
    const command=locate();
    if (!command) throw new Error('missing-cli');
    try {
      const {stdout}=await execute(command,[...args,'--json'],{
        windowsHide:true,timeout:args.includes('--refresh')?20000:6000,maxBuffer:2**20,encoding:'utf8'
      });
      return JSON.parse(stdout.replace(/^\uFEFF/,''));
    } catch {
      failed=true;
      throw new Error('cli-unavailable');
    }
  }
  return {
    list:async()=>accountList(await call('account','list','codex')),
    members:async()=>memberList(await call('api-service','members')),
    status:async()=>binding(await call('account','codex-status')),
    quota:id=>call('account','quota','codex',id),
    refreshQuota:id=>call('account','quota','codex',id,'--refresh')
  };
}

function readDb(file, sql) {
  const db = new DatabaseSync(file, {readOnly:true, timeout:250});
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
    return db.prepare(sql).all();
  } finally { db.close(); }
}

export function readUsage(dir = root) {
  const file = path.join(dir,'codex_session_usage.sqlite');
  const sql = 'SELECT e.session_id AS id, e.model, e.timestamp AS ts, e.input_tokens AS input, ' +
    'e.cached_input_tokens AS cached, e.output_tokens AS output, ';
  const end = ' ORDER BY e.timestamp';
  try {
    return readDb(file,sql + 'p.project_path AS project FROM session_usage_events e LEFT JOIN session_usage_projects p ON e.file_path=p.file_path' + end);
  } catch {
    return readDb(file,sql + 'NULL AS project FROM session_usage_events e' + end);
  }
}

// Only usage columns: no request text, headers, identity payloads or diagnostic bodies.
export function readServiceUsage(dir = root) {
  const file=path.join(dir,'codex_local_access_logs.sqlite');
  const db=new DatabaseSync(file,{readOnly:true,timeout:250});
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
    const fields=new Set(db.prepare('PRAGMA table_info(request_logs)').all().map(r=>r.name));
    // Resolve only a fixed list of non-sensitive, semantically equivalent columns.
    // An optional metric disappearing must not invalidate all successful calls.
    const column=(names,required=false)=>{
      const name=names.find(k=>fields.has(k));
      if (name) return 'r.'+name;
      if (required) throw new Error('missing-required-usage-field');
      return 'NULL';
    };
    const ts=column(['timestamp','timestamp_ms'],true);
    const sid=column(['effective_session_id','session_id']);
    const join=sid==='NULL'?' JOIN request_session_lookup s USING(request_id) ':' ';
    const key=sid==='NULL'?'s.effective_session_id':sid;
    const model=column(['model_id','model','upstream_model']);
    const sql='SELECT '+key+' AS id,'+ts+' AS ts,'+column(['account_id'])+' AS account,'+model+' AS model,'+
      'r.input_tokens AS input,'+column(['cached_tokens','cached_input_tokens'],true)+' AS cached,r.output_tokens AS output,'+
      column(['latency_ms','duration_ms'])+' AS latency,'+column(['first_response_ms','ttft_ms'])+' AS first,'+
      column(['output_generation_ms'])+' AS generation,'+column(['estimated_cost_usd'])+' AS cost FROM request_logs r'+join+
      'WHERE r.http_status BETWEEN 200 AND 299 AND r.input_tokens IS NOT NULL AND r.output_tokens IS NOT NULL '+
      'AND length('+key+')=36 ORDER BY '+ts;
    return db.prepare(sql).all();
  } finally { db.close(); }
}

function signature(name) {
  return ['','-wal'].map(suffix=>{
    try {
      const st=fs.statSync(path.join(root,name+'.sqlite'+suffix));
      return [st.mtimeMs,st.size].join('/');
    } catch { return '-'; }
  }).join('|');
}

export function readHistory(dir = root) {
  return readDb(path.join(dir,'codex-quota-history-v1.sqlite'),
    'SELECT account_id AS id,observed_at AS at,short_remaining AS short,weekly_remaining AS week FROM quota_samples ORDER BY observed_at');
}

function percent(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}
const ms=millis;

export function poolFromQuota(quota,now) {
  const pool = {poolKey:'Codex',poolLabel:'Codex',family:'Codex',has5h:false,hasWeekly:false};
  if (quota?.status !== 'available') return pool;
  for (const weekly of [false,true]) {
    const value = quota.data?.[weekly?'weekly':'hourly'];
    const left = percent(value?.remainingPercent);
    const reset = ms(value?.resetAt);
    if (left == null || (reset && reset <= now)) continue;
    pool[weekly?'hasWeekly':'has5h'] = true;
    pool[weekly?'weeklyRemainingPct':'remainingPct'] = left;
    pool[weekly?'weeklyUsedPct':'usedPct'] = +(100-left).toFixed(2);
    if (reset) pool[weekly?'weeklyResetTime':'resetTime'] = new Date(reset).toISOString();
  }
  return pool;
}

export async function readAccounts(cli = client(),history = readHistory,statusPromise = cli.status().catch(()=>null)) {
  const [list,status] = await Promise.all([cli.list(),statusPromise]);
  if (!Array.isArray(list)) throw new Error('bad-list');
  const accounts = [];
  const usedLabels = new Set();
  for (const entry of list) {
    if (typeof entry.id !== 'string' || !entry.id || entry.id.startsWith('-')) continue;
    const text = String(entry.email || entry.name || 'Codex').trim().slice(0,180);
    let label = text;
    for (let i=2; usedLabels.has(label.toLowerCase());i++) label = text + ' · ' + i;
    usedLabels.add(label.toLowerCase());
    const tier = String(entry.plan || 'Codex').slice(0,32).replace(/^chatgpt(plus|pro|team|free|business)plan$/i,'$1').toLowerCase();
    accounts.push({id:entry.id,alias:accounts.length+1,email:label,name:entry.email ? String(entry.name || '').slice(0,80) : '',
      service:status?.boundAccountId==='__api_service__',isCurrent:entry.id === status?.boundAccountId,subscriptionTier:tier[0].toUpperCase()+tier.slice(1),
      points:[]});
  }
  let next=0;
  async function worker() {
    while (next < accounts.length) {
      const acc=accounts[next++];
      try {
        acc.quota=normalizeQuota(await cli.quota(acc.id),acc.id);
      } catch { /* isolated failure: keep the row, never substitute another account */ }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  const byId=new Map(accounts.map(a=>[a.id,a]));
  try {
    for (const r of history()) {
      const target=byId.get(r.id);
      if (target && ms(r.at)) target.points.push([ms(r.at),percent(r.short),percent(r.week)]);
    }
  } catch { /* Optional history; current balances do not depend on the database. */ }
  return accounts.sort((a,b)=>Number(b.isCurrent)-Number(a.isCurrent));
}

export function publicAccounts(accounts,now=Date.now(),masked=false,includeHistory=true) {
  const cockpitAccounts=[],cockpitQuotas=Object.create(null),quotaHistory=Object.create(null);
  let account={},pools=[];
  for (const a of accounts) {
    const email=masked?'账号 '+String(a.alias || accounts.indexOf(a)+1).padStart(2,'0'):a.email;
    const tierName=a.subscriptionTier;
    const pool=poolFromQuota(a.quota,now);
    const valid=pool.has5h || pool.hasWeekly;
    const list=valid?[pool]:[];
    const fetchedAt=ms(a.quota?.updatedAt);
    const name=valid?(masked?'':a.name):a.member?'':'等待 Cockpit 更新';
    cockpitAccounts.push({email,name,isCurrent:a.isCurrent,member:a.member,subscriptionTier:tierName});
    cockpitQuotas[email]={tierName,tierId:tierName,pools:list,fetchedAt,source:'cockpit-tools'};
    if (a.isCurrent) {
      account={email,tierId:tierName,tierName,planName:tierName};
      pools=list;
    }
    if (includeHistory) {
      let points=a.points.slice(-3000);
      if (valid && fetchedAt && (!points.length || points.at(-1)[0]<fetchedAt))
        points.push([fetchedAt,pool.remainingPct??null,pool.weeklyRemainingPct??null]);
      quotaHistory[email]={pools:{Codex:{label:'Codex',reset5hMs:ms(a.quota?.data.hourly?.resetAt),
        resetWeeklyMs:ms(a.quota?.data.weekly?.resetAt),points}}};
    }
  }
  return {serviceMode:accounts.some(a=>a.service),account,selectedEmail:account.email||'',cockpitAccounts,cockpitQuotas,quotaHistory,
    supported:true,accounts:[],cockpitWsConnected:false,
    quotas:{pools,activePool:pools[0]||null,meta:{hasOfficialData:pools.length>0,isStale:!pools.length}}};
}

export class CockpitData {
  constructor(cli=client(),options={}) {
    this.history=options.history||readHistory;
    this.nativeRead=options.native||nativePool;
    this.now=options.now||Date.now;
    this.memory=new LastKnown();
    this.lastSuccess=0;
    this.gate=new RefreshGate();
    this.switches=options.refreshOnSwitch?new SwitchRefresh({now:this.now}):null;
    this.activity=options.activity||(()=>[signature('codex-quota-history-v1'),signature('codex_accounts'),
      this.serviceUsage.at(-1)?.ts||0].join('|'));
    this.stale=false;
    this.cli=cli;
    this.accounts=[];
    this.members=null;
    this.native=null;
    this.boundId=null;
    this.usage=[];
    this.serviceUsage=[];
    this.serviceSignature='';
    this.indexSignature='';
    this.updated=0;
    this.issue='';
    this.revision=0;
  }
  updateUsage(force=false) {
    const serviceSig=signature('codex_local_access_logs');
    if (serviceSig!==this.serviceSignature || force) {
      try {
        this.serviceUsage=readServiceUsage();
        this.serviceSignature=serviceSig;
        this.serviceMissing=false;
        this.revision++;
      } catch {
        this.serviceMissing=true;
        this.serviceSignature='';
      }
    }
    const indexSig=signature('codex_session_usage');
    if (indexSig!==this.indexSignature || force) {
      try {
        this.usage=readUsage();
        this.indexSignature=indexSig;
        this.indexMissing=false;
        this.revision++;
      } catch { this.indexMissing=true;this.indexSignature=''; }
    }
  }
  async refresh(force=false) {
    this.updateUsage(force);
    if (this.loading) return this.loading;
    const now=this.now();
    this.gate.observe(this.activity(),now);
    const due=this.gate.due(now,this.updated,{force,stale:this.stale});
    if (!due && (!this.switches || now<this.switches.nextProbe)) return;
    if (this.switches) this.switches.nextProbe=now+3500;
    // A binding change does not always touch either Cockpit SQLite database.
    // This extra probe is local and does not fetch quota or call a provider.
    this.loading=(async()=>{
      const status=this.cli.status().catch(()=>undefined);
      if (!due) {
        const next=(await status)?.boundAccountId;
        if (!next || next===this.boundId) return;
        this.gate.reason='binding-change';
      }
      await this.refreshAccounts(status);
    })().finally(()=>{this.loading=null;});
    return this.loading;
  }
  async refreshAccounts(status) {
    const issues=[];
    const [rows,members,active]=await Promise.all([
      readAccounts(this.cli,this.history,status).catch(()=>undefined),
      this.cli.members().catch(()=>undefined),status
    ]);
    const before=this.switches?.events;
    const refreshed=this.switches && await this.switches.sync(this.cli,rows,members,
      active?.boundAccountId,this.serviceMissing?[]:this.serviceUsage);
    if (this.switches && before!==this.switches.events) this.gate.reason='account-switch';
    if (refreshed) this.native=null;
    const now=this.now();
    const list=this.memory.read('accounts',rows,now);
    const modes=this.memory.read('mode',active,now);
    const group=this.memory.read('members',members,now);
    this.boundId=modes.data?.boundAccountId??null;
    this.accounts=(list.data||[]).map(a=>{
      const q=this.memory.read('quota:'+a.id,list.stale?undefined:a.quota,now);
      return {...a,quota:q.data,stale:q.stale,isCurrent:a.id===this.boundId,service:this.boundId==='__api_service__'};
    });
    this.memory.prune(new Set(this.accounts.map(a=>a.id)),now);
    this.stale=list.stale || modes.stale || group.stale || this.accounts.some(a=>a.stale);
    if (this.stale) {
      if (list.stale) issues.push(list.data?'Cockpit 重连中 · 上次快照':'Cockpit 不可用 · 正在重试');
      else if (modes.stale) issues.push(modes.data?'模式为上次快照':'当前模式未知');
      else if (group.stale) issues.push(group.data?'API 绑定为上次快照':'API 绑定暂不可用');
      else issues.push('部分额度未更新');
    } else {
      this.lastSuccess=now;
      if (!this.accounts.length) issues.push('Cockpit 暂无 Codex 账号');
      else if (!this.accounts.some(a=>a.isCurrent||a.service)) issues.push('未识别当前账号');
    }
    const changed=JSON.stringify(this.members)!==JSON.stringify(group.data);
    this.members=group.data??null;
    if (this.stale || changed || !this.members?.length) this.native=null;
    if (!this.stale && this.members?.length) {
      const token=this.members;
      void this.nativeRead().catch(()=>null).then(value=>{
        if (token===this.members && !this.stale && JSON.stringify(value)!==JSON.stringify(this.native)) {
          this.native=value;
          this.revision++;
        }
      });
    }
    if (this.indexMissing) issues.push('用量索引暂不可用');
    if (this.serviceMissing && this.boundId==='__api_service__') issues.push('API 明细暂不可用');
    this.issue=issues.join(' · ');
    this.gate.schedule(this.accounts,now);
    this.updated=now;
    this.revision++;
  }
}
