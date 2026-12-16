import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import {fileURLToPath} from 'node:url';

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
  const directories = [];
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  for (const drive of new Set([path.parse(local).root, ...'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(d => d + ':/')])) {
    const base = path.join(drive, path.relative(path.parse(local).root, local));
    directories.push(path.join(base,'Cockpit Tools'),path.join(base,'Programs','Cockpit Tools'),
      path.join(drive,'Program Files','Cockpit Tools'));
  }
  const candidates = [process.env.COCKPIT_CLI,
    ...directories.flatMap(dir => ['cockpit-cli-bundled.exe','cockpit-cli.exe'].map(file => path.join(dir,file)))];
  return candidates.find(file => file && path.isAbsolute(file) && fs.existsSync(file));
}

// Only Cockpit's public, read-only CLI output is consumed. No account files or credentials.
export function client(file = locateCli()) {
  async function call(...args) {
    if (!file) throw new Error('missing-cli');
    const {stdout} = await run(file, [...args,'--json'], {
      windowsHide:true, timeout:12000, maxBuffer:2**20, encoding:'utf8'
    });
    return JSON.parse(stdout.replace(/^\uFEFF/,''));
  }
  return {
    list: () => call('account','list','codex'),
    members: () => call('api-service','members'),
    status: () => call('account','codex-status'),
    quota: id => call('account','quota','codex',id)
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
  return readDb(path.join(dir,'codex_local_access_logs.sqlite'),
    'SELECT s.effective_session_id AS id,r.timestamp AS ts,r.account_id AS account,r.model_id AS model,'+
    'r.input_tokens AS input,r.cached_tokens AS cached,r.output_tokens AS output,'+
    'r.latency_ms AS latency,r.first_response_ms AS first,r.output_generation_ms AS generation,'+
    'r.estimated_cost_usd AS cost FROM request_logs r JOIN request_session_lookup s USING(request_id) '+
    'WHERE r.http_status BETWEEN 200 AND 299 AND r.input_tokens IS NOT NULL AND r.output_tokens IS NOT NULL '+
    'AND length(s.effective_session_id)=36 ORDER BY r.timestamp');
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
function ms(n) {
  return Number.isFinite(n) && n > 0 && n < 8.64e15 ? Math.round(n < 1e12 ? n*1000 : n) : 0;
}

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
        const result=await cli.quota(acc.id);
        if (result.accountId && result.accountId !== acc.id) continue;
        const q=result.quota;
        acc.quota={status:q.status,updatedAt:ms(q.updatedAt),data:{}};
        for (const k of ['weekly','hourly']) {
          const v=q.data?.[k];
          if (v) acc.quota.data[k]={remainingPercent:percent(v.remainingPercent),resetAt:ms(v.resetAt)};
        }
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
  constructor(cli=client()) {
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
        this.revision++;
      } catch {
        if (!this.serviceUsage.length) this.serviceSignature=serviceSig;
      }
    }
    const indexSig=signature('codex_session_usage');
    if (indexSig!==this.indexSignature || force) {
      try {
        this.usage=readUsage();
        this.indexSignature=indexSig;
        this.indexMissing=false;
        this.revision++;
      } catch { this.indexMissing=true; }
    }
  }
  async refresh(force=false) {
    this.updateUsage(force);
    if (this.loading) return this.loading;
    if (Date.now()-this.updated<(force?2500:15000)) return;
    this.loading=(async()=>{
      const issues=[];
      try {
        const status=this.cli.status().catch(()=>null);
        const [accounts,members,binding]=await Promise.all([readAccounts(this.cli,readHistory,status),
          this.cli.members().catch(()=>null),status]);
        this.accounts=accounts;
        const changed=JSON.stringify(this.members)!==JSON.stringify(members);
        this.members=Array.isArray(members)?members:null;
        this.boundId=binding?.boundAccountId||null;
        if (changed || !this.members?.length) this.native=null;
        if (this.members?.length) {
          const token=this.members;
          void nativePool().then(value=>{
            if (token===this.members && JSON.stringify(value)!==JSON.stringify(this.native)) {
              this.native=value;
              this.revision++;
            }
          });
        }
        if (!this.accounts.length) issues.push('Cockpit 暂无 Codex 账号');
        else if (!this.accounts.some(a=>a.isCurrent || a.service)) issues.push('未识别当前账号');
      } catch {
        this.accounts=[];
        this.members=null;
        this.boundId=null;
        this.native=null;
        issues.push('无法读取 Cockpit CLI');
      }
      if (this.indexMissing) issues.push('用量索引暂不可用');
      this.updated=Date.now();
      this.issue=issues.join(' · ');
      this.revision++;
    })().finally(()=>{ this.loading=null; });
    return this.loading;
  }
}
